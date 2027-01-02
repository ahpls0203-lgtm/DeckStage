import storage from '../storage/session.cjs';
// 隐窗首取独立实验。原图和放映同一主进程，分列窗口几何、渲染端事件、截图请求与合成回调。
// 每次采集按实际返回网格落证，跨网格不重采样，先后出现的帧都保留。
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import { isolated, directPage } from '../fidelity/surface.mjs';
import { directory, log, sha, read, dist } from '../p0/support.mjs';
import { present } from '../p0/electron.mjs';

const source = process.env.DS_RESIZE_FIXTURE;
const show = path.join(source, 'publish/show');
const sample = path.join(source, 'source/source.png');
const [version, origin, target] = process.argv.slice(2);
const width = Number(origin);
const other = Number(target);
assert.ok(['old', 'current'].includes(version));
assert.ok(['1920-2560', '2560-1920', '2560-2240'].includes(origin + '-' + target));
const block = path.join(process.env.DS_VERIFY_DIR, '..', 'bitmap');
const entry = sha(fs.readFileSync(path.join(dist, 'main/index.cjs')));
const subscribed = true;

async function prepare(page,key){
  if(key==='product'){
    const image=page.locator('[data-slide-slot=incoming] .pp-pic[data-spid="5"] image').first();
    await image.waitFor({state:'attached'});
    await image.evaluate(im=>im.decode());
  }else await page.locator('img').evaluate(im=>im.decode());
  return page.evaluate(key=>{
    const slot=document.querySelector('[data-slide-slot=incoming]');
    const host=slot&&[...slot.querySelectorAll('*')].find(e=>e.shadowRoot?.querySelector('.pp-slide'));
    const slide=host?.shadowRoot.querySelector('.pp-slide');
    const image=key==='product'?slide.querySelector('.pp-pic[data-spid="5"]'):document.querySelector('img');
    const rect=e=>e?e.getBoundingClientRect().toJSON():null;
    const records=[];
    function note(event,stamp){
      const t=performance.timeOrigin+performance.now();
      const item={event,stamp,t,d:Date.now(),viewport:[innerWidth,innerHeight,devicePixelRatio],image:rect(image),slide:rect(slide),stage:rect(slot?.parentElement),
        scale:host?.style.transform,pattern:!!image.querySelector('pattern'),visible:document.visibilityState};
      records.push(item); return item;
    }
    window.traceGrid={note,records};
    addEventListener('resize',()=>{
      note('resize');
      requestAnimationFrame(t=>{note('resize-raf1',t);requestAnimationFrame(t=>note('resize-raf2',t));});
    });
    const observer=new ResizeObserver(()=>note('resize-observer'));
    observer.observe(document.documentElement);
    if(host)new MutationObserver(()=>note('host-style')).observe(host,{attributes:true,attributeFilter:['style']});
    return note('start');
  },key);
}
async function observe({BrowserWindow},{ids,sequence,subscribed,block,dir,reverse}){
  const fs=process.getBuiltinModule('fs'),crypto=process.getBuiltinModule('crypto'),zlib=process.getBuiltinModule('zlib');
  const names=reverse?['direct','product']:['product','direct'];
  const windows=names.map(key=>({key,win:BrowserWindow.fromId(ids[key])}));
  const now=()=>Number(process.hrtime.bigint())/1e6;
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,Math.max(0,ms)));
  const anchor=now(),wall=Date.now();
  const events=[],images=[],pending=[],errors=[];
  let phase='before';
  const stamp=(key,event,extra={})=>{
    const r={key,event,phase,ms:now()-anchor,wall:Date.now(),...extra};
    events.push(r);return r
  };
  const info=win=>({size:win.getContentSize(),zoom:win.webContents.getZoomFactor(),visible:win.isVisible(),focused:win.isFocused()});
  function frame(key,event,img,extra){
    const data=stamp(key,event,extra);
    data.grid=img.getSize();
    data.empty=img.isEmpty();
    if(data.empty){errors.push([key,event,'位图为空']);return}
    images.push({data,bytes:img.toBitmap(),img:event==='capture'&&data.plan===820?img:null});
  }
  function capture({key,win},plan){
    const issued=stamp(key,'request',{plan,...info(win)});
    pending.push(win.webContents.capturePage().then(img=>{
      frame(key,'capture',img,{plan,issued:issued.ms,forPhase:issued.phase,...info(win)});
    }).catch(e=>errors.push([key,plan,String(e)])));
  }
  function metadata({key,win},plan){
    const issued=stamp(key,'query',{plan,...info(win)});
    pending.push(win.webContents.executeJavaScript("window.traceGrid.note('query-"+plan+"')").then(value=>{
      stamp(key,'geometry',{plan,forPhase:issued.phase,value,...info(win)})
    }).catch(e=>errors.push([key,plan,String(e)])));
  }
  for(const {key,win} of windows){
    stamp(key,'initial',info(win));
    win.on('resize',()=>stamp(key,'native-resize',info(win)));
    if(subscribed)win.webContents.beginFrameSubscription(false,(image,dirty)=>{
      frame(key,'composited',image,{...info(win),dirty});
    });
  }
  await wait(205);
  for(const w of windows)capture(w,-1);
  for(const w of windows)metadata(w,-1);
  await Promise.all(pending);
  for(const [index,width] of sequence.entries()){
    phase=index?'back':'other';
    const start=now();
    stamp('both','change',{width,height:width*9/16});
    for(const {key,win} of windows){
      stamp(key,'setting',info(win));
      win.setContentSize(width,width*9/16);
      stamp(key,'set',info(win));
    }
    for(const w of windows)capture(w,0);
    for(const w of windows)metadata(w,0);
    for(const plan of [175,650,720,820]){
      await wait(plan-(now()-start));
      if(plan===720){
        for(const {key,win} of windows){
          stamp(key,'invalidate',{plan,...info(win)});
          win.webContents.invalidate();
        }
      }else{
        for(const w of windows)capture(w,plan);
        for(const w of windows)metadata(w,plan);
      }
    }
    await wait(915-(now()-start));
    await Promise.all(pending);
  }
  for(const {key,win} of windows){
    if(subscribed)win.webContents.endFrameSubscription();
    const rows=await win.webContents.executeJavaScript('window.traceGrid.records');
    stamp(key,'renderer',{rows});
  }
  const persist=(ext,bytes,data)=>{
    const digest=crypto.createHash('sha256').update(bytes).digest('hex');
    const name=block+'/'+digest+ext;
    data[ext==='.raw'?'rawFile':'pngFile']=ext==='.raw'?process.dsEvidence.raw(name,bytes):
      process.dsEvidence.sample(name,bytes,{pool:true,later:true});
    return digest;
  };
  for(const {bytes,data,img} of images){
    data.bytes=bytes.length;
    data.sha=persist('.raw',bytes,data);
    if(img)data.png=persist('.png',img.toPNG(),data);
  }
  process.dsEvidence.flush();
  const result={wall,anchor,events,errors,subscribed,sequence,order:names};
  fs.writeFileSync(dir+'/timing.json',JSON.stringify(result),{flag:'wx'});
  return {count:events.length,errors,frames:images.length,
    composited:events.filter(e=>e.event==='composited').length,requests:events.filter(e=>e.event==='request').length,
    captures:events.filter(e=>e.event==='capture').length,unsafe:events.filter(e=>e.visible||e.focused).length};
}
for (const srgb of [false, true]) for (let round = 1; round <= 3; round++) for (const lane of ['audience', 'offline']) {
  const label=[srgb?'srgb':'native',version,origin,round,lane].join('-');
  const dir=directory(label);
  const model=read(path.join(show,'manifest.json'));
  assert.ok(model.homeSceneId===model.mainOrder[1]);
  const [src]=Object.values(model.sources);
  assert.equal(Object.keys(model.sources).length,1);
  assert.match(src.originalPath, /^show\/sources\/[^/]+\.pptx$/);
  const input=path.join(path.dirname(show),src.originalPath);
  const dest=path.join(dir,src.originalPath);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  log('原流克隆',JSON.parse(execFileSync('python3',['-I','-B','scripts/fidelity/clone.py',input,dest])));
  const offline=lane==='offline';
  const doc=path.join(dir,'project.deckstage');
  if(offline){
    execFileSync('python3', ['-I', '-B', 'scripts/fidelity/clone.py', path.join(show, 'manifest.json'), path.join(dir, 'show/manifest.json')]);
  }else{
    src.originalPath=dest;
    fs.writeFileSync(doc,JSON.stringify(model),{flag:'wx'});
  }
  execFileSync('python3', ['-I', '-B', 'scripts/fidelity/clone.py', sample, path.join(dir, 'source.png')]);
  const html=path.join(dir,'direct.html');
  fs.writeFileSync(html,'<!doctype html><style>*{margin:0}img{width:100%;height:100%;display:block}</style><img src="source.png">',{flag:'wx'});
  await isolated(dir,srgb,async ui=>{
    const product=offline?ui.page:await present(ui,doc);
    const direct=await directPage(ui,html,width,width*9/16,true);
    const ids={};
    for(const [key,page] of Object.entries({direct,product})){
      const start=await prepare(page,key);
      // 同步查唯一的原生窗口，避免跨进程等待临时句柄时引用被回收。缺窗或重名均阻断采集。
      const properties=await ui.app.evaluate(({BrowserWindow},url)=>{
        const matches=BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.webContents.getURL()===url);
        if(matches.length!==1)throw Error('窗口定位不唯一');
        const [w]=matches;
        return {id:w.id,grid:w.getContentSize(),visible:w.isVisible(),focused:w.isFocused()};
      },page.url());
      log('起始网格',{label,key,start,properties});
      assert.deepEqual(properties.grid,[width,width*9/16]);
      assert.deepEqual(start.viewport,[width,width*9/16,1]);
      assert.ok(!properties.visible&&!properties.focused);
      ids[key]=properties.id;
    }
    assert.notEqual(ids.direct,ids.product);
    const result=await ui.app.evaluate(observe,{ids,sequence:[other,width],subscribed,block,dir,reverse:round%2===0});
    log('时序取证',{label,dir,entry,...result});
    assert.deepEqual(result.errors,[]);
    assert.equal(result.unsafe,0);
    assert.equal(result.captures,18);
    assert.equal(result.requests,18);
  },offline?'show-offline':'studio');
  // 采样和进程均已完整退出。未获本例复验回执，不启动下一次冷进程。
  await storage.seal(dir);
}
