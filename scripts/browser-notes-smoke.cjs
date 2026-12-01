const { chromium }=require('playwright');
const { fork }=require('node:child_process');
const { createServer }=require('node:http');
const { readFile,mkdtemp,rm,writeFile,mkdir }=require('node:fs/promises');
const { join,resolve,extname }=require('node:path');
const { tmpdir }=require('node:os');
const { randomUUID }=require('node:crypto');
const assert=require('node:assert/strict');
(async()=>{
  await mkdir('.cache', {recursive:true});
  const root=await mkdtemp(join(tmpdir(),'inknote-note-preview-')),epoch=randomUUID();
  const child=fork(resolve('scripts/utility-node-harness.cjs'),[resolve('out/main/service.js'),root,epoch,'0'],{windowsHide:true,serialization:'advanced',stdio:['ignore','ignore','pipe','ipc']});
  const pending=new Map(); let readyResolve,readyReject;
  const ready=new Promise((r,j)=>{readyResolve=r;readyReject=j});
  child.on('message',m=>{if(m.type==='ready')readyResolve();else if(m.type==='startupFailed')readyReject(Error(m.error.code));else {pending.get(m.requestId)?.(m.result);pending.delete(m.requestId)}});
  const call=(command,payload)=>new Promise(resolve=>{const requestId=randomUUID();pending.set(requestId,resolve);child.send({requestId,epoch,owner:'preview',command,payload})});
  const unwrap=r=>{if(!r.ok)throw Error(r.error.code);return r.value};
  let browser,server;
  let assetUrlRequests=0,imageLoads=0;
  try {
    await ready;
    const draft=unwrap(await call('drafts.open',{intent:'create'})),editor=unwrap(await call('drafts.acquireEditor',{draftId:draft.id}));
    let initialBody='# 学习笔记\n\n这段内容已经保存。\n\n## 一个想法\n\n点击编辑，再保存修改。';
    if(process.env.INKNOTE_IMAGE_PREVIEW==='1'||process.env.INKNOTE_MATERIAL_CATALOG==='1'||process.env.INKNOTE_CROSS_FEATURE==='1'){
      const bytes=await require('sharp')({create:{width:320,height:180,channels:3,background:'#6f9678'}}).png().toBuffer();
      const image=unwrap(await call('importCaptured',{importId:randomUUID(),bytes,source:{}}));
      initialBody=`# 学习笔记\n\n![校验图片](../assets/${image.asset.assetId}.png)\n\n图片后面的文字。`;
      if(process.env.INKNOTE_MATERIAL_CATALOG==='1'||process.env.INKNOTE_CROSS_FEATURE==='1') unwrap(await call('importCaptured',{importId:randomUUID(),bytes,source:{}}));
    }
    unwrap(await call('drafts.save',{draftId:draft.id,leaseId:editor.leaseId,editSeq:1,content:{bodyMarkdown:initialBody,attachmentAssetIds:[]}}));
    const saved=unwrap(await call('notes.save',{draftId:draft.id,expectedEditSeq:1}));
    unwrap(await call('drafts.close',{draftId:draft.id,leaseId:editor.leaseId,action:'retain'}));
    const extraCount=process.env.INKNOTE_CROSS_FEATURE==='1'?60:process.env.INKNOTE_SIDEBAR_LAYOUT==='1'?24:0;
    for(let i=1;i<=extraCount;i++){
      const file=unwrap(await call('drafts.open',{intent:'create'})),lease=unwrap(await call('drafts.acquireEditor',{draftId:file.id}));
      unwrap(await call('drafts.save',{draftId:file.id,leaseId:lease.leaseId,editSeq:1,content:{bodyMarkdown:`# 关于多模态笔记的一次探索 · 设计与实现 ${i}\n\n整理一些值得留下的观察，保存成自己的笔记。`,attachmentAssetIds:[]}}));
      unwrap(await call('notes.save',{draftId:file.id,expectedEditSeq:1}));unwrap(await call('drafts.close',{draftId:file.id,leaseId:lease.leaseId,action:'retain'}));
    }
    server=createServer(async(req,res)=>{if(req.url==='/favicon.ico'){res.statusCode=204;res.end();return}try{
      const url=new URL(req.url,'http://127.0.0.1');if(url.pathname.startsWith('/qa-image/')){const image=unwrap(await call('readAsset',{assetId:url.pathname.slice('/qa-image/'.length)}));imageLoads++;res.setHeader('Content-Type',image.mime);res.setHeader('Cache-Control','no-store');res.end(Buffer.from(image.bytes));return}
      const p=join(resolve('out/renderer'),req.url==='/'?'index.html':req.url);res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[extname(p)]||'application/octet-stream');res.end(await readFile(p))}catch{res.statusCode=404;res.end()}});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    browser=await chromium.launch({executablePath:process.env.INKNOTE_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:860},deviceScaleFactor:1});const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.exposeFunction('previewCall',async(name,payload)=>{
      if(name==='qa.assetUrl'){const result=await call('inspectAsset',{assetId:payload});if(!result.ok||result.value.availability!=='ready')return {ok:false,error:{code:'IMAGE_NOT_READY',messageKey:'IMAGE_NOT_READY',actions:[]}};assetUrlRequests++;return {ok:true,value:{url:`http://127.0.0.1:${server.address().port}/qa-image/${payload}?cap=${assetUrlRequests}`}}}
      if(name==='completeImageOutput')payload={...payload,bytes:Buffer.from(payload.bytes)};
      return call(name,payload);
    });
    await page.addInitScript(()=>{
      const rpc=(name,payload)=>window.previewCall(name,payload), noop=()=>()=>{};
      const modules={drafts:['open','get','list','resume','close','acquireEditor','save'],notes:['read','search','save','recover','getOperation','remove'],materials:['get','updateAnnotations','prepareDraft','setStatus','remove'],basket:['list','update'],images:['prepareOutput','inspect']};
      window.inknote={preferences:{get:async()=>({ok:true,value:{saveMode:'manual'}}),setSaveMode:async p=>({ok:true,value:p})},runtime:{getState:async()=>({state:'ready',libraryEpoch:'preview'}),getAssetUrl:id=>rpc('qa.assetUrl',id),onStateChanged:noop,onCloseRequested:noop,copyText:async()=>{},confirmClose:async()=>{}}};
      window.inknoteCapture={onCompleted:noop,begin:async()=>({ok:true,value:{}})};
      for(const [module,methods]of Object.entries(modules))window.inknote[module]=Object.fromEntries(methods.map(name=>[name,payload=>rpc(`${module}.${name}`,payload)]));
      window.inknote.images.completeOutput=p=>rpc('completeImageOutput',{...p,bytes:Array.from(p.bytes)});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('.list-item').first().waitFor();
    await page.getByRole('button',{name:'新建笔记',exact:true}).click();await page.locator('.cm-content').waitFor();
    assert.equal(await page.locator('.writing-toolbar').getByRole('heading').count(),0,'the editor toolbar should not repeat the file tab title');
    assert.equal(await page.getByRole('tab',{name:'未命名笔记',exact:true}).count(),1,'the note name remains available in its file tab');
    for(const width of [1920,1280,940,700]){
      await page.setViewportSize({width,height:860});
      const bar=await page.locator('.writing-toolbar').boundingBox(),views=await page.getByLabel('笔记视图',{exact:true}).boundingBox(),save=await page.getByRole('button',{name:'保存',exact:true}).boundingBox(),more=await page.locator('.writing-toolbar').getByRole('button',{name:'更多',exact:true}).boundingBox();
      assert.ok(views.x-bar.x<=24,'view switching starts at the left edge of the toolbar');
      const rightGap=bar.x+bar.width-more.x-more.width;
      assert.ok(rightGap>=0&&rightGap<=24,'file actions reach the right edge of the toolbar');
      assert.ok(Math.abs(views.y+views.height/2-(save.y+save.height/2))<=2&&Math.abs(save.y+save.height/2-(more.y+more.height/2))<=2,'view switching and file actions stay aligned on one row');
      assert.ok(await page.locator('.writing-toolbar').evaluate(node=>node.scrollWidth<=node.clientWidth),'the toolbar fits the window without horizontal overflow');
      await page.screenshot({path:`.cache/writing-toolbar-${width}.png`});
    }
    await page.setViewportSize({width:1280,height:860});
    assert.equal((await page.locator('.preview article').textContent()).trim(),'','a new note has an empty preview without placeholder prose');
    await page.getByRole('button',{name:'笔记预览',exact:true}).click();
    assert.equal((await page.getByRole('article',{name:'笔记编排预览',exact:true}).textContent()).trim(),'','empty single-pane preview should not add instructions to the note');
    await page.getByRole('button',{name:'分屏显示',exact:true}).click();
    await page.locator('.cm-content').focus();
    for(const text of ['', 'hello 光标', '\n第二行输入', '\n'+('折行 abc '.repeat(20))]){
      if(text)await page.keyboard.insertText(text);
      await page.waitForFunction(()=>{
        const cursor=document.querySelector('.cm-cursor-primary'),content=document.querySelector('.cm-content');
        const height=cursor?.getBoundingClientRect().height||0,fontSize=parseFloat(getComputedStyle(content).fontSize);
        return height>0&&height<=fontSize*1.5;
      },undefined,{timeout:5000});
    }
    await page.screenshot({path:'.cache/editor-caret-size.png',caret:'initial'});
    for(const width of [1280,940,700]){
      await page.setViewportSize({width,height:860});
      for(const mode of ['编辑源码','笔记预览','分屏显示']){
        await page.getByRole('button',{name:mode,exact:true}).click();
        const edges=await page.evaluate(()=>Array.from(document.querySelectorAll('.document-grid>.pane')).filter(pane=>pane.getBoundingClientRect().width>0).map(pane=>{
          const label=pane.querySelector('.pane-label'),body=pane.querySelector('.cm-line')||pane.querySelector('article p');
          const labelText=document.createRange(),bodyText=document.createRange();labelText.selectNodeContents(label);bodyText.selectNodeContents(body);
          return {label:labelText.getBoundingClientRect().x,body:bodyText.getBoundingClientRect().x};
        }));
        assert.ok(edges.length>0&&edges.every(edge=>Math.abs(edge.label-edge.body)<=1),`${mode} at ${width}px should align each pane label with its body: ${JSON.stringify(edges)}`);
        await page.screenshot({path:`.cache/note-pane-alignment-${width}-${mode}.png`});
      }
    }
    await page.setViewportSize({width:1280,height:860});await page.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+A');await page.keyboard.press('Backspace');
    await page.waitForFunction(()=>document.querySelector('.preview article').textContent.trim()==='');
    await page.getByRole('button',{name:'关闭未命名笔记',exact:true}).click();await page.locator('.cm-content').waitFor({state:'hidden'});
    assert.equal(await page.getByRole('textbox',{name:'搜索笔记',exact:true}).count(),0);
    const brandBounds=await page.locator('.workspace-header .app-brand').boundingBox(),switchBounds=await page.getByRole('button',{name:'更换工作区',exact:true}).boundingBox();assert.ok(brandBounds.x<=16&&brandBounds.y<20&&switchBounds.x<220,'brand and workspace action belong at the top left');
    assert.ok(await page.locator('.sidebar-note-copy strong').first().evaluate(node=>parseFloat(getComputedStyle(node).fontSize)>=14),'note names should be readable at the default UI size');
    if(process.env.INKNOTE_CROSS_FEATURE==='1') {
      await page.getByRole('button',{name:'加载更多笔记',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===61);
      await page.getByRole('button',{name:'搜索笔记',exact:true}).click();await page.getByRole('textbox',{name:'搜索笔记',exact:true}).fill('笔记');
      await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===50);
      await page.getByRole('button',{name:'加载更多笔记',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===61);
      await page.getByRole('button',{name:'清空搜索',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===50);
      const material=unwrap(await call('basket.list',{usage:'all'})).items[0];
      async function editQuestion(text){
        await page.getByRole('button',{name:'打开素材篮',exact:true}).click();
        await page.getByRole('button',{name:'图片素材 1',exact:true}).click();
        await page.locator('.material-editor').waitFor();
        if(!await page.getByRole('textbox',{name:'问题（整张图片）',exact:true}).count()){
          await page.getByRole('button',{name:'添加整图问题',exact:true}).click();await page.getByRole('button',{name:'添加整图批注',exact:true}).click();
          const hint=page.locator('.material-text-validation'),input=page.getByRole('textbox',{name:'问题（整张图片）',exact:true});
          assert.equal(await input.getAttribute('aria-invalid'),'true');assert.equal(await page.getByLabel('切换问题或批注',{exact:true}).locator('option').count(),1);
          const warningBounds=await hint.boundingBox(),inputBounds=await input.boundingBox();assert.ok(warningBounds.y+warningBounds.height<=inputBounds.y,'validation must appear beside the affected input, above its text area');
          const remove=page.getByRole('button',{name:'删除这条问题',exact:true});assert.equal(await remove.locator('svg').count(),1);
          await page.screenshot({path:'.cache/material-validation-layout.png'});
        }
        await page.getByRole('textbox',{name:'问题（整张图片）',exact:true}).fill(text);
      }
      await editQuestion('立即新建也要保留');await page.getByRole('button',{name:'新建笔记',exact:true}).click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即新建也要保留');
      await editQuestion('立即打开笔记也要保留');await page.locator('.list-item').first().click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即打开笔记也要保留');
      await editQuestion('立即切回已打开笔记也要保留');await page.locator('.list-item').first().click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即切回已打开笔记也要保留');
      await editQuestion('标注成品写入笔记');await page.getByRole('button',{name:'画笔',exact:true}).click();
      await page.locator('.konvajs-content').waitFor();const canvas=await page.locator('.konvajs-content').boundingBox();
      await page.mouse.move(canvas.x+30,canvas.y+40);await page.mouse.down();await page.mouse.move(canvas.x+100,canvas.y+80,{steps:5});await page.mouse.up();
      await page.getByRole('button',{name:'预览效果',exact:true}).click();await page.getByAltText('已生成的笔记图片',{exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'收起预览',exact:true}).count(),1);
      await page.getByRole('button',{name:'收起预览',exact:true}).click();assert.equal(await page.getByAltText('已生成的笔记图片',{exact:true}).count(),0);
      await page.getByRole('checkbox',{name:'选择素材 1',exact:true}).check();
      await page.getByRole('button',{name:'写入新笔记',exact:true}).click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      await page.waitForFunction(()=>{const image=document.querySelector('.attachments img');return image?.complete&&image.naturalWidth>0});
      await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();
      const latest=unwrap(await call('notes.search',{query:'截图笔记'})).items[0];
      const note=unwrap(await call('notes.read',{noteId:latest.id}));assert.equal(note.images[0].kind,'rendered');assert.match(note.bodyMarkdown,/标注成品写入笔记/);
      assert.equal(unwrap(await call('inspectAsset',{assetId:material.originalAssetId})).kind,'original');
      await page.screenshot({path:'.cache/workspace-regression.png'});assert.deepEqual(errors,[]);
      console.log('CROSS_FEATURE_PASS: 61-note pagination/search, immediate annotation navigation, annotated output saved as an offline note');return;
    }
    if(process.env.INKNOTE_MATERIAL_CATALOG==='1') {
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();
      await page.locator('.material-card').nth(1).waitFor();
      const help=page.locator('.basket-guide');await help.locator('summary').click();assert.equal(await help.getAttribute('open'),'');
      await help.locator('p').click();assert.equal(await help.getAttribute('open'),'');
      await page.locator('.basket-heading h1').click();assert.equal(await help.getAttribute('open'),null);
      await help.locator('summary').click();await page.keyboard.press('Escape');assert.equal(await help.getAttribute('open'),null);
      assert.equal(await help.locator('summary').evaluate(node=>node===document.activeElement),true);
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('.material-thumbnail img')).length===2&&Array.from(document.querySelectorAll('.material-thumbnail img')).every(image=>image.complete&&image.naturalWidth>0));
      assert.equal(await page.getByRole('button',{name:'写入新笔记',exact:true}).count(),0);
      await page.screenshot({path:'.cache/basket-directory.png'});
      await page.getByRole('button',{name:'预览素材 1',exact:true}).click();await page.locator('.annotation-viewport canvas').first().waitFor();
      for(const width of [940,1280,1920]){
        const height=width===940?640:860;await page.setViewportSize({width,height});
        assert.ok(await page.locator('.basket-content').evaluate(node=>node.scrollWidth<=node.clientWidth),'basket panes must fit the window');
        const footer=await page.locator('.basket-footer').boundingBox();assert.ok(footer.y+footer.height<=height);
        await page.screenshot({path:`.cache/basket-workspace-${width}.png`});
      }
      await page.setViewportSize({width:1280,height:860});
      assert.deepEqual(await page.getByLabel('素材使用情况',{exact:true}).locator('option').allTextContents(),['全部素材','未使用','已使用']);
      const used=page.locator('.material-card').filter({has:page.locator('.material-usage.used')});
      const unused=page.locator('.material-card').filter({has:page.locator('.material-usage.unused')});
      assert.equal(await used.getByRole('button',{name:'删除素材',exact:true}).isDisabled(),true);
      await page.locator('.select-page input').check();assert.equal(await page.getByRole('button',{name:'删除所选',exact:true}).isDisabled(),true);
      await page.getByRole('button',{name:'取消选择',exact:true}).click();assert.equal(await page.getByRole('button',{name:'写入新笔记',exact:true}).count(),0);await page.locator('.select-page input').check();
      await page.screenshot({path:'.cache/material-usage.png'});
      await unused.getByRole('button',{name:'删除素材',exact:true}).click();
      await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.locator('.material-card').count(),2);
      await unused.getByRole('button',{name:'删除素材',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.material-card').length===1&&!document.querySelector('[role=alertdialog]'));
      const notice=page.getByRole('status'), close=notice.getByRole('button',{name:'关闭提示',exact:true});
      const before=await notice.boundingBox(), closeBox=await close.boundingBox();
      assert.ok(closeBox.width<=24&&closeBox.height<=24);
      assert.ok(before.x+before.width-closeBox.x-closeBox.width<=14,'close icon should sit at the far right');
      assert.equal(await close.textContent(),'');
      await page.screenshot({path:'.cache/material-notice.png'});
      await close.click();
      await page.waitForTimeout(70);
      const during=await notice.boundingBox();
      assert.ok(during&&during.height>0&&during.height<before.height&&during.y<before.y,'notice should slide upward and collapse before removal');
      const opacity=await notice.evaluate(node=>Number(getComputedStyle(node).opacity));assert.ok(opacity>0&&opacity<1);
      await page.screenshot({path:'.cache/material-notice-leaving.png'});
      await notice.waitFor({state:'hidden'});
      assert.equal(await page.getByRole('status').count(),0);
      await page.getByLabel('素材使用情况',{exact:true}).selectOption('unused');await page.locator('.material-list .empty').waitFor();
      await page.getByLabel('素材使用情况',{exact:true}).selectOption('used');await page.locator('.material-card').waitFor();
      const note=unwrap(await call('notes.read',{noteId:saved.noteId}));unwrap(await call('notes.remove',{noteId:saved.noteId,expectedUpdatedAt:note.updatedAt}));
      await page.getByRole('button',{name:'刷新',exact:true}).click();await page.locator('.material-list .empty').waitFor();
      await page.getByLabel('素材使用情况',{exact:true}).selectOption('unused');await page.locator('.material-card').waitFor();
      assert.equal(await page.getByRole('button',{name:'删除素材',exact:true}).isEnabled(),true);
      await page.locator('.select-page input').check();await page.getByRole('button',{name:'删除所选',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
      await page.locator('.material-list .empty').waitFor();assert.deepEqual(unwrap(await call('basket.list',{usage:'all'})).items,[]);assert.deepEqual(errors,[]);
      await page.getByRole('status').waitFor({state:'hidden',timeout:7000});
      console.log('MATERIAL_CATALOG_PASS: used protection, mixed selection, cancel/confirm unused deletion, filters, last reference removal, batch deletion');return;
    }
    if(process.env.INKNOTE_SIDEBAR_BASELINE==='1') {
      const bounds=await page.locator('.sidebar-scroll').boundingBox();console.log('SIDEBAR_BASELINE',JSON.stringify(bounds));
      await writeFile('.cache/sidebar-baseline.json',JSON.stringify(bounds));await page.screenshot({path:'.cache/sidebar-before.png'});
    }
    if(process.env.INKNOTE_SIDEBAR_LAYOUT==='1'){
      await page.locator('.list-item').first().click();await page.locator('.cm-content').waitFor();
      const bounds=await page.locator('.sidebar-scroll').boundingBox();const baseline={height:385};
      assert.ok(bounds.height>baseline.height+120,JSON.stringify(bounds));console.log('SIDEBAR_SPACE',JSON.stringify({before:baseline.height,after:bounds.height,gain:Math.round((bounds.height/baseline.height-1)*100)+'%'}));
      await page.screenshot({path:'.cache/sidebar-after.png',animations:'disabled'});
      await page.setViewportSize({width:940,height:640});await page.screenshot({path:'.cache/sidebar-narrow.png',animations:'disabled'});
      assert.ok((await page.locator('.sidebar-scroll').boundingBox()).height>300);
      assert.ok(await page.locator('.sidebar').evaluate(node=>node.scrollWidth<=node.clientWidth));
      const before=await page.locator('.workspace').boundingBox();await page.getByRole('button',{name:'收起侧栏',exact:true}).click();await page.waitForTimeout(200);
      const after=await page.locator('.workspace').boundingBox();assert.ok(after.width>=before.width+150);
      assert.ok((await page.locator('.sidebar').boundingBox()).width<=64);await page.screenshot({path:'.cache/sidebar-collapsed.png',animations:'disabled'});
      await page.getByRole('button',{name:'搜索笔记',exact:true}).click();await page.waitForTimeout(200);assert.equal(await page.getByRole('textbox',{name:'搜索笔记'}).evaluate(node=>document.activeElement===node),true);
      await page.getByRole('textbox',{name:'搜索笔记'}).fill('学习笔记');await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===1);
      await page.getByRole('button',{name:'清空搜索',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===25);
      await page.getByRole('button',{name:'搜索笔记',exact:true}).click();assert.equal(await page.getByRole('textbox',{name:'搜索笔记',exact:true}).count(),0);
      await page.getByRole('button',{name:'笔记',exact:true}).click();await page.getByRole('button',{name:'笔记',exact:true}).click();assert.equal(await page.locator('.sidebar-panel').isVisible(),false);
      await page.getByRole('button',{name:'笔记',exact:true}).click();assert.equal(await page.locator('.sidebar-panel').isVisible(),true);
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.getByRole('region',{name:'素材篮',exact:true}).waitFor();
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.getByRole('region',{name:'素材篮',exact:true}).waitFor();
      await page.getByRole('button',{name:'笔记',exact:true}).click();await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      await page.setViewportSize({width:1280,height:860});console.log('SIDEBAR_LAYOUT_PASS: narrow viewport, collapse, search focus, filtering, clear, and material navigation');
    }
    await page.locator('.list-item').filter({hasText:'学习笔记'}).click();await page.locator('.cm-content').waitFor();
    if(process.env.INKNOTE_IMAGE_PREVIEW==='1'){
      await page.waitForFunction(()=>{const image=document.querySelector('.preview img');return image?.complete&&image.naturalWidth>0});
      await page.evaluate(()=>{
        window.originalPreviewImage=document.querySelector('.preview img');window.imageBlankFrames=0;window.imageFrames=0;window.monitorImage=true;
        const check=()=>{window.imageFrames++;if(!window.originalPreviewImage.isConnected||document.querySelector('.preview img')!==window.originalPreviewImage||!window.originalPreviewImage.complete)window.imageBlankFrames++;if(window.monitorImage)requestAnimationFrame(check)};requestAnimationFrame(check);
      });
      const requests=assetUrlRequests,loads=imageLoads;
      await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+End');
      for(const character of '连续输入文字时图片应保持显示。')await page.keyboard.insertText(character);
      await page.keyboard.press('ControlOrMeta+Home');await page.keyboard.insertText('在图片前新增说明段落。\n\n');
      await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.originalPreviewImage===document.querySelector('.preview img')),true);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const frames=await page.evaluate(()=>{window.monitorImage=false;return {sampled:window.imageFrames,blank:window.imageBlankFrames}});
      assert.ok(frames.sampled>=2);assert.equal(frames.blank,0);assert.equal(assetUrlRequests,requests);assert.equal(imageLoads,loads);
      await page.screenshot({path:'.cache/preview-image-stable.png'});console.log('IMAGE_PREVIEW_PASS',JSON.stringify({assetUrlRequests,imageLoads,frames}));
      await page.locator('.preview img').focus();await page.keyboard.press('Enter');
      const viewer=page.getByRole('dialog',{name:'图片查看',exact:true});await viewer.locator('img').waitFor();
      await page.getByRole('button',{name:'放大图片',exact:true}).click();assert.equal(await page.getByLabel('缩放比例',{exact:true}).textContent(),'125%');
      await page.getByRole('button',{name:'适应窗口',exact:true}).click();
      await page.screenshot({path:'.cache/review-image-viewer-wide.png'});
      await page.setViewportSize({width:700,height:600});
      const viewerBounds=await viewer.boundingBox(),stageBounds=await viewer.locator('.image-viewer-stage').boundingBox();
      assert.ok(stageBounds.y+stageBounds.height<=viewerBounds.y+viewerBounds.height+1,'image stage remains inside the narrow dialog');
      await page.screenshot({path:'.cache/review-image-viewer-narrow.png'});
      await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'});await page.setViewportSize({width:1280,height:860});
      console.log('IMAGE_VIEWER_PASS: keyboard opening, zoom, narrow layout and Escape');
    }
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('# 学习笔记\n\n这是尚未保存的新内容。');
    await page.locator('.document-meta').getByText('未保存',{exact:true}).waitFor();await page.screenshot({path:'.cache/note-editing.png'});
    assert.match(unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown,process.env.INKNOTE_IMAGE_PREVIEW==='1'?/连续输入文字时图片应保持显示/:/这段内容已经保存/);
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();
    assert.equal(await page.locator('.cm-content').count(),1);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('保存方式',{exact:true}).selectOption('auto');await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('# 学习笔记\n\n自动保存的新内容。');
    await page.locator('.document-meta').getByText('已保存',{exact:true}).waitFor();assert.match(unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown,/自动保存的新内容/);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.screenshot({path:'.cache/note-settings.png'});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitem',{name:'删除笔记',exact:true}).click();
    await page.getByRole('alertdialog').waitFor();assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
    await page.screenshot({path:'.cache/note-delete-confirm.png'});
    await page.keyboard.press('Escape');await page.getByRole('alertdialog').waitFor({state:'hidden'});
    assert.ok((await call('notes.read',{noteId:saved.noteId})).ok);
    await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitem',{name:'删除笔记',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
    await page.getByRole('alertdialog').waitFor({state:'hidden'});assert.equal(unwrap(await call('notes.search',{query:''})).items.length,extraCount);assert.deepEqual(errors,[]);
    console.log('NOTE_PREVIEW_PASS: direct editing, manual Ctrl+S, automatic file writing, settings, cancel and confirm deletion');
  }catch(error){const page=browser?.contexts()[0]?.pages()[0];if(page){console.error(await page.locator('body').innerText());await page.screenshot({path:'.cache/browser-notes-failure.png'}).catch(()=>{})}throw error}
  finally{await browser?.close();await new Promise(r=>server?server.close(r):r());if(child.exitCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped}await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(e=>{console.error(e);process.exitCode=1});
