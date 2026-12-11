const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { createServer } = require('node:http');
const { readFile, readdir, mkdtemp, rm, mkdir } = require('node:fs/promises');
const { join, resolve, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { createCanvas } = require('@napi-rs/canvas');
const assert = require('node:assert/strict');
const {assertThemedSelect}=require('./browser-ui-checks.cjs');
(async () => {
  await mkdir('.cache', {recursive:true});
  const folder = await mkdtemp(join(tmpdir(), 'inknote-overlay-preview-'));
  const epoch = randomUUID(), sessionId = randomUUID();
  const english = process.env.INKNOTE_CAPTURE_LANGUAGE === '1';
  const canvas = createCanvas(1920,1080), ctx = canvas.getContext('2d');
  ctx.fillStyle='#e7edf4'; ctx.fillRect(0,0,1920,1080); ctx.fillStyle='#263442'; ctx.fillRect(0,0,1920,65);
  ctx.fillStyle='#fff'; ctx.font='26px Arial'; ctx.fillText('Example desktop · Reading notes',32,43);
  ctx.fillStyle='#fff'; ctx.fillRect(60,100,1760,900);ctx.fillStyle='#263442';ctx.font='40px Arial';ctx.fillText('Understanding a new idea',120,180);
  ctx.font='26px Arial';for(let i=0;i<11;i++)ctx.fillText('Read, select a useful region, and annotate it directly on the screen.',120,250+i*58);
  const bytes=canvas.toBuffer('image/png');
  const child=fork(resolve('scripts/utility-node-harness.cjs'),[resolve('out/main/service.js'),folder,epoch,'0'],{windowsHide:true,serialization:'advanced',stdio:['ignore','ignore','pipe','ipc']});
  const pending=new Map(); let resolveReady, rejectReady;
  const ready=new Promise((r,j)=>{resolveReady=r;rejectReady=j});
  child.on('message',m=>{if(m.type==='ready')resolveReady();else if(m.type==='startupFailed')rejectReady(new Error(m.error.code));else {pending.get(m.requestId)?.(m.result);pending.delete(m.requestId)}});
  const command=(command,payload)=>new Promise(resolve=>{const requestId=randomUUID();pending.set(requestId,resolve);child.send({requestId,epoch,owner:'preview',command,payload})});
  const unwrap=r=>{if(!r.ok)throw Error(r.error.code);return r.value};
  let browser,server;
  try {
    await ready;
    server=createServer(async(req,res)=>{if(req.url==='/favicon.ico'){res.statusCode=204;res.end();return}try {const path=join(resolve('out/renderer'),req.url.split('?')[0]==='/'?'index.html':req.url.split('?')[0]); const data=await readFile(path);res.setHeader('Content-Type',({'.html':'text/html','.css':'text/css','.js':'text/javascript'})[extname(path)]||'application/octet-stream');res.end(data)}catch{res.statusCode=404;res.end()}});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    browser=await chromium.launch({executablePath:process.env.INKNOTE_CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
    const page=await browser.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1.5});
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.error(m.text())});
    await page.exposeFunction('previewCall',async(name,payload)=>{
      if(name==='confirm')return command('importCaptured',{importId:sessionId,bytes,selection:payload.selection,source:{}});
      if(name==='cancel')return command('discardCaptured',{materialId:sessionId});
      if(name==='url'){const image=unwrap(await command('readAsset',{assetId:payload}));return {ok:true,value:{url:`data:image/png;base64,${Buffer.from(image.bytes).toString('base64')}`}}}
      if(name==='completeImageOutput')payload={...payload,bytes:Buffer.from(payload.bytes)};
      return command(name,payload);
    });
    await page.addInitScript(({frameUrl,sessionId,english})=>{
      const call=(name,payload)=>window.previewCall(name,payload);
      const noop=()=>()=>{};
      window.failAnnotationSave=false;window.captureCancelled=false;
      window.inknote={materials:{get:p=>call('materials.get',p),rename:p=>call('materials.rename',p),updateAnnotations:p=>window.failAnnotationSave?Promise.resolve({ok:false,error:{code:'SERVICE_UNAVAILABLE',messageKey:'SERVICE_UNAVAILABLE',actions:[]}}):call('materials.updateAnnotations',p)},images:{prepareOutput:p=>call('images.prepareOutput',p),completeOutput:p=>call('completeImageOutput',{...p,bytes:Array.from(p.bytes)})},runtime:{getState:async()=>({state:'ready',libraryEpoch:'preview'}),getAssetUrl:id=>call('url',id),onCloseRequested:noop,onStateChanged:noop}};
      window.inknote.preferences={getLanguage:async()=>({ok:true,value:english?'en-US':'zh-CN'})};
      window.inknoteCapture={getSession:async()=>({ok:true,value:{frameUrl,view:{captureSessionId:sessionId,state:'selecting',width:1920,height:1080,display:{id:'42',bounds:{x:-1280,y:0,width:1280,height:720},scaleFactor:1.5,rotation:0},material:null}}}),confirm:p=>call('confirm',p),cancel:async()=>{const result=await call('cancel');if(result.ok)window.captureCancelled=true;return result},finish:async()=>({ok:true,value:{materialId:'preview',action:'basket'}})};
    },{frameUrl:`data:image/png;base64,${bytes.toString('base64')}`,sessionId,english});
    await page.goto(`http://127.0.0.1:${server.address().port}/#capture`);
    await page.getByAltText(english?'Screen Snapshot':'冻结屏幕').waitFor();
    await page.mouse.move(80,60);await page.mouse.down();await page.mouse.move(1120,560);await page.mouse.up();
    await page.getByRole('region',{name:english?'Capture Annotation':'截图原位标注'}).waitFor();
    try {await page.locator('.konvajs-content').waitFor({timeout:5000});}catch(e){console.log(await page.locator('body').innerText());console.log(errors);throw e}
    if(english){
      const tools=page.getByRole('toolbar',{name:'Capture Tools',exact:true});
      assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
      assert.equal(await tools.getByRole('button',{name:'Pen',exact:true}).getAttribute('aria-pressed'),'true');
      await tools.getByRole('button',{name:'Move Capture Panel',exact:true}).waitFor();
      await tools.getByRole('button',{name:'Save to Materials',exact:true}).waitFor();
      await tools.getByRole('button',{name:'Rename Capture',exact:true}).click();
      const rename=page.getByRole('alertdialog',{name:'Name Capture',exact:true});
      assert.match(await rename.getByRole('textbox',{name:'Capture Name',exact:true}).inputValue(),/^Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}$/);
      await rename.getByRole('button',{name:'Save Name',exact:true}).waitFor();
      await page.keyboard.press('Escape');await rename.waitFor({state:'hidden'});
      await page.keyboard.press('Escape');await page.waitForFunction(()=>window.captureCancelled);
      assert.deepEqual(errors,[]);
      console.log('CAPTURE_LANGUAGE_PASS: persisted English, capture tools, naming dialog and keyboard cancellation');
      return;
    }
    assert.equal(await page.getByRole('button',{name:'画笔',exact:true}).getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'重命名截图',exact:true}).click();
    await page.getByRole('textbox',{name:'截图名称',exact:true}).fill('课堂截图 · 推导过程');await page.getByRole('textbox',{name:'截图名称',exact:true}).press('Enter');
    await page.getByRole('alertdialog').waitFor({state:'hidden'});
    assert.ok((await page.getByRole('button',{name:'重命名截图',exact:true}).textContent()).includes('课堂截图 · 推导过程'));
    assert.equal(unwrap(await command('materials.get',{materialId:sessionId})).name,'课堂截图 · 推导过程');
    await assertThemedSelect(page,'线宽','.cache/select-capture-width.png');
    await page.mouse.move(180,160);await page.mouse.down();await page.mouse.move(600,210,{steps:10});await page.mouse.up();
    await page.getByText('标注已保存',{exact:true}).waitFor();
    async function draw(tool,x,y,endX,endY){
      await page.getByRole('button',{name:tool,exact:true}).click();
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(endX,endY,{steps:5});await page.mouse.up();
    }
    await page.screenshot({path:'.cache/overlay-preview.png'});
    const image=await page.getByRole('region',{name:'截图原位标注'}).boundingBox();
    assert.equal(image.x,80);assert.equal(image.y,60);assert.equal(image.width,1040);assert.equal(image.height,500);
    let toolbar=await page.getByRole('toolbar',{name:'截图标注工具'}).boundingBox();
    assert.ok(toolbar.y>=image.y+image.height,'the toolbar should use available space below the crop before covering it');
    assert.ok(toolbar.x>=0&&toolbar.y>=0&&toolbar.x+toolbar.width<=1280&&toolbar.y+toolbar.height<=720,JSON.stringify(toolbar));
    await draw('画框',250,150,400,250);await draw('高亮',450,200,600,300);
    await page.getByRole('button',{name:'撤销',exact:true}).click();await page.getByRole('button',{name:'重做',exact:true}).click();
    await page.getByRole('button',{name:'更多',exact:true}).click();await draw('裁剪范围',200,120,800,400);
    // Expanding text controls must keep the whole floating panel inside the screen.
    await page.getByRole('button',{name:'文字说明',exact:true}).click();
    await page.getByRole('button',{name:'添加整图问题',exact:true}).click();
    await page.locator('textarea').fill('What is the key idea here?');
    await page.locator('textarea').press('ControlOrMeta+A');await page.locator('textarea').press('Backspace');
    await page.locator('textarea').fill('What is the key idea here?');
    await page.getByText('标注已保存',{exact:true}).waitFor();
    toolbar=await page.getByRole('toolbar',{name:'截图标注工具'}).boundingBox();
    assert.ok(toolbar.x>=0&&toolbar.y>=0&&toolbar.x+toolbar.width<=1280&&toolbar.y+toolbar.height<=720,JSON.stringify(toolbar));
    if(process.env.INKNOTE_CAPTURE_QUESTIONS==='1'){
      const initialHeight=toolbar.height;
      for(let index=2;index<=9;index++){
        await page.getByRole('button',{name:'添加整图问题',exact:true}).click();
        await page.locator('textarea').last().fill(`补充问题 ${index}`);
      }
      await page.getByText('标注已保存',{exact:true}).waitFor();
      const after=await page.getByRole('toolbar',{name:'截图标注工具'}).boundingBox();
      await page.screenshot({path:'.cache/capture-many-questions.png'});
      assert.ok(after.height<=initialHeight+4,`question editor grew from ${initialHeight}px to ${after.height}px`);
      assert.equal(await page.locator('textarea').count(),1);
      await assertThemedSelect(page,'切换问题或批注','.cache/select-capture-text.png');
      await page.getByLabel('切换问题或批注',{exact:true}).selectOption({index:0});
      assert.equal(await page.locator('textarea').inputValue(),'What is the key idea here?');
      await page.getByLabel('切换问题或批注',{exact:true}).selectOption({index:8});
      assert.equal(await page.locator('textarea').inputValue(),'补充问题 9');
      await page.getByRole('button',{name:'画笔',exact:true}).click();assert.equal(await page.locator('textarea').count(),0);
      await page.getByRole('button',{name:/^文字说明/}).click();assert.equal(await page.locator('textarea').inputValue(),'补充问题 9');
      await draw('提问',280,200,430,280);await page.getByLabel('问题（所选区域）',{exact:true}).fill('这里对应 Q10 的问题');
      await page.getByRole('button',{name:'添加整图批注',exact:true}).click();await page.locator('textarea').fill('这是 C1 的批注');await page.getByText('标注已保存',{exact:true}).waitFor();
      assert.equal(await page.getByLabel('切换问题或批注',{exact:true}).locator('option:checked').textContent(),'C1 · 批注 · 整张图片');
      const snapshot=unwrap(await command('materials.get',{materialId:sessionId}));assert.equal(snapshot.annotations.items.filter(item=>item.kind==='question').length,10);
      const region=snapshot.annotations.items.find(item=>item.kind==='question'&&item.text==='这里对应 Q10 的问题');await page.getByLabel('切换问题或批注',{exact:true}).selectOption(region.id);assert.equal(await page.locator('textarea').inputValue(),'这里对应 Q10 的问题');
      await page.screenshot({path:'.cache/capture-many-questions.png'});
      const panel=page.getByRole('toolbar',{name:'截图标注工具'});
      const move=panel.getByRole('button',{name:'移动截图面板',exact:true});
      const currentText=page.locator('textarea');
      await currentText.focus();
      const beforeDrag=await panel.boundingBox();
      const dragTo=async (x,y)=>{
        const handle=await move.boundingBox({timeout:5000});
        await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
        await page.mouse.down();await page.mouse.move(x,y,{steps:8});await page.mouse.up();
      };
      const handle=await move.boundingBox({timeout:5000});
      assert.ok(handle,'the text panel needs a visible move handle');
      await dragTo(handle.x+handle.width/2-260,handle.y+handle.height/2-100);
      const moved=await panel.boundingBox();
      assert.ok(Math.abs(moved.x-beforeDrag.x+260)<2&&Math.abs(moved.y-beforeDrag.y+100)<2,JSON.stringify({beforeDrag,moved}));
      assert.equal(await currentText.inputValue(),'这里对应 Q10 的问题');
      assert.ok(await currentText.evaluate(node=>document.activeElement===node));
      assert.deepEqual(unwrap(await command('materials.get',{materialId:sessionId})).annotations,snapshot.annotations);
      await move.click();assert.notEqual((await panel.boundingBox()).y,moved.y);
      const keyboardStart=await panel.boundingBox();
      await move.press('ArrowLeft');assert.ok((await panel.boundingBox()).x<keyboardStart.x);
      await dragTo(1279,719);
      const edge=await panel.boundingBox();assert.ok(edge.x+edge.width<=1280&&edge.y+edge.height<=720,JSON.stringify(edge));
      await page.screenshot({path:'.cache/capture-moved-panel.png'});
      await page.setViewportSize({width:940,height:640});await page.waitForTimeout(100);const narrow=await page.getByRole('toolbar',{name:'截图标注工具'}).boundingBox();assert.ok(narrow.x>=0&&narrow.y>=0&&narrow.x+narrow.width<=940&&narrow.y+narrow.height<=640,JSON.stringify(narrow));
      await page.screenshot({path:'.cache/capture-questions-narrow.png'});
      assert.deepEqual(errors,[]);console.log('CAPTURE_QUESTIONS_PASS: fixed editor for 10 questions and a comment, saved text, movable panel, retained focus and viewport bounds');return;
    }
    const list=unwrap(await command('basket.list',{inBasket:false}));
    const material=unwrap(await command('materials.get',{materialId:list.items[0].id}));
    assert.ok(material.annotations.items.some(i=>i.kind==='pen'&&i.points.length>=4));
    assert.ok(material.annotations.items.some(i=>i.kind==='question'&&i.text==='What is the key idea here?'));
    assert.ok(material.annotations.items.some(i=>i.kind==='rect'));assert.ok(material.annotations.items.some(i=>i.kind==='highlight'));
    assert.equal(material.annotations.crops.length,1);
    await page.getByRole('button',{name:'预览效果',exact:true}).click();
    await page.waitForFunction(()=>{const image=document.querySelector('img[alt="已生成的笔记图片"]');return image?.complete&&image.naturalWidth>0});
    assert.deepEqual(await page.getByAltText('已生成的笔记图片',{exact:true}).evaluate(img=>[img.naturalWidth,img.naturalHeight]),[900,420]);
    await page.screenshot({path:'.cache/overlay-tools-preview.png'});
    assert.deepEqual(errors,[]);
    console.log('OVERLAY_PREVIEW_PASS: original position, pen/rect/highlight, undo/redo, crop output pixels, edge-safe toolbar, text Backspace');
    await page.evaluate(()=>{window.failAnnotationSave=true});
    await page.locator('textarea').fill('这条修改尚未保存');
    await page.keyboard.press('Escape');await page.waitForFunction(()=>window.captureCancelled);
    assert.equal(await page.getByRole('alertdialog').count(),0);
    assert.equal((await command('materials.get',{materialId:sessionId})).ok,false);
    assert.deepEqual(unwrap(await command('materials.search',{})).items,[]);
    assert.deepEqual((await readdir(join(folder,'assets'),{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()),[]);
    assert.deepEqual(errors,[]);console.log('CAPTURE_CANCEL_PASS: Escape while editing cancels despite annotation-save failures and deletes original/derived material files');
  } finally {await browser?.close();await new Promise(r=>server?server.close(r):r());if(child.exitCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped}await rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(e=>{console.error(e);process.exitCode=1});
