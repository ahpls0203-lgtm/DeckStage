import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { core, directory, log, sha } from '../p0/support.mjs';
import { importWorker } from '../p0/pptx.mjs';
import { fixture, groupProject, prepare } from './fixture.mjs';

prepare();
const identified=mode=>{
  const dir=directory(mode);
  fixture(dir,mode==='reorder'?'group':'muted');
  execFileSync('python3',['-I','-B',fileURLToPath(new URL('./identity.py',import.meta.url)),mode],{cwd:dir});
  return path.join(dir,'identified.pptx');
};
const original=await groupProject(identified('base'));
const id=original.popupGroups.g.items[0].sceneId;
const current=original.scenes[id];
const sid=current.sourceId;
const slot=current.mediaSlots.find(s=>s.objectId==='11');
assert.ok(slot?.creationId?.endsWith('11}'));
const key=slot.slotId;
const sound={ [key]:{ muted:false, volume:1 } };
const results=[];
function input(where) {
  const p=structuredClone(original);
  p.mainOrder.unshift(id);
  if(where==='main'||where==='all') p.scenes[id].mediaSound=sound;
  const a=p.popupGroups.g.items[0];
  const b={...a,itemId:'B',label:'副窗'};
  p.popupGroups.g.items.push(b);
  for(const item of [a,b]) item.pages=['first','second'].map(pageId=>({
    pageId,sceneId:id,label:pageId,
    ...(where===item.itemId+'-'+pageId||where==='all'?{mediaSound:sound}:{}),
  }));
  return core.DeckProjectSchema.parse(p);
}
for(const mode of ['removed','changed','lost','renumbered','reorder']){
  const incoming=await importWorker(identified(mode),sid);
  const fresh=incoming.scenes[0];
  log('刷新目标',{mode,slots:fresh.mediaSlots.map(s=>[s.objectId,s.creationId])});
  for(const where of ['main','A-first','A-second','B-first','B-second','all']){
    const p=input(where), pristine=JSON.stringify(p);
    const plan=core.buildSourceUpdatePlan(p,sid,incoming.scenes);
    const match=plan.slideMatches.find(row=>row.oldSceneId===id);
    assert.equal(match.newSlideIndex,0);
    let error=null, result;
    try{ result=core.applySourceUpdatePlan(p,incoming.source,incoming.scenes,plan,incoming.css); }
    catch(e){ error=e.message; }
    assert.equal(JSON.stringify(p),pristine);
    const next=result?.scenes[id];
    const mapped=next?.mediaSlots.find(s=>s.slotId===key);
    const expected=['renumbered','reorder'].includes(mode);
    let ok=false;
    if(expected){
      assert.ok(mapped?.creationId===slot.creationId);
      assert.equal(mapped.objectId,mode==='renumbered'?'51':'11');
      assert.equal(mapped.muted,mode!=='reorder');
      const cold=core.DeckProjectSchema.parse(JSON.parse(JSON.stringify(result)));
      assert.deepEqual(cold.scenes[id].mediaSound,p.scenes[id].mediaSound);
      assert.deepEqual(cold.popupGroups.g.items,p.popupGroups.g.items);
      ok=true;
    }else if(error){
      const names=['main','A-first','A-second','B-first','B-second'].filter(n=>where==='all'||where===n);
      ok=error.includes('图元 11')&&names.every(name=>error.includes(name==='main'?'主页面':name.replace('-', '/')));
    }
    results.push({mode,where,ok,error,before:sha(pristine),after:mapped?.objectId});
  }
}
log('热更核验',{results});
assert.deepEqual(results.filter(r=>!r.ok).map(r=>[r.mode,r.where]),[],'删除、换号或失去稳定标识后仍会遗失或串写覆盖');
