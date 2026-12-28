// 只在隔离根中制样。根层媒体结构取自六页真稿，素材为本机可复现的三秒变频声。
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {core,directory,log,read,sha} from '../p0/support.mjs';
import {sample,importedProject,importWorker} from '../p0/pptx.mjs';
import {withApp,present} from '../p0/electron.mjs';
import {isolated} from '../fidelity/surface.mjs';
import {openEditor} from '../source-update/ui.mjs';
import {fixture,linkGroup,prepare} from './fixture.mjs';
import {installMeter} from './measure.mjs';

prepare();
const six=await sample('six');
const examples={
  muted:[[true,.3],[false,1]],
  gain:[[false,.3],[false,1]],
  control:[[false,1],[false,1]],
  shared:[[true,.37],[false,.19]],
  distinct:[[false,0],[true,1]],
  audio:[[false,.37],[true,0]],
};
const fromStudio=mode=>mode==='muted'||mode==='gain';
const values=sc=>sc.mediaSlots.map(s=>[s.muted,s.volume]);
const sourceValues=sc=>sc.mediaSlots.map(s=>[s.sourceSound.muted,s.sourceSound.volume]);

async function studioImport(dir,file,mode){
  const row=await withApp(dir,async ui=>{
    await ui.select(file);
    await ui.button('导入 PPTX 新建项目').click();
    await ui.page.locator('.ds-ppt-tab').first().waitFor();
    await ui.button('保存').click();
    await ui.page.locator('.ds-topbar').getByText('已保存',{exact:true}).first().waitFor();
    const rows=await ui.page.evaluate(()=>window.deckstage.listLibraryProjects());
    assert.equal(rows.length,1);
    return rows[0];
  });
  const disk=read(row.filePath);
  const before=disk.scenes[disk.mainOrder[0]];
  assert.deepEqual(values(before),examples[mode]);
  assert.deepEqual(sourceValues(before),examples[mode]);
  assert.equal(before.mediaSound,undefined);
  assert.ok(before.mediaSlots.every(s=>!s.soundOverrides));
  return withApp(dir,async ui=>{
    const opened=await ui.page.evaluate(id=>window.deckstage.openLibraryProject(id),row.id);
    assert.ok(opened.project,opened.error);
    assert.deepEqual(opened.project.scenes[before.sceneId].mediaSlots,before.mediaSlots);
    log('工作台原槽冷开',{mode,slots:values(before),source:sourceValues(before),sha:sha(fs.readFileSync(row.filePath))});
    return opened.project;
  });
}

const make=async (dir,mode)=>{
  fixture(dir,'muted');
  const file=dir+'/root.pptx';
  const xml=JSON.parse(execFileSync('python3',['-IB','-c',`
import re,sys,json,subprocess
from zipfile import ZipFile
from xml.etree import ElementTree as ET
path,mode=sys.argv[1:]
page='ppt/slides/slide1.xml'
rels='ppt/slides/_rels/slide1.xml.rels'
with ZipFile(path) as z:
    node=re.search(rb'<p:video\\b.*?</p:video>',z.read(page)).group()
assert node.count(b'<p:cMediaNode>')==node.count(b'spid="3"')==1
with ZipFile('seed.pptx' if mode=='distinct' else 'input.pptx') as z:
    files={k:z.read(k) for k in z.namelist()}
if mode=='distinct':
    # 异源对照使用独立原流及不同声音频率。
    files['ppt/media/video2.mp4']=subprocess.check_output(['ffmpeg','-v','error','-nostdin','-i','voice.mp4',
      '-f','lavfi','-i','sine=frequency=580:duration=3','-map','0:v','-map','1:a','-c:v','copy','-c:a','aac',
      '-f','mp4','-movflags','frag_keyframe+empty_moov','pipe:1'])
    with ZipFile('input.pptx') as z: files[page]=z.read(page)
if mode=='audio':
    node=node.replace(b'p:video',b'p:audio').replace(b' fullScrn="0"',b'')
    files[page]=files[page].replace(b'a:videoFile',b'a:audioFile')
    files[rels]=files[rels].replace(b'/relationships/video"',b'/relationships/audio"').replace(b'video1.mp4',b'voice.wav')
    files['[Content_Types].xml']=files['[Content_Types].xml'].replace(b'</Types>',b'<Default Extension="wav" ContentType="audio/wav"/></Types>')
    subprocess.run(['ffmpeg','-v','error','-n','-nostdin','-i','voice.mp4','-vn','-c:a','pcm_s16le','voice.wav'],check=True)
    with open('voice.wav','rb') as f: files['ppt/media/voice.wav']=f.read()
    del files['ppt/media/video1.mp4']
if mode in ('muted','gain'):
    node=node.replace(b'delay="indefinite"',b'delay="0"').replace(b' repeatCount="indefinite"',b'')
props={'muted':[' mute="1" vol="30000"',' mute="0" vol="100000"'],
       'gain':[' mute="0" vol="30000"',' mute="0" vol="100000"'],
       'control':['',''],'shared':[' mute="true" vol="37000"',' mute="0" vol="19000"'],
       'distinct':[' vol="0"',' mute="1"'],'audio':[' mute="false" vol="37000"',' mute="true" vol="0"']}[mode]
def target(i):
    return node.replace(b'spid="3"',('spid="%d"'%(11+i)).encode()).replace(b'id="7"',('id="%d"'%(7+i)).encode()).replace(b'<p:cMediaNode>',('<p:cMediaNode'+props[i]+'>').encode())
files[page],n=re.subn(rb'<p:seq>.*?</p:seq>',target(0)+target(1),files[page])
assert n==1
with ZipFile('root.pptx','x') as z:
    for k,v in files.items(): z.writestr(k,v)
with ZipFile('root.pptx') as z:
    assert z.testzip() is None
    tree=ET.fromstring(z.read(page))
    nodes=tree.findall('./{*}timing/{*}tnLst/{*}par/{*}cTn/{*}childTnLst/*/{*}cMediaNode')
    assert [m.find('./{*}tgtEl/{*}spTgt').get('spid') for m in nodes]==['11','12']
    if mode in ('muted','gain'):
        assert [m.find('./{*}cTn/{*}stCondLst/{*}cond').get('delay') for m in nodes]==['0','0']
        assert [m.attrib for m in nodes]==[{'mute':str(int(mode=='muted')),'vol':'30000'},{'mute':'0','vol':'100000'}]
    print(json.dumps([m.attrib for m in nodes]))
`,six,mode],{cwd:dir}));
  const hash=sha(fs.readFileSync(file));
  const p=fromStudio(mode)?await studioImport(dir,file,mode):importedProject(await importWorker(file));
  const sc=p.scenes[p.mainOrder[0]];
  log('根层原稿',{mode,hash,xml,slots:values(sc),binding:core.mediaBindingValid(sc)});
  assert.equal(sc.playerSlideData.timing,null);
  assert.ok(core.mediaBindingValid(sc));
  assert.equal(new Set(sc.mediaSlots.map(s=>s.assetId)).size,mode==='distinct'?2:1);
  assert.deepEqual(sc.mediaSlots.map(s=>[s.objectId,s.kind]),['11','12'].map(id=>[id,mode==='audio'?'audio':'video']));
  assert.deepEqual(values(sc),examples[mode]);
  assert.deepEqual(sourceValues(sc),examples[mode]);
  return {p,sc,file,hash};
};

