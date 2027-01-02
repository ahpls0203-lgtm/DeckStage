import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import {core,directory,log,sha} from '../p0/support.mjs';
import {present,audienceWindow} from '../p0/electron.mjs';
import {installMeter} from '../media-instances/measure.mjs';
import {isolated} from '../fidelity/surface.mjs';
import {openEditor} from '../source-update/ui.mjs';
import {start,deck} from './project.mjs';

start();
for(const type of ['close-all','nav-next']){
  test('D05 同播时钟、分路实音与退场静音 '+type,async()=>{
    const dir=directory(type), muted=type==='nav-next';
    const {doc}=await deck(dir,'show','bare',(p,a,sc,slots)=>{
      const next=Object.keys(p.scenes).find(id=>id!==p.homeSceneId&&id!==sc.sceneId);
      assert.ok(next);
      p.mainOrder.push(next);
      for(const slot of slots)slot.autoPlay=true;
      a.pages[0].mediaSound={[slots[0].slotId]:{muted:false,volume:.25},[slots[1].slotId]:{muted,volume:.75}};
    });
    await isolated(dir,false,async ui=>{
      const page=await present(ui,doc);
      await page.evaluate(installMeter,false);
      await page.waitForFunction(()=>window.measure.ready());
      await page.evaluate(()=>window.deckstage.sendPlaybackCommand({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'}));
      await page.waitForFunction(()=>[0,1].every(i=>window.measure.targets[i]?.currentTime>.2),null,{timeout:3500});
      const {start,stop,times,values,record}=await page.evaluate(async type=>{
        const {ac,targets:[a,b]}=window.measure;
        const at=()=>Math.round(ac.currentTime*ac.sampleRate);
        const times=[], start=at();
        const values=[a,b].map(m=>[m.muted,m.volume]);
        for(let i=0;i<60;i++){
          await new Promise(resolve=>setTimeout(resolve,16));
          if(a.paused||b.paused||a.error||b.error)throw Error('双路未持续同播');
          times.push([a.currentTime,b.currentTime]);
        }
        const stop=at();
        window.deckstage.sendPlaybackCommand({type});
        await new Promise(resolve=>setTimeout(resolve,700));
        return {start,stop,times,values,record:await window.measure.read()};
      },type);
      const {clock,rate,pcm,final}=record, bytes=Buffer.from(pcm,'base64');
      const rms=[0,0],end=[0,0];
      let n=0;
      for(const [j,[frame]] of clock.entries()){
        if(j)assert.equal(frame,clock[j-1][0]+128);
        for(let i=0;i<128;i++){
          const sample=frame+i, active=sample>=start&&sample<stop;
          if(active)n++;
          for(const k of [0,1]){
            const v=bytes.readFloatLE(((j*2+k)*128+i)*4);
            if(v!==0)end[k]=sample;
            if(active)rms[k]+=v*v;
          }
        }
      }
      const levels=rms.map(v=>Math.sqrt(v/n)), tail=end.map(last=>Math.max(0,last-stop+1)*1000/rate);
      const drift=times.map(([a,b])=>Math.abs(a-b)*1000).sort((a,b)=>a-b);
      const p95=drift[Math.ceil(drift.length*.95)-1];
      log('同播分路实收',{type,values,n,rate,levels,tail,p95,observations:times.length,first:times[0],last:times.at(-1)});
      assert.deepEqual(values,[[false,.25],[muted,.75]]);
      assert.ok(n>rate*.7&&clock.at(-1)[0]>stop+rate*.35&&final.every(v=>v.paused));
      assert.ok(times.length===60&&p95<=50&&times[0].every((t,i)=>times.at(-1)[i]-t>.7));
      assert.ok(levels[0]>.01 && (muted?end[1]===0:Math.abs(levels[1]/levels[0]-3)<.05));
      assert.ok(tail.every(ms=>ms<=30));
    });
  });
}

for(const ended of [false,true])test('D05 双路快照冷恢复'+(ended?'终点静音再重播':'先定位并保持暂停'),async()=>{
  const dir=directory(ended?'replay':'resume');
  const {doc,project,info}=await deck(dir,'show','bare',(_p,_a,_sc,slots)=>{
    if(ended)Object.assign(slots[0],{trimInMs:400,trimOutMs:900});
  });
  const engine=new core.PlaybackEngine(project);
  engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'});
  const instance=engine.getState().activeGroups[0].runtimeInstanceId;
  const expected=[ended?.895:.4,.7];
  const states=Object.fromEntries(info.slots.map((s,i)=>[instance+':A:'+info.scene+':'+s.slotId,
    {currentTime:expected[i],paused:true,ended:ended&&i===0}]));
  const snapshot=engine.exportRecoverySnapshot(undefined,states);
  engine.destroy();
  await isolated(dir,false,async ui=>{
    await ui.select(doc);
    const result=await ui.page.evaluate(async snapshot=>{
      const {project}=await window.deckstage.openProjectDialog();
      return window.deckstage.startPresentation(project,project.homeSceneId,snapshot,true);
    },snapshot);
    assert.ok(result.ok);
    const page=await audienceWindow(ui);
    const vs=page.locator('.ds-popup-anchor video');
    await vs.nth(1).waitFor({state:'attached',timeout:5000});
    const measured=await vs.evaluateAll(async vs=>{
      await new Promise(resolve=>setTimeout(resolve,550));
      return vs.map(v=>({time:v.currentTime,paused:v.paused,ready:v.readyState,seeking:v.seeking,muted:v.muted}));
    });
    log('双路恢复实收',{expected,measured});
    assert.equal(measured.length,2);
    assert.ok(measured.every((m,i)=>m.paused&&!m.seeking&&m.ready>=2&&Math.abs(m.time-expected[i])<=.05));
    if(ended){
      assert.ok(measured[0].muted);
      await page.getByRole('button',{name:'继续',exact:true}).click();
      // 继续只发起恢复。等舞台回执和画面都放行后，才把下一次物理点击计作重播。
      await page.locator('[data-stage-output=live] [data-stage-view=active]:not([inert]) '+
        '.ds-popup-anchor [data-layer-key]:not([data-frozen])').waitFor();
      const resumed=await page.evaluate(async()=>{
        const {live,awaitingRecoveryResume}=(await window.deckstage.getWindowBootstrap()).state;
        return {...live,awaitingRecoveryResume};
      });
      assert.equal(resumed.mode,'live');
      assert.ok(!resumed.fault&&!resumed.pending&&!resumed.closingForNavigation&&!resumed.awaitingRecoveryResume);
      const owner=page.locator('.ds-popup-anchor .pp-media[data-spid="11"]');
      const r=await owner.boundingBox();
      assert.ok(await owner.evaluate((el,r)=>{
        const root=el.getRootNode(),x=r.x+r.width/2,y=r.y+r.height/2;
        return document.elementFromPoint(x,y)===root.host&&el.contains(root.elementFromPoint(x,y));
      },r),'裁剪视频中心未能接收点击');
      await page.mouse.click(r.x+r.width/2,r.y+r.height/2);
      await page.waitForTimeout(190);
      const replay=await vs.first().evaluate(v=>({paused:v.paused,time:v.currentTime,muted:v.muted}));
      log('裁剪终点重播',{replay});
      assert.ok(!replay.paused&&!replay.muted&&replay.time>=.4&&replay.time<.85);
    }
  });
});

test('F21 连续探测、生成与拒绝覆盖，保留超宽画面及两路原声', async () => {
  const dir=directory('wide'), source=dir+'/original.mp4', output=dir+'/copy.mp4';
  execFileSync('ffmpeg',['-nostdin','-v','error','-n','-f','lavfi','-i','color=blue:s=2048x1152:r=30:d=0.5',
    '-f','lavfi','-i','sine=frequency=500:duration=0.5','-f','lavfi','-i','sine=frequency=750:duration=0.5',
    '-map','0:v','-map','1:a','-map','2:a','-c:v','libx264','-c:a','aac',source]);
  const bytes=fs.readFileSync(source), queue=new core.MediaToolQueue();
  const optimize=()=>queue.optimizeVideoForPlayback(source,output,bytes.length);
  const [result,probe]=await Promise.all([optimize(),queue.probeMedia(source)]);
  const original=sha(bytes), copy=sha(fs.readFileSync(output));
  assert.deepEqual([probe.width,probe.height,probe.audioTracks],[2048,1152,2]);
  assert.deepEqual([result.probe.width,result.probe.height,result.probe.audioTracks],[2048,1152,2]);
  for(const n of [0,1]){
    const pcm=f=>sha(execFileSync('ffmpeg',['-v','error','-i',f,'-map','0:a:'+n,'-c:a','copy','-f','adts','pipe:1']));
    assert.equal(pcm(source),pcm(output));
  }
  await assert.rejects(optimize(),{code:'EEXIST'});
  assert.equal(sha(fs.readFileSync(source)),original);
  assert.equal(sha(fs.readFileSync(output)),copy);
  assert.equal(fs.readdirSync(dir).length,2);
  log('副本核对',{original,copy,probe:result.probe});
});

for (const lane of ['show','offline','preview']) {
  test('D05 双路裁剪、循环及独立音量 '+lane,async()=>{
    const dir=directory(lane);
    const {doc}=await deck(dir,lane,'bare',(_p,a,sc,slots)=>{
      Object.assign(slots[0],{autoPlay:true,trimInMs:400,trimOutMs:900});
      Object.assign(slots[1],{autoPlay:true,loop:true,trimInMs:400,trimOutMs:1200});
      a.pages[0].mediaSound={[slots[0].slotId]:{muted:false,volume:.25},[slots[1].slotId]:{muted:true,volume:.75}};
      // 第二路同一素材，PPTX 尾剪 2.1 秒，比工程出点早 300 ms。
      let count=0;
      sc.html=sc.html.replace(/<video\b/g,tag=>++count===2?tag+' data-trim-end="2100"':tag);
      assert.equal(count,2);
    });
    await isolated(dir,false,async ui=>{
      const page=lane==='show'?await present(ui,doc):ui.page;
      if(lane==='preview'){
        await openEditor(ui,doc);
        await page.locator('[data-hotspot-id=h]').first().click();
        await ui.button('预览本组').click();
      } else await page.evaluate(()=>window.deckstage.sendPlaybackCommand({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'}));
      const videos=page.locator('.ds-popup-anchor video');
      await videos.nth(1).waitFor({state:'attached',timeout:5000});
      const sample=await videos.evaluateAll(async vs=>{
        const list=vs.map(v=>{
          const frames=[],seeks=[];
          const step=(_,meta)=>{frames.push(meta.mediaTime);v.requestVideoFrameCallback(step);};
          v.requestVideoFrameCallback(step);
          v.addEventListener('seeking',()=>seeks.push(v.currentTime));
          return {frames,seeks};
        });
        await new Promise(r=>setTimeout(r,1930));
        return vs.map((v,i)=>({...list[i],time:v.currentTime,muted:v.muted,volume:v.volume,paused:v.paused}));
      });
      log('裁剪实收',{lane,sample});
      const [a,b]=sample;
      assert.ok(a.paused && a.muted && a.volume===.25 && Math.abs(a.time-.9)<=.033);
      assert.ok(!b.paused && b.muted && b.volume===.75 && b.seeks.length>=2);
      for(const item of sample){
        assert.ok(item.frames.length>5 && Math.max(...item.frames)<=.933 && Math.min(...item.frames)>=.367);
        assert.ok(Math.max(...item.frames)>=.866);
      }
    },lane==='offline'?'show-offline':'studio');
  });
}
