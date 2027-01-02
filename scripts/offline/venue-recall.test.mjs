// 同机同稿实帧返场。DS_ENDURANCE_FIXTURE 用现成试播稿，受管隐藏窗口始终禁止外放。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {core,dist,log,read,run,sha} from '../p0/support.mjs';
import {present,withApp} from '../p0/electron.mjs';
import {deck,ready,send,popup} from './venue-endurance.test.mjs';

function observe(main){
  const active=()=>document.querySelector('[data-stage-view=active] [data-slide-slot=incoming] [data-layer-key=main]');
  const videos=el=>[...el.shadowRoot.querySelectorAll('video')];
  // 原来的逐帧遍历可能晚于暂停帧提交。模板写入后立即独立订阅，先于播放器绑定，不代理它的回调。
  const traces=new WeakMap(), html=Object.getOwnPropertyDescriptor(ShadowRoot.prototype,'innerHTML');
  Object.defineProperty(ShadowRoot.prototype,'innerHTML',{...html,set(value){
    html.set.call(this,value);
    if(this.host.dataset.layerKey!=='main')return;
    for(const v of this.querySelectorAll('video')){
      const trace={boundAt:performance.now(),ready:v.readyState,first:null,last:null,detached:0};
      traces.set(v,trace);
      const frame=(_,f)=>{
        if(v.isConnected){
          trace.last={at:performance.now(),submitted:f.presentationTime,pts:f.mediaTime,count:f.presentedFrames};
          trace.first??=trace.last;
        }else trace.detached++;
        // 暂时离开文档不代表释放。播放器卸载时会移除媒体源。
        if(v.hasAttribute('src')||v.querySelector('source'))v.requestVideoFrameCallback(frame);
      };
      v.requestVideoFrameCallback(frame);
    }
  }});
  const read=vs=>vs.map(v=>{
    const trace={...traces.get(v)};
    // 同一暂停点另存旧探头与解码帧，仅作诊断，不用来补齐合成器回执。
    const sample={time:v.currentTime,pts:trace.last?.pts??null,volume:v.volume,muted:v.muted,paused:v.paused,
      at:performance.now(),trace,lateBoundAt:v.lateBoundAt,latePts:v.stamp,decodedPts:null};
    try{
      const frame=new VideoFrame(v);
      try{sample.decodedPts=frame.timestamp/1e6;}finally{frame.close();}
    }catch(e){sample.decodeError=e.name;}
    return sample;
  });
  const errors=[];
  const tick=()=>{
    const el=active();
    for(const layer of document.querySelectorAll('[data-layer-key="main"]'))for(const v of videos(layer)){
      if(v.stamp===undefined){
        v.stamp=null;
        v.lateBoundAt=performance.now();
        v.addEventListener('error',()=>errors.push('解码失败 '+v.error?.code));
        const frame=(_,f)=>{v.stamp=f.mediaTime;if(v.isConnected)v.requestVideoFrameCallback(frame);};
        v.requestVideoFrameCallback(frame);
      }
      if(!v.paused&&!v.muted&&v.volume&&layer!==el)errors.push('非前景路开声');
    }
    if(window.returning&&el?.dataset.layerSceneId===main&&el.closest('[data-stage-view]').style.opacity==='1'){
      const vs=videos(el);
      if(vs.every(v=>v.paused&&v.muted))window.back={after:read(vs),same:vs.map((v,i)=>v===original[i])};
    }
    requestAnimationFrame(tick);
  };
  window.deckstage.onPlaybackState(({live})=>{
    if(window.returning&&!live.pending&&!live.returnSceneId&&live.mode==='live')window.back.allowed=Date.now();
    window.returning=live.pending==='returning';
  });
  window.probe={errors,read,plates:()=>[...document.querySelectorAll('.ds-popup-plate')]
    .filter(p=>getComputedStyle(p).backdropFilter.includes('blur(')).length===2};
  tick();
}

// 每个订阅到的合成帧只取页标和穿过三路视频的横截线，观众窗口不落图。
function subscribe(w){
  w.frames=[];
  w.webContents.beginFrameSubscription(false,image=>{
    const at=Date.now(), [b,g,r]=image.crop({x:16,y:16,width:1,height:1}).toBitmap();
    const page=g>160&&r<90&&b<90?'main':g<90&&r>160&&b>160?'ref':'unknown';
    const line=image.crop({x:0,y:500,width:1920,height:1}).toBitmap();
    const black=[160,660,1160].map(x=>!line.subarray(x*4,(x+400)*4).some((v,i)=>i%4!==3&&v>20));
    const marks=image.crop({x:0,y:375,width:1920,height:1}).toBitmap();
    const rgb=[161,665,1169].map(x=>[...marks.subarray(x*4,x*4+3)].reverse());
    w.frames.push({at,page,black,rgb,tag:[r,g,b]});
  });
}
assert.ok(process.env.DS_STORAGE_RUN&&process.env.DS_VERIFY_DIST&&fs.existsSync(process.env.DS_ENDURANCE_FIXTURE));
process.env.DS_CAPTURE_GRID='1920x1080';
await import('../fidelity/hidden.cjs');
const {doc,ids:[entry,main]}=await deck(), dir=path.dirname(doc);
let p={...read(doc),mainOrder:[entry,main]};
for(const item of p.popupGroups.glass.items)Object.assign(item.stageRect,{y:.7,height:.23});
for(let n=0;n<3;n++) p=core.cloneSceneToMainFlow(p,main).project;
for(const id of p.mainOrder.slice(1))p.scenes[id].html+=
  '<div style="position:absolute;left:0;top:0;width:5%;height:5%;background:'+(id===main?'lime':'fuchsia')+'"></div>';
fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(p)));
fs.writeFileSync(path.join(dir,'venue-sample-dual'),'');
const report={renderer:sha(fs.readFileSync(path.join(dist,'renderer/index.html'))),cases:[],errors:[]};
try{await withApp(dir,async ui=>{
  const {app}=ui, aud=await present(ui,doc), win=await app.browserWindow(aud);
  const operator=()=>app.windows().find(page=>page.url().endsWith('?role=presenter'));
  for(let i=0;i<100&&!operator();i++)await aud.waitForTimeout(50);
  const desk=operator(), back=desk.locator('.ds-presenter-return');
  for(const page of [aud,desk])page.on('pageerror',e=>report.errors.push(e.message));
  const memory=()=>app.evaluate(({app})=>app.getAppMetrics().reduce((s,m)=>s+m.memory.workingSetSize/1024,0));
  const media=aud.locator('[data-stage-view="active"] [data-slide-slot="incoming"] video');
  const playing=async(id,t=[0,0,0])=>{
    await ready(aud,id,'live');
    await aud.waitForFunction(({vs,t})=>vs.length===3&&vs.every((v,i)=>v.isConnected&&v.videoWidth===1920&&
      v.videoHeight===1080&&!v.paused&&v.stamp>t[i]+.25&&v.muted===(i===2)&&v.volume===(i+1)/4),
      {vs:await media.elementHandles(),t});
  };
  await desk.evaluate(()=>window.deckstage.onPlaybackState(s=>{
    window.closing=s.activeGroups.some(g=>g.closing)?(window.closing??Date.now()):null;
  }));
  await aud.evaluate(observe,main);
  await ready(aud,entry,'live');
  for(const closing of [false,true])for(const rebuild of [false,true]){
    const row={closing,rebuild,memoryMiB:[await memory()]};
    report.cases.push(row);
    await send(desk,'nav-next');
    await playing(main);
    await media.evaluateAll(vs=>{window.original=vs;window.back={};});
    await popup(aud,true);
    if(closing)await Promise.all([aud.locator('.ds-popup-close-all').first().click(),
      desk.waitForFunction(()=>window.closing&&Date.now()-window.closing>=100)]);
    row.trigger=await desk.evaluate(async sceneId=>{
      const s=(await window.deckstage.getWindowBootstrap()).state;
      const status={closing:s.activeGroups.some(g=>g.closing),ms:window.closing?Date.now()-window.closing:null};
      await window.deckstage.sendPlaybackCommand({type:'stage-send',sceneId});
      return status;
    },p.mainOrder[2]);
    assert.equal(row.trigger.closing,closing);
    if(closing)assert.ok(row.trigger.ms>=90&&row.trigger.ms<=145);
    for(const id of p.mainOrder.slice(2)){
      if(id!==p.mainOrder[2])await send(desk,'nav-next');
      await playing(id);
      row.memoryMiB.push(await memory());
    }
    row.before=await aud.evaluate(()=>probe.read(original));
    assert.ok(await aud.evaluate(()=>original.every(v=>v.isConnected&&v.paused&&v.muted)));
    // 仅改变暂存首路，让实际播放器决定是否重建。
    if(rebuild)await aud.evaluate(()=>new Promise(ok=>{original[0].onseeked=ok;original[0].currentTime+=1;}));
    await back.evaluate(b=>b.addEventListener('click',e=>window.clicked=e.isTrusted?Date.now():NaN,true));
    await win.evaluate(subscribe);
    await back.click();
    const click=await desk.evaluate(()=>window.clicked);
    await playing(main,row.before.map(v=>v.time));
    row.frames=await win.evaluate(w=>{w.webContents.endFrameSubscription();return w.frames;});
    Object.assign(row,await aud.evaluate(()=>window.back));
    row.paintMs=row.frames.find(f=>f.at>=click&&f.page==='main')?.at-click;
    row.allowMs=row.allowed-click;
    row.memoryMiB.push(await memory());
    assert.equal(await aud.locator('.ds-popup-anchor').count(),closing?0:2);
    await send(desk,'nav-goto',{sceneId:entry});
    await ready(aud,entry,'live');
    await aud.waitForTimeout(600);
    row.memoryMiB.push(await memory());
    log('返场',{closing,rebuild,paint:row.paintMs,allow:row.allowMs,frames:row.frames.length});
    assert.deepEqual(await aud.evaluate(()=>probe.errors),[]);
    assert.ok(row.paintMs>=0&&row.allowMs>=0&&row.frames.some(f=>f.page==='ref'));
    assert.ok(row.frames.every(f=>f.page!=='unknown'&&!f.black.some(Boolean)));
    assert.ok(row.frames.every(f=>f.rgb.every((c,i)=>c[i]>Math.max(...c.filter((_,j)=>i!==j))+80)));
    assert.deepEqual(row.same,Array(3).fill(!rebuild));
    assert.ok(row.before.length===3&&row.after.length===3&&row.before.every(v=>Number.isFinite(v.pts)));
    assert.ok(row.after.every((v,i)=>Math.abs(v.time-row.before[i].time)<=.05&&Number.isFinite(v.pts)&&
      Math.abs(v.pts-row.before[i].pts)<=.05));
  }
  await ui.page.evaluate(()=>window.deckstage.stopPresentation());
  assert.deepEqual(report.errors,[]);
},'studio',true);}catch(e){report.errors.push(String(e));throw e;}
finally{fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report));}