async function listen(page,mode,lane,expected,sc,ui){
  if(lane!=='preview'){
    const boot=await page.evaluate(()=>window.deckstage.getWindowBootstrap());
    const live=boot.project.scenes[sc.sceneId];
    assert.deepEqual(sourceValues(live),sourceValues(sc));
    assert.deepEqual(values(live),values(sc));
    if(lane==='offline'){
      assert.equal(boot.role,'show-offline');
      assert.ok(fs.realpathSync(boot.project.sources[sc.sourceId].originalPath).startsWith(path.dirname(ui.profile)+'/show/'));
    }
  }
  await page.evaluate(installMeter,false);
  await page.waitForFunction(()=>window.measure.ready());
  if(lane==='preview')await ui.button('预览本组').click();
  else if(fromStudio(mode))await page.evaluate(()=>window.deckstage.sendPlaybackCommand({
    type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'h',
  }));
  else await page.evaluate(sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId}),sc.sceneId);
  await page.waitForFunction(()=>[0,1].every(i=>window.measure.targets[i]?.currentTime>.65),null,{timeout:5500});
  const {pcm,final,events,clock}=await page.evaluate(()=>window.measure.read());
  const data=Buffer.from(pcm,'base64'), squares=[0,0], count=[0,0];
  for(let j=0;j<clock.length;j++)for(let i=0;i<2;i++){
    let power=0;
    for(let k=0;k<128;k++)power+=data.readFloatLE(((j*2+i)*128+k)*4)**2;
    if(power){squares[i]+=power;count[i]+=128;}
  }
  const rms=squares.map((x,i)=>count[i]?Math.sqrt(x/count[i]):0);
  const got=final.map(m=>[m.muted,m.volume]);
  log('观众端原声',{mode,lane,pid:ui.pid,got,count,rms});
  assert.deepEqual(got,expected);
  assert.deepEqual(final.map(m=>m.id),['11','12']);
  assert.equal(events.filter(e=>e.kind==='call'&&e.wired).length,2);
  if(fromStudio(mode))assert.ok(rms[1]>.07&&Math.abs(rms[0]/rms[1]-(mode==='muted'?0:.3))<.01);
  for(const [i,[mute,vol]] of expected.entries()){
    if(mute||vol===0)assert.equal(count[i],0);
    else assert.ok(count[i]>12000&&Math.abs(rms[i]-.12*Math.SQRT1_2*vol)<.002);
  }
}

