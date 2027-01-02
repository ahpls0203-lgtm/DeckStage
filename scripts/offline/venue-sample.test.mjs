// DS_VENUE_SAMPLE 指向会场试映稿 show。只在受管隐藏进程中按原离线包入口启动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { directory, log, read, sha } from '../p0/support.mjs';
import { withApp } from '../p0/electron.mjs';

test('独立试映包双窗、临时送页、幕后原位返回与明确结束',async()=>{
  assert.match(process.env.NODE_OPTIONS || '', /--require=\S+\/scripts\/fidelity\/hidden\.cjs/);
  const input = fs.realpathSync(process.env.DS_VENUE_SAMPLE);
  const dir = directory('venue-sample'), show = path.join(dir,'show');
  fs.mkdirSync(path.join(show,'sources'),{recursive:true});
  for (const part of ['manifest.json','sources/会场试映.pptx']) {
    const source = path.join(input,part), copy = path.join(show,part);
    assert.equal(fs.realpathSync(source),source);
    fs.copyFileSync(source,copy,fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
    assert.equal(sha(fs.readFileSync(source)),sha(fs.readFileSync(copy)));
  }
  const p = read(path.join(show,'manifest.json')), id = n=>p.mainOrder[n-1];
  log('联测稿摘要',{manifest:sha(fs.readFileSync(path.join(show,'manifest.json'))),source:p.sources.meeting.packageHash});
  const route = [15,16,6,7,8,16];
  assert.deepEqual(route.map(n=>p.scenes[id(n)].title),['返场就座','入场指引','分组研讨','交流发言','茶歇安排','入场指引']);
  fs.writeFileSync(path.join(dir,'venue-sample-dual'),'',{flag:'wx'});
  await withApp(dir,async({app,page,pid,profile})=>{
    const operator=()=>app.windows().find(w=>!w.isClosed() && w.url().endsWith('?role=presenter'));
    const limit=Date.now()+5500;
    while (!operator() && Date.now()<limit) await page.waitForTimeout(35);
    const desk=operator();
    assert.ok(desk,'独立包未出现操作窗');
    desk.setDefaultTimeout(5500);
    const click = name=>desk.getByRole('button',{name,exact:typeof name==='string'}).click();
    const state = ()=>page.evaluate(async()=> (await window.deckstage.getWindowBootstrap()).state);
    const ready = async(n,mode='live')=>{
      // 必须等待桥接返回的状态和真实画面同时成立。异步谓词本身是 Promise，不能当成真值。
      const end=performance.now()+5500;
      const selector='[data-stage-output="'+mode+'"] [data-stage-view="active"] [data-slide-slot="incoming"] [data-layer-scene-id="'+id(n)+'"]';
      let actual;
      do {
        actual=await state();
        const live=actual?.live;
        if (live?.fault) throw Error(live.fault);
        if (actual?.currentMainSceneId===id(n) && live.mode===mode && !live.pending && !live.closingForNavigation &&
            await page.evaluate(css=>!!document.querySelector(css),selector)) return actual;
        await page.waitForTimeout(35);
      } while (performance.now()<end);
      log('舞台定位',{n,mode,host:p.mainOrder.indexOf(actual?.currentMainSceneId)+1,live:actual?.live,dom:await page.evaluate(()=>({
        output:document.querySelector('[data-stage-output]')?.dataset.stageOutput,black:!!document.querySelector('[data-stage-black]'),
        layers:[...document.querySelectorAll('[data-layer-scene-id]')].map(el=>[el.closest('[data-stage-view]')?.dataset.stageView,el.closest('[data-slide-slot]')?.dataset.slideSlot,el.dataset.layerSceneId])
      }))});
      throw Error('未在 5500 ms 内同时确认现场状态与观众画面');
    };
    await ready(1);
    const boot = await page.evaluate(()=>window.deckstage.getWindowBootstrap());
    assert.ok(boot.isOfflineShowMode && boot.output.dual && boot.output.verified && boot.output.screens.length===2);
    assert.equal(boot.project.sources.meeting.originalPath,path.join(show,'sources/会场试映.pptx'));
    const query = desk.getByRole('textbox',{name:'搜索页面'});
    const tile = n=>desk.locator('button.ds-overview-tile').filter({hasText:p.scenes[id(n)].title});
    await click('空间总览');
    await tile(15).click();
    await ready(15);
    await click('空间总览');
    await click('临时查看');
    await query.fill('6');
    await query.press('ArrowLeft');
    assert.equal((await state()).currentMainSceneId,id(15));
    await query.press('PageDown');
    await ready(16);
    assert.equal(await query.inputValue(),'6');
    await query.press('Escape');
    assert.equal(await query.evaluate(el=>el!==document.activeElement),true);
    await desk.keyboard.press('Escape');
    await query.waitFor({state:'hidden'});

    const video = await page.locator('[data-stage-view="active"] [data-slide-slot="incoming"] video').elementHandle();
    const media = ()=>video.evaluate(v=>({time:v.currentTime,paused:v.paused,muted:v.muted,volume:v.volume,
      animation:getComputedStyle(v).animationPlayState,frozen:v.getRootNode().host.hasAttribute('data-frozen'),view:v.getRootNode().host.closest('[data-stage-view]').dataset.stageView}));
    const running = async after=>{
      await page.waitForFunction(({v,t})=>v.isConnected && !v.paused && v.currentTime>t+.2,{v:video,t:after});
      const m=await media(),slot=p.scenes[id(16)].mediaSlots[0];
      assert.deepEqual([m.view,m.frozen,m.muted,m.volume,m.animation],['active',false,slot.muted,slot.volume,'running']);
      return m.time;
    };
    const frozen = async view=>{
      const m=await media();
      assert.deepEqual([m.view,m.frozen,m.paused,m.muted,m.animation],[view,true,true,true,'paused']);
      return m.time;
    };
    const popups = p.popupGroups.arrival.items;
    const layer = item=>page.locator('[data-stage-view="active"] [data-layer-scene-id="'+item.sceneId+'"]');
    await running(0);
    await click('入场指引');
    await layer(popups[0]).waitFor();
    await click('定格');
    const held=await ready(16,'hold'), pause=await frozen('active');
    // 暂停跨过原定出场时间，核实第二窗没有抢跑，第一窗和视频继续留在原处。
    const delay=popups[1].cue.delayMs;
    assert.ok(delay>0);
    await page.waitForTimeout(delay+100);
    const group=(await state()).activeGroups[0];
    assert.deepEqual(group.items.map(i=>i.status),['visible','waiting']);
    assert.equal(group.items[1].remainingDelayMs,held.activeGroups[0].items[1].remainingDelayMs);
    assert.equal(await layer(popups[1]).count(),0);
    assert.equal(await frozen('active'),pause);
    log('冻结实测',{clip:pause,delay,remaining:group.items[1].remainingDelayMs,secondWindow:group.items[1].status});
    await click('继续');
    await ready(16);
    await running(pause);
    await layer(popups[1]).waitFor();
    await click('空间总览');
    await click('临时查看');
    assert.equal(await query.inputValue(),'6');
    await tile(6).click();
    assert.equal((await state()).currentMainSceneId,id(16));
    await click('送到大屏');
    assert.equal((await ready(6)).live.returnSceneId,id(16));
    const retained=await frozen('retained');
    assert.ok(retained > pause);
    for (const n of [7,8]) {
      await desk.keyboard.press('PageDown');
      assert.equal((await ready(n)).live.returnSceneId,id(16));
    }
    assert.equal(await frozen('retained'),retained);
    await click('黑屏');
    await ready(8,'black');
    await click(/返回原现场/);
    const back=await ready(16,'black');
    await page.locator('[data-stage-black]').waitFor();
    assert.equal(back.live.returnSceneId,undefined);
    assert.equal(back.activeGroups[0].runtimeInstanceId,group.runtimeInstanceId);
    assert.deepEqual(back.activeGroups[0].items.map(i=>i.status),['visible','visible']);
    const [saved] = Object.values(back.restoredMediaStates);
    assert.deepEqual([saved.muted,saved.volume,saved.paused],[false,1,false]);
    assert.ok(Math.abs(saved.currentTime-retained)*1000<=50);
    const restored=await frozen('active');
    assert.ok(Math.abs(restored-retained)*1000<=50);
    await click('撤黑');
    await ready(16,'hold');
    for(const item of popups) await layer(item).waitFor();
    assert.equal(await frozen('active'),restored);
    await click('继续');
    await ready(16);
    const resumed=await running(restored);
    await click('结束放映');
    await desk.getByRole('button',{name:'确认结束'}).waitFor();
    await desk.keyboard.press('Escape');
    await desk.getByRole('button',{name:'确认结束'}).waitFor({state:'hidden'});
    await ready(16);
    await click('结束放映');
    await Promise.all([app.waitForEvent('close',{timeout:10000}),click('确认结束')]);
    const events=fs.readFileSync(path.join(dir,'windows-'+pid+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(events.filter(e=>e.event==='loaded').length>=2 && events.every(e=>e.event==='closed'||(!e.visible&&!e.focused&&e.muted)));
    assert.ok(!fs.readdirSync(path.join(profile,'standalone-recovery'),{recursive:true}).some(f=>/first\.json|second\.json/.test(f)));
    log('独立包交接',{route,pause,delay,retained,restored,resumed,muted:saved.muted,volume:saved.volume,
      deltaMs:Math.abs(restored-retained)*1000,windows:2,hidden:true,confirmedEnd:true,realHardware:false});
  },'show-offline');
});
