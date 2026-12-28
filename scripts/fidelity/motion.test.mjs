import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import test from 'node:test';
import { directory, log, sha } from '../p0/support.mjs';
import { present } from '../p0/electron.mjs';
import { directPage, geometry, isolated } from './surface.mjs';
import { motionDeck } from './motion-fixture.mjs';

const deck=await motionDeck();
const box={x:8,y:104,width:160,height:90};
const mark=15;
const rate=8;

async function atFrame(video,index) {
  const state=await video.evaluate(async(v,{index,rate})=>{
    if(v.readyState<2) await new Promise(r=>v.addEventListener('loadeddata',r,{once:true}));
    v.pause();
    const t=(index+.5)/rate;
    const seeked=new Promise(r=>v.addEventListener('seeked',r,{once:true}));
    v.currentTime=t;
    await seeked;
    const c=document.createElement('canvas'); c.width=v.videoWidth;c.height=v.videoHeight;
    const ctx=c.getContext('2d');ctx.drawImage(v,0,0);
    const bytes=ctx.getImageData(0,0,c.width,c.height).data;
    const bars=Array.from({length:7},(_,i)=>bytes[((i*12+5)*c.width+8)*4]);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    return {t:v.currentTime,bars,hash,w:v.videoWidth,h:v.videoHeight};
  },{index,rate});
  assert.deepEqual([state.t,state.w,state.h],[(index+.5)/rate,160,90]);
  assert.deepEqual(state.bars.map(b=>b>128),[true,...Array.from({length:5},(_,i)=>Boolean(index & 1<<i)),false]);
  return state;
}

async function bitmap(ui,page,file) {
  const win=await ui.app.browserWindow(page);
  try {
    return await win.evaluate(async(win,{file,box})=>{
      const image=await win.webContents.capturePage();
      const dim=image.getSize();
      if(dim.width!==640||dim.height!==360)throw Error('视频网格不一致');
      const crop=image.crop(box);
      process.dsEvidence.sample(file,image.toPNG());
      return {hash:process.getBuiltinModule('crypto').createHash('sha256').update(crop.toBitmap()).digest('hex'),
        bg:[...image.crop({x:10,y:332,width:1,height:1}).toBitmap()]};
    },{box,file});
  } finally { await win.dispose(); }
}

// 只保留短转场期间的原网格位图。合成结束后再编码，避免 PNG 编码争用动画时钟。
async function subscribe(ui,page,dir) {
  const win=await ui.app.browserWindow(page);
  await win.evaluate(win=>{
    const samples=[];
    win.__dsFrames=samples;
    win.webContents.beginFrameSubscription(false,image=>{
      if(samples.length<=100)samples.push({at:Date.now(),image});
    });
  });
  return async(before,after)=>{
    try {
      return await win.evaluate((win,{dir,box,before,after})=>{
        win.webContents.endFrameSubscription();
        const fs=process.getBuiltinModule('fs'), crypto=process.getBuiltinModule('crypto');
        const frames=win.__dsFrames;
        delete win.__dsFrames;
        if(frames.length>100)throw Error('转场采样超出保全上限');
        const rows=frames.map(({at,image},i)=>{
          const {width,height}=image.getSize();
          if(width!==640||height!==360) throw Error('转场网格变化');
          const img=image.crop(box);
          const data=img.toBitmap();
          const bars=Array.from({length:7},(_,j)=>data[((j*12+5)*box.width+8)*4+2]);
          const code=bars.slice(1,6).reduce((n,b,j)=>n+(b>128?1<<j:0),0);
          const guard=bars[0]>128&&bars.at(-1)<128;
          const row=image.crop({x:0,y:332,width,height:1}).toBitmap();
          let left=0,right=0;
          const same=(x,rgb)=>rgb.every((v,k)=>row[x*4+k]===v);
          while(left<width && same(left,before.bg)) left++;
          // 反向测试结束时又回到第一页，分界由该次实画右端的新页底色独立测定。
          const rightColor=after.bg.every((v,k)=>v===before.bg[k])?[...row.subarray(-4)]:after.bg;
          if(!same(width-1,before.bg)) while(right<width && same(width-1-right,rightColor)) right++;
          const hash=crypto.createHash('sha256').update(data).digest('hex');
          process.dsEvidence.sample(dir+'/f'+i+'.png',image.toPNG(),{later:true});
          return {i,at,left,right,hash,bars,guard,code};
        });
        process.dsEvidence.flush();
        fs.writeFileSync(dir+'/compositor.json',JSON.stringify(rows),{flag:'wx'});
        return rows;
      },{dir,box,before,after});
    } finally {await win.dispose();}
  };
}

