import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { core,directory,log,read,sha } from '../p0/support.mjs';
import { sample,importedProject,importWorker } from '../p0/pptx.mjs';
import { audienceWindow } from '../p0/electron.mjs';
import { geometry,grab,directPage,isolated } from './surface.mjs';

const input=directory('source');
const source=path.join(input,'six.pptx');
assert.ok(!fs.existsSync(source));
log('只读来源克隆',JSON.parse(execFileSync('python3',['-I','-B',
  fileURLToPath(new URL('./clone.py',import.meta.url)),await sample('six'),source])));
const spec=JSON.parse(execFileSync('python3',['-B',fileURLToPath(new URL('./inspect.py',import.meta.url)),source,input],{encoding:'utf8'}));
log('独立原件',spec);
assert.equal(spec.slideId,'265');
assert.equal(spec.sha,'bb6dac4035287a0d624505319a3ec5b2e35e5352aee12bbab025f13df0b3913f');
assert.deepEqual(spec.alpha,[255,255]);
fs.writeFileSync(path.join(input,'direct.html'),'<style>*{margin:0}img{width:100%;height:100%;display:block}</style><img src="source.png">');
const incoming=importedProject(await importWorker(source));
const legacy=read(process.env.DS_VERIFY_OLD);
assert.equal(sha(fs.readFileSync(process.env.DS_VERIFY_OLD)),'e24a1915b3e12f36c0de6ef0ce6d96eb83069c9169219548706802a77acac5a8');
const screen=[1920,1080];
for(const project of [incoming,legacy]) {
  Object.values(project.sources)[0].originalPath=source;
  project.homeSceneId=project.mainOrder[1];
  const sc=project.scenes[project.homeSceneId];
  assert.ok(sc.html.includes('data-spid="5"') && sc.html.includes('image3.png'));
}
const old=legacy.scenes[legacy.homeSceneId];
assert.equal(old.identity.slideId,undefined);

async function full(page,[width,height]=screen) {
  const image=page.locator('[data-slide-slot=incoming] .pp-pic[data-spid="5"] image').first();
  await image.waitFor({state:'attached'});
  await page.evaluate(async()=>{
    const host=document.querySelector('[data-slide-slot=incoming]');
    const shadow=[...host.querySelectorAll('*')].find(el=>el.shadowRoot?.querySelector('.pp-pic'))?.shadowRoot;
    const url=shadow.querySelector('image').getAttribute('href');
    const picture=new Image();picture.src=url;
    await picture.decode();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  const rect=await page.locator('[data-slide-slot=incoming] .pp-pic[data-spid="5"]').boundingBox();
  assert.deepEqual(rect,{x:0,y:0,width,height});
}

// 在脱离产品的同一采集面上仅切换图片承载方式，直接检验两种路径是否有区分力。
async function carrier(ui,page,dir,expected,pattern) {
  await page.evaluate(async pattern=>{
    const image='<image href="source.png" width="1280" height="720" preserveAspectRatio="none"/>';
    const fill='<defs><pattern id="p" patternUnits="userSpaceOnUse" width="1280" height="720">'+image+
      '</pattern></defs><path d="M0 0L1280 0L1280 720L0 720Z" fill="url(#p)"/>';
    document.body.innerHTML='<svg style="display:block;width:100%;height:100%" viewBox="0 0 1280 720">'+(pattern?fill:image)+'</svg>';
    await document.querySelector('svg image').decode();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  },pattern);
  return grab(ui,page,path.join(dir,pattern?'pattern':'image'),expected.name,screen);
}

async function projectCapture(ui,project,dir,expected,kind) {
  const current=path.join(dir,kind+'.deckstage');
  fs.writeFileSync(current,JSON.stringify(project),{flag:'wx'});
  await ui.select(current);
  const result=await ui.page.evaluate(async()=>{
    const opened=await window.deckstage.openProjectDialog();
    if(!opened.project||opened.missingSources?.length) throw Error(opened.error || '缺少原稿');
    return window.deckstage.startPresentation(opened.project,opened.project.homeSceneId);
  });
  assert.ok(result.ok,result.error);
  const audience=await audienceWindow(ui);
  await nativeSize(ui,audience,screen);
  await geometry(audience,...screen);
  await full(audience);
  return grab(ui,audience,path.join(dir,kind),expected.name,screen);
}

// 不能仅修改 CDP 的虚拟视口。两边先核实首次原生内容尺寸，再同向改窗口尺寸和返回。
async function nativeSize(ui,page,size,resize=false) {
  const win=await ui.app.browserWindow(page);
  try {
    const actual=await win.evaluate((w,{size,resize})=>{
      if(w.isVisible()||w.isFocused()) throw Error('发现非隐藏窗口');
      if(resize) w.setContentSize(...size);
      return w.getContentSize();
    },{size,resize});
    assert.deepEqual(actual,size,'原生网格不符');
    await page.waitForFunction(([w,h])=>innerWidth===w&&innerHeight===h&&devicePixelRatio===1,size);
  } finally { await win.dispose(); }
}

async function stages(ui,dir,metrics,expected) {
  const p=ui.page;
  const ref=await directPage(ui,path.join(input,'direct.html'),...screen,true);
  await ref.locator('img').evaluate(im=>im.decode());
  await nativeSize(ui,ref,screen);
  await metrics.send('Emulation.clearDeviceMetricsOverride');
  const states={};
  for(const [phase,size] of [['large',[2560,1440]],['back',screen],['return',screen]]){
    if(phase==='return'){
      for(const index of [2,1]){
        await p.evaluate(id=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId:id}),incoming.mainOrder[index]);
        await p.locator('[data-slide-slot=incoming] .pp-slide[data-index="'+index+'"]').waitFor({state:'attached'});
        await p.locator('[data-slide-slot=outgoing]').waitFor({state:'detached'});
      }
    }
    for(const page of [ref,p]) await nativeSize(ui,page,size,phase!=='return');
    await full(p,size);
    assert.deepEqual(await ref.locator('img').boundingBox(),{x:0,y:0,width:size[0],height:size[1]});
    const direct=await grab(ui,ref,path.join(dir,phase+'-direct'),null,size);
    const actual=await grab(ui,p,path.join(dir,phase+'-product'),direct.name,size);
    states[phase]={different:actual.diff.different,peak:actual.diff.peak,direct:direct.hash,product:actual.hash,
      vsInitial:size===screen?direct.hash===expected.hash:undefined};
  }
  return states;
}

