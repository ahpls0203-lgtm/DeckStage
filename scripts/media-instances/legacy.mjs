import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { core, directory, log, read, sha } from '../p0/support.mjs';
import { isolated } from '../fidelity/surface.mjs';
import { present } from '../p0/electron.mjs';
import { fixture, groupProject, prepare } from './fixture.mjs';

const old=fs.realpathSync(process.env.DS_LEGACY_DIR);
const original=path.join(old,'project.deckstage');
const digest=sha(fs.readFileSync(original));
const clone=fileURLToPath(new URL('../fidelity/clone.py',import.meta.url));
prepare();
const first=p=>p.scenes[p.popupGroups.g.items[0].sceneId];
for(const mode of ['automatic','ambiguous','duplicate','denied']){
  const dir=directory(mode);
  const p=read(original);
  const slot=first(p).mediaSlots[0];
  assert.equal(first(p).mediaSlots.length,1);
  assert.ok(!slot.objectId && !slot.muted && slot.volume===1);
  const copy=path.join(dir,'previous.pptx');
  execFileSync('python3',['-I','-B',clone,path.join(old,'sound.pptx'),copy]);
  Object.values(p.sources)[0].originalPath=copy;
  if(mode==='ambiguous')slot.volume=.4;
  const input=mode==='duplicate'?await groupProject(fixture(dir,'duplicate').file):p;
  const doc=path.join(dir,'read-only.deckstage');
  fs.writeFileSync(doc,JSON.stringify(input),{flag:'wx'});
  const pristine=sha(fs.readFileSync(doc));
  // 用同一份实际落盘文件作输入，内存中的可选字段与无法写入 JSON 的 undefined 分开处理。
  const model=core.DeckProjectSchema.parse(read(doc));
  const conflict=mode==='ambiguous'||mode==='duplicate';
  const diagnostics=core.runPreflightCheck(model).diagnostics.map(d=>d.code);
  assert.equal(diagnostics.includes('MEDIA_BINDING_AMBIGUOUS'),conflict);
  if(conflict)assert.throws(()=>core.checkSourceMedia(model),/唯一匹配/);
  else{
    const records=first(model).mediaSlots;
    assert.deepEqual(records.map(s=>[s.objectId,s.muted,s.volume]),[['11',true,.3],['12',false,1]]);
    assert.equal(new Set(records.map(s=>s.slotId)).size,2);
    assert.ok(records.every(s=>!s.soundOverrides&&s.slotId!==slot.slotId));
    assert.deepEqual(core.DeckProjectSchema.parse(JSON.parse(JSON.stringify(model))).scenes,JSON.parse(JSON.stringify(model.scenes)));
  }
  await isolated(dir,false,async ui=>{
    if(conflict && process.argv.includes('--require-group-stop')){
      // 会场版须在开窗前拒绝歧义稿。保留旧合同的挂载后静默验证，分开执行、分别报告。
      const events=()=>fs.readFileSync(path.join(dir,'windows-'+ui.pid+'.jsonl'),'utf8').trim()
        .split('\n').map(line=>JSON.parse(line)).filter(row=>row.event==='creating').map(row=>row.id);
      const before=events();
      assert.equal(before.length,1);
      await ui.select(doc);
      const error=await ui.page.evaluate(async()=>{
        const p=await window.deckstage.openProjectDialog();
        if(p.error||!p.project)throw Error(p.error||'歧义工程未打开');
        try { await window.deckstage.startPresentation(p.project,p.project.homeSceneId); }
        catch(e){ return e.message; }
        throw Error('错误放行了媒体绑定不明确的工程');
      });
      assert.match(error,/deckstage:start-presentation.*第 1 页.*不能唯一匹配/);
      assert.deepEqual(events(),before,'拒绝前不得创建任何观众窗或临时输出窗');
      log('歧义稿放映前拦截',{mode,diagnostics,error,windows:before});
      return;
    }
    const page=await present(ui,doc);
    const loaded=await page.evaluate(()=>window.deckstage.getWindowBootstrap());
    assert.deepEqual(first(loaded.project).mediaSlots,first(model).mediaSlots);
    await page.evaluate(deny=>{
      const play=HTMLMediaElement.prototype.play;
      window.calls=[];
      HTMLMediaElement.prototype.play=function(...args){
        const id=this.closest('[data-spid]')?.dataset.spid;
        window.calls.push([id,this.muted,this.volume]);
        if(deny&&id==='12')return Promise.reject(new DOMException('拒绝试验','NotAllowedError'));
        return play.apply(this,args);
      };
    },mode==='denied');
    await page.evaluate(()=>window.deckstage.sendPlaybackCommand({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h'}));
    await page.locator('video').nth(1).waitFor({state:'attached'});
    await page.waitForTimeout(620);
    const values=await page.locator('video').evaluateAll(nodes=>nodes.map(m=>({
      id:m.closest('[data-spid]').dataset.spid,muted:m.muted,volume:m.volume,paused:m.paused,current:m.currentTime,
    })));
    const calls=await page.evaluate(()=>window.calls);
    log('旧稿与播放反控',{mode,values,calls,diagnostics});
    if(conflict){
      assert.equal(calls.length,0);
      assert.ok(values.every(v=>v.paused&&v.muted&&v.current===0));
    }else if(mode==='denied'&&process.argv.includes('--require-group-stop')){
      // 会场合同与旧版互斥。固定使用同一稿、同一拒绝点和等待时间，同时核对保护的原因和输出。
      assert.deepEqual(calls,[['11',true,.3],['12',false,1]]);
      const live=(await page.evaluate(()=>window.deckstage.getWindowBootstrap())).state.live;
      log('拒播整组保护',{live,values});
      assert.ok(live.mode==='black'&&live.fault&&live.retryable&&!live.pending);
      assert.ok(values.length===2&&values.every(v=>v.paused&&v.muted));
      assert.equal(await page.locator('[data-stage-black]').count(),1);
    }else{
      assert.deepEqual(calls,[['11',true,.3],['12',false,1]]);
      assert.equal(values[1].muted,false);
      assert.equal(values[1].paused,mode==='denied');
      assert.ok(values[0].current>0);
    }
  });
  assert.equal(sha(fs.readFileSync(doc)),pristine);
  assert.equal(sha(fs.readFileSync(original)),digest);
}
