// 默认仅短测。DS_VERIFY_DIST 指向待测 dist，DS_VERIFY_DIR 指向隔离记录目录。
// 对照与候选均设 DS_ENDURANCE=full 和相同的 DS_ENDURANCE_FIXTURE 合成稿绝对路径。
// 首次加 DS_ENDURANCE_PREPARE=1 可预制，旧版加 DS_LEGACY=1，候选加 DS_ENDURANCE_REFERENCE=旧版报告路径。
// 全程隐藏窗口并禁止外放。观测帧、解码量和播放意图，不能替代会场显示器、声卡与听感验收。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { core, directory, dist, log, read, run, sha } from '../p0/support.mjs';
import { digest, importedProject, importWorker } from '../p0/pptx.mjs';
import { present, withApp } from '../p0/electron.mjs';

const env=process.env, full=env.DS_ENDURANCE==='full', legacy=env.DS_LEGACY==='1';
const plan={
  seconds:Number(env.DS_ENDURANCE_SECONDS ?? (full?5400:24)),
  hot:Number(env.DS_ENDURANCE_HOT ?? (full?1800:8)),
  cycles:Number(env.DS_ENDURANCE_CYCLES ?? (full?100:3))
};
assert.ok(Object.values(plan).every(n=>Number.isSafeInteger(n)&&n>0)&&plan.hot<plan.seconds);
if(full) assert.ok(plan.seconds>=5400 && plan.hot>=1800 && plan.cycles>=100);
const report={full,legacy,plan,errors:[],passed:false};
const fileHash=file=>digest(fs.createReadStream(file));
const videoIds=['11','12','13'], volumes=[.25,.5,.75];
const input=directory('synthetic');
const fixture=env.DS_ENDURANCE_FIXTURE ? path.resolve(env.DS_ENDURANCE_FIXTURE) : path.join(input,'triple.pptx');
assert.equal(path.extname(fixture),'.pptx');
const ffmpeg=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-n','-filter_threads','1',...args],{cwd:input});

// 三份可区分的原流。角标颜色标识通道，黑白位标识片段内帧序，封装时延展 PTS，放映端不循环或重新编码。
async function makeFixture(){
  const duration=plan.seconds+90, tracks=[];
  createSyntheticPptx(path.join(input,'template.pptx'),{prefix:'Stage',slideCount:5,withVideo:true,videosPerSlide1:3});
  for(const [index,color] of ['red','green','blue'].entries()){
    const seed=color+'.mp4', file='video'+(index+1)+'.mp4';
    const bits=Array.from({length:8},(_,i)=>
      "drawbox=x="+(148+i*82)+":y=40:w=72:h=72:t=fill:color=white:enable='bitand(n,"+(1<<i)+")'");
    ffmpeg('-f','lavfi','-i','testsrc=duration=6:size=1920x1080:rate=30','-vf',[
      'hue=h='+index*120,'drawbox=x=20:y=24:w=815:h=104:t=fill:color=black',
      'drawbox=x=36:y=40:w=96:h=72:t=fill:color='+color,...bits].join(','),
      '-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-crf','21','-bf','0','-g','60','-preset','veryfast',seed);
    // 取稳定的 300 个 AAC 帧，三路频率在这一时长内均为完整周期。长片不反复插入编码器的前导帧。
    ffmpeg('-f','lavfi','-i','sine=sample_rate=48000:duration=7:frequency='+(330+index*220),
      '-c:a','aac','-b:a','64k','-threads','1',color+'-raw.aac');
    ffmpeg('-i',color+'-raw.aac','-ss','0.128','-frames:a','300','-c','copy',color+'.aac');
    ffmpeg('-stream_loop','-1','-i',seed,'-stream_loop','-1','-i',color+'.aac','-t',String(duration),
      '-c','copy','-bsf:a','aac_adtstoasc','-movflags','+faststart',file);
    const {streams:[v,a]}=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',file],{cwd:input}));
    assert.deepEqual([v.codec_name,v.width,v.height,v.avg_frame_rate,+v.nb_frames,a.codec_name],
      ['h264',1920,1080,'30/1',duration*30,'aac']);
    tracks.push(await fileHash(path.join(input,file)));
  }
  // 逐项写入，避免把长片和压缩包同时读入内存。固定时间戳供跨版本核对。
  execFileSync('python3',['-I','-B','-c',`
import shutil, sys, zipfile
with zipfile.ZipFile('template.pptx') as src, zipfile.ZipFile(sys.argv[1],'x') as out:
    for name in src.namelist():
        with out.open(zipfile.ZipInfo(name),'w') as target:
            with (open(name.split('/')[-1],'rb') if name.endswith('.mp4') else src.open(name)) as stream:
                shutil.copyfileobj(stream, target, 1<<20)
`,fixture],{cwd:input});
  fs.writeFileSync(fixture+'.json',JSON.stringify({duration,tracks,sha:await fileHash(fixture)}),{flag:'wx'});
}

