import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { core, directory, log } from '../p0/support.mjs';
import { isolated } from '../fidelity/surface.mjs';
import { openEditor, save } from '../source-update/ui.mjs';
import { fixture, groupProject, prepare } from './fixture.mjs';

prepare();
const dir=directory('editing');
const {file}=fixture(dir,'muted');
const project=await groupProject(file);
const g=project.popupGroups.g;
const a=g.items[0], id=a.sceneId;
project.homeSceneId=id;
project.mainOrder.unshift(id);
project.hotspots.h.hostSceneId=id;
a.stageRect={x:.04,y:.35,width:.4,height:.4};
const b={...a,itemId:'B',label:'独立窗',stageRect:{...a.stageRect,x:.55}};
g.items.push(b);
a.pages=['first','second'].map(pageId=>({pageId,sceneId:id,label:pageId}));
const doc=path.join(dir,'edit.deckstage');
fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(project)),{flag:'wx'});
const original=project.scenes[id].mediaSlots;
const snapshot=(name,data)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(data),{flag:'wx'});
async function controls(page) {
  const visible=page.locator('[data-media-control]');
  await visible.nth(1).waitFor({state:'attached'});
  return visible.evaluateAll(rows=>rows.map(r=>({slot:r.dataset.mediaControl,
    muted:r.querySelector('[type=checkbox]').checked,volume:r.querySelector('[type=number]').valueAsNumber/100})));
}
const select=async(page,name)=>page.locator('[data-item-id="'+name+'"]').first().click();
const pick=async(page,n)=>page.locator('button[title="上移顺序"]').nth(n).locator('../..').click({position:{x:23,y:12}});
const source=original.map(s=>({slot:s.slotId,muted:s.muted,volume:s.volume}));
await isolated(dir,false,async ui=>{
  await openEditor(ui,doc);
  const page=ui.page;
  const before=await controls(page);
  await page.getByLabel('视频图元 11 静音',{exact:true}).uncheck();
  const mainVolume=page.getByLabel('视频图元 11 音量百分比',{exact:true});
  await mainVolume.fill('0');
  await mainVolume.press('Enter');
  const onlyMain=await save(ui,doc);
  snapshot('only-main',onlyMain);
  assert.deepEqual(onlyMain.scenes[id].mediaSound,{[source[0].slot]:{muted:false,volume:0}});
  assert.deepEqual(onlyMain.scenes[id].mediaSlots,JSON.parse(JSON.stringify(original)));
  assert.ok(onlyMain.popupGroups.g.items.every(item=>!item.pages?.some(pg=>pg.mediaSound)));
  await page.getByLabel('视频图元 11 恢复原稿声音',{exact:true}).click();
  assert.deepEqual(await controls(page),source);
  await page.locator('[data-hotspot-id=h]').first().click();
  await select(page,'A');
  await pick(page,0);
  await page.getByLabel('视频图元 11 静音',{exact:true}).uncheck();
  const volume=page.getByLabel('视频图元 11 音量百分比',{exact:true});
  await volume.fill('100');
  await volume.press('Enter');
  const first=await controls(page);
  const changed=await save(ui,doc);
  snapshot('changed',changed);
  assert.ok(!changed.scenes[id].mediaSound);
  await pick(page,1);
  const second=await controls(page);
  await select(page,'B');
  const sibling=await controls(page);
  const main=changed.scenes[id].mediaSlots.map(s=>({slot:s.slotId,muted:s.muted,volume:s.volume}));
  const data={before,first,second,sibling,main};
  snapshot('observed',data);
  log('同场景多处编辑',data);
  assert.deepEqual(before,source);
  assert.deepEqual(first,[{...source[0],muted:false,volume:1},source[1]]);
  assert.deepEqual({main,second,sibling},{main:source,second:source,sibling:source},'单窗修改串到主稿、同窗另一页或另一窗');
});