async function watch(page,paused,reverse) {
  return page.evaluate(async ({first,second,paused,reverse})=>{
    const slot=key=>document.querySelector('[data-slide-slot='+key+']');
    const parts=layer=>{
      if(!layer)return {};
      const root=[...layer.querySelectorAll('*')].find(el=>el.shadowRoot?.querySelector('.pp-slide'))?.shadowRoot;
      return {video:root?.querySelector('video'),shape:root?.querySelector('.pp-pic[data-spid="3"]')};
    };
    const {video:v,shape:s}=parts(slot('incoming'));
    const events=[],samples=[];
    const note=(event,el)=>events.push({event,same:el===v,t:el.currentTime,at:Date.now(),muted:el.muted});
    for(const type of ['loadstart','play','playing','pause','ended','emptied','error','seeking'])v.addEventListener(type,()=>note(type,v));
    const inspect=(el,shape)=>({
      same:el===v,sameShape:shape===s,t:el.currentTime,paused:el.paused,muted:el.muted,volume:el.volume,
      audio:el.webkitAudioDecodedByteCount,ready:el.readyState,frames:el.getVideoPlaybackQuality().totalVideoFrames,
      transform:shape?.style.transform,x:shape?.getBoundingClientRect().x,
    });
    let codedTime;
    if(!paused){
      const next=new Promise(r=>v.requestVideoFrameCallback((_,m)=>r(m.mediaTime)));
      await v.play();
      codedTime=await next;
    }
    const before=inspect(v,s);
    const sent=Date.now();
    const go=sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId});
    const seen=new Set([v]);
    let back=null;
    void go(second);
    while(Date.now()-sent<850){
      await new Promise(r=>requestAnimationFrame(r));
      const exiting=slot('outgoing'),entering=slot('incoming');
      const out=parts(exiting),inc=parts(entering);
      const media=[out.video,inc.video].filter(Boolean);
      for(const el of media)seen.add(el);
      samples.push({at:Date.now(),count:media.length,active:media.filter(e=>!e.paused).length,
        layers:document.querySelectorAll('[data-slide-slot]').length,
        clip:entering?getComputedStyle(entering).clipPath:null,
        out:out.video?inspect(out.video,out.shape):null,inc:inc.video?inspect(inc.video,inc.shape):null});
      if(reverse && !back && out.video && Date.now()-sent>=85){back=Date.now();void go(first);}
    }
    const final=parts(slot('incoming'));
    return {sent,back,before,codedTime,events,samples,identities:seen.size,connected:v.isConnected,
      released:!v.getAttribute('src')&&!v.querySelector('source')&&v.paused,
      final:final.video?inspect(final.video,final.shape):null};
  },{first:deck.first,second:deck.second,paused,reverse});
}

async function one(srgb,label,paused,reverse) {
  const dir=directory(label),file=path.join(dir,'test.deckstage');
  fs.writeFileSync(file,JSON.stringify(deck.project),{flag:'wx'});
  return isolated(dir,srgb,async ui=>{
    const page=await present(ui,file);
    await geometry(page,640,360);
    const video=page.locator('[data-slide-slot=incoming] video');
    await video.waitFor({state:'visible'});
    assert.deepEqual(await video.boundingBox(),box);
    await page.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>{
      const el=e.shadowRoot?.querySelector('video');
      return el&&el.currentTime>.25&&el.webkitAudioDecodedByteCount>0&&!el.paused&&!el.muted;
    }),null,{timeout:4500});
    const url=await video.evaluate(v=>v.currentSrc);
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/v\//);
    const stream=await fetch(url,{redirect:'error'});
    assert.equal(sha(Buffer.from(await stream.arrayBuffer())),deck.digest);
    const direct=await directPage(ui,deck.html,640,360);
    const refVideo=direct.locator('video');
    const actual=await atFrame(video,mark);
    const ref=await atFrame(refVideo,mark);
    assert.deepEqual(actual,ref);
    await page.waitForTimeout(120);
    const reference=await bitmap(ui,direct,path.join(dir,'direct.png'));
    const before=await bitmap(ui,page,path.join(dir,'before.png'));
    const stop=await subscribe(ui,page,dir);
    const trace=await watch(page,paused,reverse);
    const after=await bitmap(ui,page,path.join(dir,'after.png'));
    const frames=await stop(before,after);
    fs.writeFileSync(path.join(dir,'trace.json'),JSON.stringify({actual,ref,reference,before,after,trace},null,2),{flag:'wx'});
    const code=paused?mark:trace.codedTime*rate;
    assert.ok(Number.isInteger(code)&&code>=mark&&code<32,'回调时码不属于原流');
    const decoded=await atFrame(refVideo,code);
    await direct.waitForTimeout(100);
    const expected=await bitmap(ui,direct,path.join(dir,'at-cut.png'));
    const out=trace.samples.filter(s=>s.out);
    const shown=frames.filter(f=>f.left>=box.x+box.width && f.right>0 && (!reverse||f.at<trace.back));
    fs.writeFileSync(path.join(dir,'cut.json'),JSON.stringify({code,decoded,expected,shown}),{flag:'wx'});
    log('转场采集',{dir,label,code,expected,actual,reference,before,after,events:trace.events,identities:trace.identities,
      initial:trace.before,first:out[0],last:out.at(-1),final:trace.final,released:trace.released,
      n:frames.length,exposed:shown.map(f=>[f.i,f.left,f.right,f.code,f.guard,f.hash.slice(0,10)])});
    return {frames,shown,trace,out,reference,before,after,code,expected};
  });
}