async function deck(){
  if(!fs.existsSync(fixture)) await makeFixture();
  const source=read(fixture+'.json');
  assert.ok(source.duration>plan.seconds && source.tracks.length===3 && new Set(source.tracks).size===3);
  assert.equal(await fileHash(fixture),source.sha);
  report.source=source;
  const p=importedProject(await importWorker(fixture));
  const [main,entry,left,right,last]=p.mainOrder;
  p.mainOrder=[entry,main,left,right,last]; p.homeSceneId=entry;
  const slots=p.scenes[main].mediaSlots;
  assert.deepEqual(slots.map(v=>v.partPath),[1,2,3].map(i=>'ppt/media/video'+i+'.mp4'));
  if(!legacy) assert.deepEqual(slots.map(v=>v.objectId),videoIds);
  for(const [i,slot] of slots.entries()){
    if(!legacy) assert.equal(p.sources[p.scenes[main].sourceId].assets[slot.assetId].sha256,source.tracks[i]);
    Object.assign(slot,{muted:i===2,volume:volumes[i],autoPlay:true,loop:false});
  }
  p.hotspots.open={hotspotId:'open',label:'耐久双窗',hostSceneId:main,rect:{x:.02,y:.02,width:.1,height:.1},
    anchorMode:'fixed',action:{type:'popup-group',groupId:'glass'}};
  p.popupGroups.glass={groupId:'glass',hotspotId:'open',name:'双窗',items:[left,right].map((sceneId,i)=>({
    itemId:i?'right':'left',sceneId,label:i?'右':'左',cue:{type:'immediate'},lowerVideoPolicy:'continue',
    stageRect:{x:i ? .55 : .08,y:.25,width:.37,height:.5},enterEffect:'hero-zoom',exitEffect:'fade',
    surface:{mode:'frosted-glass',tint:'dark',opacity:.3,blurPx:18,hairline:true,stripPlates:true,keepChartPlate:false}
  }))};
  const doc=path.join(input,'show.deckstage');
  fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(p)),{flag:'wx'});
  fs.writeFileSync(path.join(input,'accept-fonts'),'');
  return {doc,ids:p.mainOrder};
}

