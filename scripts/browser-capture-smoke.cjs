const { chromium } = require('playwright');
const { fork } = require('node:child_process');
const { createServer } = require('node:http');
const { readFile, mkdtemp, rm, mkdir } = require('node:fs/promises');
const { join, resolve, extname } = require('node:path');
const { tmpdir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { createCanvas } = require('@napi-rs/canvas');
const assert = require('node:assert/strict');
(async () => {
  await mkdir('.cache', {recursive:true});
  const folder = await mkdtemp(join(tmpdir(), 'inknote-overlay-preview-'));
  const epoch = randomUUID(), sessionId = randomUUID();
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
      if(name==='url'){const image=unwrap(await command('readAsset',{assetId:payload}));return {ok:true,value:{url:`data:image/png;base64,${Buffer.from(image.bytes).toString('base64')}`}}}
      if(name==='completeImageOutput')payload={...payload,bytes:Buffer.from(payload.bytes)};
      return command(name,payload);
    });
    await page.addInitScript(({frameUrl,sessionId})=>{
      const call=(name,payload)=>window.previewCall(name,payload);
      const noop=()=>()=>{};
      window.inknote={materials:{get:p=>call('materials.get',p),updateAnnotations:p=>call('materials.updateAnnotations',p)},images:{prepareOutput:p=>call('images.prepareOutput',p),completeOutput:p=>call('completeImageOutput',{...p,bytes:Array.from(p.bytes)})},runtime:{getState:async()=>({state:'ready',libraryEpoch:'preview'}),getAssetUrl:id=>call('url',id),onCloseRequested:noop,onStateChanged:noop}};
      window.inknoteCapture={getSession:async()=>({ok:true,value:{frameUrl,view:{captureSessionId:sessionId,state:'selecting',width:1920,height:1080,display:{id:'42',bounds:{x:-1280,y:0,width:1280,height:720},scaleFactor:1.5,rotation:0},material:null}}}),confirm:p=>call('confirm',p),cancel:async()=>({ok:true,value:undefined}),finish:async()=>({ok:true,value:{materialId:'preview',action:'basket'}})};
    },{frameUrl:`data:image/png;base64,${bytes.toString('base64')}`,sessionId});
    await page.goto(`http://127.0.0.1:${server.address().port}/#capture`);
    await page.getByAltText('冻结屏幕').waitFor();
    await page.mouse.move(80,60);await page.mouse.down();await page.mouse.move(1120,560);await page.mouse.up();
    await page.getByRole('region',{name:'截图原位标注'}).waitFor();
    try {await page.locator('.konvajs-content').waitFor({timeout:5000});}catch(e){console.log(await page.locator('body').innerText());console.log(errors);throw e}
    assert.equal(await page.getByRole('button',{name:'画笔',exact:true}).getAttribute('aria-pressed'),'true');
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
  } finally {await browser?.close();await new Promise(r=>server?server.close(r):r());if(child.exitCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped}await rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:100})}
})().catch(e=>{console.error(e);process.exitCode=1});