const expectedA=[{...source[0],muted:false,volume:1},source[1]];
const expectedB=[{...source[0],muted:false},source[1]];
const oldFile=fs.readFileSync(doc);
const cold=directory('cold');
const copy=path.join(cold,'copy-source.deckstage');
fs.writeFileSync(copy,oldFile,{flag:'wx'});
const focus=async (ui,item,n=0)=>{
  const page=ui.page;
  if(!await page.locator('[data-item-id=A]').count())await page.locator('[data-hotspot-id=h]').first().click();
  await select(page,item);
  await pick(page,n);
};
const undo=ui=>ui.page.locator('button[title^="撤销 ("]').click();
const redo=ui=>ui.page.locator('button[title^="重做 ("]').click();
await isolated(cold,false,async ui=>{
  const {page}=ui;
  await openEditor(ui,copy);
  assert.deepEqual(await controls(page),source);
  await focus(ui,'A');
  assert.deepEqual(await controls(page),expectedA);
  await page.getByLabel('视频图元 11 恢复原稿声音',{exact:true}).click();
  assert.deepEqual(await controls(page),source);
  const reset=await save(ui,copy);
  assert.ok(!reset.popupGroups.g.items[0].pages[0].mediaSound);
  snapshot('reset',reset);
  await undo(ui);
  assert.deepEqual(await controls(page),expectedA);
  await redo(ui);
  assert.deepEqual(await controls(page),source);
  await undo(ui);
  await focus(ui,'B');
  assert.deepEqual(await controls(page),source);
  await page.getByLabel('视频图元 11 静音',{exact:true}).uncheck();
  assert.deepEqual(await controls(page),expectedB);
  await focus(ui,'A',1);
  assert.deepEqual(await controls(page),source);
  await focus(ui,'A',0);
  assert.deepEqual(await controls(page),expectedA);
  const result=await save(ui,copy);
  snapshot('independent',result);
  assert.equal(Object.keys(result.scenes).length,Object.keys(project.scenes).length);
  const [left,right]=result.popupGroups.g.items;
  assert.equal(left.pages[0].sceneId,id);
  assert.equal(left.pages[1].sceneId,id);
  assert.equal(right.pages[0].sceneId,id);
  assert.deepEqual(left.pages[0].mediaSound,{[source[0].slot]:{muted:false,volume:1}});
  assert.deepEqual(right.pages[0].mediaSound,{[source[0].slot]:{muted:false}});
  assert.ok(!left.pages[1].mediaSound && !result.scenes[id].mediaSound);
  await page.locator('button[title="下移顺序"]').nth(0).click();
  assert.deepEqual(await controls(page),expectedA);
  await pick(page,0);
  assert.deepEqual(await controls(page),source);
  await pick(page,1);
  assert.deepEqual(await controls(page),expectedA);
  const rebind=async scene=>{
    await page.locator('button[title="替换此页素材"]').nth(1).click();
    await page.locator('[data-scene-id="'+scene+'"]').first().click();
  };
  await rebind(project.mainOrder[1]);
  await rebind(id);
  assert.deepEqual(await controls(page),source);
  const rebound=await save(ui,copy);
  snapshot('rebound',rebound);
  assert.equal(rebound.popupGroups.g.items[0].pages[1].sceneId,id);
  assert.ok(!rebound.popupGroups.g.items[0].pages[1].mediaSound);
  log('分处设置',{undo:true,redo:true,cold:true,reset:true,moved:true,rebound:true});
});

// 同一项目冷开。按实际窗口位置接入，保留主页面、双窗及换页前后完整输入，独立核对恢复键。
const stage=directory('stage');
const saved=JSON.parse(fs.readFileSync(path.join(dir,'independent.json')));
const target=path.join(stage,'stage.deckstage');
fs.writeFileSync(target,JSON.stringify(saved),{flag:'wx'});
const {installMeter}=await import('./measure.mjs');
await isolated(stage,false,async ui=>{
  const {page}=ui;
  await openEditor(ui,target);
  await focus(ui,'A');
  assert.deepEqual(await controls(page),expectedA);
  const handle=await ui.app.browserWindow(page);
  await handle.evaluate(w=>w.webContents.setAudioMuted(true));
  await page.evaluate(installMeter,true);
  await page.waitForFunction(()=>window.measure.ready());
  await page.evaluate(()=>window.measure.start());
  await ui.button('预览本组').click();
  await ui.button('退出试演').waitFor();
  const waitEnd=async n=>page.waitForFunction(n=>Array.from({length:n},(_,i)=>window.measure.targets[i]?.ended)
    .every(Boolean), n,{timeout:5800}).catch(()=>{});
  await waitEnd(6);
  await page.waitForTimeout(310);
  const rings=page.locator('.ds-popup-anchor').filter({has:page.locator('.ds-popup-page-ring:nth-child(2)')});
  await rings.locator('.ds-popup-page-ring').nth(1).click();
  await page.waitForFunction(()=>window.measure.targets[6]?.ended&&window.measure.targets[7]?.ended,null,
    {timeout:5800}).catch(()=>{});
  await page.waitForTimeout(310);
  const {pcm,...meter}=await page.evaluate(()=>window.measure.read());
  const bytes=Buffer.from(pcm,'base64');
  storage.sample(path.join(stage,'received.f32'),bytes);
  fs.writeFileSync(path.join(stage,'meter.json'),JSON.stringify(meter),{flag:'wx'});
  const started=meter.events.filter(e=>e.kind==='call');
  log('八路调用',{started});
  assert.equal(started.length,8);
  assert.equal(new Set(started.map(e=>e.key)).size,8);
  for(let i=0;i<8;i++){
    const calls=started.filter(e=>e.input===i);
    assert.equal(calls.length,1);
    const [event]=calls;
    const layer=['main','A:page:first','B','A:page:second'][Math.floor(i/2)];
    assert.equal(event.id,String(11+i%2));
    assert.equal(event.slot,source[i%2].slot);
    const want=layer+':'+id+':'+event.slot;
    assert.equal(event.key.replace(/^grp_rt_\d+:/,''),want);
    assert.ok(event.wired);
  }
  assert.ok(await handle.evaluate(w=>w.webContents.isAudioMuted()&&!w.isVisible()&&!w.isFocused()));
  await handle.dispose();
});