const draft=directory('publish');
await core.publishOfflineBundleDir(incoming,draft,{execPath:process.execPath,isPackaged:false});
const show=path.join(draft,'show');
for (const srgb of [false,true]) for(let trial=1;trial<=3;trial++) {
  const label=(srgb?'srgb':'native')+'-'+trial;
  let phases;
  test('D08 无损满幅 '+label, async()=>{
    const dir=directory(label);
    const results={};
    const {expected,pattern}=await isolated(dir,srgb,async ui=>{
      const page=await directPage(ui,path.join(input,'direct.html'),...screen);
      await nativeSize(ui,page,screen);
      await page.locator('img').evaluate(im=>im.decode());
      assert.deepEqual(await page.locator('img').boundingBox(),{x:0,y:0,width:1920,height:1080});
      const expected=await grab(ui,page,path.join(dir,'direct'),null,screen);
      results.image=await carrier(ui,page,dir,expected,false);
      const pattern=await carrier(ui,page,dir,expected,true);
      results.product=await projectCapture(ui,incoming,dir,expected,'product');
      return {expected,pattern};
    });
    const previous=directory(label+'-old');
    results.legacy=await isolated(previous,srgb,ui=>projectCapture(ui,legacy,previous,expected,'legacy'));
    const offline=directory(label+'-cold');
    const moved=path.join(offline,'show');
    fs.renameSync(show,moved);
    fs.renameSync(source,source+'.absent');
    try {
      await isolated(offline,srgb,async ui=>{
        const snap=await ui.page.evaluate(()=>window.deckstage.getWindowBootstrap());
        assert.ok(snap.isOfflineShowMode);
        assert.equal(fs.existsSync(source),false);
        for(const src of Object.values(snap.project.sources)) assert.ok(fs.realpathSync(src.originalPath).startsWith(moved+path.sep));
        await nativeSize(ui,ui.page,screen);
        const metrics=await geometry(ui.page,...screen);
        await full(ui.page);
        results.offline=await grab(ui,ui.page,path.join(offline,'offline'),expected.name,screen);
        phases=await stages(ui,offline,metrics,expected);
        log('实际改窗',{label,phases});
      },'show-offline');
    } finally {
      fs.renameSync(source+'.absent',source);
      fs.renameSync(moved,show);
    }
    const differences=Object.fromEntries(Object.entries(results).map(([k,v])=>[k,v.diff.different]));
    log('满幅实机对照',{label,reference:expected.hash,pattern:pattern.hash,control:pattern.diff,differences});
    assert.ok(pattern.diff.different>0,'图案填充负控没有命中，不能证明采集可区分');
    assert.deepEqual(differences,{image:0,product:0,legacy:0,offline:0});
  });
  test('D08 原生改尺寸及转场返回 '+label,()=>{
    assert.ok(phases);
    assert.deepEqual(Object.keys(phases),['large','back','return']);
    for(const stage of Object.values(phases)) assert.equal(stage.different,0);
  });
  test('D08 直显自身返回首绘 '+label,()=>{
    assert.ok(phases?.back.vsInitial && phases.return.vsInitial);
  });
}