// 只读计量。监听实际启动请求和提交给合成器的帧，不另设视频或音轨，也不替应用触发播放。
function observe(ids){
  const clips=new Map(), spread=[], visibleSpread=[], errors=[];
  let watch=false, glass=false, previous=0, maxGapMs=0;
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(...args){
    const id=this.closest('[data-spid]')?.dataset.spid;
    if(ids.includes(id) && !clips.has(id)){
      const video=this, trace={video,waiting:0};
      clips.set(id,trace);
      video.addEventListener('waiting',()=>trace.waiting++);
      video.addEventListener('error',()=>errors.push(id+' 解码异常'));
      video.addEventListener('pause',()=>{if(watch) errors.push(id+' 意外暂停');});
      const record=(_,frame)=>{
        trace.first ??= frame.expectedDisplayTime;
        trace.pts=frame.mediaTime;
        trace.frames=frame.presentedFrames;
        if(video.isConnected) video.requestVideoFrameCallback(record);
      };
      video.requestVideoFrameCallback(record);
    }
    return play.apply(this,args);
  };
  const plates=()=>{
    const items=[...document.querySelectorAll('.ds-popup-anchor')];
    return items.length===2 && items.every(item=>{
      const panel=item.querySelector('.ds-popup-plate');
      if(!panel?.getBoundingClientRect().width) return false;
      const css=getComputedStyle(panel);
      return css.backdropFilter.includes('blur(') && +css.opacity>=.95;
    });
  };
  const sample=()=>ids.map(id=>{
    const {video:v,first,pts,frames,waiting}=clips.get(id);
    const {totalVideoFrames:total,droppedVideoFrames:dropped}=v.getVideoPlaybackQuality();
    return {id,first,pts,frames,waiting,total,dropped,time:v.currentTime,paused:v.paused,
      muted:v.muted,volume:v.volume,ready:v.readyState,attached:v.isConnected,
      width:v.videoWidth,height:v.videoHeight,decodedAudio:v.webkitAudioDecodedByteCount};
  });
  const range=a=>1000*(Math.max(...a)-Math.min(...a));
  const tick=now=>{
    if(!watch) return;
    if(now-previous>=90){
      const lanes=[...clips.values()];
      maxGapMs=Math.max(maxGapMs,now-previous);
      previous=now;
      if(glass&&!plates()) errors.push('双窗磨砂中断');
      if(lanes.some(({video:v})=>v.paused||v.error||v.ended||!v.isConnected)) errors.push('视频中断');
      spread.push(range(lanes.map(({video})=>video.currentTime)));
      visibleSpread.push(range(lanes.map(({pts})=>pts)));
    }
    requestAnimationFrame(tick);
  };
  const p95=a=>a.sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1];
  window.probe={
    plates,sample,errors,urls:()=>ids.map(id=>clips.get(id).video.currentSrc),
    ready:()=>clips.size===3 && sample().every(v=>v.frames>0 && v.time>.5 && !v.paused),
    start(){watch=true; glass=true; previous=performance.now(); requestAnimationFrame(tick); return sample();},
    release(){glass=false;},
    finish(){watch=false; return {lanes:sample(),count:spread.length,maxGapMs,p95Ms:p95(spread),frameP95Ms:p95(visibleSpread),errors};}
  };
}

async function popup(page,open){
  await page.locator(open?'button[title="耐久双窗"]':'.ds-popup-close-all').first().click();
  await page.waitForFunction(open=>open?window.probe.plates():!document.querySelector('.ds-popup-anchor'),open);
}
const send=(page,type,args={})=>page.evaluate(cmd=>window.deckstage.sendPlaybackCommand(cmd),{type,...args});
const state=page=>page.evaluate(async()=> (await window.deckstage.getWindowBootstrap()).state);
const ready=async(page,scene,mode)=>{
  const end=performance.now()+20000;
  let s;
  do{
    s=await state(page);
    if(s.live?.fault) throw Error(s.live.fault);
    if(s.currentMainSceneId===scene && !s.live?.pending && !s.live?.closingForNavigation &&
       (!mode || s.live.mode===mode)) return;
    await sleep(30);
  }while(performance.now()<end);
  throw Error('未收到稳定现场 '+JSON.stringify(s.live));
};

