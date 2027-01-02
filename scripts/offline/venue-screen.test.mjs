// 只在内存构造试片和放映状态，不打开用户稿件，不写成片，不接入系统音响。
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { build } = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('esbuild');
const source = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { webMediaSources } from '@deckstage/project';
import { AudienceStage } from './src/components/AudienceStage.tsx';
import { SlideRenderer } from './src/components/SlideRenderer.tsx';

const root = createRoot(document.querySelector('#stage'));
const project = { scenes: {}, mainOrder: ['source','ref','next'], mainTransition: 'fade', hotspots: {}, popupGroups: {} };
project.popupGroups.demo = {items:[{itemId:'panel',sceneId:'ref',fitMode:'contain',
  stageRect:{x:.2,y:.2,width:.5,height:.5},backgroundMode:'glass',glassIntensity:.6,
  enterEffect:'hero-zoom',exitEffect:'fade',pageTransition:'fade',playEndMode:'hold',pageSwitchMode:'auto'}]};
const shape = '<div class="pp-el" data-layer="slide" data-spid="shape" style="position:absolute;left:20px;top:20px;width:50px;height:50px;background:gold"></div>';
const timing = { main: [{auto:true,behaviours:[{type:'anim',keys:['shape'],attrs:['style.opacity'],begin:0,dur:30000,from:1,to:0}]}] };
for (const sceneId of project.mainOrder) {
  const tracks = sceneId === 'source' ? ['left', 'right', 'quiet'] : ['ref'];
  const clips = tracks.map((id,i) => '<div class="pp-media pp-el" data-layer="slide" data-spid="'+id+'" data-media="video" style="position:absolute;left:'+(i*200)+'px;top:100px"><video width="160" height="90" src="'+window.src+'"></video></div>').join('');
  project.scenes[sceneId] = {
    sceneId, sourceId:'source', width:640,height:360,title:'私密标题',
    html:'<section class="pp-slide" style="background:'+(sceneId==='source'?'white':'navy')+'">'+shape+clips+'</section>',
    mediaSlots: tracks.map((id,i)=>({objectId:id, slotId:id, layer:'slide',kind:'video',assetId:'clip',
      trimInMs:100,volume:i===1?.33:.65,muted:id==='quiet',autoPlay:true})),
    [webMediaSources]:new Map([[window.src,'clip']]),playerSlideData:{timing},
  };
}
let state = {version:1, currentMainSceneId:'source', mainTransitionKey:0, mainTransitionDirection:1,
  activeGroups:[],pausedVideoLayers:[],topmostGlassGroupId:null,showGlobalCloseAll:false,
  showAudienceHotspotHints:false,laserPoint:null,awaitingRecoveryResume:false,live:{instanceId:'original',epoch:1,mode:'live'}};
