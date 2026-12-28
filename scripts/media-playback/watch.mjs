import storage from '../storage/session.cjs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {sha} from '../p0/support.mjs';
import {installMeter} from '../media-instances/measure.mjs';
import {write,json} from './project.mjs';

// 只观察订阅到的实例，使用原有分路工作线程，禁止测量端替产品调用播放。
function listen(){
  const {targets,ac}=window.measure;
  const ts=()=>({ms:performance.now(),sample:Math.round(ac.currentTime*ac.sampleRate)});
  const marks=[],frames=[],locations=[];
  const snap=()=>targets.map((m,i)=>{
    const r=m.getBoundingClientRect();
    return {i,rect:[r.x,r.y,r.width,r.height],id:m.closest('[data-spid]')?.dataset.spid,
      key:m.dataset.mediaStateKey,current:m.currentTime,paused:m.paused,ended:m.ended,
      muted:m.muted,volume:m.volume,ready:m.readyState,connected:m.isConnected,error:m.error?.code};
  });
  const mark=(kind,more={})=>marks.push({kind,...ts(),output:ac.getOutputTimestamp(),states:snap(),...more});
  let running=true;
  const seen=new WeakSet();
  function observe(v) {
    const i=targets.indexOf(v);
    if(i<0||seen.has(v))return;
    seen.add(v);
    for(const name of ['loadeddata','emptied','pause','playing','ended','abort','seeked','error']){
      v.addEventListener(name,()=>mark(name,{i}));
    }
    if(v.localName!=='video')return;
    const take=(time,meta)=>{
      if(!running)return;
      let pts;
      try{const frame=new VideoFrame(v);pts=frame.timestamp;frame.close();}catch{}
      frames.push({i,...ts(),time,pts,media:meta.mediaTime,count:meta.presentedFrames,
        sent:meta.presentationTime,expected:meta.expectedDisplayTime,current:v.currentTime});
      if(v.isConnected)v.requestVideoFrameCallback(take);
    };
    v.requestVideoFrameCallback(take);
  }
  const prop=Object.getOwnPropertyDescriptor(ShadowRoot.prototype,'innerHTML');
  Object.defineProperty(ShadowRoot.prototype,'innerHTML',{...prop,set(html){
    prop.set.call(this,html);
    this.querySelectorAll('video,audio').forEach(observe);
  }});
  targets.forEach(observe);
  const original=HTMLMediaElement.prototype.pause;
  HTMLMediaElement.prototype.pause=function(...args){
    const i=targets.indexOf(this);
    if(i>=0)mark('pause-call',{i});
    // 保留原采样点。再在读取布局之后、真正调用浏览器之前取一次无布局查询的时钟。
    if(i>=0)marks.push({kind:'pause-invoke',i,...ts()});
    const result=original.apply(this,args);
    if(i>=0)mark('pause-return',{i});
    return result;
  };
  for(const name of ['pointerdown','pointerup','click']){
    document.addEventListener(name,e=>{
      const node=e.composedPath()[0];
      mark(name,{tag:node.tagName,object:node.closest('[data-spid]')?.dataset.spid,
        i:targets.indexOf(node),trusted:e.isTrusted,point:[e.clientX,e.clientY],label:node.closest('[aria-label]')?.getAttribute('aria-label')});
    },true);
  }
  function geometry(raf){
    if(!running)return;
    locations.push({...ts(),raf,rects:targets.map(m=>{const r=m.getBoundingClientRect();return [r.x,r.y,r.width,r.height];})});
    requestAnimationFrame(geometry);
  }
  geometry();
  window.obs={mark,snap,finish(){running=false;mark('finish');return {origin:performance.timeOrigin,
    marks,frames,locations,view:[innerWidth,innerHeight,devicePixelRatio]};}};
}