async function emergency(aud,desk,[,main,first,second,last]){
  const step=async(type,scene,mode,args)=>{
    await send(desk,type,args);
    await ready(aud,scene,mode);
  };
  const frozen=async()=>{
    await aud.waitForFunction(()=>window.probe.sample().every(v=>v.paused && v.muted && v.ready>=2));
    return aud.evaluate(()=>window.probe.sample());
  };
  await popup(aud,true);
  await step('stage-hold',main,'hold');
  const before=await frozen();
  await step('stage-send',first,'hold',{sceneId:first});
  await step('stage-resume',first,'live');
  await step('nav-next',second,'live');
  await step('nav-next',last,'live');
  await step('stage-black',last,'black');
  await aud.locator('[data-stage-black]').waitFor();
  const start=performance.now();
  await step('stage-return',main,'black');
  const confirmedMs=performance.now()-start;
  await aud.locator('[data-stage-black]').waitFor();
  await step('stage-unblack',main,'hold');
  await aud.waitForFunction(()=>window.probe.plates());
  const after=await frozen();
  assert.ok(after.every(v=>v.attached),'原位恢复未命中，请核对重建路径');
  report.returned={confirmedMs,lanes:after.map((v,i)=>({
    id:v.id,timeErrorMs:1000*Math.abs(before[i].time-v.time),frameErrorMs:1000*Math.abs(before[i].pts-v.pts)
  }))};
  await step('stage-resume',main,'live');
  await aud.waitForFunction(()=>window.probe.ready());
  const resumed=await aud.evaluate(()=>window.probe.sample());
  checkLanes(resumed);
  await popup(aud,false);
}

function checkLanes(lanes){
  assert.deepEqual(lanes.map(v=>v.id),videoIds);
  assert.ok(lanes.every((v,i)=>v.width===1920 && v.height===1080 && v.attached && !v.paused &&
    v.volume===volumes[i] && v.muted===(i===2) && v.frames>0 && v.ready>=2),
    '实际同播、解码尺寸或分路音量不符 '+JSON.stringify(lanes));
}

