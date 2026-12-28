import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { core, directory, log, read, run, sha } from '../p0/support.mjs';
import { present } from '../p0/electron.mjs';
import { isolated, directPage } from '../fidelity/surface.mjs';
import { openEditor } from '../source-update/ui.mjs';
import { fixture, groupProject, prepare } from './fixture.mjs';
import { installMeter } from './measure.mjs';

assert.ok(process.env.DS_VERIFY_DIR && process.env.DS_VERIFY_DIST && path.isAbsolute(process.env.DS_VERIFY_DIR));
const write=(file,content)=>fs.writeFileSync(file,content,{flag:'wx'});
const save=(dir,name,obj)=>write(path.join(dir,name),JSON.stringify(obj));
const fixtureInfo=(p)=>p.scenes[p.popupGroups.g.items[0].sceneId].mediaSlots;
async function observe(ui,page,dir,start) {
  const handle=await ui.app.browserWindow(page);
  assert.ok(await handle.evaluate(w=>{
    w.webContents.setAudioMuted(true);
    return !w.isVisible()&&!w.isFocused()&&w.webContents.isAudioMuted();
  }));
  await page.evaluate(installMeter);
  await page.waitForFunction(()=>window.measure.ready(),null,{timeout:5000});
  await page.evaluate(()=>window.measure.start());
  await start();
  await page.waitForFunction(()=>window.measure.done(),null,{timeout:5500}).catch(()=>{});
  await page.waitForTimeout(340);
  const {pcm,...capture}=await page.evaluate(()=>window.measure.read());
  const raw=Buffer.from(pcm,'base64');
  storage.sample(path.join(dir,'received.f32'),raw);
  save(dir,'meter.json',{...capture,sha:sha(raw)});
  const safe=await handle.evaluate(w=>!w.isVisible()&&!w.isFocused()&&w.webContents.isAudioMuted());
  log('实收',{name:path.basename(dir),safe,clock:capture.clock.length,
    events:capture.events.filter(e=>['call','play','ended'].includes(e.kind)).map(e=>[e.id,e.kind,e.muted,e.volume]),
    sha:sha(raw)});
  await handle.dispose();
  assert.ok(safe);
}
async function trial(lane,mode,n) {
  const name=[lane,mode,n].join('-'),dir=directory(name);
  const {file,truth}=fixture(dir,mode);
  const p=await groupProject(file);
  const doc=path.join(dir,'project.deckstage');
  write(doc,JSON.stringify(p));
  const metadata={name,lane,mode,n,truth,slots:fixtureInfo(p),source:sha(fs.readFileSync(file))};
  if(lane==='bundle'){
    const draft=directory(name+'-draft');
    await core.publishOfflineBundleDir(p,draft,{execPath:process.execPath,isPackaged:false});
    fs.renameSync(path.join(draft,'show'),path.join(dir,'show'));
    fs.renameSync(file,file+'.disconnected');
    const manifest=read(path.join(dir,'show/manifest.json'));
    for(const s of Object.values(manifest.sources)){
      assert.ok(s.originalPath.startsWith('show/sources/'));
      assert.equal(sha(fs.readFileSync(path.join(dir,s.originalPath))),metadata.source);
    }
    metadata.published=fixtureInfo(manifest);
  }
  save(dir,'input.json',metadata);
  await isolated(dir,false,async ui=>{
    if(lane==='direct'){
      const html=path.join(dir,'calibrate.html');
      write(html,'<!doctype html><div data-spid="11"><video src="voice.mp4"></video></div>'+
        '<div data-spid="12"><video src="voice.mp4"></video></div>');
      const page=await directPage(ui,html,640,360,true);
      await observe(ui,page,dir,()=>page.evaluate(async()=>{
        const [a,b]=window.measure.targets;
        a.volume=.3;
        await Promise.all([a.play(),b.play()]);
      }));
      return;
    }
    const page=lane==='show'?await present(ui,doc):ui.page;
    if(lane==='preview'){
      await openEditor(ui,doc);
      await ui.page.locator('[data-hotspot-id=h]').first().click();
    }else{
      const boot=await page.evaluate(()=>window.deckstage.getWindowBootstrap());
      if(lane==='bundle'){
        assert.equal(boot.role,'show-offline');
        for(const s of Object.values(boot.project.sources)){
          assert.ok(fs.realpathSync(s.originalPath).startsWith(dir+'/show/'));
        }
      }
      save(dir,'loaded.json',fixtureInfo(boot.project));
    }
    await observe(ui,page,dir,async()=>{
      if(lane==='preview') await ui.button('预览本组').click();
      else await page.evaluate(()=>window.deckstage.sendPlaybackCommand({
        type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h',
      }));
    });
  },lane==='bundle'?'show-offline':'studio');
}
prepare();
await trial('direct','gain',1);
for(const lane of ['preview','show','bundle']){
  for(const mode of ['muted','gain','zero','group','reverse']){
    await trial(lane,mode,1);
  }
}
log('实收结束',{run});