for(const mode of [...Object.keys(examples),'override'])test('D05 根层 '+mode+' 导入、保存、冷开及断源实播',async()=>{
  const dir=directory(mode), dest=directory(mode+'-detached');
  const {p,sc,file,hash}=await make(dir,mode==='override'?'shared':mode);
  if(mode==='override'){
    // 模拟只保存了动画步骤的旧记录。槽上显式解除静音，另一图元在主页面单独设为零音量。
    const old=importedProject(await importWorker(dir+'/sound.pptx',sc.sourceId));
    const prior=old.scenes[old.mainOrder[0]];
    delete prior.playerSlideData.mediaSounds;
    assert.deepEqual(values(prior),[[true,.3],[false,1]]);
    assert.ok(core.mediaBindingValid(prior));
    prior.mediaSlots[0]=core.changeSound(prior.mediaSlots[0],{muted:false});
    prior.mediaSound={[prior.mediaSlots[1].slotId]:{volume:0}};
    const frozen=JSON.stringify(old);
    const parsed=core.DeckProjectSchema.parse(JSON.parse(frozen));
    const before=parsed.scenes[prior.sceneId];
    sc.mediaSlots=core.retainPlayback(parsed,before,sc,p.sources[sc.sourceId]);
    sc.mediaSound=before.mediaSound;
    assert.equal(JSON.stringify(old),frozen);
    assert.deepEqual(sc.mediaSlots.map(s=>s.slotId),before.mediaSlots.map(s=>s.slotId));
    assert.deepEqual(values(sc),[[false,.37],[false,.19]]);
    const cleared=core.changeSound(sc.mediaSlots[0],null);
    assert.deepEqual([cleared.muted,cleared.volume],[true,.37]);
    assert.deepEqual(core.changeSound(cleared,{muted:false}),sc.mediaSlots[0]);
    const second=sc.mediaSlots[1].slotId;
    assert.equal(core.pageSound(sc.mediaSound,second,null),undefined);
    assert.deepEqual(core.pageSound(undefined,second,{volume:0}),sc.mediaSound);
    assert.ok(core.mediaBindingValid(sc));
  }
  const expected=mode==='override'?[[false,.37],[false,0]]:examples[mode];
  const doc=dir+'/saved.deckstage';
  // 先打开无媒体的第二页，装好分路采样后才切入原来的第一页。
  const originalSlots=structuredClone(sc.mediaSlots);
  const project=fromStudio(mode)?linkGroup(p):{...p,homeSceneId:p.mainOrder[1]};
  assert.deepEqual(project.scenes[sc.sceneId].mediaSlots,originalSlots);
  await withApp(dir,async ui=>{
    const saved=await ui.page.evaluate(({project,doc})=>window.deckstage.saveProject(project,doc),{project,doc});
    assert.equal(saved.filePath,doc,saved.error);
  });
  const saved=read(doc), disk=saved.scenes[sc.sceneId];
  assert.equal(fs.realpathSync(path.resolve(dir,saved.sources[sc.sourceId].originalPath)),file);
  assert.ok(core.mediaBindingValid(disk));
  assert.deepEqual(values(disk),values(sc));
  assert.deepEqual(sourceValues(disk),sourceValues(sc));
  assert.deepEqual(disk.mediaSound,sc.mediaSound);
  assert.deepEqual(disk.mediaSlots.map(s=>s.soundOverrides),sc.mediaSlots.map(s=>s.soundOverrides));
  const rounds=fromStudio(mode)?3:1;
  if(fromStudio(mode))await withApp(dir,async ui=>{
    await openEditor(ui,doc);
    await ui.page.locator('[data-hotspot-id=h]').first().click();
    await listen(ui.page,mode,'preview',expected,sc,ui);
  });
  let bundle;
  for(let i=0;i<rounds;i++)await withApp(dir,async ui=>{
    const page=await present(ui,doc);
    await listen(page,mode,'show',expected,sc,ui);
    await ui.page.evaluate(()=>window.deckstage.stopPresentation());
    if(i+1!==rounds)return;
    fs.mkdirSync(dir+'/out');
    await ui.select(dir+'/out');
    const result=await ui.page.evaluate(p=>window.deckstage.publishOfflineBundle(p),saved);
    assert.ok(result.outputPath,result.error);
    bundle=result.outputPath;
  });
  fs.renameSync(bundle+'/show',dest+'/show');
  fs.renameSync(file,file+'.detached');
  const manifest=read(dest+'/show/manifest.json');
  assert.equal(sha(fs.readFileSync(dest+'/'+manifest.sources[sc.sourceId].originalPath)),hash);
  assert.deepEqual(values(manifest.scenes[sc.sceneId]),values(sc));
  assert.deepEqual(sourceValues(manifest.scenes[sc.sceneId]),sourceValues(sc));
  assert.deepEqual(manifest.scenes[sc.sceneId].mediaSound,sc.mediaSound);
  log('离线清单',{mode,hash,source:sourceValues(manifest.scenes[sc.sceneId]),slots:values(manifest.scenes[sc.sceneId])});
  let current=dest;
  for(let i=0;i<rounds;i++){
    if(i){
      const next=directory(mode+'-cold-'+i);
      fs.renameSync(current+'/show',next+'/show');
      current=next;
    }
    await isolated(current,false,ui=>listen(ui.page,mode,'offline',expected,sc,ui),'show-offline');
  }
  assert.equal(sha(fs.readFileSync(file+'.detached')),hash);
});