async function measure(ui, {doc,ids}){
  const {app}=ui;
  const memory=async()=>app.evaluate(({app})=>app.getAppMetrics().reduce((kb,item)=>kb+item.memory.workingSetSize,0)/1024);
  report.memoryMiB={studio:await memory(),peak:0};
  // 仅在隔离进程内枚举双屏。全屏画面沿用真实显示器坐标，操作屏在左侧，两个窗口均保持隐藏。
  report.machine=await app.evaluate(({screen,app})=>{
    const target=screen.getPrimaryDisplay(),x=target.bounds.x-target.bounds.width;
    const left={...target,id:target.id+101,bounds:{...target.bounds,x},workArea:{...target.workArea,x}};
    screen.getPrimaryDisplay=()=>left;
    screen.getAllDisplays=()=>[left,target];
    return {resolution:target.size,scale:target.scaleFactor,electron:process.versions.electron,
      gpu:app.getGPUFeatureStatus().gpu_compositing,audioSuppressed:app.commandLine.hasSwitch('mute-audio')};
  });
  assert.ok(report.machine.audioSuppressed);
  report.machine.host=sha(os.hostname()+os.release()+os.arch()+os.cpus()[0].model);
  const aud=await present(ui,doc);
  const deadline=performance.now()+15000;
  let desk;
  while(!desk && performance.now()<deadline){
    desk=app.windows().find(w=>w.url().endsWith('?role=presenter'));
    if(!desk) await sleep(50);
  }
  assert.ok(desk,'未建立控制窗');
  for(const win of [desk,aud]){
    win.on('pageerror',e=>report.errors.push(e.message));
    win.on('crash',()=>report.errors.push('渲染器终止'));
    assert.equal(await (await app.browserWindow(win)).evaluate(w=>w.isFocused()||w.isVisible()),false);
  }
  await ready(aud,ids[0]);
  report.machine.grid=await aud.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]);
  assert.deepEqual(report.machine.grid.slice(0,2),[1920,1080]);
  assert.equal(Boolean((await state(aud)).live),!legacy,'旧版或候选身份不符');
  await aud.evaluate(observe,videoIds);
  await send(aud,'nav-next');
  await ready(aud,ids[1]);
  await aud.waitForFunction(()=>window.probe.ready(),null,{timeout:20000});
  await popup(aud,true);
  const initial=await aud.evaluate(()=>window.probe.start());
  checkLanes(initial);
  const starts=initial.map(v=>v.first);
  report.firstMs=Math.max(...starts)-Math.min(...starts);
  log('三路首帧与双磨砂已命中',{firstMs:report.firstMs,grid:report.machine.grid});
  const urls=await aud.evaluate(()=>window.probe.urls());
  assert.equal(new Set(urls).size,3);
  const begin=performance.now(), lastFrame=initial.map(()=>begin);
  let prior=initial;
  const elapsed=()=>Math.min((performance.now()-begin)/1000,...prior.map((v,i)=>v.time-initial[i].time));
  const wait=async end=>{
    while(elapsed()<end){
      await sleep(Math.min(10000,Math.max(80,(end-elapsed())*1000)));
      const {lanes,errors}=await aud.evaluate(()=>({lanes:window.probe.sample(),errors:window.probe.errors}));
      assert.deepEqual(errors,[]);
      checkLanes(lanes);
      const resident=await memory();
      report.memoryMiB.peak=Math.max(report.memoryMiB.peak,resident);
      const stamp={wall:(performance.now()-begin)/1000,resident,lanes};
      fs.appendFileSync(path.join(run,'metrics.jsonl'),JSON.stringify(stamp)+'\n');
      assert.ok(lanes.every((v,i)=>v.time>=prior[i].time && v.pts>=prior[i].pts),'时码或呈现帧回退');
      for(const [i,v] of lanes.entries()){
        if(v.frames>prior[i].frames) lastFrame[i]=performance.now();
        assert.ok(performance.now()-lastFrame[i]<20000,'两次心跳未能确认帧推进');
      }
      assert.ok(stamp.wall<end+65,'未能持续推进，停止等待');
      prior=lanes;
    }
  };
  await wait(plan.hot);
  report.dense=elapsed();
  log('连续双磨砂实播',{seconds:report.dense});
  await aud.evaluate(()=>window.probe.release());
  report.cycles=0;
  const half=(plan.seconds-plan.hot)/(2*plan.cycles);
  for(let i=0;i<plan.cycles;i++){
    if(i) await popup(aud,true);
    await wait(plan.hot+(2*i+1)*half);
    await popup(aud,false);
    report.cycles++;
    if(report.cycles%10===0) log('已核准开合',{count:report.cycles});
    await wait(plan.hot+(2*i+2)*half);
  }
  const record=await aud.evaluate(()=>window.probe.finish());
  report.seconds=elapsed();
  report.clock={count:record.count,maxGapMs:record.maxGapMs,p95Ms:record.p95Ms,frameP95Ms:record.frameP95Ms};
  assert.deepEqual(record.errors,[]);
  checkLanes(record.lanes);
  report.memoryMiB.closed=await memory();
  // 只按 Chromium 实际交付及丢弃帧的增量计率。片长乘帧率不能作为分母。
  report.lanes=record.lanes.map((v,i)=>{
    const total=v.total-initial[i].total,dropped=v.dropped-initial[i].dropped,presented=v.frames-initial[i].frames;
    assert.ok([total,dropped,presented].every(Number.isSafeInteger) &&
      total>dropped && dropped>=0 && presented>0 && v.pts>initial[i].pts);
    return {id:v.id,total,dropped,presented,dropRate:dropped/total,initial:initial[i],last:v};
  });
  report.audioDecodedBytes=record.lanes.map((v,i)=>v.decodedAudio===undefined?null:v.decodedAudio-initial[i].decodedAudio);
  if(!legacy) await emergency(aud,desk,ids);
  await send(aud,'nav-prev');
  await ready(aud,ids[0]);
  await aud.locator('video').first().waitFor({state:'detached'});
  await sleep(2500);
  report.memoryMiB.released=await memory();
  for(const [i,url] of urls.entries()){
    assert.ok(url.startsWith('http://127.0.0.1:'));
    const body=await fetch(url,{cache:'no-store',redirect:'error'});
    assert.equal(body.status,200);
    assert.equal(await digest(body.body),report.source.tracks[i],'播放器原流摘要不符');
  }
  await ui.page.evaluate(()=>window.deckstage.stopPresentation());
  report.memoryMiB.stopped=await memory();
}