export async function watch(ui,page,dir,boxes,multi=false,recovery=false) {
  const win=await ui.app.browserWindow(page);
  const state=await win.evaluate(w=>{
    w.webContents.setAudioMuted(true);
    return [w.isVisible(),w.isFocused(),w.webContents.isAudioMuted(),...w.getContentSize()];
  });
  assert.deepEqual(state.slice(0,3),[false,false,true]);
  if(recovery)await page.waitForFunction(()=>window.measure?.targets[1]?.readyState>=2,null,{timeout:3600});
  else await page.evaluate(installMeter,multi);
  await page.evaluate(listen);
  await page.waitForFunction(()=>window.measure.ready());
  const sync=async()=>{
    const clock=[];
    for(let i=0;i<6;i++){
      const x=await page.evaluate(()=>performance.timeOrigin+performance.now());
      const y=await win.evaluate(()=>performance.timeOrigin+performance.now());
      const z=await page.evaluate(()=>performance.timeOrigin+performance.now());
      clock.push([x,y,z]);
    }
    return clock;
  };
  const initial=await sync();
  // 原网格下按预先校准的外接矩形无损留证。每个回调保留时间、原始字节摘要和像素，未命中照存。
  await win.evaluate((w,{dir,boxes})=>{
    const req=process.getBuiltinModule;
    const fs=req('fs'),z=req('zlib'),crypto=req('crypto');
    const events=[];
    const note=(image,type,areas)=>{
      const at=performance.timeOrigin+performance.now();
      const id=events.length;
      const item={at,type,size:image.getSize(),id,frames:[]};
      for(const [i,rect]of areas.entries()) {
        const raw=image.crop(rect).toBitmap();
        if(raw.length!==rect.width*rect.height*4)throw Error('实取尺寸不符');
        const hash=crypto.createHash('sha256').update(raw).digest('hex');
        const file=dir+'/'+hash+'.raw';
        const observation=process.dsEvidence.raw(file,raw);
        item.frames.push({i,hash,rect,observation});
      }
      item.done=performance.timeOrigin+performance.now();
      events.push(item);
    };
    w.playbackEvidence={events,note,areas:boxes};
    if(boxes)w.webContents.beginFrameSubscription(false,image=>note(image,'frame',w.playbackEvidence.areas));
  },{dir,boxes});
  const mark=kind=>page.evaluate(kind=>window.obs.mark(kind),kind);
  const regions=areas=>win.evaluate((w,areas)=>{w.playbackEvidence.areas=areas;},areas);
  const still=async(type,regions=boxes)=>{
    await mark(type+'-request');
    await win.evaluate(async(w,{type,regions})=>{
      w.playbackEvidence.note(await w.webContents.capturePage(),type,regions);
    },{type,regions});
    await mark(type+'-received');
  };
  const stop=async()=>{
    await mark('stop');
    const final=await sync();
    const captures=await win.evaluate((w,subscribed)=>{
      if(subscribed)w.webContents.endFrameSubscription();
      if(!w.webContents.isAudioMuted()||w.isVisible()||w.isFocused())throw Error('隔离失败');
      process.dsEvidence.flush();
      return w.playbackEvidence.events;
    },!!boxes);
    const report=await page.evaluate(()=>window.obs.finish());
    json(dir,'visual.json',{...report,initial,final,state,captures});
    const {pcm,...meter}=await page.evaluate(()=>window.measure.read());
    const bytes=Buffer.from(pcm,'base64');
    storage.sample(path.join(dir,'received.f32'),bytes);
    json(dir,'meter.json',{...meter,sha:sha(bytes)});
    await win.dispose();
    return {inputs:meter.final.length,frames:report.frames.length,captures:captures.length,quanta:meter.clock.length,
      clicks:report.marks.filter(e=>e.kind==='click').map(e=>[e.tag,e.object,e.i,e.trusted]),
      calls:meter.events.filter(e=>e.kind==='call').map(e=>[e.input,e.frame])};
  };
  await page.evaluate(()=>window.measure.start());
  return {mark,still,stop,regions};
}