function verify(m,kind) {
  const {frames,shown,trace,out,reference,before,code,expected}=m;
  const reverse=kind==='reverse'||kind==='hold', paused=kind==='pause'||kind==='hold';
  assert.ok(frames.length>1 && out.length>1,'缺少离场采样');
  assert.equal(reference.hash,before.hash,'定位帧和直接显示不同');
  assert.ok(shown.length>0,'未采得未被遮挡的转场帧');
  for(const f of shown){
    assert.ok(f.guard,'色条不可读，疑似黑屏或封面');
    assert.equal(f.code,code,'画面与切页时码不一致');
    assert.equal(f.hash,expected.hash,'同码实画不同');
  }
  for(const row of frames){
    if(row.left>=box.x+24 && row.right>0 && (!reverse||row.at<trace.back)){
      assert.ok(row.guard && row.code===code,'切页未遮挡的时码错误');
    }
  }
  assert.equal(trace.identities,1,'切页重复创建了解码实例');
  assert.equal(trace.before.paused,paused);
  assert.ok(trace.before.audio>0&&!trace.before.muted && trace.before.volume===.56);
  assert.ok(trace.samples.every(s=>s.count<=1&&s.active<=1&&s.layers>=1&&s.layers<=2));
  assert.ok(out.every(s=>s.out.same && s.out.paused && s.out.sameShape && s.out.ready>=2 && s.layers===2));
  const first=out[0].out;
  assert.ok(first.t>=trace.before.t && first.t<(code+1)/rate);
  assert.ok(trace.before.transform && first.x>=trace.before.x);
  assert.ok(out.every(s=>s.out.transform===first.transform && s.out.t===first.t));
  assert.ok(!trace.events.some(e=>e.event==='playing'&&e.at>=trace.sent&&(!reverse||e.at<trace.back)),'旧层重复播放');
  assert.ok(!trace.events.some(e=>['loadstart','error'].includes(e.event)),'重复载入或解码失败');
  assert.equal(trace.samples.at(-1).layers,1);
  if(reverse){
    assert.ok(trace.back && trace.connected && trace.final?.same && trace.final.paused===paused);
    assert.ok(trace.final.x>first.x);
    if(paused){
      assert.equal(trace.final.t,first.t);
      assert.equal(m.after.hash,expected.hash);
    }else{
      assert.ok(trace.final.t>first.t);
    }
    assert.ok(!trace.events.some(e=>['emptied','seeking','loadstart'].includes(e.event)));
  }else{
    assert.ok(!trace.connected && trace.released && !trace.final);
  }
}

for (const srgb of [false,true]) for(let trial=1;trial<=3;trial++) {
  const labelBase=(srgb?'srgb':'native')+'-'+trial;
  for(const kind of ['pause','play','reverse','hold']){
    const label=labelBase+'-'+kind;
    test('D08 转场实画 '+label,{timeout:30000},async()=>{
      const m=await one(srgb,label,kind==='pause'||kind==='hold',kind==='reverse'||kind==='hold');
      verify(m,kind);
      // 只变动已采证据的副本，验证缺码、换帧、重挂和误播不能混入正常转场。
      const faults=[
        ['缺帧',x=>{x.shown=[];}],
        ['近邻',x=>{x.shown[0].code++;}],
        ['黑屏',x=>{x.shown[0].guard=false;}],
        ['同码失真',x=>{x.shown[0].hash='';}],
        ['重复解码实例',x=>{x.trace.identities++;}],
        ['重复播放',x=>{x.trace.events.push({event:'playing',at:x.trace.sent});}],
        ['图元跳回',x=>{x.out[0].out.x=0;}],
        ['提前释放',x=>{x.out[0].out.ready=0;}],
      ];
      for(const [name,change] of faults){
        const copy=structuredClone(m);change(copy);
        assert.throws(()=>verify(copy,kind),assert.AssertionError,name);
      }
      log('转场阻断',{label,negative:faults.map(([name])=>name),shown:m.shown.length,code:m.code});
    });
  }
}