window.events=[];
window.setState = (patch={}) => {
  state={...state,...patch};
  flushSync(() => root.render(<AudienceStage project={project} state={state} dispatch={e=>events.push(e)}
    penTool={patch.penTool} onConfirmEnd={()=>events.push({type:'exit'})} />));
};
// 必须命中推移途中再触发保护，不能拿首尾帧代替。
window.interruptPush = async () => {
  const origin = state;
  const initial = document.querySelector('[data-slide-slot="incoming"]');
  project.mainTransition = 'push';
  window.setState({currentMainSceneId:'next',mainTransitionKey:1,
    live:{instanceId:'original',epoch:20,mode:'live',pending:'navigate'},
    restoredMediaStates:undefined,restoredAnimationStates:undefined,restoredInk:undefined});
  const until=performance.now()+12000;
  while (performance.now()<until) {
    await new Promise(requestAnimationFrame);
    const outgoing=document.querySelector('[data-slide-slot="outgoing"]');
    if (!outgoing) break;
    const style=getComputedStyle(outgoing);
    if (style.transform==='none') continue;
    const dx=Math.abs(new DOMMatrixReadOnly(style.transform).m41);
    if (dx<1 || dx>=outgoing.clientWidth-1) continue;
    window.setState({...origin,live:{instanceId:'original',epoch:21,mode:'hold'}});
    await new Promise(requestAnimationFrame);
    const restored=document.querySelector('[data-slide-slot="incoming"]');
    const box=restored.getBoundingClientRect();
    const computed=getComputedStyle(restored);
    return {same:initial===restored,x:box.x,width:box.width,opacity:computed.opacity,transform:computed.transform,
      outgoing:!!document.querySelector('[data-slide-slot="outgoing"]')};
  }
  throw Error('未命中推移转场中间帧');
};
window.preview = () => flushSync(() => root.render(<SlideRenderer scene={{...project.scenes.source,html:'<section class="pp-slide"><audio autoplay src="'+src+'"></audio><video autoplay src="'+src+'"></video></section>'}} mode="thumbnail" width={600} height={350}/>));
window.setState();
`;

test('观众窗原位保留、黑屏、逐路播停、漂移重建、私密提示隔离', { timeout: 90000 }, async () => {
  const video = execFileSync('ffmpeg', ['-v','error','-nostdin','-f','lavfi','-i','testsrc2=size=160x90:rate=30',
    '-f','lavfi','-i','sine=frequency=620:sample_rate=44100','-t','18','-threads','1','-c:v','libx264',
    '-preset','ultrafast','-crf','35','-c:a','aac','-b:a','48k','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    { maxBuffer: 8 * 1024 * 1024 });
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: path.join(root,'packages/ui'), loader: 'tsx' }, write:false,
    bundle:true, format:'iife', target:'es2022', define:{'process.env.NODE_ENV':'"production"',__DECKSTAGE_WEB__:'true'},
    alias:{'@deckstage/project':path.join(root,'packages/project/src/index.ts'),
      '@deckstage/pptx/runtime':path.join(root,'packages/pptx/src/runtime.ts')},
  });
  const browser = await chromium.launch({channel:'chrome',headless:true,
    args:['--use-mock-keychain','--password-store=basic','--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND','--mute-audio','--autoplay-policy=no-user-gesture-required']});
  try {
    const page = await browser.newPage({offline:true,viewport:{width:640,height:360}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(16000);
    await page.setContent('<style>*{margin:0}#stage{width:640px;height:360px}</style><div id="stage"></div>');
    await page.evaluate(data => window.src = 'data:video/mp4;base64,'+data, video.toString('base64'));
    // 首次实际播放请求之后，取各路提交到合成器的第一帧。静音、暂停只读取元素自身。
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLVideoElement && !this.firstOutput) {
          this.firstOutput = new Promise(resolve => this.requestVideoFrameCallback((_,frame) => resolve(frame.expectedDisplayTime)));
        }
        return play.call(this);
      };
    });
    await page.addScriptTag({content:outputFiles[0].text});
    const clips = page.locator('[data-stage-view="active"] [data-slide-slot="incoming"] video');
    const inspect = () => clips.evaluateAll(nodes => nodes.map(m=>({t:m.currentTime,paused:m.paused,muted:m.muted,volume:m.volume})));
    const set = patch => page.evaluate(p=>window.setState(p), patch);
    const answer = async (epoch, type='stage-ready') => {
      const result = await page.waitForFunction(({epoch,type}) => window.events.find(e=>e.epoch===epoch &&
        (e.type===type || e.type==='stage-failed')), {epoch,type});
      const event = await result.jsonValue();
      assert.equal(event.type,type,event.reason);
      return event;
    };
    const main = (epoch,mode='live',pending) => ({instanceId:'original',epoch,mode,pending});
    const other = (epoch,pending,mode='live') => ({instanceId:'temporary',epoch,mode,pending,returnSceneId:'source'});
    await clips.nth(2).waitFor();
    await clips.first().evaluate(m=>{ window.initial=m; });
    await page.waitForFunction(()=>initial.currentTime>=.25 || initial.error);
    const sync = await clips.evaluateAll(async nodes => {
      const first = await Promise.all(nodes.map(m => m.firstOutput));
      const deltas = [];
      for (let i=0; i<75; i++) {
        await new Promise(requestAnimationFrame);
        const times = nodes.map(m=>m.currentTime*1000);
        deltas.push(Math.max(...times)-Math.min(...times));
      }
      const sorted = deltas.sort((a,b)=>a-b);
      return { count:nodes.length, frames:sorted.length, firstMs:Math.max(...first)-Math.min(...first),
        p95Ms:sorted[Math.ceil(.95*sorted.length)-1] };
    });
    console.log('三路同源起播与时码差',sync);
    assert.equal(sync.count,3);
    assert.ok(sync.firstMs<=100,'同批首帧超过 100 ms');
    assert.ok(sync.p95Ms<=50,'同播时码差 P95 超过 50 ms');
    await clips.nth(1).click();
    const before = await inspect();
    assert.deepEqual(before.map(m=>[m.paused,m.muted,m.volume]),[[false,false,.65],[true,false,.33],[false,true,.65]]);
    await set({live:main(2,'hold')});
    const stopped = await inspect();
    assert.ok(stopped.every(m=>m.paused&&m.muted));
    await set({live:main(3,'black')});
    assert.equal(await page.locator('[data-stage-black]').count(),1);
    assert.equal(await page.locator('[data-stage-view="active"]').evaluate(el=>getComputedStyle(el).opacity),'0');
    await set({live:main(5,'hold')});
    assert.deepEqual(await inspect(), stopped);
    await set({live:main(6,'hold','resume')});
    await answer(6);
    await set({live:main(6)});
    await page.waitForFunction(()=>!initial.paused && !initial.muted);
    await set({penTool:'pen'});
    await page.mouse.move(50,60);
    await page.mouse.down();
    await page.mouse.move(160,60);
    await page.mouse.up();
    const ink = () => page.locator('[data-stage-view="active"] canvas').evaluate(c=>c.getContext('2d').getImageData(90,60,1,1).data[3]);
    assert.ok(await ink()>200);
    await set({live:main(7,'live','capture')});
    const captured = await answer(7,'stage-captured');
    assert.match(captured.ink,/^data:image\/png;base64,/);
    const restore = {restoredMediaStates:captured.mediaStates, restoredAnimationStates:captured.animationStates, restoredInk:captured.ink};
    assert.deepEqual(Object.values(captured.mediaStates).map(s=>[s.paused,s.muted]),[[false,false],[true,false],[false,true]]);
    assert.ok(captured.animationStates['main:source'].elapsedMs>=0);
    await set({currentMainSceneId:'ref', live:other(8,'sending')});
    await answer(8);
    await set({live:other(8)});
    assert.equal(await ink(),0);
    assert.equal(await page.locator('[data-stage-view="retained"] video').count(),3);
    assert.ok(await page.evaluate(()=>initial.isConnected && initial.paused && initial.muted));
    await set({currentMainSceneId:'next',mainTransitionKey:1,live:other(9,'navigate')});
    await answer(9);
    await set({live:other(9)});
    assert.equal(await page.locator('[data-stage-view="active"] video').count(),1);
    await set({currentMainSceneId:'source',mainTransitionKey:0,...restore,live:main(10,'black','returning')});
    const received = await answer(10);
    assert.equal(await page.locator('[data-stage-black]').count(),1);
    assert.ok(await clips.first().evaluate(m=>m===initial));
    assert.deepEqual(received.mediaStates,captured.mediaStates);
    assert.equal(received.ink,captured.ink);
    assert.ok(await ink()>200);
    assert.deepEqual(received.animationStates,captured.animationStates);
    assert.equal(await page.evaluate(()=>events.some(e=>e.type==='media-ended')),false);
    await set({live:main(10,'black')});
    await set({live:main(11,'hold')});
    assert.ok((await inspect()).every(m=>m.paused && m.muted));
    assert.equal(await page.locator('[data-stage-view="retained"]').count(),0);
    await set({live:main(12,'hold','capture')});
    await answer(12,'stage-captured');
    await set({currentMainSceneId:'ref',restoredMediaStates:undefined,restoredAnimationStates:undefined,
      live:other(13,'sending','hold')});
    await answer(13);
    await set({live:other(13,undefined,'hold')});
    await page.evaluate(()=>new Promise(resolve=>{initial.onseeked=()=>resolve();initial.currentTime+=1;}));
    await set({currentMainSceneId:'source',...restore,live:main(15,'hold','returning')});
    const rebuilt=await answer(15);
    assert.ok(await clips.first().evaluate(m=>m!==initial && !initial.isConnected));
    for (const [key, position] of Object.entries(captured.mediaStates)) {
      assert.ok(Math.abs(rebuilt.mediaStates[key].currentTime-position.currentTime)<=.05);
    }
    assert.deepEqual(rebuilt.animationStates,captured.animationStates);
    assert.ok(await ink()>200);
    await set({live:main(15,'hold'), awaitingRecoveryResume:true, recoveryMediaMode:'fallback-start'});
    assert.doesNotMatch(await page.locator('body').innerText(),/私密标题|时码|快照|恢复位置/);
    await page.getByRole('button',{name:'继续'}).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    assert.equal(await page.evaluate(()=>events.some(e=>e.type==='resume-from-recovery')),false);
    await page.evaluate(()=>window.dispatchEvent(new Event('deckstage-request-end')));
    await page.getByRole('button',{name:'取消'}).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('alertdialog').count(),0);
    assert.equal(await page.evaluate(()=>events.some(e=>e.type==='exit')),false);
    // 真实弹窗收回途中定格。关闭回调不能穿透，原内页与批次要能再次核验。
    const panel = {runtimeInstanceId:'panelHost',groupId:'demo',closing:false,items:[{
      index:0,itemId:'panel',sceneId:'ref',status:'visible',activePageIndex:0,mediaRunId:'run',
      pageTransitionKey:0,pageTransitionDirection:1,zOrder:1,
      pages:[{sceneId:'ref',pageId:'page:start'},{sceneId:'next',pageId:'page:next'}],
    }]};
    await set({live:main(16),awaitingRecoveryResume:false,activeGroups:[panel],pausedVideoLayers:['main']});
    await page.waitForFunction(()=>document.querySelector('.ds-popup-motion-shell')?.style.opacity==='1');
    const popup = page.locator('.ds-popup-motion-shell');
    await page.evaluate(async panel=>{
      const departing=structuredClone(panel);
      departing.closing=true;
      departing.items[0].status='exiting';
      window.setState({activeGroups:[departing]});
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      window.setState({live:{instanceId:'original',epoch:17,mode:'hold'},activeGroups:[panel]});
    },panel);
    const still = await popup.evaluate(async shell => {
      const read=()=>[getComputedStyle(shell).opacity,getComputedStyle(shell).transform];
      await new Promise(requestAnimationFrame);
      const first=read();
      for(let i=0;i<10;i++)await new Promise(requestAnimationFrame);
      return [first,read()];
    });
    assert.deepEqual(still[0],still[1]);
    await set({live:main(18,'hold','resume')});
    const withPopup=await answer(18);
    const item=withPopup.mediaStates['panelHost:panel:page:page%3Astart:ref:ref'];
    assert.equal(item.mediaRunId,'run');
    assert.equal(item.paused,false);
    await set({live:main(18)});
    await page.waitForFunction(()=>document.querySelector('.ds-popup-motion-shell')?.style.opacity==='1');
    assert.ok(await clips.evaluateAll(nodes=>nodes.every(m=>m.paused&&m.muted)));
    await set({live:main(19,'hold'),activeGroups:[]});
    assert.equal(await popup.count(),0);
    await set({live:main(19),pausedVideoLayers:[]});
    const rollback=await page.evaluate(()=>window.interruptPush());
    assert.deepEqual(rollback,{same:true,x:0,width:640,opacity:'1',transform:'none',outgoing:false});
    assert.ok((await inspect()).every(m=>m.paused && m.muted));
    assert.equal(await page.evaluate(()=>events.some(e=>e.epoch===20 && e.type==='stage-ready')),false);
    await page.evaluate(()=>window.preview());
    assert.equal(await page.locator('video,audio').count(),0);
    assert.deepEqual(errors,[]);
    console.log('Chromium 观众端',browser.version(),{播放状态:before,冻结时码:stopped.map(m=>m.t),
      原位返回:received.mediaStates['main:source:left'].currentTime,重建返回:rebuilt.mediaStates['main:source:left'].currentTime});
  } finally { await browser.close(); }
});
