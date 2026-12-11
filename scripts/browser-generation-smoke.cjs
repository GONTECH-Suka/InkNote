// Real production renderer/service and local HTTP model; native credentials/IPC are adapted.
const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { createServer } = require('node:http');
const { readFile, readdir, mkdtemp, rm, mkdir } = require('node:fs/promises');
const { resolve, join, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { assertTextContrast,assertThemedSelect } = require('./browser-ui-checks.cjs');
(async () => {
  await mkdir('.cache', { recursive: true });
  const root = await mkdtemp(join(tmpdir(), 'inknote-browser-model-')), epoch = randomUUID(), token = 'inknote-local-test-secret';
  const requests = [], pending = new Map(); let browser, server, page, configuration, tokenReads = 0, releaseGeneration, releaseTest, testStarted;
  let lookups = 0;
  const waitForTestRequest=()=>releaseTest?Promise.resolve():new Promise(resolve=>{testStarted=resolve});
  const child = fork(resolve('scripts/utility-node-harness.cjs'), [resolve('out/main/service.js'), root, epoch, '0'], { windowsHide: true, serialization: 'advanced', stdio: ['ignore','ignore','pipe','ipc'] });
  let readyResolve, readyReject; const ready = new Promise((resolve,reject) => { readyResolve = resolve; readyReject = reject; });
  const result = value => ({ ok: true, value });
  const publicConfig = () => ({ ...configuration, ...(configuration.tokenConfigured ? { tokenSuffix: token.slice(-4) } : {}) });
  child.on('message', message => {
    if (message.type === 'ready') readyResolve();
    else if (message.type === 'startupFailed') readyReject(Error(message.error.code));
    else if (message.type === 'modelRuntimeRequest') {
      let response;
      if (message.action === 'getConfiguration') response = publicConfig();
      else if (message.action === 'getRequestConfig') { assert.equal(message.payload.revision, configuration.revision); tokenReads++; response = { revision: configuration.revision, baseURL: configuration.baseURL, model: configuration.model, token }; }
      else if (message.action === 'recordTestResult') { if (message.payload.revision === configuration.revision) configuration[message.payload.kind === 'text' ? 'textTest' : 'visionTest'] = message.payload.result; }
      child.send({ type: 'modelRuntimeReply', epoch, rpcId: message.rpcId, result: result(response) });
    } else { pending.get(message.requestId)?.(message.result); pending.delete(message.requestId); }
  });
  const call = (command,payload) => new Promise(resolve => { const requestId = randomUUID(); pending.set(requestId,resolve); child.send({ requestId,epoch,owner:'browser-generation',command,payload }); });
  const unwrap = response => { if (!response.ok) throw Error(response.error.code); return response.value; };
  const candidateAction = async name => {
    const main = page.locator('.candidate-actions').getByRole('button',{name,exact:true});
    if(await main.count()) return main.click();
    await page.getByRole('button',{name:'更多采用方式',exact:true}).click();
    await page.getByRole('menuitem',{name,exact:true}).click();
  };
  try {
    await ready;
    server = createServer(async (req,res) => {
      try {
        if (req.url === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
        if (req.url === '/provider/v1/models') {
          assert.equal(req.headers.authorization, `Bearer ${token}`);
          lookups++;
          res.setHeader('Content-Type','application/json');
          res.end(JSON.stringify({data:[{id:'another-model',name:'Another Model'},{id:'vision-test',name:'Vision Fixture'}]}));
          return;
        }
        if (req.url === '/provider/v1/chat/completions') {
          let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw); requests.push(body); assert.equal(req.headers.authorization, `Bearer ${token}`);
          const generation = body.messages[1].content.some(part => part.type === 'text' && part.text.startsWith('Approved Markdown:'));
          const textOnly=process.env.INKNOTE_TEXT_ASSISTANT==='1';
          const reports=generation?body.messages[1].content.flatMap(part=>{
            const id = part.type==='text' && /^Image (image_\d+)\b/.exec(part.text)?.[1];
            return id ? [{imageId:id,state:'readable',warning:''}] : [];
          }):[];
          const materialOrganization = generation && process.env.INKNOTE_MATERIAL_ORGANIZATION === '1';
          const text = materialOrganization ? JSON.stringify({title:'模型整理',materialSections:[
            {label:'素材 2',markdown:'走势下跌的原因。'},{label:'素材 1',markdown:'从截图提取的结构要点。'},
          ], imageReports:reports}) : generation ? JSON.stringify({ title:textOnly?'文本生成结果':'模型整理',sourceMarkdown:textOnly?'# 文本生成结果\n\n## 内容\n\n根据批准的笔记和本次要求生成的文字。':'# 模型整理\n\n## 原理说明\n\n从截图提取的结构要点。\n\n## 参数对照\n\n| 参数 | 说明 |\n| --- | --- |\n| 输入 | 截图与问题 |\n\n### 示例\n\n```ts\nconst note = await organize(images);\n```',suggestedQuestions:[],imageReports:reports }) : JSON.stringify(body).includes('image_url') ? '这是一张红色方形测试图片。' : 'INKNOTE_OK';
          const reply=()=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ choices:[{finish_reason:'stop',message:{content:text}}] }));};
          if(generation)releaseGeneration=reply;else{releaseTest=reply;testStarted?.();testStarted=undefined;}return;
        }
        if (req.url.startsWith('/fixture-image/')) { const image = unwrap(await call('readAsset',{assetId:req.url.slice('/fixture-image/'.length)})); res.setHeader('Content-Type',image.mime); res.end(Buffer.from(image.bytes)); return; }
        if (req.url.startsWith('/fixture-preview/')) { const [previewId,imageId] = req.url.slice('/fixture-preview/'.length).split('/'); const image = unwrap(await call('readPreviewImage',{previewId,imageId})); res.setHeader('Content-Type',image.mime); res.end(Buffer.from(image.bytes)); return; }
        const path = join(resolve('out/renderer'),req.url === '/' ? 'index.html' : req.url); res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(path)] || 'application/octet-stream'); res.end(await readFile(path));
      } catch { res.statusCode=500;res.end(); }
    }); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin=`http://127.0.0.1:${server.address().port}`;
    configuration={revision:randomUUID(),baseURL:`${origin}/provider/v1`,model:'vision-test',tokenConfigured:false,encryptionAvailable:true,textTest:{state:'untested'},visionTest:{state:'untested'}};
    const portrait=process.env.INKNOTE_PORTRAIT_IMAGE==='1';
    const bytes=await require('sharp')({create:{width:portrait?180:320,height:portrait?320:180,channels:3,background:'#8fb698'}}).png().toBuffer();
    const image=unwrap(await call('importCaptured',{importId:randomUUID(),bytes}));
    const file=unwrap(await call('drafts.open',{intent:'create'})),editor=unwrap(await call('drafts.acquireEditor',{draftId:file.id}));
    unwrap(await call('drafts.save',{draftId:file.id,leaseId:editor.leaseId,editSeq:1,content:{bodyMarkdown:`# 截图记录\n\n保留我的原始问题。\n\n![截图](../assets/${image.asset.assetId}.png)`,attachmentAssetIds:[]}}));
    const saved=unwrap(await call('notes.save',{draftId:file.id,expectedEditSeq:1}));unwrap(await call('drafts.close',{draftId:file.id,leaseId:editor.leaseId,action:'retain'}));
    browser=await chromium.launch({executablePath:process.env.INKNOTE_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1280,height:860}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
    async function assertReviewActions(scope) {
      const footer = scope.locator('.generation-panel-footer');
      const back = footer.getByRole('button', { name: '返回选择', exact: true });
      const send = footer.getByRole('button', { name: '发送并生成', exact: true });
      await send.waitFor();
      const [backBox, sendBox] = await Promise.all([back.boundingBox(), send.boundingBox()]);
      assert.ok(backBox && sendBox && backBox.x + backBox.width <= sendBox.x);
      assert.equal(backBox.y, sendBox.y, 'the review actions share one row');
      assert.equal(backBox.height, sendBox.height, 'the review actions share a button height');
      assert.equal(await scope.getByRole('region', { name: '发送内容确认' }).getByRole('img').count(), 0);
    }
    await page.exposeFunction('modelCall',async(command,payload)=>{
      if(command==='configuration.get')return result(publicConfig());
      if(command==='configuration.list') {
        const reply = await fetch(payload.baseURL + '/models', { headers: { Authorization: `Bearer ${payload.credential.token ?? token}` } });
        return reply.ok ? result((await reply.json()).data) : { ok:false, error:{code:'MODEL_LIST_UNSUPPORTED'} };
      }
      if(command==='configuration.set'){assert.equal(payload.expectedRevision,configuration.revision);configuration={...configuration,revision:randomUUID(),baseURL:payload.baseURL,model:payload.model,tokenConfigured:payload.tokenUpdate.mode!=='clear',textTest:{state:'untested'},visionTest:{state:'untested'}};return result(publicConfig());}
      if(command==='asset.url')return result({url:`${origin}/fixture-image/${payload}`});
      if(command==='preview.url')return result({url:`${origin}/fixture-preview/${payload.previewId}/${payload.imageId}`});
      if(command==='completeImageOutput')payload={...payload,bytes:Buffer.from(payload.bytes)};
      return call(command,payload);
    });
    await page.addInitScript(()=>{
      const call=(name,payload)=>window.modelCall(name,payload),noop=()=>()=>{};
      window.inknote={preferences:{get:async()=>({ok:true,value:{saveMode:'manual'}}),getLanguage:async()=>({ok:true,value:'zh-CN'}),setSaveMode:async p=>({ok:true,value:p})},model:{getConfiguration:()=>call('configuration.get'),configure:p=>call('configuration.set',p),listModels:p=>call('configuration.list',p),test:p=>call('generation.test',p),getTest:p=>call('generation.get',p),cancelTest:p=>call('generation.cancel',p)},runtime:{getState:async()=>({state:'ready',libraryEpoch:'fixture'}),onStateChanged:noop,onCloseRequested:noop,confirmClose:async()=>{},getAssetUrl:id=>call('asset.url',id),getGenerationImageUrl:p=>call('preview.url',p)}};
      const modules={materialCollections:['list','create','rename','remove','updateMemberships'],collections:['list','create','rename','remove','updateMemberships'],drafts:['open','get','list','resume','close','acquireEditor','save','adoptMaterialOrganization','getMaterialOrganization','rememberMaterialSelection'],notes:['read','search','save','getOperation','recover','remove','getExternalState','resolveExternalChange'],materials:['search','get','prepareDraft'],images:['inspect','prepareOutput'],generation:['prepare','start','discardPreview','get','latest','cancel','retryPersist','getCandidate','resolveCandidate','markApplied']};
      for(const [module,names]of Object.entries(modules))window.inknote[module]=Object.fromEntries(names.map(name=>[name,payload=>call(`${module}.${name}`,payload)]));
      window.inknote.images.completeOutput=p=>call('completeImageOutput',{...p,bytes:Array.from(p.bytes)});
    });
    if (process.env.INKNOTE_MATERIAL_ORGANIZATION === '1') {
      configuration.tokenConfigured = true;
      const second = unwrap(await call('importCaptured',{importId:randomUUID(),bytes}));
      for (const [input,question] of [[image,'为什么图表开始时下跌？'],[second,'这张图的结论是什么？']]) {
        unwrap(await call('materials.updateAnnotations',{materialId:input.materialId,expectedEditSeq:0,source:{},
          annotations:{schemaVersion:1,crops:[],items:[{id:randomUUID(),kind:'question',text:question}]}}));
      }
      await page.goto(origin);
      await page.setViewportSize({width:940,height:640});
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();
      await page.locator('.sidebar-header').getByRole('button',{name:'批量选择',exact:true}).click();
      for (const index of [1,2]) await page.getByRole('checkbox',{name:`选择素材 ${index}`,exact:true}).check();
      const assertInlineIcon = async button => {
        assert.ok(await button.evaluate(node => {
          const label = document.createRange();
          label.selectNode(node.lastChild);
          const text = label.getBoundingClientRect(), icon = node.querySelector('svg').getBoundingClientRect();
          return label.getClientRects().length === 1 && icon.right <= text.left && icon.top < text.bottom && text.top < icon.bottom;
        }), `${await button.innerText()} keeps the icon and label on one line`);
      };
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();
      for (const name of ['写入新笔记','加入笔记']) await assertInlineIcon(page.getByRole('menuitem',{name,exact:true}));
      await page.keyboard.press('Escape');
      const organize = page.getByRole('button',{name:'AI整理',exact:true});
      await assertInlineIcon(organize);
      await organize.click();
      const dialog = page.getByRole('dialog',{name:'整理所选素材',exact:true});
      const send = dialog.getByRole('button',{name:'发送并生成',exact:true});
      await send.waitFor();
      assert.equal(requests.length,0);
      assert.equal(await page.getByRole('tab').count(),0);
      await assertReviewActions(dialog);
      assert.match(await dialog.locator('.material-source-card').nth(1).innerText(),/为什么图表开始时下跌/);
      assert.match(await dialog.locator('.material-source-card').nth(0).innerText(),/这张图的结论是什么/);
      await page.setViewportSize({width:940,height:640});
      await assertReviewActions(dialog);
      assert.ok(await send.isVisible());
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
      const sendButton = await send.boundingBox();
      const content = await dialog.locator('.generation-panel-scroll').boundingBox();
      const secondTitle = await dialog.locator('.material-source-card h4').nth(1).boundingBox();
      assert.ok(sendButton.width < 220 && sendButton.x > content.x + content.width / 2, 'the send button stays compact and right-aligned');
      assert.ok(secondTitle.y + secondTitle.height <= content.y + content.height, 'the second material heading is visible without scrolling at 940 × 640');
      assert.equal(requests.length,0);
      await page.screenshot({path:'.cache/material-organization-browser.png'});
      await send.click();
      for (let attempt = 0; !releaseGeneration && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve,50));
      assert.equal(requests.length,1);
      assert.equal(requests[0].messages[1].content.filter(part => part.type === 'image_url').length,2);
      releaseGeneration();
      assert.equal((await readdir(join(root,'notes'))).length,1);
      const write = dialog.getByRole('button',{name:'写入新笔记',exact:true});
      await write.waitFor();
      assert.equal(await dialog.getByText('部分内容或返回格式需要核对', { exact:false }).count(),0);
      const adoptionStatus = dialog.getByRole('status').filter({hasText:'采用全部内容'});
      const statusBounds = await adoptionStatus.boundingBox();
      const writeBounds = await write.boundingBox();
      assert.ok(statusBounds.y >= writeBounds.y && statusBounds.y + statusBounds.height <= writeBounds.y + writeBounds.height,
        'the adoption status and actions share one row at 940 × 640');
      await page.screenshot({path:'.cache/material-organization-candidate-browser.png'});
      await write.click();
      await page.locator('.cm-content').getByText('从截图提取的结构要点。').waitFor();
      await page.getByRole('button',{name:'保存',exact:true}).click();
      await page.waitForFunction(() => !document.querySelector('.unsaved-dot'));
      assert.equal((await readdir(join(root,'notes'))).length,2);
      const created = (await readdir(join(root,'notes'))).find(file => file.includes('模型整理'));
      const markdown = await readFile(join(root,'notes',created),'utf8');
      assert.match(markdown,/## 素材 1\n\n!\[素材 1\][\s\S]*这张图的结论是什么[\s\S]*从截图提取的结构要点[\s\S]*## 素材 2\n\n!\[素材 2\][\s\S]*为什么图表开始时下跌[\s\S]*走势下跌的原因/);
      assert.deepEqual(errors,[]);
      console.log('MATERIAL_ORGANIZATION_PASS: grouped screenshot requests, explicit consent, compact viewport and writing the accepted result');
      return;
    }
    await page.goto(origin);await page.locator('.list-item').waitFor();await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.screenshot({path:'.cache/settings-general.png'});
    await assertThemedSelect(page,'保存方式','.cache/select-save-mode.png');
    const saveMode=page.getByLabel('保存方式',{exact:true});await saveMode.focus();await page.keyboard.press('Space');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
    assert.equal(await saveMode.inputValue(),'auto','keyboard selection still updates the actual preference');
    await saveMode.click();await page.getByRole('option',{name:'手动保存',exact:true}).click();assert.equal(await saveMode.inputValue(),'manual','pointer selection still updates the actual preference');
    await assertTextContrast(page,'.settings-save-row label,.settings-mode-detail p,.settings-footer>span,.settings-rail nav button');
    await page.getByRole('button',{name:'模型服务',exact:true}).click();
    assert.equal(await page.getByLabel('Token 处理',{exact:true}).count(),0);
    assert.doesNotMatch(await page.locator('.settings-rail').innerText(),/想法留在本地|整理由你决定/);
    assert.equal(await page.getByLabel('模型 Token',{exact:true}).getAttribute('type'),'password');
    await page.getByLabel('模型 Token',{exact:true}).fill(token);
    await page.getByRole('button',{name:'通用',exact:true}).click();await page.getByLabel('保存方式',{exact:true}).waitFor();
    await page.getByRole('button',{name:'模型服务',exact:true}).click();assert.equal(await page.getByLabel('模型 Token',{exact:true}).inputValue(),token);
    const modelPicker = page.getByRole('combobox', { name: '模型名称', exact: true });
    const addressField = page.getByLabel('模型服务基础地址', { exact: true });
    const lookup = page.getByRole('button', { name: '获取模型', exact: true });
    await modelPicker.fill('manual-before-query');
    await lookup.click();
    await page.getByRole('option', { name: /Vision Fixture/ }).waitFor();
    assert.equal(await modelPicker.inputValue(), 'manual-before-query');
    assert.equal(configuration.tokenConfigured, false);
    assert.equal(requests.length, 0);
    await page.screenshot({ path: '.cache/model-discovery.png' });
    await modelPicker.fill('Fixture');
    assert.equal(await page.getByRole('listbox', { name: '服务返回的模型' }).getByRole('option').count(), 1);
    await modelPicker.press('ArrowDown'); await modelPicker.press('Enter');
    assert.equal(await modelPicker.inputValue(), 'vision-test');
    assert.equal(lookups, 1);
    await addressField.fill(origin + '/no-model-list');
    await modelPicker.click();
    assert.equal(await page.getByRole('listbox', { name: '服务返回的模型' }).count(), 0);
    await lookup.click();
    await page.getByText('此服务未提供模型列表，可手动填写',{exact:true}).waitFor();
    assert.equal(await modelPicker.inputValue(), 'vision-test');
    await addressField.fill(configuration.baseURL);
    await page.getByRole('button',{name:'保存模型配置',exact:true}).click();
    await page.getByText('模型配置已保存',{exact:true}).waitFor();assert.equal(await page.getByLabel('模型 Token',{exact:true}).inputValue(),'');assert.equal(requests.length,0);
    const savedFeedback=page.getByText('模型配置已保存',{exact:true});
    const feedbackBounds=await savedFeedback.boundingBox(),saveBounds=await page.getByRole('button',{name:'保存模型配置',exact:true}).boundingBox();
    assert.ok(Math.abs(feedbackBounds.y+feedbackBounds.height/2-saveBounds.y-saveBounds.height/2)<45,'save feedback belongs beside the save action, not below the settings page');
    const savedNotice=page.getByRole('status').filter({hasText:'模型配置已保存'});
    assert.ok((await savedNotice.boundingBox()).height<=34);
    assert.equal(await savedNotice.getByRole('button',{name:'关闭提示',exact:true}).count(),1);
    assert.equal(await page.getByLabel('模型 Token',{exact:true}).getAttribute('placeholder'),`••••••••${token.slice(-4)}`);
    const savedModelName=await page.getByLabel('模型名称',{exact:true}).inputValue();
    await page.getByLabel('模型名称',{exact:true}).fill(savedModelName+'-edited');assert.equal(await savedFeedback.count(),0);
    await page.getByLabel('模型名称',{exact:true}).fill(savedModelName);
    await page.getByRole('button',{name:'保存模型配置',exact:true}).click();await page.getByRole('button',{name:'测试连接',exact:true}).waitFor({state:'visible'});
    assert.equal(await page.getByLabel('模型 Token',{exact:true}).inputValue(),'');
    await page.locator('.settings-footer>span').evaluate(node=>{
      window.modelFooterText=node.textContent;window.modelFooterChanges=[node.textContent];
      window.modelFooterObserver=new MutationObserver(()=>window.modelFooterChanges.push(node.textContent));window.modelFooterObserver.observe(node,{subtree:true,childList:true,characterData:true});
    });
    await page.getByRole('button',{name:'测试连接',exact:true}).click();await page.locator('.model-test-state.state-running').waitFor();
    await waitForTestRequest();
    assert.equal(await page.evaluate(()=>window.modelFooterChanges.every(text=>text===window.modelFooterText)),true,'testing must not flash the configuration-saving footer');
    assert.equal(await page.getByRole('button',{name:'取消测试',exact:true}).count(),0);
    {const reply=releaseTest;releaseTest=undefined;reply();}
    await page.waitForFunction(()=>document.querySelector('[aria-label="模型设置"]').textContent.includes('连接：通过'));
    await page.locator('.model-diagnostics').getByText('本次测试通过',{exact:true}).waitFor();
    await page.getByRole('button',{name:'测试图片',exact:true}).click();await waitForTestRequest();{const reply=releaseTest;releaseTest=undefined;reply();}await page.waitForFunction(()=>document.querySelector('[aria-label="模型设置"]').textContent.includes('图像能力：通过'));
    const footerStable=await page.evaluate(()=>{window.modelFooterObserver.disconnect();return window.modelFooterChanges.every(text=>text===window.modelFooterText)});assert.equal(footerStable,true);
    assert.doesNotMatch(await page.locator('[aria-label="模型设置"]').innerText(),/需核对回答|未标为通过/);
    assert.equal(requests.length,2);
    const panel=await page.getByRole('dialog',{name:'设置',exact:true}).boundingBox();assert.ok(panel.width>=1000);
    const form=await page.locator('.model-connection-card').boundingBox(),diagnostics=await page.locator('.model-diagnostics').boundingBox();
    assert.ok(diagnostics.y>=form.y+form.height && Math.abs(diagnostics.width-form.width)<1,'service tests should sit below the full-width form');
    const address=await page.getByLabel('模型服务基础地址',{exact:true}).boundingBox(), modelName=await page.locator('.model-picker-row').boundingBox();
    assert.ok(address.width>modelName.width*1.6,'the full URL needs its own row');
    await page.locator('.settings-scroll').evaluate(node=>{node.scrollTop=0});await page.screenshot({path:'.cache/model-settings.png'});
    await assertTextContrast(page,'.settings-field small,.model-test-card p,.model-test-card button,.model-test-state,.model-settings .inline-notice-body,.model-config-state');
    await page.setViewportSize({width:940,height:640});await page.waitForTimeout(100);
    assert.ok(await page.locator('.settings-main').evaluate(node=>node.scrollWidth<=node.clientWidth));
    assert.ok(await page.locator('.settings-scroll').evaluate(node=>node.scrollWidth<=node.clientWidth));
    const footer=await page.locator('.settings-footer').boundingBox();assert.ok(footer.y+footer.height<=640);
    const narrowForm=await page.locator('.model-connection-card').boundingBox(),narrowTests=await page.locator('.model-diagnostics').boundingBox();assert.ok(narrowTests.y>=narrowForm.y+narrowForm.height);
    await page.screenshot({path:'.cache/settings-model-narrow.png'});
    await page.getByRole('button',{name:'测试图片',exact:true}).scrollIntoViewIfNeeded();assert.ok(await page.getByRole('button',{name:'完成',exact:true}).isVisible());
    await page.setViewportSize({width:640,height:640});
    const narrowModel=await page.locator('.model-picker-row').boundingBox(), narrowToken=await page.getByLabel('模型 Token',{exact:true}).boundingBox();
    assert.ok(narrowToken.y>=narrowModel.y+narrowModel.height && Math.abs(narrowToken.width-narrowModel.width)<1,'model and Token should stack at narrow widths');
    assert.ok(await page.locator('.settings-scroll').evaluate(node=>node.scrollWidth<=node.clientWidth));
    await page.locator('.settings-scroll').evaluate(node=>{node.scrollTop=0});await page.screenshot({path:'.cache/settings-model-640.png'});
    await page.getByRole('button',{name:'通用',exact:true}).click();await page.screenshot({path:'.cache/settings-general-narrow.png'});
    await page.setViewportSize({width:1280,height:860});await page.getByRole('button',{name:'完成',exact:true}).click();
    if(process.env.INKNOTE_TEXT_ASSISTANT==='1'){
      await page.getByRole('button',{name:'新建笔记',exact:true}).click();await page.getByRole('button',{name:'AI 助手',exact:true}).click();
      const requirements=page.getByRole('textbox',{name:'你想让 AI 做什么',exact:true});await requirements.waitFor();
      assert.equal(await page.getByRole('radio',{name:'截图解读',exact:true}).isDisabled(),true);
      assert.equal(await page.getByRole('radio',{name:'内容写作',exact:true}).isChecked(),true);
      assert.equal(await page.getByRole('button',{name:'预览发送内容',exact:true}).isDisabled(),true);
      assert.equal(await page.locator('.generation-options pre').count(),0);assert.equal(await page.getByText('固定整理规则',{exact:true}).count(),0);
      assert.equal(await page.getByText('添加独立的 AI 延伸分析',{exact:true}).count(),0);assert.equal(await page.getByText('生成选项',{exact:true}).count(),0);
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:860});
        assert.equal(await page.getByRole('radio').count(),4);
        assert.ok(await page.locator('.generation-purposes').evaluate(node=>node.scrollWidth<=node.clientWidth),'purpose options fit the sidebar');
        const panel=await page.locator('.generation-panel').boundingBox(),footer=await page.locator('.generation-panel-footer').boundingBox();assert.ok(footer.y+footer.height<=panel.y+panel.height+1);
        await page.screenshot({path:`.cache/assistant-purposes-${width}.png`});
      }
      await page.setViewportSize({width:1280,height:860});
      const generate=async()=>{
        releaseGeneration=undefined;await page.getByRole('button',{name:'发送并生成',exact:true}).click();
        for(let i=0;i<200&&!releaseGeneration;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(typeof releaseGeneration,'function');
        const reply=releaseGeneration;releaseGeneration=undefined;reply();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();
      };
      await requirements.fill('写一段项目介绍');await page.getByRole('button',{name:'预览发送内容',exact:true}).click();await generate();
      assert.equal(requests.length,3);assert.match(requests[2].messages[0].content,/Purpose: Write content/);assert.ok(requests[2].messages[1].content.every(part=>part.type==='text'));
      await page.locator('.cm-content .cm-placeholder').waitFor({state:'attached'});assert.doesNotMatch(await page.getByLabel('AI 候选完整预览',{exact:true}).innerText(),/相关图片/);
      await candidateAction('替换整篇笔记');await page.getByRole('button',{name:'确认替换',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.cm-content').textContent.includes('根据批准的笔记'));
      await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.locator('.cm-content .cm-placeholder').waitFor({state:'attached'});
      await page.getByRole('button',{name:'重做编排',exact:true}).click();await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
      const note=unwrap(await call('notes.search',{query:'文本生成结果'})).items[0];assert.equal(unwrap(await call('notes.read',{noteId:note.id})).images.length,0);
      await page.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'AI 助手',exact:true}).click();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.equal(requests.length,3);
      const before=await page.locator('.cm-content').innerText();
      await page.getByRole('button',{name:'再次生成',exact:true}).click();await page.getByRole('radio',{name:'问题解答',exact:true}).check();await requirements.fill('');
      assert.equal(await page.getByRole('button',{name:'预览发送内容',exact:true}).isDisabled(),true);
      await requirements.fill('解释一下笔记里的概念');await page.getByRole('checkbox',{name:'选择发送内容：根据批准的笔记和本次要求生成的文字。',exact:true}).check();await page.getByRole('button',{name:'预览发送内容',exact:true}).click();
      assert.equal(await page.getByRole('textbox',{name:'待发送 Markdown',exact:true}).getAttribute('readonly'),'');assert.equal(await page.locator('.cm-content').getAttribute('contenteditable'),'false');
      await page.getByRole('radio',{name:'整理润色',exact:true}).check();assert.equal(await page.getByRole('button',{name:'发送并生成',exact:true}).count(),0);
      await page.getByRole('radio',{name:'问题解答',exact:true}).check();assert.equal(await requirements.inputValue(),'解释一下笔记里的概念');
      await page.getByRole('button',{name:'预览发送内容',exact:true}).click();await generate();assert.match(requests[3].messages[0].content,/Purpose: Answer questions/);assert.equal(await page.locator('.cm-content').innerText(),before);
      await page.getByRole('button',{name:'再次生成',exact:true}).click();await page.getByRole('radio',{name:'整理润色',exact:true}).check();await requirements.fill('');
      assert.equal(await page.getByRole('button',{name:'预览发送内容',exact:true}).isDisabled(),true);
      await page.getByRole('checkbox',{name:'选择发送内容：根据批准的笔记和本次要求生成的文字。',exact:true}).check();
      await page.getByRole('button',{name:'预览发送内容',exact:true}).click();await generate();
      assert.equal(requests.length,5);assert.match(requests[4].messages[0].content,/Purpose: Polish notes/);assert.match(JSON.stringify(requests[4]),/根据批准的笔记和本次要求生成的文字/);assert.equal(await page.locator('.cm-content').innerText(),before);
      assert.equal(await page.getByRole('button',{name:'替换整篇笔记',exact:true}).count(),0);assert.equal(await page.getByLabel('建议标题',{exact:true}).count(),0);
      await page.screenshot({path:'.cache/assistant-text-candidate.png'});assert.deepEqual(errors,[]);
      console.log('TEXT_ASSISTANT_PASS: empty-note writing, four purposes, hidden prompts, text-only requests, approval changes, replacement/undo/save and candidate restore');return;
    }
    await page.locator('.list-item').click();await page.locator('.cm-content').waitFor();
    for(const mode of ['分屏显示','编辑源码','笔记预览']){
      await page.getByRole('button',{name:mode,exact:true}).click();
      const picker=page.locator('.writing-toolbar .composition-images');
      await picker.locator('summary').click();assert.ok(await picker.locator('.composition-image-list').isVisible(),`image picker must be visible in ${mode}`);
      const box=await picker.locator('.composition-image-list').boundingBox(),viewport=page.viewportSize();
      assert.ok(box.x>=0&&box.x+box.width<=viewport.width,'image picker must fit the window');
      await page.screenshot({path:`.cache/image-entry-${mode}.png`});
      await picker.getByRole('button',{name:'从列表移动图片 1',exact:true}).click();
      await page.getByRole('button',{name:'插入位置 1',exact:true}).waitFor();
      await picker.getByRole('button',{name:'取消移动图片 1',exact:true}).click();
      assert.equal(await page.locator('.insertion-target').count(),0);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('button',{name:'分屏显示',exact:true}).click();
    await page.getByRole('button',{name:'新建笔记',exact:true}).click();await page.locator('.cm-content .cm-placeholder').waitFor({state:'attached'});
    await page.locator('.cm-content').click();await page.keyboard.insertText(`# 图片切换回归\n\n![回归图片](../assets/${image.asset.assetId}.png)`);
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    for(let index=0;index<20;index++){
      const title=index%2?'图片切换回归':'截图记录';
      if(index<10)await page.locator('.list-item').filter({hasText:title}).click();else await page.getByRole('tab',{name:title,exact:true}).click();
      await page.waitForFunction(title=>document.querySelector('.file-tab.active')?.textContent.startsWith(title),title);
      assert.equal(await page.locator('.writing-toolbar .composition-images').count(),1,'switching files must not accumulate image pickers');
      assert.equal(await page.locator('.writing-toolbar [aria-label="更多"]').count(),1,'switching files must not accumulate more menus');
      assert.equal(await page.locator('.composition-images>summary').innerText(),'图片');
    }
    assert.ok(await page.locator('.writing-toolbar').evaluate(node=>node.scrollWidth<=node.clientWidth));
    await page.screenshot({path:'.cache/image-menu-switching.png'});
    await page.getByRole('button',{name:'关闭图片切换回归',exact:true}).click();
    await page.getByRole('tab',{name:'截图记录',exact:true}).waitFor();
    assert.equal(await page.locator('.writing-toolbar .composition-images').count(),1);
    await page.getByRole('button',{name:'AI 助手',exact:true}).click();
    await page.getByRole('button',{name:'全选',exact:true}).waitFor();
    const checkImageFrame=async()=>{
      const frames=await page.locator('.generation-images img').evaluateAll(nodes=>nodes.filter(img=>img.complete&&img.naturalWidth>0).map(img=>{
        const style=getComputedStyle(img),r=img.getBoundingClientRect();
        const width=r.width-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth),height=r.height-parseFloat(style.borderTopWidth)-parseFloat(style.borderBottomWidth);
        return {width,height,expected:img.naturalWidth/img.naturalHeight};
      }));
      assert.ok(frames.length>0,'image frame check requires loaded pictures');
      for(const frame of frames)assert.ok(Math.abs(frame.width-frame.height*frame.expected)<2,'image background and border must match the displayed picture rather than stretch across the pane');
    };
    await page.waitForFunction(()=>document.querySelector('.generation-images img')?.naturalWidth>0);
    await checkImageFrame();
    await assertTextContrast(page,'.sidebar-note-count,.sidebar-note-copy small,.generation-purpose-description,.generation-selection-summary,.generation-consent');
    assert.ok(await page.locator('.generation-image-choice').evaluate(node=>{
      const frame=node.getBoundingClientRect(),image=node.querySelector('img').getBoundingClientRect();
      return image.left>=frame.left&&image.right<=frame.right;
    }),'image choices must contain the preview at narrow panel widths');
    const sourceChoice=page.locator('.source-selection input[type=checkbox]').first();
    const target=await sourceChoice.evaluate(node=>(node.closest('label')||node).getBoundingClientRect().toJSON());
    assert.ok(target.width>=28&&target.height>=28,'block selection needs a 28px hit area without enlarging the checkbox glyph');
    await sourceChoice.locator('..').click({position:{x:2,y:2}});
    assert.equal(await sourceChoice.isChecked(),true,'the margin around the checkbox is clickable');
    await page.getByRole('button',{name:'清空',exact:true}).click();
    await page.locator('.source-selection h1').click();
    assert.equal(await sourceChoice.isChecked(),false,'reading the source text must not select it');
    await page.setViewportSize({width:940,height:640});
    await page.waitForTimeout(100);
    const taskVisible=await page.getByLabel('你想让 AI 做什么',{exact:true}).evaluate(node=>{
      const task=node.getBoundingClientRect(),scroll=node.closest('.generation-panel-scroll').getBoundingClientRect();
      return task.top>=scroll.top&&task.bottom<=scroll.bottom;
    });
    assert.ok(taskVisible,'the task input stays visible at 940×640 without scrolling through purpose cards');
    assert.equal(await page.getByText('选取参考内容 · 原文只读',{exact:true}).count(),0);
    for(const width of [940,1280,1920]){
      await page.setViewportSize({width,height:860});
      await checkImageFrame();
      const layout=await page.locator('.source-selection-toolbar').evaluate(node=>{
        const host=node.closest('.source-selection-host'),pane=host.closest('.pane');
        const bar=node.getBoundingClientRect(),container=host.getBoundingClientRect(),frame=pane.getBoundingClientRect();
        return {left:bar.left-container.left,right:container.left+host.clientWidth-bar.right,top:bar.top-frame.top,overflow:host.scrollWidth>host.clientWidth};
      });
      assert.ok(Math.abs(layout.left)<1&&Math.abs(layout.right)<1,'selection toolbar spans the scrolling pane without side gaps');
      assert.ok(Math.abs(layout.top)<1,'selection starts at the pane top without an empty label row');assert.equal(layout.overflow,false);
      await page.screenshot({path:`.cache/source-toolbar-${width}.png`});
    }
    await page.setViewportSize({width:1280,height:860});
    assert.equal(await page.locator('.source-selection input:checked').count(),0);assert.equal(requests.length,2);assert.equal(tokenReads,2);
    assert.equal(await page.getByRole('radio',{name:'截图解读',exact:true}).isDisabled(),true);
    await page.getByRole('button',{name:'全选',exact:true}).click();
    const pictureBlock=await page.locator('.source-selection .candidate-preview-block').filter({has:page.locator('img')}).last().evaluate(node=>({block:node.getBoundingClientRect().width,image:node.querySelector('img').getBoundingClientRect().width}));
    assert.ok(pictureBlock.block-pictureBlock.image<20,'image-only selection background must fit the image instead of filling the row');
    await page.getByRole('button',{name:'预览发送内容',exact:true}).click();await assertReviewActions(page);
    const originalApproval=await page.getByLabel('待发送 Markdown',{exact:true}).inputValue();assert.match(originalApproval,/保留我的原始问题/);
    assert.equal(await page.getByLabel('待发送 Markdown',{exact:true}).getAttribute('readonly'),'');
    await page.screenshot({path:'.cache/generation-ready.png'});
    await page.getByLabel('你想让 AI 做什么',{exact:true}).fill('重点解释圈画和箭头的关系');
    assert.equal(await page.getByRole('button',{name:'发送并生成',exact:true}).count(),0);assert.equal(requests.length,2);
    await page.getByRole('button',{name:'预览发送内容',exact:true}).click();
    await page.getByRole('button',{name:'返回选择',exact:true}).click();
    await page.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('alertdialog',{name:'放弃本次选择？',exact:true}).waitFor();
    await page.getByRole('button',{name:'继续选择',exact:true}).click();
    await page.getByRole('checkbox',{name:'发送图片 image_1',exact:true}).uncheck();
    assert.equal(await page.getByRole('radio',{name:'截图解读',exact:true}).isDisabled(),true);
    await page.getByRole('checkbox',{name:'发送图片 image_1',exact:true}).check();
    await page.getByRole('button',{name:'预览发送内容',exact:true}).click();
    await page.setViewportSize({width:940,height:640});await assertReviewActions(page);
    await page.setViewportSize({width:1280,height:860});
    await page.getByRole('button',{name:'模型设置',exact:true}).click();await page.getByRole('dialog',{name:'设置',exact:true}).waitFor();
    await page.getByLabel('模型名称',{exact:true}).fill('vision-test-updated');await page.getByRole('button',{name:'保存模型配置',exact:true}).click();
    await page.getByText('模型配置已保存',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭设置',exact:true}).click();
    await page.getByRole('button',{name:'预览发送内容',exact:true}).waitFor();assert.equal(await page.getByLabel('你想让 AI 做什么',{exact:true}).inputValue(),'重点解释圈画和箭头的关系');
    assert.equal(await page.getByRole('checkbox',{name:'选择发送内容：保留我的原始问题。',exact:true}).isChecked(),true);assert.equal(requests.length,2);
    await page.getByRole('button',{name:'预览发送内容',exact:true}).click();await page.getByRole('button',{name:'发送并生成',exact:true}).waitFor();
    assert.equal(await page.getByLabel('待发送 Markdown',{exact:true}).inputValue(),originalApproval);
    const sendBounds=await page.getByRole('button',{name:'发送并生成',exact:true}).boundingBox(),sendPane=await page.locator('.generation-panel').boundingBox();assert.ok(sendBounds.y+sendBounds.height<=sendPane.y+sendPane.height,'sending must stay visible while reviewing Markdown and images');
    await page.screenshot({path:'.cache/generation-send-preview.png'});await page.getByRole('button',{name:'发送并生成',exact:true}).click();
    await page.getByRole('status',{name:'模型正在生成',exact:true}).waitFor();
    {
      const waitBounds=await page.getByRole('status',{name:'模型正在生成',exact:true}).boundingBox(),cancelBounds=await page.getByRole('button',{name:'取消生成',exact:true}).boundingBox();
      assert.ok(Math.abs(cancelBounds.x+cancelBounds.width/2-waitBounds.x-waitBounds.width/2)<2,'cancel belongs in the center of the waiting state');
      assert.ok(await page.getByText('取消等待后，模型服务仍可能计费',{exact:true}).isVisible());
    }
    const spinner=page.locator('.generation-spinner');const firstTransform=await spinner.evaluate(node=>getComputedStyle(node).transform);await page.waitForTimeout(100);assert.notEqual(await spinner.evaluate(node=>getComputedStyle(node).transform),firstTransform);
    await page.screenshot({path:'.cache/generation-working.png'});await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await spinner.evaluate(node=>getComputedStyle(node).animationName),'none');await page.emulateMedia({reducedMotion:'no-preference'});
    await page.setViewportSize({width:940,height:640});
    for(let i=0;i<200&&!releaseGeneration;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(typeof releaseGeneration,'function');releaseGeneration();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.equal(await spinner.count(),0);
    if(process.env.INKNOTE_RESIZE_PROBE==='1'){
      const assertAdoptionLayout=async()=>{
        const panel=await page.locator('.generation-panel').boundingBox(),button=await page.getByRole('button',{name:'替换整篇笔记',exact:true}).boundingBox(),menu=await page.getByRole('button',{name:'更多采用方式',exact:true}).boundingBox();
        const zoom=await page.evaluate(()=>Number.parseFloat(getComputedStyle(document.documentElement).zoom)||1);
        const actions=await page.locator('.candidate-actions').boundingBox();
        assert.ok(Math.abs(button.y+button.height/2-menu.y-menu.height/2)<2,'replacement and more actions stay aligned in one row');
        assert.ok(menu.x+menu.width>=panel.x+panel.width-28*zoom,'candidate actions follow the right edge of their resized pane');
        assert.ok(button.y>=panel.y&&button.y+button.height<=panel.y+panel.height+1,'replacement stays within its own pane after resizing');
        assert.ok(Math.abs(actions.y+actions.height-panel.y-panel.height)<2,'candidate actions stay at the bottom of their own pane');
      };
      const metrics=()=>page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};const pane=document.querySelector('.generation-panel');return {viewport:[innerWidth,innerHeight],pane:rect('.generation-panel'),actions:rect('.candidate-actions'),document:rect('.candidate-document'),title:rect('.candidate-document-title'),scrollTop:pane.scrollTop,scrollHeight:pane.scrollHeight,clientHeight:pane.clientHeight}});
      console.log('SMALL_RESULT',JSON.stringify(await metrics()));await page.screenshot({path:'.cache/resize-small-result.png'});
      for(const size of [{width:1920,height:1080},{width:940,height:640},{width:1280,height:860},{width:1920,height:1080}]){
        await page.setViewportSize(size);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const m=await metrics();console.log('RESIZE_RESULT',JSON.stringify(m));await page.screenshot({path:`.cache/resize-result-${size.width}.png`});
        assert.ok(m.actions.y>=m.pane.y&&m.actions.y+m.actions.height<=m.pane.y+m.pane.height+1,'candidate actions must stay inside the pane after resize without clicking');
        await assertAdoptionLayout();
        const reading=await page.getByLabel('AI 候选完整预览',{exact:true}).evaluate(node=>{let p=node.parentElement;while(p&&!['auto','scroll'].includes(getComputedStyle(p).overflowY))p=p.parentElement;const r=p.getBoundingClientRect();return {bottom:r.bottom};});assert.ok(reading.bottom<=m.actions.y+1,'reading viewport and controls must not overlap after resize');
        await page.locator('.generation-panel-scroll').evaluate(node=>{node.scrollTop=node.scrollHeight});
        await assertAdoptionLayout();
      }
      for(const zoom of [.8,1.25,1.5,1]){
        await page.evaluate(value=>{document.documentElement.style.zoom=String(value)},zoom);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await assertAdoptionLayout();
      }
      const splitter=page.getByRole('separator',{name:'调整笔记与 AI 侧栏宽度',exact:true});assert.equal(await splitter.count(),1,'the two panes need a draggable divider');
      const paneBefore=await page.locator('.document-grid.composing').boundingBox(),aiBefore=await page.locator('.generation-panel').boundingBox(),handle=await splitter.boundingBox();
      const previewBounds=await page.locator('.composition-preview').boundingBox();assert.ok(Math.abs(previewBounds.width-paneBefore.width)<=1,'the document scrolling area must fill its pane instead of leaving a centered blank margin');
      const unchanged=await page.locator('.cm-content').innerText();
      await page.mouse.move(handle.x+handle.width/2,handle.y+40);await page.mouse.down();await page.mouse.move(handle.x+handle.width/2+160,handle.y+40,{steps:8});await page.mouse.up();
      const paneAfter=await page.locator('.document-grid.composing').boundingBox(),aiAfter=await page.locator('.generation-panel').boundingBox();assert.ok(paneAfter.width>paneBefore.width+120&&aiAfter.width<aiBefore.width-120,'dragging must resize both panes');
      await assertAdoptionLayout();
      assert.equal(await page.locator('.cm-content').innerText(),unchanged);
      await page.getByRole('button',{name:'编辑源码',exact:true}).click();
      const sourceBounds=await page.locator('.cm-scroller').boundingBox(),dividerBounds=await splitter.boundingBox();assert.ok(Math.abs(sourceBounds.x+sourceBounds.width-dividerBounds.x)<=2,'the Markdown scrollbar should sit next to the divider');
      await page.getByRole('button',{name:'笔记预览',exact:true}).click();
      await page.screenshot({path:'.cache/composition-split-wide.png'});
      await splitter.focus();await page.keyboard.press('ArrowLeft');assert.ok((await page.locator('.document-grid.composing').boundingBox()).width<paneAfter.width);
      await page.keyboard.press('Home');assert.ok((await page.locator('.document-grid.composing').boundingBox()).width>=319);await page.keyboard.press('End');assert.ok((await page.locator('.generation-panel').boundingBox()).width>=309);
      await splitter.dblclick();const defaultWidth=(await page.locator('.document-grid.composing').boundingBox()).width;assert.ok(Math.abs(defaultWidth-paneBefore.width)<=2,'double click restores the default ratio');
      const resetHandle=await splitter.boundingBox();await page.mouse.move(resetHandle.x+4,resetHandle.y+30);await page.mouse.down();await page.mouse.move(resetHandle.x-120,resetHandle.y+30,{steps:6});await page.mouse.up();
      const remembered=(await page.locator('.document-grid.composing').boundingBox()).width;
      await page.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'AI 助手',exact:true}).click();await page.getByRole('separator',{name:'调整笔记与 AI 侧栏宽度',exact:true}).waitFor();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.ok(Math.abs((await page.locator('.document-grid.composing').boundingBox()).width-remembered)<=2,'closing and reopening the sidebar preserves the chosen ratio');
      await page.setViewportSize({width:940,height:640});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok((await page.locator('.document-grid.composing').boundingBox()).width>=319);assert.ok((await page.locator('.generation-panel').boundingBox()).width>=309);assert.ok(await page.locator('.composition-layout').evaluate(node=>node.scrollWidth<=node.clientWidth));
      await page.screenshot({path:'.cache/composition-split-small.png'});
      assert.deepEqual(errors,[]);assert.match(JSON.stringify(requests[2]),/重点解释圈画和箭头的关系/);console.log('GENERATION_RESIZE_PASS: result returned in a small window; repeated resize without clicks, draggable pane widths, keyboard adjustment and minimum widths');
      return;
    }
    await page.setViewportSize({width:1280,height:860});
    assert.equal(requests.length,3);assert.match(JSON.stringify(requests[2]),/截图记录/);assert.match(JSON.stringify(requests[2]),/Output Markdown template/);assert.match(JSON.stringify(requests[2]),/保留我的原始问题/);
    assert.match(JSON.stringify(requests[2]),/重点解释圈画和箭头的关系/);
    await page.screenshot({path:'.cache/generation-candidate.png'});
    const candidateTarget=await page.locator('.candidate-document input[type=checkbox]').first().evaluate(node=>(node.closest('label')||node).getBoundingClientRect().toJSON());
    assert.ok(candidateTarget.width>=28&&candidateTarget.height>=28,'candidate blocks share the enlarged selection target');
    await page.getByRole('button',{name:'更多采用方式',exact:true}).click();
    const menuBounds=await page.getByRole('menu',{name:'更多采用方式',exact:true}).boundingBox();assert.ok(menuBounds.y>=0&&menuBounds.y+menuBounds.height<=860,'the adoption menu must open inside the window');
    await page.screenshot({path:'.cache/candidate-action-menu.png'});await page.keyboard.press('Escape');assert.equal(await page.getByRole('menu').count(),0);assert.equal(await page.getByRole('button',{name:'更多采用方式',exact:true}).evaluate(node=>node===document.activeElement),true);
    const fullPreview=page.getByLabel('AI 候选完整预览',{exact:true});assert.deepEqual(await fullPreview.locator('h2,h3').allTextContents(),['相关图片','原理说明','参数对照','示例']);assert.equal(await fullPreview.locator('table').count(),1);assert.equal(await fullPreview.locator('pre code').count(),1);assert.equal(await fullPreview.locator('details:not([open])').count(),0);
    assert.ok(await fullPreview.evaluate(node=>parseFloat(getComputedStyle(node).fontSize)>=16),'AI note prose should use the same readable body size as the original note');
    const firstHeading=await fullPreview.locator('h2').first().boundingBox(),candidateActions=await page.locator('.candidate-actions').boundingBox();assert.ok(firstHeading.y+firstHeading.height<candidateActions.y,'the initial result view should show actual document content above its action bar');
    const composition=await page.locator('.composition-layout').boundingBox(),candidatePanel=await page.locator('.generation-panel').boundingBox();
    assert.ok(candidatePanel.x>composition.x&&candidatePanel.x+candidatePanel.width<=1280);
    assert.ok(await page.locator('.generation-panel').evaluate(node=>node.scrollWidth<=node.clientWidth));
    const originalSource=await page.locator('.cm-content').innerText();
    const chapterChoice=page.getByRole('checkbox',{name:'选择内容：原理说明',exact:true}),paragraphChoice=page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true});
    await chapterChoice.check();assert.equal(await paragraphChoice.isChecked(),true);assert.equal(await paragraphChoice.isDisabled(),true);
    assert.match(await page.getByRole('button',{name:'选择插入位置',exact:true}).textContent(),/1 块/);
    await chapterChoice.uncheck();assert.equal(await paragraphChoice.isChecked(),false);assert.equal(await paragraphChoice.isEnabled(),true);
    await paragraphChoice.check();await chapterChoice.check();assert.match(await page.getByRole('button',{name:'选择插入位置',exact:true}).textContent(),/1 块/);
    await chapterChoice.uncheck();assert.equal(await paragraphChoice.isChecked(),false);
    await page.getByRole('button',{name:'移动图片 1',exact:true}).click();await page.getByRole('button',{name:'插入位置 2',exact:true}).click();
    await page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true}).click();await page.getByRole('alertdialog',{name:'尚有内容未插入',exact:true}).waitFor();await page.screenshot({path:'.cache/composition-switch-confirm.png'});await page.getByRole('button',{name:'继续原操作',exact:true}).click();
    assert.equal(await page.getByLabel('插入预览',{exact:true}).count(),1);assert.equal(await page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true}).isChecked(),false);
    await page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true}).click();await page.getByRole('button',{name:'放弃并切换',exact:true}).click();assert.equal(await page.getByLabel('插入预览',{exact:true}).count(),0);assert.equal(await page.locator('.cm-content').innerText(),originalSource);
    await page.getByRole('button',{name:'选择插入位置',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'选择插入位置',exact:true}).count(),0);
    assert.equal(await page.getByText('有内容待放置',{exact:true}).count(),0);
    await page.getByRole('button',{name:'插入位置 2',exact:true}).click();
    await page.getByLabel('AI 候选完整预览',{exact:true}).evaluate(node=>{window.candidateBeforeSettings=node});
    await page.getByRole('button',{name:'候选操作',exact:true}).click();await page.getByRole('menuitem',{name:'模型设置',exact:true}).click();
    await page.getByRole('dialog',{name:'设置',exact:true}).waitFor();await page.keyboard.press('Escape');
    assert.equal(await page.getByLabel('AI 候选完整预览',{exact:true}).evaluate(node=>node===window.candidateBeforeSettings),true);
    assert.equal(await paragraphChoice.isChecked(),true);assert.equal(await page.getByLabel('插入预览',{exact:true}).count(),1);assert.equal(requests.length,3);
    await page.getByRole('button',{name:'取消插入',exact:true}).click();
    assert.equal(await page.getByLabel('插入预览',{exact:true}).count(),0);assert.equal(await paragraphChoice.isChecked(),true);
    assert.equal(await page.locator('.cm-content').innerText(),originalSource);
    await page.getByRole('button',{name:'选择插入位置',exact:true}).click();await page.getByRole('button',{name:'插入位置 2',exact:true}).click();
    await page.getByRole('button',{name:'确认插入',exact:true}).click();await page.getByText('已插入',{exact:true}).first().waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.candidate-outline input:checked').length===0);
    let composed=await page.locator('.cm-content').innerText();assert.ok(composed.indexOf('从截图提取的结构要点')<composed.indexOf('保留我的原始问题'));
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.cm-content').textContent.includes('从截图提取的结构要点'));
    await page.getByRole('button',{name:'重做编排',exact:true}).click();assert.equal(((await page.locator('.cm-content').innerText()).match(/从截图提取的结构要点/g)||[]).length,1);
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true}).uncheck();
    assert.equal(await page.getByText('选择与标题说明',{exact:true}).count(),0);assert.equal(await page.getByText('本次结果信息',{exact:true}).count(),0);
    const codeChoice=page.getByRole('checkbox',{name:'选择内容：代码块',exact:true});
    await codeChoice.check();await paragraphChoice.check();await candidateAction('追加所选到文末');
    await page.waitForFunction(()=>document.querySelector('.cm-content').textContent.includes('const note = await organize(images);'));
    const selectedAppend=await page.locator('.cm-content').innerText();
    assert.ok(selectedAppend.startsWith(originalSource));assert.ok(selectedAppend.indexOf('从截图提取的结构要点')<selectedAppend.indexOf('const note = await organize(images);'));
    assert.doesNotMatch(selectedAppend,/## 参数对照/);
    await page.waitForFunction(()=>document.querySelectorAll('.candidate-outline input:checked').length===0);
    await page.screenshot({path:'.cache/candidate-selected-append.png'});
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.waitForFunction(source=>document.querySelector('.cm-content').innerText===source,originalSource);
    await codeChoice.uncheck();await paragraphChoice.uncheck();
    await candidateAction('追加到笔记');
    await page.waitForFunction(()=>document.querySelector('.cm-content').textContent.includes('从截图提取的结构要点'));
    await page.getByText('已插入',{exact:true}).first().waitFor();
    await candidateAction('追加到笔记');await page.getByText('所选内容已插入过，是否再次插入？',{exact:true}).waitFor();await page.getByRole('button',{name:'取消重复插入',exact:true}).click();
    await page.getByLabel('建议标题',{exact:true}).fill('整体主题与截图结构');await page.getByRole('button',{name:'采用标题',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.file-tabs')?.textContent.includes('整体主题与截图结构'));
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.file-tabs').textContent.includes('截图记录'));
    await page.getByRole('button',{name:'重做编排',exact:true}).click();
    composed=await page.locator('.cm-content').innerText();
    await page.getByRole('button',{name:'移动图片 1',exact:true}).click();await page.getByRole('button',{name:'插入位置 2',exact:true}).click();await page.getByRole('button',{name:'确认插入',exact:true}).click();
    await page.waitForFunction(()=>{const source=document.querySelector('.cm-content').textContent;return source.indexOf('![')<source.indexOf('保留我的原始问题')});
    assert.equal(((await page.locator('.cm-content').innerText()).match(/!\[/g)||[]).length,1);
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();assert.equal(await page.locator('.cm-content').innerText(),composed);
    await page.setViewportSize({width:940,height:640});await page.waitForTimeout(100);
    const layout=page.locator('.composition-layout');
    assert.ok(await layout.evaluate(node=>node.scrollWidth<=node.clientWidth));
    const layoutBefore=await layout.boundingBox();
    await page.getByRole('button',{name:'移动图片 1',exact:true}).scrollIntoViewIfNeeded();
    const moveBox=await page.getByRole('button',{name:'移动图片 1',exact:true}).boundingBox(),layoutAfter=await layout.boundingBox();
    assert.ok(moveBox.y+moveBox.height<=layoutAfter.y+layoutAfter.height&&layoutAfter.y===layoutBefore.y&&layoutAfter.height===layoutBefore.height,'image controls must scroll inside the preview while the editor layout stays fixed');
    await page.getByRole('button',{name:'保存',exact:true}).click();
    await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    const beforeLongNote=unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown;
    await page.getByRole('button',{name:'编辑源码',exact:true}).click();
    await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('\n\n'+Array.from({length:60},(_,i)=>`长笔记段落 ${i+1}：检查滚动时图片入口仍可操作。`).join('\n\n'));
    await page.getByRole('button',{name:'笔记预览',exact:true}).click();
    const imageSummary=page.locator('.composition-images>summary'),notePreview=page.locator('.composition-preview');
    await notePreview.evaluate(node=>{node.scrollTop=node.scrollHeight;});
    assert.ok(await notePreview.evaluate(node=>node.scrollTop>0),'long note must actually scroll');
    const imagesBox=await imageSummary.boundingBox(),previewBox=await notePreview.boundingBox();
    assert.ok(imagesBox.y+imagesBox.height<=previewBox.y+1,'image picker must stay above the scrolling note');
    await imageSummary.click();
    const imagePicker=page.locator('.composition-image-list');
    assert.ok(await imagePicker.isVisible());
    const pickerBox=await imagePicker.boundingBox();
    const editorBounds=await layout.boundingBox();
    assert.ok(pickerBox.y+pickerBox.height<=editorBounds.y+editorBounds.height,'image picker must fit within the height of the editor');
    assert.ok(await imagePicker.evaluate(node=>node.scrollWidth<=node.clientWidth),'image picker must fit horizontally');
    await page.screenshot({path:'.cache/image-picker-open.png'});
    await page.getByRole('button',{name:'从列表移动图片 1',exact:true}).click();
    await page.locator('.composition-image-list').getByRole('button',{name:'取消移动图片 1',exact:true}).click();
    assert.equal(await page.locator('.insertion-target').count(),0);
    assert.equal(await page.getByRole('alertdialog').count(),0);
    assert.match(await page.locator('.cm-content').innerText(),/长笔记段落 60/);
    await page.keyboard.press('Escape');assert.equal(await imagePicker.isVisible(),false);
    await imageSummary.click();await page.locator('.preview>.pane-label').click();assert.equal(await imagePicker.isVisible(),false);
    await page.screenshot({path:'.cache/image-picker-long-note.png'});
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();
    await page.getByRole('button',{name:'编辑源码',exact:true}).click();await page.locator('.cm-content').press('ControlOrMeta+Home');
    await page.getByRole('button',{name:'笔记预览',exact:true}).click();
    await page.screenshot({path:'.cache/composition-narrow.png'});await page.setViewportSize({width:1280,height:860});
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    const note=unwrap(await call('notes.read',{noteId:saved.noteId}));
    assert.equal(note.bodyMarkdown,beforeLongNote,'undo restores the complete Markdown, including lines outside the editor viewport');
    assert.match(note.bodyMarkdown,/保留我的原始问题/);assert.match(note.bodyMarkdown,/从截图提取的结构要点/);assert.equal(note.images[0].availability,'ready');assert.match(note.bodyMarkdown,/^# 整体主题与截图结构/);assert.equal((note.bodyMarkdown.match(/!\[/g)||[]).length,1);
    await page.getByRole('button',{name:'AI 助手',exact:true}).click();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.equal(requests.length,3);await page.screenshot({path:'.cache/composition-restored.png'});
    const beforeReplacement=await page.locator('.cm-content').innerText(),originalFiles=await readdir(join(root,'notes'));
    await page.getByRole('button',{name:'替换整篇笔记',exact:true}).click();await page.getByRole('alertdialog',{name:'替换整篇笔记？',exact:true}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.locator('.cm-content').innerText(),beforeReplacement);
    await page.getByLabel('建议标题',{exact:true}).fill('整篇替换后的笔记');await page.getByRole('button',{name:'替换整篇笔记',exact:true}).click();await page.screenshot({path:'.cache/full-note-replacement.png'});await page.getByRole('button',{name:'确认替换',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.cm-content').textContent.startsWith('# 整篇替换后的笔记'));
    assert.doesNotMatch(await page.locator('.cm-content').innerText(),/保留我的原始问题/);assert.equal(((await page.locator('.cm-content').innerText()).match(/!\[/g)||[]).length,1);
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();assert.equal(await page.locator('.cm-content').innerText(),beforeReplacement);await page.getByRole('button',{name:'重做编排',exact:true}).click();
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });assert.deepEqual(await readdir(join(root,'notes')),originalFiles);
    const replaced=unwrap(await call('notes.read',{noteId:saved.noteId}));assert.match(replaced.bodyMarkdown,/^# 整篇替换后的笔记/);assert.doesNotMatch(replaced.bodyMarkdown,/保留我的原始问题/);assert.equal(replaced.images.length,1);assert.equal(requests.length,3);
    assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.inknote.model.getConfiguration())),new RegExp(token));assert.equal(await page.evaluate(()=>localStorage.length),0);assert.deepEqual(errors,[]);
    console.log('GENERATION_BROWSER_PASS: configure, frozen preview, structured insertion, save/undo/redo, image movement, title adoption, duplicate guard, narrow scroll, candidate restore and real file save');
  }catch(error){if(page){console.error((await page.locator('body').innerText()).slice(-2500));await page.screenshot({path:'.cache/generation-failure.png'}).catch(()=>{})}throw error}
  finally{await browser?.close();if(child.exitCode===null){const stopped=new Promise(resolve=>child.once('exit',resolve));child.kill();await stopped}if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(error=>{console.error(error.stack || error.message);process.exitCode=1});