async function main(){
  const preparing=env.DS_ENDURANCE_PREPARE==='1';
  assert.ok(!env.DS_ENDURANCE || ['full','quick'].includes(env.DS_ENDURANCE));
  assert.ok(!preparing || env.DS_ENDURANCE_FIXTURE,'预制长测必须指定专用合成稿路径');
  const baseline=env.DS_ENDURANCE_REFERENCE ? read(env.DS_ENDURANCE_REFERENCE) : null;
  if(full&&!legacy&&!preparing) assert.ok(baseline?.full && baseline.legacy && baseline.measured,'正式对照需要完整旧版测量');
  report.build=await fileHash(path.join(dist,'main','index.cjs'));
  report.renderer=await fileHash(path.join(dist,'renderer','index.html'));
  report.preload=await fileHash(path.join(dist,'preload','index.cjs'));
  const data=await deck();
  if(preparing){ log('仅预制并回读合成稿，未运行播放器',report.source); return; }
  if(baseline){
    assert.equal(baseline.source.sha,report.source.sha);
    assert.deepEqual(baseline.plan,plan);
    assert.notEqual(baseline.build,report.build);
  }
  // 隐藏必须发生在构造原生窗之前。仅靠 browser-window-created 回调来不及拦住 macOS 的原生全屏。
  env.DS_VERIFY_DIST=dist;
  env.DS_VERIFY_DIR ??=run;
  env.DS_CAPTURE_GRID='1920x1080';
  await import('../fidelity/hidden.cjs');
  await withApp(input,async ui=>{
    let timer;
    const limit=new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('耐久阶段超时')),(plan.seconds+180)*1000);
    });
    try{ await Promise.race([measure(ui,data),limit]); }
    finally{ clearTimeout(timer); }
  });
  assert.deepEqual(report.errors,[]);
  assert.ok(report.clock.count>0 && report.dense>=plan.hot && report.seconds>=plan.seconds && report.cycles===plan.cycles);
  report.measured=true;
  if(baseline){
    assert.ok(baseline.measured && baseline.legacy && !legacy);
    assert.deepEqual(report.machine,baseline.machine);
    assert.deepEqual(baseline.lanes.map(v=>v.id),videoIds);
    report.dropIncrease=report.lanes.map((v,i)=>v.dropRate-baseline.lanes[i].dropRate);
  }
  log('耐久测量',{full,legacy,seconds:report.seconds,dense:report.dense,cycles:report.cycles,
    firstMs:report.firstMs,clock:report.clock,returned:report.returned,memory:report.memoryMiB,
    rates:report.lanes.map(v=>v.dropRate),increase:report.dropIncrease});
  if(legacy) return;
  assert.ok(report.firstMs<=100,'首帧差超过 100 ms');
  assert.ok(report.clock.p95Ms<=50,'同播时码差 P95 超过 50 ms');
  assert.ok(report.returned.lanes.every(v=>v.timeErrorMs<=50 && v.frameErrorMs<=50),'应急返回定位误差超过 50 ms');
  if(baseline) assert.ok(report.dropIncrease.every(rate=>rate<.01),'存在一路新增掉帧率达到或超过 1%');
  report.passed=full && Boolean(baseline);
}

export {deck,ready,send,popup};
if(process.argv[1] && fs.realpathSync(process.argv[1])===fs.realpathSync(new URL(import.meta.url))){
  try{ await main(); }
  catch(error){ report.errors.push(String(error)); throw error; }
  finally{ fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)); }
}
