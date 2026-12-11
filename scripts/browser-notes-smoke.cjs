const { chromium }=require('playwright');
const { fork }=require('node:child_process');
const { createServer }=require('node:http');
const { readFile,mkdtemp,rm,writeFile,mkdir }=require('node:fs/promises');
const { join,resolve,extname }=require('node:path');
const { tmpdir }=require('node:os');
const { randomUUID }=require('node:crypto');
const assert=require('node:assert/strict');
const {assertTextContrast,assertThemedSelect,assertMembershipLayout,assertBoundedCollectionList}=require('./browser-ui-checks.cjs');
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
    if(process.env.INKNOTE_MATERIAL_COLLECTIONS==='1'||process.env.INKNOTE_IMAGE_PREVIEW==='1'||process.env.INKNOTE_MATERIAL_CATALOG==='1'||process.env.INKNOTE_CROSS_FEATURE==='1'){
      const bytes=await require('sharp')({create:{width:320,height:180,channels:3,background:'#6f9678'}}).png().toBuffer();
      const image=unwrap(await call('importCaptured',{importId:randomUUID(),bytes,source:{}}));
      initialBody=`# 学习笔记\n\n![校验图片](../assets/${image.asset.assetId}.png)\n\n图片后面的文字。`;
      if(process.env.INKNOTE_MATERIAL_COLLECTIONS==='1'||process.env.INKNOTE_MATERIAL_CATALOG==='1'||process.env.INKNOTE_CROSS_FEATURE==='1') {
        const secondBytes=process.env.INKNOTE_MATERIAL_CATALOG==='1'?await require('sharp')({create:{width:1600,height:900,channels:3,background:'#6f9678'}}).png().toBuffer():bytes;
        unwrap(await call('importCaptured',{importId:randomUUID(),bytes:secondBytes,source:{}}));
      }
    }
    for(const [i,item] of unwrap(await call('basket.list',{usage:'all'})).items.entries())unwrap(await call('materials.rename',{materialId:item.id,expectedName:item.name,name:'图片素材 '+(i+1)}));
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
    browser=await chromium.launch({executablePath:process.env.INKNOTE_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,ignoreDefaultArgs:['--hide-scrollbars']});
    const page=await browser.newPage({viewport:{width:1280,height:860},deviceScaleFactor:1});const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const checkLanguage=process.env.INKNOTE_LANGUAGE==='1';
    let language=checkLanguage?null:'zh-CN';
    await page.exposeFunction('previewCall',async(name,payload)=>{
      if(name==='qa.language') {
        if(payload) language=payload;
        return language ? {ok:true,value:language} : undefined;
      }
      if(name==='qa.assetUrl'){const result=await call('inspectAsset',{assetId:payload});if(!result.ok||result.value.availability!=='ready')return {ok:false,error:{code:'IMAGE_NOT_READY',messageKey:'IMAGE_NOT_READY',actions:[]}};assetUrlRequests++;return {ok:true,value:{url:`http://127.0.0.1:${server.address().port}/qa-image/${payload}?cap=${assetUrlRequests}`}}}
      if(name==='completeImageOutput')payload={...payload,bytes:Buffer.from(payload.bytes)};
      return call(name,payload);
    });
    const checkTerminal=process.env.INKNOTE_TERMINAL==='1';
    await page.addInitScript(({checkTerminal,showImageImport})=>{
      const rpc=(name,payload)=>window.previewCall(name,payload), noop=()=>()=>{};
      const modules={materialCollections:['list','create','rename','remove','updateMemberships'],collections:['list','create','rename','remove','updateMemberships'],drafts:['open','get','list','resume','close','acquireEditor','save'],notes:['read','search','save','recover','getOperation','remove','getDeletionInfo'],materials:['search','get','rename','updateAnnotations','prepareDraft','setStatus','remove'],basket:['list','update'],images:['prepareOutput','inspect']};
      window.quitReveals=0;window.quitConfirmations=0;
      window.inknote={preferences:{get:async()=>({ok:true,value:{saveMode:'manual'}}),setSaveMode:async p=>({ok:true,value:p})},runtime:{getState:async()=>({state:'ready',libraryEpoch:'preview'}),getAssetUrl:id=>rpc('qa.assetUrl',id),importClipboard:async()=>{if(window.clipboardFailureMode==='native')throw Error('SQLITE_ERROR at private/notes.db');const code=window.clipboardFailureMode==='unknown'?'FUTURE_CLIPBOARD_FAILURE':'CLIPBOARD_IMAGE_EMPTY';return {ok:false,error:{code,messageKey:code,actions:[]}}},onStateChanged:noop,onCloseRequested:callback=>{window.requestQuit=callback;return()=>{window.requestQuit=undefined}},copyText:async()=>{},confirmClose:async()=>{window.quitConfirmations++;return true}}};
      window.inknote.preferences.getLanguage=()=>rpc('qa.language');
      window.inknote.preferences.setLanguage=language=>rpc('qa.language',language);
      if(showImageImport)window.inknote.runtime.importImageFile=async()=>({ok:false,error:{code:'CANCELLED',messageKey:'',actions:[]}});
      if(checkTerminal){
        const fixture=window.terminalFixture={starts:[],writes:[],resizes:[],stops:[]};
        const listeners=new Set();
        fixture.emit=event=>{for(const listener of listeners)listener(event);};
        const success={ok:true,value:undefined};
        window.inknote.terminal={
          start:async input=>{fixture.starts.push(input);fixture.emit({id:input.id,type:'output',data:'InkNote terminal ready\r\n'});return success;},
          write:async input=>{fixture.writes.push(input);return success;},
          resize:async input=>{fixture.resizes.push(input);return success;},
          stop:async id=>{fixture.stops.push(id);return success;},
          onEvent:callback=>{listeners.add(callback);return()=>listeners.delete(callback);},
        };
      }
      let desktopState={trayAvailable:true,screenshotShortcutRegistered:false},shortcutAttempts=0;
      const desktopListeners=new Set();
      window.inknote.desktop={showWindow:async()=>{window.quitReveals++},getState:async()=>desktopState,onStateChanged:callback=>{desktopListeners.add(callback);return()=>desktopListeners.delete(callback)},retryScreenshotShortcut:async()=>{
        desktopState={...desktopState,screenshotShortcutRegistered:++shortcutAttempts>1};for(const callback of desktopListeners)callback(desktopState);return desktopState;
      }};
      window.inknoteCapture={onCompleted:noop,begin:async()=>({ok:true,value:{}})};
      for(const [module,methods]of Object.entries(modules))window.inknote[module]=Object.fromEntries(methods.map(name=>[name,payload=>rpc(`${module}.${name}`,payload)]));
      window.inknote.images.completeOutput=p=>rpc('completeImageOutput',{...p,bytes:Array.from(p.bytes)});
    },{checkTerminal,showImageImport:process.env.INKNOTE_MATERIAL_COLLECTIONS==='1'});
    async function checkManyCollections(kind){
      const module=kind==='笔记集'?'collections':'materialCollections';
      for(let n=1;n<=28;n++)unwrap(await call(module+'.create',{name:'资料分组 '+String(n).padStart(2,'0')}));
      if(kind==='笔记集'){
        await page.getByRole('button',{name:'笔记集操作',exact:true}).click();await page.getByRole('menuitem',{name:'新建笔记集',exact:true}).click();await page.getByLabel('笔记集名称',{exact:true}).fill('新建的分组');await page.getByRole('button',{name:'创建',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
        await page.locator('.note-collection-action').first().click();
      }else{
        await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByRole('button',{name:'图片素材 1',exact:true}).click();await page.getByRole('button',{name:'设置素材集',exact:true}).click();
      }
      await assertBoundedCollectionList(page,'.collection-membership-list',module+'-many-membership');
      const search=page.getByRole('textbox',{name:'搜索'+kind,exact:true});
      await search.fill('资料分组 01');await page.getByLabel('归属'+kind+'：资料分组 01',{exact:true}).check();
      await search.fill('资料分组 28');await page.getByLabel('归属'+kind+'：资料分组 28',{exact:true}).check();
      await search.fill('不会匹配的关键词');await page.getByText('没有匹配的分组，请换个关键词',{exact:true}).waitFor();
      await search.fill('');assert.equal(await page.getByLabel('归属'+kind+'：资料分组 01',{exact:true}).isChecked(),true);assert.equal(await page.getByLabel('归属'+kind+'：资料分组 28',{exact:true}).isChecked(),true);
      await page.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('button',{name:kind+'操作',exact:true}).click();await page.getByRole('menuitem',{name:'管理'+kind,exact:true}).click();
      await assertBoundedCollectionList(page,'.collection-manager-list',module+'-many-manager');
      await page.getByRole('textbox',{name:'搜索'+kind,exact:true}).fill('资料分组 28');assert.equal(await page.locator('.collection-manager-row').count(),1);await page.getByRole('button',{name:'完成管理',exact:true}).click();
    }
    async function openMaterialFilter(){if(!await page.getByRole('dialog',{name:'素材筛选',exact:true}).count())await page.getByRole('button',{name:'筛选素材',exact:true}).click();await page.getByRole('dialog',{name:'素材筛选',exact:true}).waitFor();}
    async function setMaterialScope(value){await openMaterialFilter();await page.getByLabel('素材查看范围',{exact:true}).selectOption(value);await page.getByRole('button',{name:'应用筛选',exact:true}).click();await page.getByRole('dialog',{name:'素材筛选',exact:true}).waitFor({state:'hidden'});}
    async function getMaterialScope(){await openMaterialFilter();const value=await page.getByLabel('素材查看范围',{exact:true}).inputValue();await page.keyboard.press('Escape');return value;}
    async function setMaterialUsage(value){await openMaterialFilter();await page.getByRole('radio',{name:value==='used'?'仅已使用素材':value==='unused'?'仅未使用素材':'全部使用状态',exact:true}).check();await page.getByRole('button',{name:'应用筛选',exact:true}).click();await page.getByRole('dialog',{name:'素材筛选',exact:true}).waitFor({state:'hidden'});}
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('.list-item').first().waitFor();
    if(checkTerminal){
      const toggle=page.getByRole('button',{name:'终端',exact:true});
      const editor=page.locator('.cm-content');
      await page.locator('.list-item').first().click();await editor.focus();
      const editorMeetsTerminal = () => page.evaluate(() => {
        const layout = document.querySelector('.reading-layout, .composition-layout');
        const terminal = document.querySelector('.terminal-dock');
        return Math.abs(layout.getBoundingClientRect().bottom - terminal.getBoundingClientRect().top) <= 1;
      });
      assert.ok(await editorMeetsTerminal(), 'editor meets the collapsed terminal without a status row');
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      await page.keyboard.press('Control+Shift+Backquote');
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      await page.keyboard.press('Control+Backquote');
      const pane=page.locator('.terminal-panes'); await pane.waitFor();
      assert.ok(await editorMeetsTerminal(), 'editor meets the expanded terminal without a status row');
      await page.waitForFunction(()=>window.terminalFixture.starts.length===1);
      const opened=await page.evaluate(()=>window.terminalFixture.starts[0]);
      assert.ok(opened.noteId&&opened.cols>2&&opened.rows>1,JSON.stringify(opened));
      await page.waitForFunction(()=>document.activeElement?.matches('.terminal-surface textarea'));
      await page.keyboard.press('Control+c');
      await page.waitForFunction(id=>window.terminalFixture.writes.some(input=>input.id===id&&input.data==='\x03'),opened.id);
      const divider=page.getByRole('separator',{name:'调整终端高度'});
      const oldHeight=(await pane.boundingBox()).height, grip=await divider.boundingBox();
      await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);await page.mouse.down();
      await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2-70,{steps:7});await page.mouse.up();
      assert.ok((await pane.boundingBox()).height>oldHeight+30);
      await page.waitForFunction(()=>window.terminalFixture.resizes.length>0);
      await page.keyboard.press('Control+Backquote');await pane.waitFor({state:'hidden'});
      assert.ok(await editor.evaluate(node=>node===document.activeElement));
      assert.equal(await page.evaluate(()=>window.terminalFixture.stops.length),0);
      await page.keyboard.press('Control+Backquote');await pane.waitFor();
      assert.equal(await page.evaluate(()=>window.terminalFixture.starts.length),1);
      const firstTab=page.getByRole('tab',{name:'终端 1',exact:true});
      await page.getByRole('button',{name:'新建终端',exact:true}).click();
      await page.waitForFunction(()=>window.terminalFixture.starts.length===2);
      const second=await page.evaluate(()=>window.terminalFixture.starts[1]);
      assert.equal(second.noteId,opened.noteId);
      assert.notEqual(second.id,opened.id);
      const secondTab=page.getByRole('tab',{name:'终端 2',exact:true});
      assert.equal(await secondTab.getAttribute('aria-selected'),'true');
      await page.evaluate(({first,second})=>{
        window.terminalFixture.emit({id:first,type:'output',data:'First session background output\r\n'});
        window.terminalFixture.emit({id:second,type:'output',data:'Second session output\r\n'});
      },{first:opened.id,second:second.id});
      const contents=page.locator('.terminal-pane:visible .xterm-rows');
      await contents.getByText('Second session output',{exact:true}).waitFor();
      assert.doesNotMatch(await contents.innerText(),/First session background output/);
      await secondTab.press('ArrowLeft');
      assert.equal(await firstTab.getAttribute('aria-selected'),'true');
      assert.ok(await firstTab.evaluate(node=>node===document.activeElement));
      await contents.getByText('First session background output',{exact:true}).waitFor();
      assert.doesNotMatch(await contents.innerText(),/Second session output/);
      await secondTab.click();
      await page.waitForFunction(()=>document.activeElement?.matches('.terminal-pane:not([hidden]) textarea'));
      await page.keyboard.type('Z');
      await page.waitForFunction(id=>window.terminalFixture.writes.some(input=>input.id===id&&input.data==='Z'),second.id);
      await page.setViewportSize({width:940,height:640});
      await page.screenshot({path:'.cache/terminal-tabs-narrow.png'});
      await page.getByRole('button',{name:'结束终端',exact:true}).click();
      await secondTab.waitFor({state:'detached'});
      await page.waitForFunction(id=>window.terminalFixture.stops.includes(id),second.id);
      assert.deepEqual(await page.evaluate(()=>window.terminalFixture.stops),[second.id]);
      assert.equal(await firstTab.getAttribute('aria-selected'),'true');
      await contents.getByText('First session background output',{exact:true}).waitFor();
      await page.evaluate(id=>window.terminalFixture.emit({id,type:'exit'}),opened.id);
      await page.getByText('终端已结束',{exact:true}).waitFor();
      await page.getByRole('button',{name:'重新启动终端',exact:true}).click();
      await page.waitForFunction(()=>window.terminalFixture.starts.length===3);
      assert.equal(await firstTab.getAttribute('aria-selected'),'true');
      await page.getByRole('button',{name:'结束终端',exact:true}).click();
      await pane.waitFor({state:'hidden'});
      assert.ok(await editor.evaluate(node=>node===document.activeElement));
      assert.deepEqual(errors,[]);
      console.log('TERMINAL_UI_PASS: shortcuts, resize, tab keyboard navigation, parallel input/output, isolated close and restart');return;
    }
    if(checkLanguage){
      await page.getByRole('button',{name:'New Note',exact:true}).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
      await page.setViewportSize({width:940,height:640});
      await page.locator('.list-item').first().click();
      await page.locator('.cm-content').press('ControlOrMeta+End');
      await page.keyboard.insertText('\n\nUnsaved through language changes');
      await page.evaluate(()=>{window.localeFixtureEditor=document.querySelector('.cm-content')});
      await page.getByRole('button',{name:'Settings',exact:true}).click();
      const settings=page.getByRole('dialog',{name:'Settings',exact:true});
      await settings.getByLabel('Language',{exact:true}).selectOption('zh-CN');
      await page.getByLabel('语言',{exact:true}).selectOption('en-US');
      await settings.getByLabel('Language',{exact:true}).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
      assert.ok(await settings.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
      await page.waitForFunction(()=>{
        const selected=document.querySelector('select[aria-label="Save Mode"] selectedcontent');
        return !CSS.supports('appearance:base-select') || selected?.textContent==='Manual Save';
      });
      await page.screenshot({path:'.cache/english-settings.png'});
      await settings.getByLabel('Language',{exact:true}).selectOption('zh-CN');
      await page.getByLabel('语言',{exact:true}).selectOption('en-US');
      await settings.getByRole('button',{name:'Done',exact:true}).click();
      assert.equal(await page.getByRole('textbox',{name:'Markdown Editor',exact:true}).count(),1);
      assert.ok(await page.evaluate(()=>window.localeFixtureEditor===document.querySelector('.cm-content')));
      assert.match(await page.locator('.cm-content').innerText(),/Unsaved through language changes/);
      await page.getByRole('button',{name:'Save',exact:true}).click();
      await page.locator('.document-meta').filter({ hasText: /^Saved$/ }).waitFor({ state: 'attached' });
      await page.reload();
      await page.getByRole('button',{name:'Open Materials',exact:true}).click();
      await page.getByRole('button',{name:'Paste Image',exact:true}).click();
      await page.getByText('No image in the clipboard, copy an image first',{exact:true}).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
      assert.deepEqual(errors,[]);
      console.log('LANGUAGE_PASS: English default, instant language switching, unchanged editor session, startup language and translated feedback');
      return;
    }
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
    const markdownExample = '# 高亮示例\n\n- **重点文字**\n\n普通文字里的 # 和 -';
    await page.keyboard.insertText(markdownExample);
    const markdownEditor = page.locator('.cm-content');
    for (const [selector, expected] of [['.cm-md-heading:not(.cm-md-marker)', '高亮示例'], ['.cm-md-strong:not(.cm-md-marker)', '重点文字']]) {
      const token = markdownEditor.locator(selector).filter({ hasText: expected });
      await token.waitFor();
      assert.ok(await token.evaluate(node => Number(getComputedStyle(node).fontWeight) >= 600));
    }
    assert.deepEqual(await markdownEditor.locator('.cm-md-marker').allTextContents(), ['#', '-', '**', '**']);
    assert.equal((await markdownEditor.locator('.cm-line').allTextContents()).join('\n'), markdownExample);
    await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace');
    for(const text of ['', 'hello 光标', '\n第二行输入', '\n'+('折行 abc '.repeat(20))]){
      if(text)await page.keyboard.insertText(text);
      await page.waitForFunction(()=>{
        const cursor=document.querySelector('.cm-cursor-primary'),content=document.querySelector('.cm-content');
        const height=cursor?.getBoundingClientRect().height||0,fontSize=parseFloat(getComputedStyle(content).fontSize);
        return height>0&&height<=fontSize*1.5;
      },undefined,{timeout:5000});
    }
    await page.screenshot({path:'.cache/editor-caret-size.png',caret:'initial'});
    const inputBeforeSettings=await page.locator('.cm-content').innerText();
    await page.getByRole('button',{name:'截图快捷键未启用',exact:true}).click();
    const desktopSettings=page.getByRole('region',{name:'桌面与截图',exact:true});
    await desktopSettings.waitFor();assert.ok((await desktopSettings.innerText()).includes('快捷键可能被占用'));
    for(const width of [940,1280]){
      await page.setViewportSize({width,height:860});
      assert.ok(await desktopSettings.evaluate(node=>node.scrollWidth<=node.clientWidth),'shortcut status and retry fit their settings card');
      await page.screenshot({path:`.cache/desktop-shortcut-settings-${width}.png`});
    }
    await desktopSettings.getByRole('button',{name:'重新尝试',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'截图快捷键未启用',exact:true}).count(),1);
    await desktopSettings.getByRole('button',{name:'重新尝试',exact:true}).click();
    await page.getByRole('button',{name:'截图快捷键未启用',exact:true}).waitFor({state:'hidden'});
    assert.ok((await desktopSettings.innerText()).includes('已启用'));
    await page.getByRole('button',{name:'完成',exact:true}).click();
    assert.equal(await page.locator('.cm-content').innerText(),inputBeforeSettings,'shortcut retry preserves unsaved input');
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
    const brandBounds=await page.locator('.workspace-header .app-brand').boundingBox(),switchBounds=await page.getByRole('button',{name:'工作区',exact:true}).boundingBox();assert.ok(brandBounds.x<=16&&brandBounds.y<20&&switchBounds.x<220,'brand and workspace action belong at the top left');
    assert.ok(brandBounds.width <= 22 && brandBounds.height <= 22, 'the title bar logo stays compact');
    assert.doesNotMatch(await page.locator('.workspace-header').innerText(), /InkNote/, 'the title bar displays the mark without repeating the app name');
    const titlebar = page.locator('.workspace-titlebar');
    await page.setViewportSize({ width: 940, height: 640 });
    assert.equal((await page.locator('.workspace-header').boundingBox()).height, 40, 'the title bar stays compact');
    await page.locator('.workspace-header').evaluate(node => node.style.setProperty('--ink-titlebar-width', 'calc(100% - 150px)'));
    const titlebarBounds = await titlebar.boundingBox();
    assert.ok(titlebarBounds && Math.abs(titlebarBounds.x + titlebarBounds.width - 790) < 1, 'title bar content reserves the native control area');
    assert.ok(await titlebar.evaluate(node => [...node.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= node.getBoundingClientRect().right)));
    await titlebar.getByRole('button', { name: '工作区', exact: true }).click();
    await titlebar.getByRole('menuitem', { name: '更换工作区', exact: true }).click();
    await page.getByRole('alertdialog', { name: '更换工作区？' }).getByRole('button', { name: '取消', exact: true }).click();
    await page.locator('.workspace-header').evaluate(node => node.style.removeProperty('--ink-titlebar-width'));
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.locator('.workspace-sidebar').evaluate(async node => {
      for (const animation of node.getAnimations()) await animation.finished.catch(() => {});
    });
    assert.ok(await page.locator('.sidebar-note-copy strong').first().evaluate(node=>parseFloat(getComputedStyle(node).fontSize)>=14),'note names should be readable at the default UI size');
    if(process.env.INKNOTE_NOTE_CATALOG==='1') {
      const createCollection=async name=>{await page.getByRole('button',{name:'笔记集操作',exact:true}).click();await page.getByRole('menuitem',{name:'新建笔记集',exact:true}).click();await page.getByLabel('笔记集名称',{exact:true}).fill(name);await page.getByRole('button',{name:'创建',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});};
      await createCollection('学习');await createCollection('项目');
      await createCollection('长名称笔记集'.repeat(10));
      await assertThemedSelect(page,'笔记查看范围','.cache/select-collections.png');
      const groups=unwrap(await call('collections.list',{})),learning=groups.find(g=>g.name==='学习'),project=groups.find(g=>g.name==='项目');
      await page.getByLabel('笔记查看范围',{exact:true}).selectOption(groups.find(g=>g.name.startsWith('长名称')).id);
      assert.ok((await page.getByLabel('笔记查看范围',{exact:true}).boundingBox()).height<=42,'long collection names do not expand the closed selector');
      assert.equal(await page.locator('.collection-scope-row').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
      await page.screenshot({path:'.cache/select-long-name.png'});
      await page.getByLabel('笔记查看范围',{exact:true}).selectOption(learning.id);await page.locator('.list-item').waitFor({state:'hidden'});
      await page.getByRole('button',{name:'新建笔记',exact:true}).click();await page.locator('.cm-content').click();await page.keyboard.insertText('# 集合里的新笔记\n\n范围与日期共同筛选。');await page.keyboard.press('ControlOrMeta+S');
      await page.locator('.list-item').waitFor();assert.equal(unwrap(await call('notes.search',{query:'',collectionId:learning.id})).items.length,1);
      await page.getByRole('button',{name:'设置笔记集：集合里的新笔记',exact:true}).click();await page.getByLabel('归属笔记集：项目',{exact:true}).check();await page.getByRole('button',{name:'应用归属',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
      await page.getByLabel('笔记查看范围',{exact:true}).selectOption(project.id);assert.equal(await page.locator('.list-item').count(),1);
      await page.getByRole('button',{name:'搜索笔记',exact:true}).click();await page.getByRole('textbox',{name:'搜索笔记',exact:true}).fill('范围与日期');
      await page.getByRole('button',{name:'按修改日期筛选',exact:true}).click();await assertThemedSelect(page,'修改日期范围','.cache/select-date-range.png');await page.getByLabel('修改日期范围',{exact:true}).selectOption('today');await page.getByRole('button',{name:'应用日期筛选',exact:true}).click();
      await page.getByRole('status').filter({hasText:'今天'}).waitFor();assert.equal(await page.locator('.list-item').count(),1);
      for(const width of [940,1280]){
        await page.setViewportSize({width,height:640});await page.getByRole('button',{name:'按修改日期筛选',exact:true}).click();await page.getByLabel('修改日期范围',{exact:true}).selectOption('custom');
        const bounds=await page.locator('.note-date-popover').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width,'date filter fits the sidebar');
        assert.equal(await page.locator('.note-date-popover').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
        await page.screenshot({path:`.cache/note-catalog-${width}.png`});await page.keyboard.press('Escape');await page.getByLabel('修改日期筛选',{exact:true}).waitFor({state:'hidden'});
      }
      await page.getByRole('button',{name:'按修改日期筛选',exact:true}).click();await page.getByLabel('修改日期范围',{exact:true}).selectOption('custom');await page.getByLabel('修改开始日期',{exact:true}).fill('2000-01-01');await page.getByLabel('修改结束日期',{exact:true}).fill('2000-01-31');await page.getByRole('button',{name:'应用日期筛选',exact:true}).click();await page.locator('.list-item').waitFor({state:'hidden'});
      await page.getByLabel('笔记查看范围',{exact:true}).selectOption(learning.id);assert.equal(await page.getByRole('textbox',{name:'搜索笔记',exact:true}).inputValue(),'范围与日期');await page.getByRole('button',{name:'清空筛选',exact:true}).click();await page.locator('.list-item').waitFor();
      await page.getByRole('button',{name:'笔记集操作',exact:true}).click();await page.getByRole('menuitem',{name:'管理笔记集',exact:true}).click();await page.getByRole('button',{name:'删除笔记集：学习',exact:true}).click();await page.getByRole('button',{name:'删除笔记集',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});await page.getByRole('button',{name:'完成管理',exact:true}).click();
      assert.equal(await page.getByLabel('笔记查看范围',{exact:true}).inputValue(),'all');assert.equal(unwrap(await call('notes.search',{query:'',collectionId:project.id})).items.length,1);
      const selectionToggle=page.locator('.sidebar-header').getByRole('button',{name:'批量选择',exact:true});
      assert.equal(await page.locator('.sidebar-note-list input[type=checkbox]').count(),0);
      await selectionToggle.click();
      await page.getByLabel('选择当前列表全部笔记',{exact:true}).check();await page.getByRole('button',{name:'设置笔记集',exact:true}).click();
      const projectChoice=page.getByLabel('归属笔记集：项目',{exact:true});assert.equal(await projectChoice.evaluate(node=>node.indeterminate),true,'mixed membership remains visible in a batch');
      await assertMembershipLayout(page,'note-membership-aligned');await page.screenshot({path:'.cache/note-collection-membership.png'});await projectChoice.check();await projectChoice.uncheck();await page.getByRole('button',{name:'应用归属',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
      assert.equal(unwrap(await call('notes.search',{query:'',collectionId:project.id})).items.length,0,'batch removal clears membership and retains the notes');assert.equal(unwrap(await call('notes.search',{query:''})).items.length,2);
      await checkManyCollections('笔记集');
      const searchGroup=unwrap(await call('collections.list',{})).find(group=>group.name==='资料分组 28'),searchNote=unwrap(await call('notes.search',{query:''})).items[0];
      unwrap(await call('collections.updateMemberships',{noteIds:[searchNote.id],changes:[{collectionId:searchGroup.id,included:true}]}));
      await page.getByRole('textbox',{name:'搜索笔记',exact:true}).fill('资料分组');await page.getByRole('button',{name:'查看笔记集：资料分组 28',exact:true}).waitFor();
      assert.ok(await page.locator('.note-collection-results>ul').evaluate(node=>node.scrollHeight>node.clientHeight),'matching collections remain in a bounded list');
      for(const width of [940,1280]){await page.setViewportSize({width,height:640});assert.ok(await page.locator('.sidebar-note-list').evaluate(node=>node.scrollWidth<=node.clientWidth));await page.screenshot({path:'.cache/note-collection-search-'+width+'.png'});}
      await page.getByRole('button',{name:'查看笔记集：资料分组 28',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===1);
      assert.equal(await page.getByRole('textbox',{name:'搜索笔记',exact:true}).inputValue(),'');assert.equal(await page.getByLabel('笔记查看范围',{exact:true}).inputValue(),searchGroup.id);
      assert.equal(await page.locator('.list-item').getAttribute('title'),searchNote.title);
      await page.getByLabel('笔记查看范围',{exact:true}).selectOption('all');
      await page.waitForFunction(()=>document.querySelectorAll('.list-item').length===2);
      const organizer=page.locator('main').getByRole('region',{name:'笔记批量操作',exact:true});
      await organizer.waitFor({state:'hidden'});
      const selectedNote=page.getByRole('checkbox',{name:`选择笔记：${searchNote.title}`,exact:true});
      await selectedNote.check();
      assert.ok(await page.getByLabel('选择当前列表全部笔记',{exact:true}).evaluate(node=>node.indeterminate));
      await organizer.getByRole('button',{name:'取消选择',exact:true}).click();
      await selectedNote.waitFor({state:'detached'});
      await organizer.waitFor({state:'hidden'});
      await page.setViewportSize({width:940,height:640});
      await page.screenshot({path:'.cache/note-list-default-940.png'});
      await selectionToggle.click();
      assert.equal(await selectedNote.isChecked(),false);
      await page.getByLabel('选择当前列表全部笔记',{exact:true}).check();
      for(const width of [940,1280]){
        await page.setViewportSize({width,height:640});
        assert.ok(await organizer.evaluate(node=>{
          const actions=[...node.querySelectorAll('.actions button')].map(button=>button.getBoundingClientRect());
          return node.scrollWidth<=node.clientWidth&&actions.length===3&&actions.every(action=>Math.abs(action.top-actions[0].top)<1);
        }));
        await page.screenshot({path:`.cache/note-batch-selection-${width}.png`});
      }
      await organizer.getByRole('button',{name:'删除所选',exact:true}).click();
      const deleteBatch=page.getByRole('alertdialog',{name:'永久删除选中的 2 篇笔记？',exact:true});
      await deleteBatch.getByRole('button',{name:'取消',exact:true}).click();
      assert.equal(await page.getByLabel('选择当前列表全部笔记',{exact:true}).isChecked(),true);
      await organizer.getByRole('button',{name:'删除所选',exact:true}).click();
      await deleteBatch.getByRole('button',{name:'确认删除',exact:true}).click();
      const deletionNotice=page.getByRole('status').filter({hasText:'已删除 2 篇笔记'});
      await deletionNotice.waitFor();
      for(const width of [940,1280]){
        await page.setViewportSize({width,height:640});
        const notice=await deletionNotice.boundingBox(), workspace=await page.locator('main.workspace').boundingBox();
        const close=await deletionNotice.getByRole('button',{name:'关闭提示',exact:true}).boundingBox();
        assert.ok(Math.abs(notice.x-workspace.x-30)<1&&Math.abs(workspace.x+workspace.width-notice.x-notice.width-30)<1,'the notice spans the workspace with the original side margins');
        assert.ok(notice.height<=34,'the notice has compact vertical spacing');
        assert.ok(close.width<=24&&notice.x+notice.width-close.x-close.width<=13,'the close icon stays at the far right of the notice');
        const color=await deletionNotice.locator('.inline-notice-body').evaluate(node=>getComputedStyle(node).backgroundColor);
        const [red,green,blue]=color.match(/\d+/g).map(Number);
        assert.ok(red>green+6&&red>blue+6,'the deletion notice uses a muted red background');
        await page.screenshot({path:`.cache/note-deletion-notice-${width}.png`});
      }
      await organizer.waitFor({state:'hidden'});
      await deletionNotice.waitFor({state:'detached',timeout:6500});
      assert.deepEqual(unwrap(await call('notes.search',{query:''})).items,[]);
      assert.deepEqual(errors,[]);console.log('NOTE_CATALOG_PASS: collection management, narrow batch controls, mixed memberships, confirmed bulk deletion and preserved selection on cancel');return;
    }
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
          await page.getByRole('button',{name:'问题与批注',exact:true}).click();await page.getByRole('button',{name:'添加整图问题',exact:true}).click();
          await page.getByRole('button',{name:'问题与批注',exact:true}).click();await page.getByRole('button',{name:'添加整图批注',exact:true}).click();
          const hint=page.locator('.material-text-validation'),input=page.getByRole('textbox',{name:'问题（整张图片）',exact:true});
          assert.equal(await input.getAttribute('aria-invalid'),'true');assert.equal(await page.getByLabel('切换问题或批注',{exact:true}).locator('option').count(),1);
          const warningBounds=await hint.boundingBox(),inputBounds=await input.boundingBox();assert.ok(warningBounds.y+warningBounds.height<=inputBounds.y,'validation must appear beside the affected input, above its text area');
          const remove=page.getByRole('button',{name:'删除这条问题',exact:true});assert.equal(await remove.locator('svg').count(),1);
          await page.screenshot({path:'.cache/material-validation-layout.png'});
        }
        await page.getByRole('textbox',{name:'问题（整张图片）',exact:true}).fill(text);
      }
      await editQuestion('立即新建也要保留');await page.getByRole('button',{name:'笔记',exact:true}).click();await page.getByRole('button',{name:'新建笔记',exact:true}).click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即新建也要保留');
      await editQuestion('立即打开笔记也要保留');await page.getByRole('button',{name:'笔记',exact:true}).click();await page.locator('.list-item').first().click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即打开笔记也要保留');
      await editQuestion('立即切回已打开笔记也要保留');await page.getByRole('button',{name:'笔记',exact:true}).click();await page.locator('.list-item').first().click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      assert.equal(unwrap(await call('materials.get',{materialId:material.id})).annotations.items[0].text,'立即切回已打开笔记也要保留');
      await editQuestion('标注成品写入笔记');await page.getByRole('button',{name:'画笔',exact:true}).click();
      await page.locator('.konvajs-content').waitFor();const canvas=await page.locator('.konvajs-content').boundingBox();
      await page.mouse.move(canvas.x+30,canvas.y+40);await page.mouse.down();await page.mouse.move(canvas.x+100,canvas.y+80,{steps:5});await page.mouse.up();
      assert.equal(await page.locator('.material-detail .annotation-output').count(),0);
      assert.equal(await page.getByRole('checkbox',{name:'选择素材 1',exact:true}).count(),0,'the previewed material can be used without entering batch selection');
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();
      const writeMenu=page.getByRole('menu',{name:'写入笔记',exact:true});await writeMenu.waitFor();
      assert.equal(await page.locator('.basket-footer>.actions>button').count(),1,'the footer has a grouping icon beside the unified write menu');
      const menuBounds=await writeMenu.boundingBox(),triggerBounds=await page.getByRole('button',{name:'写入笔记',exact:true}).boundingBox();
      assert.ok(menuBounds.y>=0&&menuBounds.y+menuBounds.height<triggerBounds.y,'the menu opens above the footer');
      await page.screenshot({path:'.cache/material-write-menu.png'});
      await page.keyboard.press('ArrowDown');assert.equal(await page.getByRole('menuitem',{name:'加入笔记',exact:true}).evaluate(node=>node===document.activeElement),true);
      await page.keyboard.press('Escape');await writeMenu.waitFor({state:'hidden'});
      assert.equal(await page.getByRole('button',{name:'写入笔记',exact:true}).evaluate(node=>node===document.activeElement),true);
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();await page.locator('.basket-heading h1').click();await writeMenu.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();
      await page.getByRole('menuitem',{name:'写入新笔记',exact:true}).click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      await page.waitForFunction(()=>{const image=document.querySelector('.attachments img');return image?.complete&&image.naturalWidth>0});
      await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
      const latest=unwrap(await call('notes.search',{query:'截图笔记'})).items[0];
      const note=unwrap(await call('notes.read',{noteId:latest.id}));assert.equal(note.images[0].kind,'rendered');assert.match(note.bodyMarkdown,/标注成品写入笔记/);
      assert.equal(unwrap(await call('inspectAsset',{assetId:material.originalAssetId})).kind,'original');
      const unusedMaterial=unwrap(await call('basket.list',{usage:'unused'})).items[0];
      if(!await page.getByRole('textbox',{name:'搜索笔记',exact:true}).isVisible()) await page.getByRole('button',{name:'搜索笔记',exact:true}).click();
      await page.getByRole('textbox',{name:'搜索笔记',exact:true}).fill('学习笔记');
      await page.locator('.list-item[title="学习笔记"]').click();
      await page.waitForFunction(()=>document.querySelector('.file-tab.active [role=tab]')?.textContent==='学习笔记'&&document.querySelector('.cm-content')?.getAttribute('contenteditable')==='true');
      await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+End');await page.keyboard.type('\n\n已有笔记的未保存修改');
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.getByRole('button',{name:'图片素材 2',exact:true}).click();
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();
      await page.getByRole('menuitem',{name:'加入笔记',exact:true}).click();
      const picker=page.getByRole('dialog',{name:'加入笔记',exact:true});await picker.waitFor();
      assert.equal(await page.getByRole('textbox',{name:'查找目标笔记',exact:true}).evaluate(node=>node===document.activeElement),true);
      await picker.getByRole('button',{name:'加载更多',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.material-target-list button[aria-label]').length>30);
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:860});
        const layout=await picker.evaluate(node=>({width:node.clientWidth,content:node.scrollWidth,right:node.getBoundingClientRect().right,left:node.getBoundingClientRect().left,viewport:innerWidth}));
        assert.ok(layout.content<=layout.width&&layout.left>=0&&layout.right<=layout.viewport,'note picker fits the viewport without overflowing');
        await page.screenshot({path:`.cache/material-note-picker-${width}.png`});
      }
      await page.keyboard.press('Escape');await picker.waitFor({state:'hidden'});
      assert.equal(await page.getByRole('button',{name:'写入笔记',exact:true}).evaluate(node=>node===document.activeElement),true,'Escape returns focus to the material action');
      await page.getByRole('button',{name:'写入笔记',exact:true}).click();
      await page.getByRole('menuitem',{name:'加入笔记',exact:true}).click();
      await page.getByRole('button',{name:'当前笔记：学习笔记',exact:true}).click();
      const materialConfirmation=page.getByRole('alertdialog',{name:'加入这篇笔记？',exact:true});await materialConfirmation.waitFor();
      assert.ok((await materialConfirmation.textContent()).includes('学习笔记'));
      assert.ok((await materialConfirmation.textContent()).includes('1 项素材'));
      assert.ok(!(await page.locator('.cm-content').textContent()).includes(unusedMaterial.originalAssetId),'selecting a note does not insert before confirmation');
      await page.screenshot({path:'.cache/material-add-confirm.png'});
      await page.keyboard.press('Escape');await materialConfirmation.waitFor({state:'hidden'});
      assert.ok(await picker.isVisible(),'Escape returns to the target picker');
      assert.equal(await page.getByRole('button',{name:'当前笔记：学习笔记',exact:true}).evaluate(node=>node===document.activeElement),true);
      await page.getByRole('button',{name:'当前笔记：学习笔记',exact:true}).click();
      await page.getByRole('button',{name:'确认加入',exact:true}).click();
      await page.getByRole('region',{name:'素材篮',exact:true}).waitFor({state:'hidden'});
      await page.waitForFunction(id=>document.querySelector('.cm-content')?.textContent.includes(id),unusedMaterial.originalAssetId);
      assert.ok((await page.locator('.cm-content').textContent()).includes('已有笔记的未保存修改'));
      assert.ok(!unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown.includes(unusedMaterial.originalAssetId),'manual mode keeps disk unchanged until Save');
      await page.getByRole('button',{name:'撤销编排',exact:true}).click();
      assert.ok(!(await page.locator('.cm-content').textContent()).includes(unusedMaterial.originalAssetId));
      assert.ok((await page.locator('.cm-content').textContent()).includes('已有笔记的未保存修改'));
      await page.getByRole('button',{name:'重做编排',exact:true}).click();await page.getByRole('button',{name:'保存',exact:true}).click();
      await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
      const appended=unwrap(await call('notes.read',{noteId:saved.noteId}));assert.ok(appended.bodyMarkdown.includes(unusedMaterial.originalAssetId));assert.equal(appended.title,'学习笔记');
      assert.equal(unwrap(await call('materials.get',{materialId:unusedMaterial.id})).used,true,'saving the old note updates material usage');
      await page.screenshot({path:'.cache/workspace-regression.png'});assert.deepEqual(errors,[]);
      console.log('CROSS_FEATURE_PASS: 61-note search, annotation flushing, preview-only creation, existing-note insertion, target pagination/Escape/responsive layout, undo/redo and usage');return;
    }
    if(process.env.INKNOTE_MATERIAL_COLLECTIONS==='1') {
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.locator('.material-card').nth(1).waitFor();
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:width===940?640:860});
        const search=await page.getByRole('textbox',{name:'搜索素材',exact:true}).boundingBox(),filter=await page.getByRole('button',{name:'筛选素材',exact:true}).boundingBox(),more=await page.getByRole('button',{name:'素材集操作',exact:true}).boundingBox();
        const importImage=await page.getByRole('button',{name:'导入图片',exact:true}).boundingBox(),paste=await page.getByRole('button',{name:'粘贴图片',exact:true}).boundingBox(),refresh=await page.getByRole('button',{name:'刷新',exact:true}).boundingBox();
        assert.ok(Math.abs(search.y+search.height/2-filter.y-filter.height/2)<2&&Math.abs(filter.y+filter.height/2-more.y-more.height/2)<2,'search, unified filter and collection actions share one row');
        assert.equal(await page.getByLabel('素材查看范围',{exact:true}).count(),0,'filter fields are disclosed on demand');
        assert.ok([importImage,paste].every(button=>Math.abs(button.y+button.height/2-refresh.y-refresh.height/2)<2),'import, paste and refresh share one row');
        assert.ok(importImage.x+importImage.width<paste.x&&paste.x+paste.width<refresh.x,'refresh stays at the right edge of the actions');
        assert.ok(await page.locator('.sidebar-basket-content').evaluate(n=>n.scrollWidth<=n.clientWidth),'compact material filters fit the sidebar');
        assert.ok((await page.locator('.material-list').boundingBox()).y<240,'the directory starts higher without permanent filter rows');
        await page.screenshot({path:'.cache/material-compact-filters-'+width+'.png'});
      }
      await page.getByRole('button',{name:'素材集操作',exact:true}).click();await page.getByRole('menuitem',{name:'新建素材集',exact:true}).click();
      await page.getByRole('textbox',{name:'素材集名称',exact:true}).fill('课程图片');await page.getByRole('textbox',{name:'素材集名称',exact:true}).press('Enter');
      await page.getByRole('alertdialog').waitFor({state:'hidden',timeout:3000});
      const course=unwrap(await call('materialCollections.list',{}))[0],review=unwrap(await call('materialCollections.create',{name:'复习'}));
      await page.getByRole('button',{name:'刷新',exact:true}).click();
      await page.getByRole('button',{name:'图片素材 1',exact:true}).click();
      const namedMaterial=unwrap(await call('materials.search',{query:'图片素材 1'})).items[0],longCaption='微积分课堂截图 · 极限与连续的图像分析、推导过程及重点说明 '.repeat(2).trim();
      unwrap(await call('materials.rename',{materialId:namedMaterial.id,expectedName:namedMaterial.name,name:longCaption}));
      await page.getByRole('button',{name:'设置素材集',exact:true}).click();assert.equal(await page.locator('.collection-selection-caption').textContent(),longCaption);
      await assertMembershipLayout(page,'material-membership-long-name');await page.getByRole('button',{name:'取消',exact:true}).click();
      unwrap(await call('materials.rename',{materialId:namedMaterial.id,expectedName:longCaption,name:namedMaterial.name}));
      await page.getByRole('button',{name:'设置素材集',exact:true}).click();
      await assertMembershipLayout(page,'material-membership-aligned');
      await page.getByRole('checkbox',{name:'归属素材集：课程图片',exact:true}).check();await page.getByRole('button',{name:'应用归属',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
      await page.locator('.sidebar-header').getByRole('button',{name:'批量选择',exact:true}).click();
      await page.locator('.select-page input').check();await page.getByRole('button',{name:'设置素材集',exact:true}).click();
      assert.equal(await page.getByRole('checkbox',{name:'归属素材集：课程图片',exact:true}).evaluate(n=>n.indeterminate),true);
      await assertMembershipLayout(page,'material-membership-mixed');
      await page.getByRole('checkbox',{name:'归属素材集：复习',exact:true}).check();await page.getByRole('button',{name:'应用归属',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
      await setMaterialScope(course.id);await page.locator('.material-card').nth(1).waitFor({state:'hidden'});
      await page.getByRole('textbox',{name:'搜索素材',exact:true}).fill('找不到的内容');await page.locator('.material-list .empty').waitFor();
      await page.getByRole('button',{name:'清空筛选',exact:true}).click();await page.locator('.material-card').waitFor();assert.equal(await getMaterialScope(),course.id);
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:width===940?640:860});await openMaterialFilter();await page.getByRole('radio',{name:'采集日期：自定义',exact:true}).check();
        const bounds=await page.locator('.material-filter-panel').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width);
        const panelStyle=await page.locator('.material-filter-panel').evaluate(node=>({titleSize:parseFloat(getComputedStyle(node.querySelector('h2')).fontSize),footerPadding:parseFloat(getComputedStyle(node.querySelector('footer')).paddingBottom),letterSpacing:getComputedStyle(node.querySelector('footer')).letterSpacing}));
        assert.ok(panelStyle.titleSize>=15&&panelStyle.footerPadding<=12&&panelStyle.letterSpacing==='normal','filter panel typography and spacing do not inherit sidebar rules');
        await assertTextContrast(page,'.material-filter-panel h2,.material-filter-panel legend,.material-status-segments span,.material-date-options span');
        const apply=await page.getByRole('button',{name:'应用筛选',exact:true}).boundingBox();assert.ok(apply.y+apply.height<=bounds.y+bounds.height,'filter actions stay fully visible in a short window');
        assert.ok(await page.locator('.sidebar-basket-content').evaluate(n=>n.scrollWidth<=n.clientWidth));
        assert.ok(await page.locator('.material-filter-panel').evaluate(n=>n.scrollWidth<=n.clientWidth));
        await page.screenshot({path:'.cache/material-collections-'+width+'.png'});await page.keyboard.press('Escape');
      }
      await openMaterialFilter();await page.getByRole('radio',{name:'采集日期：自定义',exact:true}).check();await page.getByLabel('采集开始日期',{exact:true}).fill('2099-01-01');await page.getByRole('button',{name:'应用筛选',exact:true}).click();await page.locator('.material-list .empty').waitFor();
      await page.getByRole('button',{name:'清空筛选',exact:true}).click();await page.locator('.material-card').waitFor();
      await page.getByRole('button',{name:'笔记',exact:true}).click();await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.locator('.material-card').waitFor();assert.equal(await getMaterialScope(),course.id);
      await page.getByRole('button',{name:'素材集操作',exact:true}).click();await page.getByRole('menuitem',{name:'管理素材集',exact:true}).click();await page.getByRole('button',{name:'重命名素材集：课程图片',exact:true}).click();await page.getByRole('textbox',{name:'素材集名称',exact:true}).fill('课堂');await page.getByRole('button',{name:'保存名称',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});
      await page.getByRole('button',{name:'删除素材集：课堂',exact:true}).click();await page.getByRole('button',{name:'删除素材集',exact:true}).click();await page.getByRole('alertdialog').waitFor({state:'hidden'});await page.getByRole('button',{name:'完成管理',exact:true}).click();
      assert.equal(await getMaterialScope(),'all');assert.equal(await page.locator('.material-card').count(),2);
      assert.equal(unwrap(await call('materialCollections.list',{})).find(g=>g.id===review.id).materialCount,2);
      await page.reload();await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.locator('.material-card').nth(1).waitFor();assert.equal(await getMaterialScope(),'all');assert.deepEqual(errors,[]);
      await checkManyCollections('素材集');
      console.log('MATERIAL_COLLECTIONS_PASS: group CRUD, mixed membership, intersection filters, dates, persistence and responsive layout');return;
    }
    if(process.env.INKNOTE_MATERIAL_CATALOG==='1') {
      const originalMaterials=unwrap(await call('basket.list',{usage:'all'})).items;
      const directoryWidth=await page.locator('.sidebar-panel').evaluate(node=>node.getBoundingClientRect().width);
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();
      await page.locator('.material-card').nth(1).waitFor();
      assert.equal(await page.locator('.sidebar .material-list').count(),1,'the material directory uses the note sidebar');
      assert.equal(await page.locator('.workspace .material-list').count(),0,'the workspace has no second directory');
      assert.equal(await page.getByLabel('笔记列表',{exact:true}).count(),0,'note and material lists are mutually exclusive');
      assert.equal(await page.locator('.sidebar-panel').evaluate(node=>node.getBoundingClientRect().width),directoryWidth);
      await page.getByRole('button',{name:'粘贴图片',exact:true}).click();
      const clipboardNotice=page.locator('.basket-overlay .inline-notice[role=status]');await clipboardNotice.waitFor();
      assert.ok((await clipboardNotice.textContent()).includes('剪贴板没有图片，请先复制图片'));
      assert.equal(await clipboardNotice.getAttribute('aria-label'),'提示','an empty clipboard uses informational feedback');
      assert.equal(await page.locator('.basket-overlay .inline-notice[role=alert]').count(),0,'an empty clipboard is a normal hint, not an error');
      await page.screenshot({path:'.cache/clipboard-empty-feedback.png'});
      await clipboardNotice.getByRole('button',{name:'关闭提示',exact:true}).click();await clipboardNotice.waitFor({state:'hidden'});
      for(const mode of ['unknown','native']){
        await page.evaluate(mode=>{window.clipboardFailureMode=mode},mode);await page.getByRole('button',{name:'粘贴图片',exact:true}).click();
        const feedback=page.getByRole('alertdialog',{name:'操作未完成',exact:true});await feedback.waitFor({timeout:2000});
        assert.ok(!(await feedback.textContent()).includes(mode==='unknown'?'FUTURE_CLIPBOARD_FAILURE':'SQLITE_ERROR'));
        assert.ok(await feedback.evaluate(node=>{const box=node.getBoundingClientRect();return node.matches(':modal')&&Math.abs(box.left+box.width/2-innerWidth/2)<1&&Math.abs(box.top+box.height/2-innerHeight/2)<1;}));
        const dismiss=feedback.getByRole('button',{name:'知道了',exact:true});
        assert.ok(await dismiss.evaluate(node=>node===document.activeElement));
        if(mode==='unknown') await page.keyboard.press('Escape');else await dismiss.click();
        await feedback.waitFor({state:'hidden'});
        assert.ok(await page.getByRole('button',{name:'粘贴图片',exact:true}).evaluate(node=>node===document.activeElement));
        assert.equal(await page.locator('.material-card').count(),2,'clipboard failures preserve existing materials');
      }
      await page.evaluate(()=>{window.clipboardFailureMode='empty'});
      const renameFirst=page.locator(`[data-material-id="${originalMaterials[0].id}"]`).getByRole('button',{name:'重命名素材',exact:true});
      await renameFirst.click();
      const nameInput=page.getByRole('textbox',{name:'素材名称',exact:true});await nameInput.waitFor();
      assert.equal(await nameInput.evaluate(node=>node===document.activeElement),true);
      await nameInput.fill('  ');await page.getByRole('button',{name:'保存名称',exact:true}).click();
      const errorPopup=page.getByRole('alertdialog',{name:'操作未完成',exact:true});
      assert.ok((await errorPopup.textContent()).includes('素材名称需为'));
      await page.keyboard.press('Escape');await errorPopup.waitFor({state:'hidden'});
      assert.ok(await page.getByRole('alertdialog',{name:'重命名素材',exact:true}).isVisible());
      assert.equal(await nameInput.evaluate(node=>node===document.activeElement),true);
      await page.keyboard.press('Escape');await page.getByRole('alertdialog',{name:'重命名素材',exact:true}).waitFor({state:'hidden'});
      assert.equal(await page.getByRole('button',{name:'图片素材 1',exact:true}).count(),1,'cancel keeps the default name');
      const customMaterialName='高等数学课堂 · 微分与积分的图像整理及重点批注 '.repeat(2).trim();
      await renameFirst.click();await nameInput.fill(customMaterialName);await nameInput.press('Enter');
      await page.getByRole('alertdialog').waitFor({state:'hidden'});
      await page.getByRole('button',{name:customMaterialName,exact:true}).waitFor();
      const renamedMaterial=unwrap(await call('basket.list',{usage:'all'})).items[0];assert.equal(renamedMaterial.name,customMaterialName);
      await page.reload();await page.getByRole('button',{name:'打开素材篮',exact:true}).click();
      await page.getByRole('button',{name:customMaterialName,exact:true}).waitFor();
      const help=page.locator('.basket-guide');await help.locator('summary').click();assert.equal(await help.getAttribute('open'),'');
      await help.locator('p').click();assert.equal(await help.getAttribute('open'),'');
      await page.locator('.basket-heading h1').click();assert.equal(await help.getAttribute('open'),null);
      await help.locator('summary').click();await page.keyboard.press('Escape');assert.equal(await help.getAttribute('open'),null);
      assert.equal(await help.locator('summary').evaluate(node=>node===document.activeElement),true);
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('.material-thumbnail img')).length===2&&Array.from(document.querySelectorAll('.material-thumbnail img')).every(image=>image.complete&&image.naturalWidth>0));
      assert.equal(await page.getByRole('button',{name:'写入笔记',exact:true}).count(),0);
      await page.screenshot({path:'.cache/basket-directory.png'});
      await page.locator(`[data-material-id="${originalMaterials[0].id}"] .material-thumbnail-open`).click();await page.locator('.annotation-viewport canvas').first().waitFor();
      await help.locator('summary').click();
      const usageHint=await help.locator('p').boundingBox(),workspaceBounds=await page.locator('.workspace').boundingBox();
      assert.ok(usageHint.x>=workspaceBounds.x&&usageHint.x+usageHint.width<=workspaceBounds.x+workspaceBounds.width,'long names do not move usage help outside the workspace');
      await page.keyboard.press('Escape');
      const editorWidth=await page.locator('.material-detail').evaluate(node=>node.getBoundingClientRect().width);
      await page.getByRole('button',{name:'收起侧栏',exact:true}).click();
      await page.locator('.sidebar .material-list').waitFor({state:'hidden'});
      assert.ok(await page.locator('.material-editor').isVisible(),'collapsing the shared sidebar preserves the image editor');
      await page.waitForFunction(width=>document.querySelector('.material-detail').getBoundingClientRect().width>width+150,editorWidth);
      await page.getByRole('button',{name:'打开素材篮',exact:true}).click();await page.locator('.sidebar .material-list').waitFor();
      assert.equal(await page.getByRole('group',{name:'标注工具',exact:true}).count(),1,'editing tools have their own visual and accessible group');
      assert.equal(await page.getByRole('group',{name:'标注历史',exact:true}).count(),1,'undo and redo form a separate group');
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:860});
        await page.getByRole('button',{name:'画笔',exact:true}).click();
        await page.waitForFunction(()=>document.querySelector('.material-annotation-toolbar [aria-label="画笔"]')?.getAttribute('aria-pressed')==='true');
        const toolbar=await page.locator('.material-annotation-toolbar').evaluate(node=>{
          const history=node.querySelector('.annotation-history').getBoundingClientRect(),tools=node.querySelector('.annotation-tool-set').getBoundingClientRect();
          const controls=Array.from(node.querySelectorAll('.annotation-tool-set>button,.annotation-more>button,.annotation-history>button')).map(button=>button.getBoundingClientRect());
          return {fits:node.scrollWidth<=node.clientWidth,sameRow:Math.abs(history.top-tools.top)<2,minHeight:Math.min(...controls.map(rect=>rect.height)),minWidth:Math.min(...controls.map(rect=>rect.width)),selected:node.querySelectorAll('.annotation-tool-set [aria-pressed=true]').length};
        });
        assert.ok(toolbar.fits&&toolbar.sameRow&&toolbar.minHeight>=28&&toolbar.minWidth>=28,'editing tools align, remain usable and fit the pane at each viewport size');
        const saveStatus=await page.getByLabel('标注保存状态',{exact:true}).evaluate(node=>{
          const status=node.getBoundingClientRect(),zoom=node.closest('.annotation-toolbar-options').querySelector('.annotation-zoom-control').getBoundingClientRect();
          return {sameRow:Math.abs(status.y+status.height/2-zoom.y-zoom.height/2)<2,inToolbar:Boolean(node.closest('.material-annotation-toolbar'))};
        });
        assert.ok(saveStatus.sameRow&&saveStatus.inToolbar,'save feedback shares the zoom row without a separate heading');
        assert.equal(await page.locator('.material-editor>.pane-label').count(),0);
        assert.equal(toolbar.selected,1,'only the current drawing tool is selected');
        await page.screenshot({path:`.cache/material-toolbar-${width}.png`});
        await page.getByRole('button',{name:'问题与批注',exact:true}).click();
        const textMenu=await page.getByRole('group',{name:'问题与批注操作',exact:true}).boundingBox(),pane=await page.locator('.material-detail').boundingBox();
        assert.ok(textMenu.x>=pane.x&&textMenu.x+textMenu.width<=pane.x+pane.width,'the text actions menu is not clipped by the detail pane');
        await page.screenshot({path:`.cache/material-text-menu-${width}.png`});await page.keyboard.press('Escape');
        assert.equal(await page.getByRole('group',{name:'问题与批注操作',exact:true}).count(),0);
        await page.getByRole('button',{name:'移动',exact:true}).click();
      }
      await page.setViewportSize({width:1280,height:860});
      const detail=page.locator('.material-detail');await detail.getByRole('button',{name:'画笔',exact:true}).click();
      const drawing=await detail.locator('.annotation-viewport canvas').first().boundingBox();
      await page.mouse.move(drawing.x+20,drawing.y+20);await page.mouse.down();await page.mouse.move(drawing.x+90,drawing.y+60,{steps:5});await page.mouse.up();
      const history=page.getByRole('group',{name:'标注历史',exact:true});await history.getByRole('button',{name:'撤销',exact:true}).click();
      await history.getByRole('button',{name:'重做',exact:true}).click();assert.equal(await history.getByRole('button',{name:'撤销',exact:true}).isEnabled(),true);
      await history.getByRole('button',{name:'撤销',exact:true}).click();
      await detail.getByRole('button',{name:'问题与批注',exact:true}).click();await page.getByRole('group',{name:'问题与批注操作',exact:true}).getByRole('button',{name:'区域批注',exact:true}).click();
      assert.equal(await detail.getByRole('button',{name:'问题与批注',exact:true}).getAttribute('aria-pressed'),'true');
      assert.equal(await detail.getByRole('button',{name:'问题与批注',exact:true}).evaluate(node=>node===document.activeElement),true);
      await detail.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('group',{name:'更多标注工具',exact:true}).getByRole('button',{name:'裁剪范围',exact:true}).click();
      await detail.getByRole('button',{name:'移动',exact:true}).click();await detail.getByRole('button',{name:'更多',exact:true}).click();
      assert.equal(await page.getByRole('group',{name:'更多标注工具',exact:true}).getByRole('button',{name:'删除标注',exact:true}).isDisabled(),true);
      await page.keyboard.press('Escape');assert.equal(await page.getByRole('group',{name:'更多标注工具',exact:true}).count(),0);
      await openMaterialFilter();await assertThemedSelect(page,'素材查看范围','.cache/select-material-filter.png');await page.keyboard.press('Escape');
      await assertThemedSelect(page,'画布缩放','.cache/select-canvas-zoom.png');
      assert.equal(await page.getByRole('combobox',{name:'笔记中的图片',exact:true}).count(),0);
      for(const width of [940,1280,1920]){
        await page.setViewportSize({width,height:860});
        const frame=await page.locator('.material-detail .annotation-viewport').evaluate(node=>{
          const canvas=node.querySelector('.konvajs-content'),bounds=node.getBoundingClientRect(),picture=canvas.getBoundingClientRect();
          return {frame:bounds.width,picture:picture.width};
        });
        assert.ok(frame.frame-frame.picture<=3,'material editor background must fit the picture instead of stretching to the panel width');
      }
      await page.setViewportSize({width:1280,height:860});
      for(const zoom of ['0.25','1','1.5']){
        await page.getByLabel('画布缩放',{exact:true}).selectOption(zoom);
        const frame=await page.locator('.material-detail .annotation-viewport').evaluate(node=>({frame:node.getBoundingClientRect().width,picture:node.querySelector('.konvajs-content').getBoundingClientRect().width}));
        assert.ok(frame.frame-frame.picture<=3,'material frame follows the canvas zoom');
      }
      await page.getByLabel('画布缩放',{exact:true}).selectOption('1');
      const selectionToggle=page.locator('.sidebar-header').getByRole('button',{name:'批量选择',exact:true});
      for(const width of [940,1280,1920]){
        const height=width===940?640:860;await page.setViewportSize({width,height});
        assert.ok(await page.locator('.basket-content').evaluate(node=>node.scrollWidth<=node.clientWidth),'basket panes must fit the window');
        assert.ok(await page.locator('.sidebar-basket-content').evaluate(node=>node.scrollWidth<=node.clientWidth),'the compact material controls fit the shared sidebar');
        assert.ok(await page.locator('.material-card').first().evaluate(node=>node.scrollWidth<=node.clientWidth),'long names stay inside the sidebar card');
        assert.equal(await page.locator('.material-list input[type=checkbox]').count(),0);
        await selectionToggle.click();
        assert.ok(await page.locator('.material-card-title').first().evaluate(node=>{
          const input=node.querySelector('input').getBoundingClientRect(),name=node.querySelector('.quiet').getBoundingClientRect();return Math.abs(input.y+input.height/2-name.y-name.height/2)<2;
        }),'material names remain aligned with their selection checkbox');
        await selectionToggle.click();
        assert.ok(await page.locator('.basket-heading').evaluate(node=>node.scrollWidth<=node.clientWidth),'long names stay inside the detail heading');
        const rightPane=await page.locator('.basket-content').evaluate(node=>({width:node.getBoundingClientRect().width,detail:node.querySelector('.material-detail').getBoundingClientRect().width}));
        assert.ok(Math.abs(rightPane.width-rightPane.detail)<2,'the material editor occupies the full workspace width');
        const detailLayout=await page.locator('.material-detail').evaluate(node=>{
          const image=node.querySelector('.material-visual').getBoundingClientRect();
          const frame=node.querySelector('.annotation-viewport').getBoundingClientRect(),editor=node.querySelector('.material-editor').getBoundingClientRect();
          const style=getComputedStyle(node),host=node.getBoundingClientRect(),contentCenter=host.left+parseFloat(style.paddingLeft)+(node.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))/2;
          return {image:{right:image.right,top:image.top,bottom:image.bottom},empty:!node.querySelector('.annotation-text-composer'),frameCenter:frame.left+frame.width/2,editorCenter:editor.left+editor.width/2,contentCenter};
        });
        assert.ok(detailLayout.empty,'the unused text editor does not occupy a separate empty card');
        assert.ok(Math.abs(detailLayout.editorCenter-detailLayout.contentCenter)<2,'the editor occupies a centered column in the detail pane');
        assert.ok(Math.abs(detailLayout.frameCenter-detailLayout.editorCenter)<2,'the image is centered without stretching its background');
        const footer=await page.locator('.basket-footer').boundingBox();assert.ok(footer.y+footer.height<=height);
        await page.screenshot({path:`.cache/basket-workspace-${width}.png`});
      }
      await page.setViewportSize({width:1280,height:860});
      await openMaterialFilter();assert.deepEqual(await page.locator('.material-status-segments span').allTextContents(),['全部','未使用','已使用']);await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'问题与批注',exact:true}).click();await page.getByRole('button',{name:'添加整图问题',exact:true}).click();await page.getByLabel('问题（整张图片）',{exact:true}).fill('调整窗口宽度后，问题仍保留在图片下方。');
      for(const width of [1920,940,1280]){
        await page.setViewportSize({width,height:860});
        const stacked=await page.locator('.material-detail').evaluate(node=>{
          const visual=node.querySelector('.material-visual').getBoundingClientRect(),text=node.querySelector('.annotation-text-composer').getBoundingClientRect();
          return text.top>=visual.bottom;
        });
        assert.equal(stacked,true,'populated questions stay below the canvas after resizing');
        assert.equal(await page.getByLabel('问题（整张图片）',{exact:true}).inputValue(),'调整窗口宽度后，问题仍保留在图片下方。');
        if(width===1920)await page.screenshot({path:'.cache/material-centered-question.png'});
      }
      await page.getByRole('button',{name:'删除这条问题',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.material-detail [aria-label="标注保存状态"]')?.textContent==='已保存');
      await page.locator(`[data-material-id="${originalMaterials[1].id}"] .material-thumbnail-open`).click();
      await page.getByLabel('画布缩放',{exact:true}).selectOption('1.5');
      await page.waitForFunction(()=>parseFloat(document.querySelector('.material-detail .konvajs-content')?.style.width)>2000);
      const largeFrame=await page.locator('.material-detail .annotation-viewport').evaluate(node=>({overflow:node.scrollWidth>node.clientWidth,width:node.getBoundingClientRect().width,parent:node.parentElement.getBoundingClientRect().width}));
      assert.equal(largeFrame.overflow,true,'large zoomed material retains horizontal scrolling');assert.ok(largeFrame.width<=largeFrame.parent+1);
      await page.locator(`[data-material-id="${originalMaterials[0].id}"] .material-thumbnail-open`).click();await page.locator('.annotation-viewport canvas').first().waitFor();
      const used=page.locator('.material-card').filter({has:page.locator('.material-usage.used')});
      const unused=page.locator('.material-card').filter({has:page.locator('.material-usage.unused')});
      assert.equal(await used.getByRole('button',{name:'删除素材',exact:true}).isDisabled(),true);
      assert.equal(await page.locator('.material-list input[type=checkbox]').count(),0);
      await selectionToggle.click();
      await page.locator('.select-page input').check();assert.equal(await page.getByRole('button',{name:'删除所选',exact:true}).isDisabled(),true);
      await page.getByRole('button',{name:'取消选择',exact:true}).click();
      assert.equal(await page.locator('.material-list input[type=checkbox]').count(),0);
      assert.equal(await page.getByRole('button',{name:'写入笔记',exact:true}).count(),1,'the current preview remains usable after leaving batch selection');
      await selectionToggle.click();await page.locator('.select-page input').check();
      await page.screenshot({path:'.cache/material-usage.png'});
      await unused.getByRole('button',{name:'删除素材',exact:true}).click();
      await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.locator('.material-card').count(),2);
      await unused.getByRole('button',{name:'删除素材',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('.material-card').length===1&&!document.querySelector('[role=alertdialog]'));
      const notice=page.locator('.basket-overlay .inline-notice[role=status]'), close=notice.getByRole('button',{name:'关闭提示',exact:true});
      const before=await notice.boundingBox(), closeBox=await close.boundingBox();
      assert.ok(before.height<=34);
      assert.equal(await notice.evaluate(node=>node.classList.contains('deletion')),true);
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
      assert.equal(await notice.count(),0);
      await setMaterialUsage('unused');await page.locator('.material-list .empty').waitFor();
      await setMaterialUsage('used');await page.locator('.material-card').waitFor();
      const note=unwrap(await call('notes.read',{noteId:saved.noteId}));unwrap(await call('notes.remove',{noteId:saved.noteId,expectedUpdatedAt:note.updatedAt}));
      await page.getByRole('button',{name:'刷新',exact:true}).click();await page.locator('.material-list .empty').waitFor();
      await setMaterialUsage('unused');await page.locator('.material-card').waitFor();
      assert.equal(await page.getByRole('button',{name:'删除素材',exact:true}).isEnabled(),true);
      await page.locator('.select-page input').check();await page.getByRole('button',{name:'删除所选',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
      await page.locator('.material-list .empty').waitFor();assert.deepEqual(unwrap(await call('basket.list',{usage:'all'})).items,[]);assert.deepEqual(errors,[]);
      await notice.waitFor({state:'hidden',timeout:7000});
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
      const searchField=page.getByRole('textbox',{name:'搜索笔记',exact:true});
      await page.locator('.sidebar-panel-title').click();
      const restingSearch=await page.locator('.sidebar-search').boundingBox();
      const restingBorder=await page.locator('.sidebar-search').evaluate(node=>getComputedStyle(node).borderColor);
      await searchField.click();await page.screenshot({path:'.cache/sidebar-search-focus.png'});
      const searchFocus=await searchField.evaluate(node=>{
        const style=getComputedStyle(node),frame=node.parentElement.getBoundingClientRect();
        return {innerOutline:style.outlineStyle==='none'?0:parseFloat(style.outlineWidth),width:frame.width,height:frame.height};
      });
      assert.equal(searchFocus.innerOutline,0,'the composite search field must not gain a second rectangular outline around its inner input');
      assert.equal(searchFocus.width,restingSearch.width);assert.equal(searchFocus.height,restingSearch.height);
      await page.getByRole('button',{name:'收起侧栏',exact:true}).focus();await page.keyboard.press('Tab');
      assert.equal(await searchField.evaluate(node=>node===document.activeElement),true);
      assert.notEqual(await page.locator('.sidebar-search').evaluate(node=>getComputedStyle(node).borderColor),restingBorder,'keyboard focus remains visible on the outer search field');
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
      await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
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
      const images = [];
      for (const [alt,width,height,extension] of [['横向预览',1600,900,'png'],['纵向预览',500,1500,'jpg']]) {
        const bytes = await require('sharp')({create:{width,height,channels:3,background:'#789d82'}}).toFormat(extension === 'jpg' ? 'jpeg' : 'png').toBuffer();
        const image = unwrap(await call('importCaptured',{importId:randomUUID(),bytes,source:{}}));
        images.push(`![${alt}](../assets/${image.asset.assetId}.${extension})`);
      }
      await page.locator('.cm-content').press('ControlOrMeta+End');
      await page.keyboard.insertText('\n\n'+images.join('\n\n'));
      const previewImage = alt => page.locator('.preview img').filter({visible:true}).and(page.getByAltText(alt,{exact:true}));
      const imageSize = async alt => {
        const img = previewImage(alt);
        await img.evaluate(node => node.decode());
        return img.evaluate(node => ({width:node.clientWidth,height:node.clientHeight,ratio:node.naturalWidth/node.naturalHeight}));
      };
      const splitSizes = await Promise.all(['横向预览','纵向预览'].map(imageSize));
      await page.getByRole('button',{name:'笔记预览',exact:true}).click();
      for (const [width,height] of [[1920,1080],[940,640]]) {
        await page.setViewportSize({width,height});
        for (const alt of ['校验图片','横向预览','纵向预览']) {
          const fit = await previewImage(alt).evaluate(async image => {
            await image.decode();
            const blockWidth = image.closest('.composition-block').clientWidth;
            return {
              width: image.clientWidth, height: image.clientHeight, ratio: image.naturalWidth / image.naturalHeight,
              expectedWidth: Math.min(image.naturalWidth, blockWidth - (image.offsetWidth - image.clientWidth)),
            };
          });
          assert.ok(Math.abs(fit.width - fit.expectedWidth) <= 1, `${alt} fits the note width at ${width} × ${height}: ${JSON.stringify(fit)}`);
          assert.ok(Math.abs(fit.height - fit.width / fit.ratio) <= 1, `${alt} preserves its aspect ratio`);
          assert.ok(await previewImage(alt).evaluate(node => {
            const image = node.getBoundingClientRect(), block = node.closest('.composition-block').getBoundingClientRect();
            return Math.abs(image.x + image.width / 2 - block.x - block.width / 2) < 1;
          }), `${alt} is centered in standalone preview at ${width} × ${height}`);
        }
        assert.equal((await imageSize('校验图片')).width,320,'small images are not enlarged');
      }
      await page.setViewportSize({width:1280,height:860});
      await page.getByRole('button',{name:'分屏显示',exact:true}).click();
      assert.deepEqual(await Promise.all(['横向预览','纵向预览'].map(imageSize)),splitSizes);
      console.log('NOTE_IMAGE_LAYOUT_PASS: wide PNG and tall JPEG fit the note width without upscaling, and split-view sizes are stable');
    }
    const scrollImageBytes=await require('sharp')({create:{width:400,height:1200,channels:3,background:'#789d82'}}).png().toBuffer();
    const scrollImage=unwrap(await call('importCaptured',{importId:randomUUID(),bytes:scrollImageBytes,source:{}}));
    const scrollingNote='# 学习笔记\n\n'+Array.from({length:32},(_,index)=>`## 第 ${index+1} 节\n\n${'用不同长度的正文检验编辑与阅读时的滚动。'.repeat(index%3+2)}${index===12?`\n\n![滚动测试图片](../assets/${scrollImage.asset.assetId}.png)`:''}${index%3===0?'\n\n```js\n'+('const value = "scroll";\n'.repeat(5))+'```':''}`).join('\n\n');
    await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText(scrollingNote);await page.keyboard.press('ControlOrMeta+Home');
    await page.waitForFunction(()=>{const image=document.querySelector('.preview img[alt="滚动测试图片"]');return image?.complete&&image.naturalWidth>0});
    const scrollPositions=()=>page.evaluate(()=>{
      const source=document.querySelector('.cm-scroller'),preview=document.querySelector('.preview>article');
      return [source,preview].map(node=>({top:node.scrollTop,max:node.scrollHeight-node.clientHeight}));
    });
    const bottomGaps=()=>page.evaluate(()=>{
      const source=document.querySelector('.cm-scroller'),preview=document.querySelector('.preview>article');
      const bottomGap=(scroller,last)=>scroller.getBoundingClientRect().top+scroller.clientHeight-last.getBoundingClientRect().bottom;
      const last=preview.lastElementChild;
      return {
        editor:bottomGap(source,source.querySelector('.cm-line:last-child')),
        preview:bottomGap(preview,last),
        editorPadding:getComputedStyle(source.querySelector('.cm-content')).paddingBottom,
        previewPadding:getComputedStyle(preview).paddingBottom,
        lastMargin:getComputedStyle(last).marginBottom,
      };
    });
    const waitForScrollAgreement=()=>page.evaluate(async()=>{
      let previous,stable=0;
      for(let frame=0;frame<180;frame++){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const source=document.querySelector('.cm-scroller'),preview=document.querySelector('.preview>article');
        const current=[source,preview].map(node=>({top:node.scrollTop,max:node.scrollHeight-node.clientHeight}));
        const aligned=current.every(position=>position.max>0)&&Math.abs(current[0].top/current[0].max-current[1].top/current[1].max)<.005;
        stable=aligned&&previous&&current.every((position,index)=>Math.abs(position.top-previous[index].top)<1&&position.max===previous[index].max)?stable+1:0;
        if(stable>=6)return;
        previous=current;
      }
      throw Error('source and preview failed to reach stable synchronized positions: '+JSON.stringify(previous));
    });
    for(const width of [1280,940]){
      await page.setViewportSize({width,height:860});
      if(width===1280){
        for(const selector of ['.cm-scroller','.preview>article']){
          await page.evaluate(()=>{for(const node of document.querySelectorAll('.cm-scroller,.preview>article'))node.scrollTop=0});await waitForScrollAgreement();
          const box=await page.locator(selector).boundingBox();
          await page.mouse.move(box.x+box.width-5,box.y+12);await page.mouse.down();
          await page.mouse.move(box.x+box.width-5,box.y+132,{steps:8});await page.mouse.up();
          await page.waitForFunction(()=>document.querySelector('.cm-scroller').scrollTop>100&&document.querySelector('.preview>article').scrollTop>100,undefined,{timeout:5000});
          await waitForScrollAgreement();
        }
      }
      await page.locator('.cm-scroller').hover();await page.mouse.wheel(0,540);
      await page.waitForFunction(()=>document.querySelector('.preview>article').scrollTop>100,undefined,{timeout:5000});
      await waitForScrollAgreement();
      const before=(await scrollPositions())[0].top;
      await page.locator('.preview>article').hover();await page.mouse.wheel(0,-240);
      await page.waitForFunction(top=>document.querySelector('.cm-scroller').scrollTop<top-20,before,{timeout:5000});
      await waitForScrollAgreement();
      for(const ratio of [1,0,.55]){
        await page.evaluate(ratio=>{const preview=document.querySelector('.preview>article');preview.scrollTop=ratio*(preview.scrollHeight-preview.clientHeight)},ratio);
        await waitForScrollAgreement();
        assert.ok((await scrollPositions()).every(position=>Math.abs(position.top/position.max-ratio)<.005),'programmatic reflection must not move the pane being read');
        if(ratio===1){
          const gaps=await bottomGaps();
          assert.ok([gaps.editor,gaps.preview].every(gap=>gap>=-1&&gap<=24),`scrolling to the end keeps the last content near the bottom of both panes: ${JSON.stringify(gaps)}`);
        }
      }
      const settled=await scrollPositions();await page.evaluate(()=>new Promise(resolve=>{let frames=0;const frame=()=>++frames===12?resolve():requestAnimationFrame(frame);requestAnimationFrame(frame)}));
      const after=await scrollPositions();assert.ok(after.every((position,index)=>Math.abs(position.top-settled[index].top)<=2),`synchronized panes should settle without a scroll feedback loop: ${JSON.stringify({width,settled,after})}`);
      await page.screenshot({path:`.cache/note-scroll-sync-${width}.png`});
    }
    const assertStandaloneEnd=async(selector,lastSelector)=>{
      const scroller=page.locator(selector);
      await scroller.hover();await page.mouse.wheel(0,50000);
      await page.waitForFunction(({selector,lastSelector})=>{
        const node=document.querySelector(selector),last=node?.querySelector(lastSelector);
        return last&&node.scrollHeight-node.clientHeight>0&&node.scrollTop>=node.scrollHeight-node.clientHeight-1;
      },{selector,lastSelector});
      const gap=await scroller.evaluate((node,lastSelector)=>node.getBoundingClientRect().top+node.clientHeight-node.querySelector(lastSelector).getBoundingClientRect().bottom,lastSelector);
      assert.ok(gap>=-1&&gap<=24,`${selector} leaves only a small gap after the last content: ${gap}px`);
    };
    await page.getByRole('button',{name:'编辑源码',exact:true}).click();
    assert.equal(await page.locator('.preview>article').count(),0,'single-pane editing has no synchronized preview');
    await assertStandaloneEnd('.cm-scroller','.cm-line:last-child');
    await page.getByRole('button',{name:'笔记预览',exact:true}).click();
    await assertStandaloneEnd('.composition-preview','article>.composition-block:last-child>:last-child');
    await page.getByRole('button',{name:'分屏显示',exact:true}).click();await waitForScrollAgreement();
    const longPreview = page.locator('.preview>article');
    const originalPreview = await longPreview.innerText();
    await page.getByRole('button',{name:'新建笔记',exact:true}).click();
    await page.locator('.cm-content .cm-placeholder').waitFor({state:'attached'});
    assert.equal((await scrollPositions())[1].top,0,'a short note starts without a stale preview position');
    await page.getByRole('button',{name:'关闭未命名笔记',exact:true}).click();
    await longPreview.getByRole('heading',{name:'第 32 节',exact:true}).waitFor();await waitForScrollAgreement();
    assert.equal(await longPreview.innerText(),originalPreview,'scroll synchronization never changes the note content');
    await page.setViewportSize({width:1280,height:860});
    console.log('NOTE_SCROLL_SYNC_PASS: native scrollbar dragging in both panes, bidirectional wheel scrolling, top/bottom, resize and stable positions');
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('# 学习笔记\n\n这是尚未保存的新内容。');
    await page.locator('.document-meta').filter({ hasText: /^未保存$/ }).waitFor({ state: 'attached' });await page.screenshot({path:'.cache/note-editing.png'});
    assert.match(unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown,process.env.INKNOTE_IMAGE_PREVIEW==='1'?/连续输入文字时图片应保持显示/:/这段内容已经保存/);
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    assert.equal(await page.locator('.cm-content').count(),1);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('保存方式',{exact:true}).selectOption('auto');await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.locator('.cm-content').click();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText('# 学习笔记\n\n自动保存的新内容。');
    await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });assert.match(unwrap(await call('notes.read',{noteId:saved.noteId})).bodyMarkdown,/自动保存的新内容/);
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.screenshot({path:'.cache/note-settings.png'});await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitem',{name:'删除笔记',exact:true}).click();
    await page.getByRole('alertdialog').waitFor();assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
    await page.screenshot({path:'.cache/note-delete-confirm.png'});
    await page.keyboard.press('Escape');await page.getByRole('alertdialog').waitFor({state:'hidden'});
    assert.ok((await call('notes.read',{noteId:saved.noteId})).ok);
    const sidebarDelete=page.getByRole('button',{name:'删除笔记：学习笔记',exact:true});
    const deleteBounds=await sidebarDelete.boundingBox(),noteBounds=await sidebarDelete.locator('..').boundingBox();
    assert.ok(deleteBounds.width<=28&&deleteBounds.x>noteBounds.x+noteBounds.width/2&&deleteBounds.y>noteBounds.y+noteBounds.height/2,'small delete icon belongs at the lower right of its sidebar row');
    await page.screenshot({path:'.cache/sidebar-note-delete.png'});
    await sidebarDelete.click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
    await page.getByRole('alertdialog').waitFor({state:'hidden'});assert.equal(unwrap(await call('notes.search',{query:''})).items.length,extraCount);assert.deepEqual(errors,[]);
    console.log('NOTE_PREVIEW_PASS: direct editing, manual Ctrl+S, automatic file writing, settings, cancel and confirm deletion');
    await page.getByRole('button',{name:'新建笔记',exact:true}).click();await page.locator('.cm-content').waitFor();
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByLabel('保存方式',{exact:true}).selectOption('manual');await page.getByRole('button',{name:'完成',exact:true}).click();
    await page.locator('.cm-content').click();await page.keyboard.insertText('# 托盘退出验证\n\n保留退出前的页面。');
    const savePrompt=page.getByRole('alertdialog',{name:'退出前保存更改？',exact:true});
    await page.evaluate(()=>window.requestQuit());await savePrompt.waitFor();
    assert.equal(await savePrompt.textContent(),'退出前保存更改？继续编辑不保存并退出保存并退出');
    await page.waitForFunction(()=>window.quitReveals===1);assert.equal(await page.evaluate(()=>window.quitConfirmations),0);
    await savePrompt.getByRole('button',{name:'继续编辑',exact:true}).click();assert.match(await page.locator('.cm-content').innerText(),/保留退出前的页面/);
    await page.keyboard.press('ControlOrMeta+S');await page.locator('.document-meta').filter({ hasText: /^已保存$/ }).waitFor({ state: 'attached' });
    const beforeQuit=await page.locator('.cm-content').innerText();await page.evaluate(()=>{window.quitReveals=0;window.requestQuit()});
    await page.waitForFunction(()=>window.quitConfirmations===1);
    assert.equal(await page.evaluate(()=>window.quitReveals),0);assert.equal(await page.locator('.cm-content').innerText(),beforeQuit);
    assert.equal(await page.locator('.empty-workspace').count(),0);assert.deepEqual(errors,[]);
    console.log('QUIT_UI_PASS: reveal only the unsaved prompt, cancel preserves edits, clean exit preserves the last page without revealing');
  }catch(error){const page=browser?.contexts()[0]?.pages()[0];if(page){console.error(await page.locator('body').innerText());await page.screenshot({path:'.cache/browser-notes-failure.png'}).catch(()=>{})}throw error}
  finally{await browser?.close();await new Promise(r=>server?server.close(r):r());if(child.exitCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped}await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(e=>{console.error(e);process.exitCode=1});
