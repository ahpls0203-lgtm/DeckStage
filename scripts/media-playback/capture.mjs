import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {core,run,directory,log,read} from '../p0/support.mjs';
import {present,audienceWindow} from '../p0/electron.mjs';
import {installMeter} from '../media-instances/measure.mjs';
import {isolated} from '../fidelity/surface.mjs';
import {openEditor} from '../source-update/ui.mjs';
import {start,deck,json} from './project.mjs';
import {watch} from './watch.mjs';

const wait=(page,ms)=>page.waitForTimeout(ms);
const video=(page,id)=>page.locator('.ds-popup-anchor .pp-media[data-spid="'+id+'"]');
const box=([x,y,w,h])=>({x:Math.floor(x),y:Math.floor(y),width:Math.ceil(x+w)-Math.floor(x),height:Math.ceil(y+h)-Math.floor(y)});
async function click(page,id,mark,action){
  const v=typeof id==='string'?video(page,id):id;
  const r=await v.boundingBox();
  assert.ok(r&&r.width>4&&r.height>4);
  await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
  await mark(action);
  await page.mouse.down();await page.mouse.up();
}
async function trial(lane,mode) {
  const name=lane+'-'+mode,dir=directory(name);
  const {doc,info,project}=await deck(dir,lane,mode);
  const recovery=['restored','chain-restore','restore-trigger'].includes(mode);
  // 仅画笔用例模拟扩展屏，由原放映流程创建独立操作窗。
  if(name==='show-pen')fs.writeFileSync(path.join(dir,'venue-sample-dual'),'',{flag:'wx'});
  const record=await isolated(dir,false,async ui=>{
    let page=ui.page;
    let pen;
    if(recovery){
      assert.equal(lane,'show');
      const engine=new core.PlaybackEngine(project);
      engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'});
      const prefix=engine.getState().activeGroups[0].runtimeInstanceId+':A:'+info.scene+':';
      const states=Object.fromEntries(info.slots.map((s,i)=>[prefix+s.slotId,
        {currentTime:i?.7:.4,paused:true,ended:false}]));
      const snap=engine.exportRecoverySnapshot(undefined,states);
      json(dir,'positions.json',snap);
      engine.destroy();
      // 先订阅新观众进程，再以保存过的暂停位置冷开，不对元素执行暂停或寻址。
      await ui.page.context().addInitScript({content:
        'if(location.search==="?role=audience") ('+installMeter.toString()+')(false)'});
      await ui.select(doc);
      const result=await ui.page.evaluate(async snapshot=>{
        const {project}=await window.deckstage.openProjectDialog();
        return window.deckstage.startPresentation(project,project.homeSceneId,snapshot,true);
      },snap);
      assert.ok(result.ok);
      page=await audienceWindow(ui);
    }else if(lane==='show')page=await present(ui,doc);
    if(lane==='preview'){
      await openEditor(ui,doc);
      await page.locator('[data-hotspot-id=h]').first().click();
    }else{
      const boot=await page.evaluate(()=>window.deckstage.getWindowBootstrap());
      if(name==='show-pen'){
        assert.ok(boot.output?.dual && boot.penTool==='none','画笔初始状态或双窗异常');
        const operator=()=>ui.app.windows().find(w=>!w.isClosed() && w.url().endsWith('?role=presenter'));
        const limit=Date.now()+5500;
        while(!operator() && Date.now()<limit)await wait(page,35);
        const desk=operator();
        assert.ok(desk,'未出现放映控制窗');
        desk.setDefaultTimeout(5500);
        pen=desk.getByRole('button',{name:'画笔',exact:true});
        await pen.waitFor();
      }
      if(lane==='offline'){
        assert.ok(boot.isOfflineShowMode&&!fs.existsSync(path.join(dir,'playback.pptx')));
        for(const s of Object.values(boot.project.sources))assert.ok(fs.realpathSync(s.originalPath).startsWith(dir+'/show/'));
      }
      assert.deepEqual(JSON.parse(JSON.stringify(boot.project.scenes[info.scene].mediaSlots)),read(doc).scenes[info.scene].mediaSlots);
    }
    const cal=mode==='cal';
    const boxes=cal?null:read(path.join(run,lane+'-cal/boxes.json'));
    const {mark,still,stop,regions}=await watch(ui,page,dir,boxes,['multi','reopen'].includes(mode),recovery);
    await mark('open');
    if(mode==='multi'&&lane!=='preview'){
      await page.locator('.ds-audience-hotspot[title="共页"]').click();
      await page.waitForFunction(()=>window.measure.targets[0]?.readyState>=2);
      await wait(page,480);
    }
    if(recovery){
      await wait(page,460);
      await still('held');
      await click(page,page.getByRole('button',{name:'继续',exact:true}),mark,'recover');
    }else if(lane==='preview')await ui.button('预览本组').click();
    else await page.evaluate(()=>window.deckstage.sendPlaybackCommand({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'}));
    const ready=mode==='reopen'?[2,3]:mode==='multi'?[0,1,2,3,4,5]:[0,1];
    await page.waitForFunction(ids=>ids.every(i=>window.measure.targets[i]?.readyState>=2),ready,{timeout:5500});
    await mark('ready');
    if(cal){
      await wait(page,610);
      const areas=(await page.evaluate(()=>window.obs.snap())).map(m=>box(m.rect));
      json(dir,'boxes.json',areas);
      for(const x of ['poster-a','poster-b'])await still(x,areas);
      // 独立校准进程才允许主动播放与寻址。自然试验无此操作。
      await mark('positive');
      await page.evaluate(async()=>Promise.all(window.measure.targets.map(v=>v.play())));
      await page.waitForFunction(()=>window.measure.done());
      await wait(page,220);
      for(const n of [0,1,45,89]){
        await page.evaluate(async n=>Promise.all(window.measure.targets.map(v=>new Promise(done=>{
          v.addEventListener('seeked',done,{once:true});v.currentTime=(n+.5)/30;
        }))),n);
        await wait(page,118);
        await still('source-'+n,areas);
      }
      await page.evaluate(()=>window.measure.targets.forEach(v=>{v.removeAttribute('poster');v.removeAttribute('src');v.load();}));
      await wait(page,155);
      await still('empty',areas);
    }else if(['bare','owner','native','group','cross','audio','delayed-trigger','independent'].includes(mode)){
      await wait(page,935);
      await still('before');
      await click(page,mode==='group'?'11':'12',mark,'activate');
      if(mode==='independent'){
        await wait(page,155);
        const r=await video(page,'12').boundingBox();
        await mark('click-background');
        await page.mouse.click(r.x+r.width/2,r.y-r.height*.35);
      }
      await wait(page,1140);
      await still('after');
      await wait(page,2130);
      if(['delayed-trigger','independent'].includes(mode))await wait(page,420);
      await still('last');
    }else{
      // 仍须先等两路解码就绪，延迟从媒体首次挂接起算，不能再累计一次准备时间。
      const fromAttach=ms=>page.waitForFunction(delay=>{
        const first=window.measure.events.find(e=>e.kind==='attach');
        return first&&performance.now()-first.ms>=delay;
      },ms);
      const pause=ms=>wait(page,ms);
      const hit=(target,label)=>click(page,target,mark,label);
      const hotspot=id=>page.locator('.ds-popup-anchor .ds-audience-hotspot[title="'+id+'"]');
      const close=()=>page.locator('.ds-popup-close-small').last();
      const openLayer=async id=>{
        await hit(id==='x'?'12':hotspot(id),'open-'+id);
        await page.locator('.ds-popup-anchor').nth(1).waitFor({timeout:2300});
        await pause(180);
      };
      const shut=async id=>{await hit(close(),'close-'+id);await pause(435);};
      if(recovery){
        await pause(1420);
        await still('before');
        await hit('12','activate');
        await pause(520);
        await still('after');
        await pause(2020);
        await still('last');
      }else if(mode==='stop'){
        await pause(478);
        await still('before');
        await hit('12','user-stop');
        await pause(635);
        await still('stopped');
        await hit('11','activate');
        await pause(3260);
        await still('last');
      }else if(mode==='multi'){
        const second=page.locator('.ds-popup-page-ring:nth-child(2)');
        const left=page.locator('.ds-popup-anchor').filter({has:second});
        const rings=left.locator('.ds-popup-page-ring');
        const right=page.locator('.ds-popup-anchor').filter({hasNot:second});
        const spot=(root,n)=>root.locator('.pp-media[data-spid="'+n+'"]');
        await pause(300);
        const areas=(await page.evaluate(()=>window.obs.snap())).map(m=>box(m.rect));
        await regions(areas);
        await still('six',areas);
        const square=left.locator('.ds-popup-win-square').first();
        await hit(square,'focus-left');
        await pause(75);
        if(await square.getAttribute('data-pinned')!=='true')await hit(square,'pin-window');
        await page.waitForFunction(()=>document.querySelector('.ds-popup-win-square[data-pinned="true"]'),null,{timeout:1600});
        await hit(rings.first(),'pin-page');
        await page.waitForFunction(()=>document.querySelector('.ds-popup-page-ring[data-pinned="true"]'),null,{timeout:1600});
        await hit(spot(left,12),'start-left');
        await pause(240);
        await hit(spot(right,12),'start-right');
        await hit(spot(page.locator('[data-slide-slot=incoming]'),12),'start-main');
        await pause(220);
        await hit(spot(left,12),'pause-left');
        await pause(265);
        await still('paused',areas);
        await hit(rings.nth(1),'switch');
        await page.waitForFunction(()=>window.measure.targets[7]?.readyState>=2,null,{timeout:4200});
        await pause(570);
        await still('switched',areas);
        await hit(spot(left,12),'start-next');
        await pause(620);
        await still('moving',areas);
        await pause(2670);
        await still('last',areas);
      }else if(mode==='pen'){
        assert.notEqual(lane,'preview');
        assert.ok(pen,'画笔仅从放映控制窗操作');
        await pause(265);
        // 保留旧入口作反例。主进程拒绝也会正常返回，必须读回实际工具。
        assert.ok(await pen.isEnabled(),'画笔尚不可操作');
        await ui.page.evaluate(()=>window.deckstage.setPenTool('pen'));
        const current=await page.evaluate(async()=> (await window.deckstage.getWindowBootstrap()).penTool);
        assert.equal(current,'none','编辑窗越权开启画笔');
        const pressed=()=>pen.getAttribute('aria-pressed');
        assert.equal(await pressed(),'false');
        log('编辑窗画笔拦截',{name,current});
        // 操作窗检查按下态，观众窗仍由原采样器记录实际触点，交给原断言核对。
        await pen.click();
        await pause(130);
        assert.equal(await pressed(),'true');
        await hit('12','draw');
        await pause(220);
        await pen.click();
        await pause(160);
        assert.equal(await pressed(),'false');
        await hit('12','activate');
        await pause(3260);
        await still('last');
      }else if(['pause','early','toggle'].includes(mode)){
        await pause(298);
        await still('before');
        await hit('12','activate');
        await pause(355);
        await hit('12','manual-pause');
        await pause(680);
        await still('held');
        await hit('12','manual-resume');
        await pause(710);
        await still('after');
        await pause(2360);
        await still('last');
      }else if(mode==='closed'||mode==='reopen'){
        if(mode==='closed')await fromAttach(902);
        else await pause(386);
        await still('before');
        await hit(close(),'close');
        await pause(530);
        await still('gone');
        if(mode==='reopen'){
          await hit(page.locator('[data-slide-slot=incoming] .ds-audience-hotspot[title="双路声音"]'),'reopen');
          await page.waitForFunction(()=>window.measure.targets[7]?.readyState>=2,null,{timeout:3300});
          await pause(340);
          await hit('12','activate');
          await pause(3250);
          await still('last');
        }
      }else if(['policy','held','ended'].includes(mode)){
        if(mode==='held')await fromAttach(375);
        else await pause(mode==='ended'?3250:375);
        await still('before');
        if(mode==='policy'){
          await hit('11','manual-pause');
          await openLayer('z');
          await shut('z');
        }
        await openLayer('x');
        await openLayer('y');
        if(mode==='policy')await hit('11','held-target');
        await shut('y');
        await still('held');
        await shut('x');
        await still('released');
        if(mode==='policy')await hit('11','manual-resume');
        await pause(mode==='ended'?730:4070);
        await still('last');
      }else if(mode==='sequence'||mode==='takeover'){
        assert.deepEqual(info.timing.main.map(s=>[s.auto,s.delay,s.behaviours[0].spid,s.behaviours[0].cmd??'play']),
          [[true,0,'11','play'],[false,0,'12','play'],[true,0,'12','pause'],[true,510,'12','resume']]);
        await pause(503);
        await still('before');
        const r=await video(page,'12').boundingBox();
        await mark('click-background');
        await page.mouse.click(r.x+r.width/2,r.y-r.height*.35);
        await pause(291);
        if(mode==='takeover')await hit('12','manual-pause');
        await pause(551);
        await still('held');
        await pause(625);
        await still('continue');
        if(mode==='takeover')await hit('12','manual-resume');
        await pause(3190);
        await still('last');
      }else if(mode==='late'||mode==='chain'||mode==='manual'){
        await pause(485);
        await still('before');
        if(mode==='manual'){
          const r=await video(page,'12').boundingBox();
          await mark('click-background');
          await page.mouse.click(r.x+r.width/2,r.y-r.height*.35);
        }
        await pause(880);
        await still('after');
        await pause(3050);
        await still('last');
      }else throw Error('未知用例 '+mode);
    }
    return stop();
  },lane==='offline'?'show-offline':'studio');
  log('动作与实收',{name,...record});
}
start();
const [, ,lanes='preview,show,offline',modes='cal,bare,owner,native,group']=process.argv;
for(const lane of lanes.split(','))for(const mode of modes.split(','))await trial(lane,mode);
log('动作采集完成',{lanes,modes,run});