// 在两份独立冷进程给同页的不同位置恢复互异的实际时间，旧位置信息不得套在当前内页。
const {audienceWindow}=await import('../p0/electron.mjs');
for(const index of [0,1]){
  const room=directory('resume-'+index);
  const copy=path.join(room,'resume.deckstage');
  fs.writeFileSync(copy,JSON.stringify(saved),{flag:'wx'});
  const engine=new core.PlaybackEngine(saved);
  engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'});
  const group=engine.getState().activeGroups[0].runtimeInstanceId;
  if(index)engine.dispatch({type:'switch-popup-page',runtimeInstanceId:group,itemId:'A',targetPageIndex:1,source:'circle'});
  const states={};
  const layers=['main',group+':A:page:first',group+':B',group+':A:page:second'];
  for(const [n,layer] of layers.entries()){
    for(let j=0;j<2;j++)states[layer+':'+id+':'+source[j].slot]={
      currentTime:(2*n+j+1)/5,paused:j===n%2,ended:false,
    };
  }
  const snapshot=engine.exportRecoverySnapshot(undefined,states);
  engine.destroy();
  assert.equal(snapshot.activeGroups[0].itemStates.A.activePageIndex,index);
  fs.writeFileSync(path.join(room,'positions.json'),JSON.stringify(snapshot),{flag:'wx'});
  await isolated(room,false,async ui=>{
    await ui.select(copy);
    const result=await ui.page.evaluate(async snap=>{
      const {project}=await window.deckstage.openProjectDialog();
      return window.deckstage.startPresentation(project,project.homeSceneId,snap,true);
    },snapshot);
    assert.ok(result.ok);
    const page=await audienceWindow(ui);
    await page.locator('video').nth(5).waitFor({state:'attached'});
    const videos=page.locator('video');
    const sample=()=>videos.evaluateAll(nodes=>nodes.map(m=>({
      key:m.dataset.mediaStateKey, time:m.currentTime,paused:m.paused, muted:m.muted,volume:m.volume,
      bound:m.getRootNode().host.closest('[data-slide-slot]')?'main':
        parseFloat(m.getRootNode().host.closest('.ds-popup-anchor').style.left)<
        parseFloat(m.getRootNode().host.closest('.ds-popup-anchor').style.width)?'A':'B',
    })));
    await page.waitForTimeout(650);
    const hold=await sample();
    await page.evaluate(()=>window.deckstage.sendPlaybackCommand({type:'resume-from-recovery'}));
    await page.waitForTimeout(470);
    const after=await sample();
    log('恢复实测',{index,hold,after});
    fs.writeFileSync(path.join(room,'actual.json'),JSON.stringify({hold,after}),{flag:'wx'});
    assert.equal(new Set(hold.map(v=>v.key)).size,6);
    assert.equal(after.length,6);
    for(const before of hold) {
      const layer=before.bound==='main'?layers[0]:before.bound==='A'?layers[index?3:1]:layers[2];
      assert.ok(before.key.startsWith(layer+':'+id+':'));
      const expected=states[before.key];
      assert.ok(before.paused && before.time===expected.currentTime);
      const now=after.find(v=>v.key===before.key);
      assert.ok(now && (expected.paused ? now.paused&&now.time===before.time : !now.paused&&now.time>before.time),
        '恢复后暂停或进度发生串扰 '+before.key);
    }
  });
}
