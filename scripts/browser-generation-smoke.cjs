// Real production renderer/service and local HTTP model; native credentials/IPC are adapted.
const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { createServer } = require('node:http');
const { readFile, readdir, mkdtemp, rm, mkdir } = require('node:fs/promises');
const { resolve, join, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
(async () => {
  await mkdir('.cache', { recursive: true });
  const root = await mkdtemp(join(tmpdir(), 'inknote-browser-model-')), epoch = randomUUID(), token = 'inknote-local-test-secret';
  const requests = [], pending = new Map(); let browser, server, page, configuration, tokenReads = 0, releaseGeneration, releaseTest, testStarted;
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
        if (req.url === '/provider/v1/chat/completions') {
          let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw); requests.push(body); assert.equal(req.headers.authorization, `Bearer ${token}`);
          const generation = JSON.stringify(body.messages).includes('待整理 Markdown');
          const text = generation ? JSON.stringify({ title:'模型整理',sourceMarkdown:'# 模型整理\n\n## 原理说明\n\n从截图提取的结构要点。\n\n## 参数对照\n\n| 参数 | 说明 |\n| --- | --- |\n| 输入 | 截图与问题 |\n\n### 示例\n\n```ts\nconst note = await organize(images);\n```',suggestedQuestions:[],analysisMarkdown:'',imageReports:[{imageId:'image_1',state:'readable',warning:''}] }) : JSON.stringify(body).includes('image_url') ? '这是一张红色方形测试图片。' : 'INKNOTE_OK';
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
    const bytes=await require('sharp')({create:{width:320,height:180,channels:3,background:'#8fb698'}}).png().toBuffer();
    const image=unwrap(await call('importCaptured',{importId:randomUUID(),bytes}));
    const file=unwrap(await call('drafts.open',{intent:'create'})),editor=unwrap(await call('drafts.acquireEditor',{draftId:file.id}));
    unwrap(await call('drafts.save',{draftId:file.id,leaseId:editor.leaseId,editSeq:1,content:{bodyMarkdown:`# 截图记录\n\n保留我的原始问题。\n\n![截图](../assets/${image.asset.assetId}.png)`,attachmentAssetIds:[]}}));
    const saved=unwrap(await call('notes.save',{draftId:file.id,expectedEditSeq:1}));unwrap(await call('drafts.close',{draftId:file.id,leaseId:editor.leaseId,action:'retain'}));
    browser=await chromium.launch({executablePath:process.env.INKNOTE_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});page=await browser.newPage({viewport:{width:1280,height:860}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.exposeFunction('modelCall',async(command,payload)=>{
      if(command==='configuration.get')return result(publicConfig());
      if(command==='configuration.set'){assert.equal(payload.expectedRevision,configuration.revision);configuration={...configuration,revision:randomUUID(),baseURL:payload.baseURL,model:payload.model,tokenConfigured:payload.tokenUpdate.mode!=='clear',textTest:{state:'untested'},visionTest:{state:'untested'}};return result(publicConfig());}
      if(command==='asset.url')return result({url:`${origin}/fixture-image/${payload}`});
      if(command==='preview.url')return result({url:`${origin}/fixture-preview/${payload.previewId}/${payload.imageId}`});
      return call(command,payload);
    });
    await page.addInitScript(()=>{
      const call=(name,payload)=>window.modelCall(name,payload),noop=()=>()=>{};
      window.inknote={preferences:{get:async()=>({ok:true,value:{saveMode:'manual'}}),setSaveMode:async p=>({ok:true,value:p})},model:{getConfiguration:()=>call('configuration.get'),configure:p=>call('configuration.set',p),test:p=>call('generation.test',p),getTest:p=>call('generation.get',p),cancelTest:p=>call('generation.cancel',p)},runtime:{getState:async()=>({state:'ready',libraryEpoch:'fixture'}),onStateChanged:noop,onCloseRequested:noop,confirmClose:async()=>{},getAssetUrl:id=>call('asset.url',id),getGenerationImageUrl:p=>call('preview.url',p)}};
      const modules={drafts:['open','get','list','resume','close','acquireEditor','save'],notes:['read','search','save','getOperation','recover','remove'],generation:['prepare','start','discardPreview','get','latest','cancel','retryPersist','getCandidate','resolveCandidate','markApplied']};
      for(const [module,names]of Object.entries(modules))window.inknote[module]=Object.fromEntries(names.map(name=>[name,payload=>call(`${module}.${name}`,payload)]));
    });
    await page.goto(origin);await page.locator('.list-item').waitFor();await page.getByRole('button',{name:'设置',exact:true}).click();
    await page.screenshot({path:'.cache/settings-general.png'});
    await page.getByRole('button',{name:'模型服务',exact:true}).click();
    assert.equal(await page.getByLabel('Token 处理',{exact:true}).count(),0);
    assert.doesNotMatch(await page.locator('.settings-rail').innerText(),/想法留在本地|整理由你决定/);
    assert.equal(await page.getByLabel('模型 Token',{exact:true}).getAttribute('type'),'password');
    await page.getByLabel('模型 Token',{exact:true}).fill(token);
    await page.getByRole('button',{name:'通用',exact:true}).click();await page.getByLabel('保存方式',{exact:true}).waitFor();
    await page.getByRole('button',{name:'模型服务',exact:true}).click();assert.equal(await page.getByLabel('模型 Token',{exact:true}).inputValue(),token);
    await page.getByRole('button',{name:'保存模型配置',exact:true}).click();
    await page.getByText('模型配置已保存，尚未发送资料。',{exact:true}).waitFor();assert.equal(await page.getByLabel('模型 Token',{exact:true}).inputValue(),'');assert.equal(requests.length,0);
    const savedFeedback=page.getByText('模型配置已保存，尚未发送资料。',{exact:true});
    const feedbackBounds=await savedFeedback.boundingBox(),saveBounds=await page.getByRole('button',{name:'保存模型配置',exact:true}).boundingBox();
    assert.ok(Math.abs(feedbackBounds.y+feedbackBounds.height/2-saveBounds.y-saveBounds.height/2)<45,'save feedback belongs beside the save action, not below the settings page');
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
    await page.locator('.model-diagnostics').getByText('本次测试通过。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'测试图片',exact:true}).click();await waitForTestRequest();{const reply=releaseTest;releaseTest=undefined;reply();}await page.waitForFunction(()=>document.querySelector('[aria-label="模型设置"]').textContent.includes('图像能力：通过'));
    const footerStable=await page.evaluate(()=>{window.modelFooterObserver.disconnect();return window.modelFooterChanges.every(text=>text===window.modelFooterText)});assert.equal(footerStable,true);
    assert.doesNotMatch(await page.locator('[aria-label="模型设置"]').innerText(),/需核对回答|未标为通过/);
    assert.equal(requests.length,2);
    const panel=await page.getByRole('dialog',{name:'设置',exact:true}).boundingBox();assert.ok(panel.width>=1000);
    const form=await page.locator('.model-connection-card').boundingBox(),diagnostics=await page.locator('.model-diagnostics').boundingBox();assert.ok(diagnostics.x>=form.x+form.width);
    await page.locator('.settings-scroll').evaluate(node=>{node.scrollTop=0});await page.screenshot({path:'.cache/model-settings.png'});
    await page.setViewportSize({width:940,height:640});await page.waitForTimeout(100);
    assert.ok(await page.locator('.settings-main').evaluate(node=>node.scrollWidth<=node.clientWidth));
    assert.ok(await page.locator('.settings-scroll').evaluate(node=>node.scrollWidth<=node.clientWidth));
    const footer=await page.locator('.settings-footer').boundingBox();assert.ok(footer.y+footer.height<=640);
    const narrowForm=await page.locator('.model-connection-card').boundingBox(),narrowTests=await page.locator('.model-diagnostics').boundingBox();assert.ok(narrowTests.y>=narrowForm.y+narrowForm.height);
    await page.screenshot({path:'.cache/settings-model-narrow.png'});
    await page.getByRole('button',{name:'测试图片',exact:true}).scrollIntoViewIfNeeded();assert.ok(await page.getByRole('button',{name:'完成',exact:true}).isVisible());
    await page.getByRole('button',{name:'通用',exact:true}).click();await page.screenshot({path:'.cache/settings-general-narrow.png'});
    await page.setViewportSize({width:1280,height:860});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.locator('.list-item').click();await page.locator('.cm-content').waitFor();await page.getByRole('button',{name:'AI 整理',exact:true}).click();
    await page.getByRole('button',{name:'发送并生成',exact:true}).waitFor();assert.equal(requests.length,2);assert.equal(tokenReads,2);
    await page.screenshot({path:'.cache/generation-ready.png'});
    await page.getByLabel('本次整理要求',{exact:true}).fill('重点解释圈画和箭头的关系');
    assert.equal(await page.getByRole('button',{name:'发送并生成',exact:true}).count(),0);assert.equal(requests.length,2);
    await page.getByRole('button',{name:'更新发送预览',exact:true}).click();await page.getByRole('button',{name:'发送并生成',exact:true}).waitFor();
    assert.equal(await page.locator('.generation-send-details').getAttribute('open'),null);
    await page.locator('.generation-send-details>summary').click();
    await page.getByRole('button',{name:'修改发送内容',exact:true}).click();await page.getByLabel('待发送 Markdown',{exact:true}).fill('# 批准发送的问题\n\n仅根据图片解释结构。');await page.getByRole('button',{name:'更新发送预览',exact:true}).click();
    await page.getByRole('button',{name:'发送并生成',exact:true}).waitFor();await page.waitForFunction(()=>{const image=document.querySelector('img[alt="发送图片 image_1"]');return image?.complete&&image.naturalWidth>0});
    await page.getByRole('button',{name:'模型设置',exact:true}).click();await page.getByRole('dialog',{name:'设置',exact:true}).waitFor();
    await page.getByLabel('模型名称',{exact:true}).fill('vision-test-updated');await page.getByRole('button',{name:'保存模型配置',exact:true}).click();
    await page.getByText('模型配置已保存，尚未发送资料。',{exact:true}).waitFor();await page.getByRole('button',{name:'关闭设置',exact:true}).click();
    await page.getByRole('button',{name:'更新发送预览',exact:true}).waitFor();assert.equal(await page.getByLabel('本次整理要求',{exact:true}).inputValue(),'重点解释圈画和箭头的关系');
    assert.equal(await page.getByLabel('待发送 Markdown',{exact:true}).inputValue(),'# 批准发送的问题\n\n仅根据图片解释结构。');assert.equal(requests.length,2);
    await page.getByRole('button',{name:'更新发送预览',exact:true}).click();await page.getByRole('button',{name:'发送并生成',exact:true}).waitFor();
    const sendBounds=await page.getByRole('button',{name:'发送并生成',exact:true}).boundingBox(),sendPane=await page.locator('.generation-panel').boundingBox();assert.ok(sendBounds.y+sendBounds.height<=sendPane.y+sendPane.height,'sending must stay visible while reviewing Markdown and images');
    await page.screenshot({path:'.cache/generation-send-preview.png'});await page.getByRole('button',{name:'发送并生成',exact:true}).click();
    await page.getByRole('status',{name:'模型正在整理',exact:true}).waitFor();
    {
      const waitBounds=await page.getByRole('status',{name:'模型正在整理',exact:true}).boundingBox(),cancelBounds=await page.getByRole('button',{name:'取消生成',exact:true}).boundingBox();
      assert.ok(Math.abs(cancelBounds.x+cancelBounds.width/2-waitBounds.x-waitBounds.width/2)<2,'cancel belongs in the center of the waiting state');
      assert.ok(await page.getByText('取消后，服务商仍可能继续处理并计费。',{exact:true}).isVisible());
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
      await page.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('button',{name:'AI 整理',exact:true}).click();await page.getByRole('separator',{name:'调整笔记与 AI 侧栏宽度',exact:true}).waitFor();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.ok(Math.abs((await page.locator('.document-grid.composing').boundingBox()).width-remembered)<=2,'closing and reopening the sidebar preserves the chosen ratio');
      await page.setViewportSize({width:940,height:640});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.ok((await page.locator('.document-grid.composing').boundingBox()).width>=319);assert.ok((await page.locator('.generation-panel').boundingBox()).width>=309);assert.ok(await page.locator('.composition-layout').evaluate(node=>node.scrollWidth<=node.clientWidth));
      await page.screenshot({path:'.cache/composition-split-small.png'});
      assert.deepEqual(errors,[]);assert.match(JSON.stringify(requests[2]),/重点解释圈画和箭头的关系/);console.log('GENERATION_RESIZE_PASS: result returned in a small window; repeated resize without clicks, draggable pane widths, keyboard adjustment and minimum widths');
      return;
    }
    await page.setViewportSize({width:1280,height:860});
    assert.equal(requests.length,3);assert.match(JSON.stringify(requests[2]),/批准发送的问题/);assert.match(JSON.stringify(requests[2]),/输出 Markdown 模板/);assert.doesNotMatch(JSON.stringify(requests[2]),/保留我的原始问题/);
    assert.match(JSON.stringify(requests[2]),/重点解释圈画和箭头的关系/);
    await page.screenshot({path:'.cache/generation-candidate.png'});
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
    let composed=await page.locator('.cm-content').innerText();assert.ok(composed.indexOf('从截图提取的结构要点')<composed.indexOf('保留我的原始问题'));
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.cm-content').textContent.includes('从截图提取的结构要点'));
    await page.getByRole('button',{name:'重做编排',exact:true}).click();assert.equal(((await page.locator('.cm-content').innerText()).match(/从截图提取的结构要点/g)||[]).length,1);
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();await page.getByRole('checkbox',{name:'选择内容：从截图提取的结构要点。',exact:true}).uncheck();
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
    assert.ok(await page.locator('.composition-layout').evaluate(node=>node.scrollWidth<=node.clientWidth));
    const footerBefore=await page.locator('.document-footer').boundingBox();
    await page.getByRole('button',{name:'移动图片 1',exact:true}).scrollIntoViewIfNeeded();
    const moveBox=await page.getByRole('button',{name:'移动图片 1',exact:true}).boundingBox(),footerAfter=await page.locator('.document-footer').boundingBox();
    assert.ok(moveBox.y+moveBox.height<=footerAfter.y&&footerAfter.y===footerBefore.y,'image controls must scroll inside the preview without moving the footer');
    await page.screenshot({path:'.cache/composition-narrow.png'});await page.setViewportSize({width:1280,height:860});
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();
    const note=unwrap(await call('notes.read',{noteId:saved.noteId}));assert.match(note.bodyMarkdown,/保留我的原始问题/);assert.match(note.bodyMarkdown,/从截图提取的结构要点/);assert.equal(note.images[0].availability,'ready');assert.match(note.bodyMarkdown,/^# 整体主题与截图结构/);assert.equal((note.bodyMarkdown.match(/!\[/g)||[]).length,1);
    await page.getByRole('button',{name:'AI 整理',exact:true}).click();await page.getByLabel('候选内容大纲',{exact:true}).waitFor();assert.equal(requests.length,3);await page.screenshot({path:'.cache/composition-restored.png'});
    const beforeReplacement=await page.locator('.cm-content').innerText(),originalFiles=await readdir(join(root,'notes'));
    await page.getByRole('button',{name:'替换整篇笔记',exact:true}).click();await page.getByRole('alertdialog',{name:'替换整篇笔记？',exact:true}).waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.locator('.cm-content').innerText(),beforeReplacement);
    await page.getByLabel('建议标题',{exact:true}).fill('整篇替换后的笔记');await page.getByRole('button',{name:'替换整篇笔记',exact:true}).click();await page.screenshot({path:'.cache/full-note-replacement.png'});await page.getByRole('button',{name:'确认替换',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.cm-content').textContent.startsWith('# 整篇替换后的笔记'));
    assert.doesNotMatch(await page.locator('.cm-content').innerText(),/保留我的原始问题/);assert.equal(((await page.locator('.cm-content').innerText()).match(/!\[/g)||[]).length,1);
    await page.getByRole('button',{name:'撤销编排',exact:true}).click();assert.equal(await page.locator('.cm-content').innerText(),beforeReplacement);await page.getByRole('button',{name:'重做编排',exact:true}).click();
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();assert.deepEqual(await readdir(join(root,'notes')),originalFiles);
    const replaced=unwrap(await call('notes.read',{noteId:saved.noteId}));assert.match(replaced.bodyMarkdown,/^# 整篇替换后的笔记/);assert.doesNotMatch(replaced.bodyMarkdown,/保留我的原始问题/);assert.equal(replaced.images.length,1);assert.equal(requests.length,3);
    assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.inknote.model.getConfiguration())),new RegExp(token));assert.equal(await page.evaluate(()=>localStorage.length),0);assert.deepEqual(errors,[]);
    console.log('GENERATION_BROWSER_PASS: configure, frozen preview, structured insertion, save/undo/redo, image movement, title adoption, duplicate guard, narrow scroll, candidate restore and real file save');
  }catch(error){if(page){console.error((await page.locator('body').innerText()).slice(-2500));await page.screenshot({path:'.cache/generation-failure.png'}).catch(()=>{})}throw error}
  finally{await browser?.close();if(child.exitCode===null){const stopped=new Promise(resolve=>child.once('exit',resolve));child.kill();await stopped}if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(error=>{console.error(error.message);process.exitCode=1});
