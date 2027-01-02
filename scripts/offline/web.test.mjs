import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { chromium } from 'playwright-core';
import storage from '../storage/session.cjs';
import { core, directory, dist, log, sha } from '../p0/support.mjs';
import { digest, importedProject, importWorker, sample } from '../p0/pptx.mjs';
import { present, withApp } from '../p0/electron.mjs';
import { directPage, geometry } from '../fidelity/surface.mjs';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { motionDeck } from '../fidelity/motion-fixture.mjs';

const entry='开始放映.html', player='player-bundle.js';
async function coldOpen(file, observe, setup) {
  const origin=file.startsWith('http://127.0.0.1:')?new URL(file).origin:null;
  const browser = await chromium.launch({
    channel:'chrome',headless:true,args:['--use-mock-keychain','--password-store=basic','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--mute-audio'],
  });
  try {
    const page = await browser.newPage({offline:!origin,viewport:{width:1280,height:720}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    if(origin) await page.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    page.on('request',r=>{ if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==origin) errors.push(r.url()); });
    page.setDefaultTimeout(8000);
    if (setup) await page.addInitScript(setup);
    await page.goto(origin?file:pathToFileURL(file).href);
    const icon=await page.locator('link[rel=icon]').getAttribute('href');
    assert.match(icon,/^data:image\/svg\+xml,/);
    const logo=page.locator('#cover img');
    await logo.evaluate(img=>img.decode());
    assert.equal(await logo.getAttribute('src'),icon);
    const button=page.getByRole('button',{name:'点击开始全屏放映'});
    assert.ok(await button.isEnabled(),JSON.stringify([await page.locator('#hint').textContent(),errors]));
    assert.equal(await page.locator('.pp-slide').count(),0);
    await button.click();
    await page.waitForFunction(()=>!!document.fullscreenElement);
    await page.locator('[data-slide-slot=incoming] .pp-slide').first().waitFor();
    log(origin?'静态服务冷开':'文件冷开',{browser:browser.version(),name:path.basename(file),fullscreen:true});
    await observe(page);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}

test('网页保护、确认收声、重新开场和浏览器拒绝全屏时遮黑',async()=>{
  const dir=directory('web-show'),file=path.join(dir,'show.pptx'),out=path.join(dir,'show');
  createSyntheticPptx(file,{slideCount:2,withVideo:true});
  const p=importedProject(await importWorker(file));
  const slot=p.scenes[p.homeSceneId].mediaSlots[0];
  slot.autoPlay=true;
  await core.publishWebBundle(p,out,'directory',undefined,async()=>true);
  fs.renameSync(file,file+'.detached');
  await coldOpen(path.join(out,entry),async page=>{
    const mode=name=>page.locator('[data-stage-output='+name+']').waitFor();
    const key=name=>page.keyboard.press(name);
    const playing=()=>page.locator('video').evaluate(v=>new Promise((resolve,reject)=>{
      const tick=()=>!v.paused&&v.currentTime>.08?resolve():requestAnimationFrame(tick);
      setTimeout(()=>reject(Error('未开始或未继续播放')),5000);tick();
    }));
    await playing();
    const clip=await page.locator('video').elementHandle();
    const level=await clip.evaluate(v=>[v.volume,v.muted]);
    await key('Escape');
    await key('f');
    await mode('hold');
    const still=await clip.evaluate(v=>v.currentTime);
    await key('b');
    await mode('black');
    for (const k of ['PageDown','ArrowRight','Enter','Space','Escape','f']) await key(k);
    await mode('black');
    await key('b');
    await mode('hold');
    assert.ok(await clip.evaluate((v,t)=>v.isConnected&&v.muted&&v.paused&&Math.abs(t-v.currentTime)<=.05,still));
    await key('f');
    await playing();
    assert.deepEqual(await clip.evaluate(v=>[v.volume,v.muted]),level);
    const ask=page.getByRole('alertdialog');
    await key('Control+Shift+q');
    await ask.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'取消');
    await key('Escape');
    await ask.waitFor({state:'detached'});
    await key('Control+Shift+q');
    await ask.getByRole('button',{name:'结束放映'}).focus();
    await page.keyboard.down('Enter');
    await page.locator('#start').waitFor();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.equal(await page.locator('#start:focus').count(),1,'按住结束键不得自动重放');
    assert.ok(await clip.evaluate(v=>!v.isConnected&&v.paused));
    assert.equal(await page.locator('video,audio,[data-stage-output]').count(),0);
    await page.waitForFunction(()=>!document.fullscreenElement);
    await page.evaluate(()=>{document.documentElement.requestFullscreen=()=>Promise.reject(Error('拒绝全屏'));});
    await page.locator('#start').click();
    const retry=page.getByRole('button',{name:'进入全屏'});
    await retry.waitFor();
    await playing();
    assert.ok(await clip.evaluate(v=>!v.isConnected&&v.paused));
    await key('b');
    await mode('black');
    assert.equal(await retry.isVisible(),false,'黑屏时全屏重试不能盖在观众画面上');
    await key('b');
    await mode('hold');
    await key('f');
    await mode('live');
    await retry.waitFor();
    log('网页应急',{held:true,cleanExit:true,fullscreenDenied:true});
  });
});

for (const name of ['six','nineteen']) test('网页真稿 '+name+' 原件字节及断源文件冷开',async()=>{
  const dir=directory(name), file=path.join(dir,'input.pptx');
  storage.clone(await sample(name),file);
  const project=importedProject(await importWorker(file));
  const inline=name==='nineteen', out=path.join(dir,inline?'one.html':'folder');
  if(!inline) {
    const reference=JSON.parse(execFileSync('python3',['-B','scripts/fidelity/inspect.py',file,dir]));
    assert.equal(reference.sha,'bb6dac4035287a0d624505319a3ec5b2e35e5352aee12bbab025f13df0b3913f');
  }
  const accept=async warnings=>{log('回退确认',{pages:new Set(warnings.map(w=>w.sceneId)).size});return true;};
  const result=inline?await withApp(dir,async ui=>{
    const doc=path.join(dir,'show.deckstage');
    fs.writeFileSync(doc,JSON.stringify(project));
    fs.writeFileSync(path.join(dir,'accept-fonts'),'');
    await ui.select(doc);
    await ui.button('打开本地工程').click();
    await ui.button('发布').click();
    for(const name of ['导出网页 ZIP','导出网页目录','导出轻稿单 HTML'])
      assert.ok(await ui.button(name).isVisible());
    await ui.app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},out);
    await ui.button('导出轻稿单 HTML').click();
    const report=ui.page.getByText(/网页放映共|导出失败/);
    await report.waitFor({timeout:15000});
    const summary=await report.textContent();
    assert.match(summary,/网页放映共 19 页/);
    const audience=await present(ui,doc);
    await geometry(audience,1280,720);
    const local=await directPage(ui,out,1280,720,true);
    await local.locator('#start').click();
    // 原生全屏会重置模拟视口，等进入全屏后再设置同一采样网格，防止只截到物理屏左上角。
    await local.waitForFunction(()=>!!document.fullscreenElement);
    await geometry(local,1280,720);
    // 同一 Chromium 和屏幕网格，取首张含图片、图表、表格的真实页面分别对照。
    const scenes=project.mainOrder.map(id=>project.scenes[id]);
    const selected=new Set(['pp-pic','pp-chart','pp-table'].map(k=>scenes.findIndex(sc=>sc.html.includes(k))));
    selected.delete(-1);
    assert.ok(selected.size);
    let prev=0;
    for(const i of [...selected].sort((a,b)=>a-b)) {
      for(;prev<i;prev++) {
        await local.keyboard.press('PageDown');
        // 每次独立翻页等上一页呈现完毕。两次快按与长按另有独立回归。
        await local.locator('[data-stage-view=active]:not([inert]) [data-slide-slot=incoming] .pp-slide[data-index="'+(prev+1)+'"]').waitFor();
      }
      if(i) await audience.evaluate(sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId}),project.mainOrder[i]);
      const snaps=[];
      for (const page of [audience,local]) {
        const slide=page.locator('[data-slide-slot=incoming] .pp-slide[data-index="'+i+'"]');
        await slide.waitFor();
        await page.locator('[data-slide-slot=outgoing]').waitFor({state:'detached'});
        await slide.evaluate(async el=>{
          await Promise.all([...el.querySelectorAll('.pp-pic image')].map(im=>im.decode()));
          await document.fonts.ready;
        });
        await page.waitForTimeout(160);
        assert.deepEqual(await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio]),[1280,720,1]);
        const png=path.join(dir,page===local?'web.png':'app.png');
        await page.screenshot({path:png});
        snaps.push(png);
      }
      const diff=JSON.parse(execFileSync('python3',['-B','scripts/fidelity/pixels.py',...snaps]));
      log('真稿桌面网页同机对照',{page:i+1,...diff});
      assert.ok(diff.ssim>=.999&&diff.peak<=1);
    }
    return {summary,sizeBytes:fs.statSync(out).size};
  }):await core.publishWebBundle(project,out,'directory',undefined,accept);
  log('网页输出',result);
  const expected=new Set(Object.values(project.scenes).flatMap(s=>core.sceneReferences(s)
    .map(({assetId})=>project.sources[s.sourceId].assets[assetId].sha256)));
  const actual=inline?[...fs.readFileSync(out,'utf8').matchAll(/data:image\/[^;,]+;base64,([\w+/=]+)/g)]
    .map(m=>sha(Buffer.from(m[1],'base64'))):[];
  if (!inline) {
    assert.equal(sha(fs.readFileSync(path.join(out,player))),sha(fs.readFileSync(path.join(dist,'web',player))));
    assert.deepEqual(fs.readdirSync(out).sort(),[entry,player,'deck-data.js','assets'].sort());
    for(const f of fs.readdirSync(path.join(out,'assets'))) actual.push(await digest(fs.createReadStream(path.join(out,'assets',f))));
  }
  assert.deepEqual(actual.sort(),[...expected].sort());
  log('原流逐件一致',{name,count:actual.length,actual});
  const archive=path.join(dir,'真稿.zip'),unpacked=path.join(dir,'解压 # %');
  await core.publishWebBundle(project,archive,'zip',undefined,accept);
  const inventory=unzip(archive,unpacked);
  const streams=inventory.filter(n=>n.startsWith('assets/'));
  assert.deepEqual(inventory,[entry,player,'deck-data.js',...streams].sort());
  assert.deepEqual((await Promise.all(streams.map(n=>digest(fs.createReadStream(path.join(unpacked,n)))))).sort(),[...expected].sort());
  assert.equal(sha(fs.readFileSync(path.join(unpacked,player))),sha(fs.readFileSync(path.join(dist,'web',player))));
  assert.doesNotMatch(fs.readFileSync(path.join(unpacked,'deck-data.js'),'utf8'),/input\.pptx|\/Users\/|deckstage-media:|127\.0\.0\.1:|file:\/\//i);
  log('真稿网页 ZIP',{name,files:inventory.length,streams:streams.length,hash:await digest(fs.createReadStream(archive))});
  fs.renameSync(file,file+'.detached');
  const moved=path.join(dir,'移动 路径 # %'+(inline?'.html':''));
  fs.renameSync(out,moved);
  const play=async page=>{
    const count=await page.evaluate(()=>window.__DECKSTAGE_DATA__.mainOrder.length);
    assert.equal(count,inline?19:6);
    let media=0;
    for(let i=0;i<count;i++) {
      if (i) await page.keyboard.press('PageDown');
      const slide=page.locator('[data-slide-slot=incoming] .pp-slide[data-index="'+i+'"]');
      await slide.waitFor({state:'visible'});
      await page.locator('[data-slide-slot=outgoing]').waitFor({state:'detached'});
      if(!inline&&i===1) {
        const image=slide.locator('.pp-pic[data-spid="5"] image').first();
        await image.evaluate(el=>el.decode());
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        assert.deepEqual(await slide.locator('.pp-pic[data-spid="5"]').boundingBox(),{x:0,y:0,width:1280,height:720});
        const png=path.join(dir,'web.png');
        await page.screenshot({path:png});
        const stats=JSON.parse(execFileSync('python3',['-B','scripts/fidelity/pixels.py',path.join(dir,'source.png'),png]));
        log('网页原图整屏',stats);
        assert.ok(stats.ssim>=.999&&stats.peak<=1);
      }
      for(const video of await slide.locator('video').all()){
        await video.evaluate(v=>new Promise((resolve,reject)=>{
          const tick=()=>v.error?reject(Error(v.error.message)):v.currentTime>.1?resolve():requestAnimationFrame(tick);
          setTimeout(()=>reject(Error('视频未起播')),8000);tick();
        }));
        media++;
      }
    }
    assert.equal(media,inline?0:2);
    if (inline) {
      const at=i=>page.locator('#root[aria-busy=false] [data-slide-slot=incoming] .pp-slide[data-index="'+i+'"]').waitFor();
      await at(count-1);
      await page.keyboard.press('PageUp');
      await page.keyboard.press('PageUp');
      await at(count-3);
      await page.keyboard.down('PageUp');
      await page.keyboard.down('PageUp');
      await page.keyboard.up('PageUp');
      await at(count-4);
    }
    log('全稿翻页',{name,count,media});
  };
  await coldOpen(inline?moved:path.join(moved,entry),play);
  await coldOpen(path.join(unpacked,entry),play);
});

const yes=async()=>true;
const rect={x:.15,y:.15,width:.6,height:.6};
const popup=(hostSceneId,groupId)=>({hotspotId:groupId,hostSceneId,rect,action:{type:'popup-group',groupId}});
const group=(groupId,...items)=>({groupId,hotspotId:groupId,name:'PRIVATE',items});
const card=(itemId,...ids)=>({itemId,sceneId:ids[0],stageRect:rect,cue:{type:'immediate'},
  pages:ids.map((sceneId,i)=>({sceneId,pageId:itemId+i,label:'PRIVATE'}))});

function unzip(zip,dir) {
  return JSON.parse(execFileSync('python3',['-IB','-c',[
    'import sys,zipfile,json',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    ' assert z.testzip() is None',
    ' print(json.dumps(sorted(z.namelist())))',
    ' z.extractall(sys.argv[2])',
  ].join('\n'),zip,dir],{encoding:'utf8'}));
}

test('分享闭包核实真 XML 隐藏与旧记录，桌面导出 ZIP 和轻稿分别冷开',async()=>{
  const dir=directory('privacy'), file=path.join(dir,'PRIVATE.pptx'), zip=path.join(dir,'show.zip');
  createSyntheticPptx(path.join(dir,'seed.pptx'),{slideCount:7});
  execFileSync('python3',['-IB','-c',String.raw`
import zipfile,io,wave,zlib,struct
def tagged(data,key):
 t=b'tEXtNote\0'+key
 return data[:-12]+struct.pack('>I',len(t)-4)+t+struct.pack('>I',zlib.crc32(t))+data[-12:]
with zipfile.ZipFile('seed.pptx') as z,zipfile.ZipFile('PRIVATE.pptx','x') as out:
 for name in z.namelist():
  data=z.read(name)
  for i,show in [(2,b'false'),(3,b'0')]:
   if name=='ppt/slides/slide%d.xml'%i: data=data.replace(b'<p:sld ',b'<p:sld show="'+show+b'" ',1)
  out.writestr(name,data)
 out.writestr('ppt/media/unused.wmv',b'PRIVATE')
 out.writestr('ppt/media/style.png',tagged(z.read('ppt/media/image1.png'),b'style'))
 out.writestr('ppt/media/private.png',tagged(z.read('ppt/media/image1.png'),b'PRIVATE'))
 buf=io.BytesIO()
 with wave.open(buf,'wb') as w:
  w.setparams((1,2,16000,0,'NONE','NONE'))
  w.writeframes(bytes(32000))
 out.writestr('ppt/media/cue.wav',buf.getvalue())
`],{cwd:dir});
  const p=importedProject(await importWorker(file));
  const [main,old,hidden,saved,unused,child,deep]=p.mainOrder;
  const src=Object.values(p.sources)[0];
  const asset=name=>Object.values(src.assets).find(a=>a.partPath==='ppt/media/'+name);
  const link=name=>'deckstage-media://'+encodeURIComponent(asset(name).assetId);
  for(const id of [old,hidden]) assert.equal(p.scenes[id].playerSlideData.hidden,true);
  p.scenes[old].playerSlideData.hidden=false;
  p.scenes[old].html=p.scenes[old].html.replace('data-hidden="1"','');
  p.scenes[saved].hidden='1';
  p.mainOrder=[main,old,hidden,saved];
  p.homeSceneId=old;
  p.name='PRIVATE';
  const s=p.scenes[main];
  s.html=s.html.replace('class="pp-slide','data-author="PRIVATE" class="pp-slide')+'<!-- PRIVATE -->';
  s.playerSlideData.notes='PRIVATE';
  s.playerSlideData.transition={sound:{url:link('cue.wav'),author:'PRIVATE'}};
  s.playerSlideData.other={url:link('private.png')};
  p.sourceStyles[src.sourceId]+='.pp-slide{background-image:url("'+link('style.png')+'")}.PRIVATE{background:url('+link('unused.wmv')+')}';
  for(const id of [unused,old,hidden,saved]) p.scenes[id].html+='<img src="'+link('private.png')+'">PRIVATE';
  p.hotspots={outer:popup(main,'outer'),inside:popup(child,'inside'),
    omit:{...popup(main,'omit'),action:{type:'nav-goto',targetSceneId:old}},
    off:{...popup(main,'off'),disabled:true,action:{type:'nav-goto',targetSceneId:unused}}};
  p.popupGroups={outer:group('outer',{...card('panel',hidden,child),backgroundMode:'glass',
    shape:{kind:'trapezoid',topInset:.12},surface:{mode:'frosted-glass',blurPx:20}}),
    inside:group('inside',card('inner',deep))};
  const html=path.join(dir,'轻 稿 #% .html'), moved=path.join(dir,'演示 # %');
  await withApp(dir,async ui=>{
    fs.writeFileSync(path.join(dir,'accept-fonts'),'');
    await ui.app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},zip);
    const result=await ui.page.evaluate(project=>window.deckstage.publishWebBundle(project,'zip'),core.DeckProjectSchema.parse(p));
    assert.equal(result.outputPath,zip,result.error);
    log('桌面网页导出',result);
  });
  await core.publishLightSingleHtml(p,html,undefined,yes);
  const ids=['image1.png','style.png','cue.wav'].map(n=>asset(n).sha256+path.extname(n));
  assert.deepEqual(unzip(zip,moved),[entry,player,'deck-data.js',...ids.map(n=>'assets/'+n)].sort());
  for(const name of ids) assert.equal(sha(fs.readFileSync(path.join(moved,'assets',name))),name.split('.')[0]);
  fs.renameSync(file,file+'.detached');
  for (const [data,open] of [[html,html],[path.join(moved,'deck-data.js'),path.join(moved,entry)]]) {
    assert.ok(!/PRIVATE|private\.png|unused\.wmv|\.pptx|\/Users\/|deckstage-media:|127\.0\.0\.1:|file:\/\//i.test(fs.readFileSync(data,'utf8')));
    await coldOpen(open,async page=>{
      const bundle=await page.evaluate(()=>window.__DECKSTAGE_DATA__);
      assert.deepEqual(Object.keys(bundle.scenes).sort(),[main,child,deep].sort());
      assert.deepEqual(bundle.mainOrder,[main]);
      assert.equal(bundle.homeSceneId,main);
      assert.deepEqual(Object.keys(bundle.hotspots).sort(),['inside','outer']);
      assert.deepEqual(Object.keys(bundle.assets).sort(),[...ids].sort());
      assert.equal(bundle.scenes[main].playerSlideData.transition.sound.url,bundle.assets[ids[2]]);
      assert.ok(Object.values(bundle.sourceStyles).some(t=>t.includes(bundle.assets[ids[1]])));
      if(open===html) for(const [name,url] of Object.entries(bundle.assets))
        assert.equal(sha(Buffer.from(url.split(',')[1],'base64')),name.split('.')[0]);
      await page.locator('.ds-audience-hotspot').click();
      const plate=page.locator('.ds-popup-plate');
      await plate.waitFor();
      assert.ok(await plate.evaluate(el=>getComputedStyle(el).backdropFilter.includes('blur')&&el.style.clipPath.startsWith('polygon')));
      await page.locator('.ds-popup-anchor .ds-audience-hotspot').click();
      await page.locator('.ds-popup-anchor').nth(1).waitFor();
      assert.equal(await page.locator('.ds-popup-anchor').count(),2);
      for (const n of [1,0]) {
        await page.keyboard.press('Escape');
        await page.locator('.ds-popup-anchor').nth(n).waitFor({state:'detached'});
        assert.equal(await page.locator('.ds-popup-anchor').count(),n);
      }
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-stage-output=live]').count(),1);
    });
  }
  log('分享闭包',{pages:3,excluded:4,oldMarker:false,checked:ids,products:2});
});


test('有声动画网页 ZIP 一次手势启动，真实裁剪、内页接管和组固定互不重置',async()=>{
  const {project:p,first,second,digest:hash}=await motionDeck();
  const slot=p.scenes[first].mediaSlots[0];
  slot.trimOutMs=1700;
  const a=card('a',second,first,second), b=card('b',second);
  Object.assign(a,{pageSwitchMode:'auto',pageIntervalMs:2300,enterEffect:'none',pageTransition:'fade'});
  b.cue={type:'afterMediaEnd',sourceItemId:'a'};
  b.stageRect={x:.78,y:.12,width:.21,height:.22};
  p.hotspots.go=popup(first,'go');
  p.popupGroups.go=group('go',a,b);
  const dir=directory('voice'),zip=path.join(dir,'deck.zip'),dest=path.join(dir,'独立 # %');
  const source=Object.values(p.sources)[0];
  await core.publishWebBundle(p,zip,'zip',undefined,yes);
  assert.ok(unzip(zip,dest).includes('assets/'+hash+'.mp4'));
  assert.equal(sha(fs.readFileSync(path.join(dest,'assets',hash+'.mp4'))),hash);
  fs.renameSync(source.originalPath,source.originalPath+'.away');
  await coldOpen(path.join(dest,entry),async page=>{
    const layer=page.locator('[data-slide-slot=incoming]');
    const video=layer.locator('video');
    const shape=layer.locator('.pp-pic[data-spid="3"]');
    const x=(await shape.boundingBox()).x;
    const active=await video.evaluate(v=>new Promise((resolve,reject)=>{
      const tick=()=>v.currentTime>.42?resolve({time:v.currentTime,audio:v.webkitAudioDecodedByteCount,
        frames:v.getVideoPlaybackQuality().totalVideoFrames,volume:v.volume,muted:v.muted,plays:window.plays}):requestAnimationFrame(tick);
      setTimeout(()=>reject(Error('首击未起播')),3800);tick();
    }));
    log('首击有声',active);
    assert.ok(active.frames>0&&active.audio>0&&active.volume===.56&&!active.muted);
    assert.ok(active.plays[0].gesture&&active.plays[0].trusted&&!active.plays[0].muted);
    assert.ok((await shape.boundingBox()).x>x+1);
    const endpoint=async locator=>locator.evaluate(v=>new Promise((resolve,reject)=>{
      const note=()=>resolve({t:v.currentTime,cut:v.muted,paused:v.paused});
      if(v.paused) note(); else v.addEventListener('pause',note,{once:true});
      setTimeout(()=>reject(Error('未按裁剪出点停止')),3600);
    }));
    const end=await endpoint(video);
    log('主画面出点',end);
    assert.ok(end.cut&&end.paused&&Math.abs(end.t-1.7)<=.033);
    await page.locator('.ds-audience-hotspot').click();
    const windows=page.locator('.ds-popup-anchor'),box=windows.first();
    const square=box.locator('.ds-popup-win-square'), rings=box.locator('.ds-popup-page-ring');
    assert.equal(await square.nth(1).getAttribute('data-state'),'waiting');
    const border=()=>square.nth(1).locator('.ds-popup-win-square-frame').evaluate(f=>[getComputedStyle(f).borderStyle,getComputedStyle(f).transform]);
    assert.deepEqual(await border(),['dashed','none']);
    const gap=square.first().locator('.ds-popup-square-gap');
    const motion=await gap.evaluateHandle(r=>r.getAnimations()[0]);
    await page.waitForFunction(a=>a.currentTime>=250,motion);
    await square.first().click();
    await box.locator('.ds-popup-win-square[data-active=true][data-pinned=true]').waitFor();
    const cycle=await gap.evaluate(async r=>{
      const frame=getComputedStyle(r.closest('.ds-popup-win-square-frame')), style=getComputedStyle(r);
      const a=r.getAnimations()[0],length=r.getTotalLength();
      await a.ready;
      const start=a.currentTime;
      // 暂停生效后逐段取样。采样点随每帧顺时针平移，两个缺口应各占七个点，相隔半周。
      const holes=Array.from({length:8},(_,i)=>{
        a.currentTime=i*500;
        return Array.from({length:100},(_,j)=>j)
          .filter(j=>!r.isPointInStroke(r.getPointAtLength((j+.5+i*12.5)%100*length/100)));
      });
      a.currentTime=start;
      return {frame:[frame.borderStyle,frame.transform],path:r.pathLength.baseVal,dash:style.strokeDasharray,
        state:a.playState,frozen:start,
        timing:[style.animationDuration,style.animationTimingFunction,style.animationIterationCount],
        offsets:a.effect.getKeyframes().map(k=>parseFloat(k.strokeDashoffset)),holes};
    });
    log('方框缺口',cycle);
    assert.deepEqual(cycle.frame,['none','none']);
    assert.equal(cycle.path,100);
    assert.equal(cycle.dash,'43px, 7px');
    assert.deepEqual(cycle.timing,['4s','linear','infinite']);
    assert.deepEqual(cycle.offsets,[0,-100]);
    assert.equal(cycle.state,'paused');
    assert.ok(cycle.frozen>=250);
    for(const hole of cycle.holes) assert.deepEqual(hole,[43,44,45,46,47,48,49,93,94,95,96,97,98,99]);
    const gapTime=()=>gap.evaluate((r,a)=>r.getAnimations()[0]===a?a.currentTime:null,motion);
    const frozen=cycle.frozen;
    await box.locator('[title=下一页]').click();
    const ring=rings.nth(1), local=box.locator('video');
    await local.waitFor();
    await page.waitForTimeout(510);
    assert.equal(await box.locator('.pp-slide').count(),1);
    assert.equal(await ring.getAttribute('data-takeover'),'true');
    assert.equal(await ring.getAttribute('data-pinned'),'false');
    const spin=()=>ring.locator('.ds-popup-page-ring-spinner').evaluate(e=>getComputedStyle(e).animationName);
    assert.equal(await spin(),'none');
    const current=await local.elementHandle(),before=await current.evaluate(v=>v.currentTime);
    assert.ok(before>0);
    const resume=Date.now();
    await ring.click();
    assert.equal(await spin(),'ds-ring-spin');
    assert.equal(await ring.locator('.ds-popup-page-ring-spinner').evaluate(e=>getComputedStyle(e).animationDuration),'4s');
    assert.equal(await square.first().getAttribute('data-pinned'),'true');
    assert.ok(await current.evaluate((v,t)=>v.isConnected&&!v.paused&&v.currentTime>=t,before));
    const trimmed=await endpoint(local);
    assert.ok(trimmed.cut&&Math.abs(trimmed.t-1.7)<=.033);
    assert.equal(await windows.count(),1);
    await box.locator('.ds-popup-page-ring[data-last=true][data-active=true][data-stopped=true]').waitFor();
    const elapsed=Date.now()-resume;
    assert.ok(elapsed>=2300);
    assert.equal(await windows.count(),1);
    assert.equal(await gapTime(),frozen);
    await square.first().click();
    await windows.nth(1).waitFor();
    assert.equal(await square.nth(1).getAttribute('data-state'),'visible');
    assert.deepEqual(await border(),['solid','none']);
    assert.ok(await gapTime()>=frozen);
    await page.waitForTimeout(2400);
    assert.ok(await gapTime()>frozen);
    assert.equal(await rings.last().getAttribute('data-active'),'true');
    await box.locator('[title=下一页]').click();
    assert.equal(await rings.first().getAttribute('data-active'),'true');
    log('双计时实播',{before,trimmed,elapsed,windows:await windows.count()});
  },()=>{
    window.plays=[];
    let trusted=false;
    document.addEventListener('click',e=>{trusted=e.isTrusted;},true);
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){
      window.plays.push({gesture:navigator.userActivation.isActive,trusted,muted:this.muted});
      return play.call(this);
    };
  });
});


test('老编码逐页定位，纯音频单页按原稿双路发声与静音，按实际文件字节把关',async()=>{
  const dir=directory('formats'),html=path.join(dir,'voice.html'),zip=path.join(dir,'legacy.zip');
  createSyntheticPptx(path.join(dir,'seed.pptx'),{slideCount:2,withVideo:true,videosPerSlide1:2});
  for(const [codec,out] of [['wmv2','old.wmv'],['mpeg4','old.avi']])
    execFileSync('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i','color=size=80x60:duration=1','-c:v',codec,out],{cwd:dir});
  execFileSync('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i','sine=frequency=600:sample_rate=48000:duration=3','voice.wav'],{cwd:dir});
  execFileSync('python3',['-IB','-c',String.raw`
from pathlib import Path
import zipfile
for audio in [False,True]:
 with zipfile.ZipFile('seed.pptx') as z,zipfile.ZipFile(('voice' if audio else 'legacy')+'.pptx','x') as out:
  for name in z.namelist():
   if name.endswith('.mp4'): continue
   data=z.read(name)
   if name.endswith('slide1.xml.rels'):
    if audio:
     data=data.replace(b'/video"',b'/audio"').replace(b'video1.mp4',b'voice.wav').replace(b'video2.mp4',b'voice.wav')
    else: data=data.replace(b'video1.mp4',b'old.wmv').replace(b'video2.mp4',b'old.avi')
   if name=='[Content_Types].xml':
    data=data.replace(b'</Types>',b'<Default Extension="wav" ContentType="audio/wav"/><Default Extension="wmv" ContentType="video/x-ms-wmv"/><Default Extension="avi" ContentType="video/x-msvideo"/></Types>')
   if audio and name.endswith('/slide1.xml'):
    sounds=''.join('<p:audio><p:cMediaNode vol="%d" mute="%d"><p:cTn id="%d"/><p:tgtEl><p:spTgt spid="%d"/></p:tgtEl></p:cMediaNode></p:audio>'%(v,m,n,n) for v,m,n in [(37000,0,11),(0,1,12)])
    data=data.replace(b'a:videoFile',b'a:audioFile').replace(b'</p:sld>',('<p:timing><p:tnLst><p:par><p:cTn id="1" nodeType="tmRoot"><p:childTnLst>'+sounds+'</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>').encode())
   out.writestr(name,data)
  for name in (['voice.wav'] if audio else ['old.wmv','old.avi']): out.writestr('ppt/media/'+name,Path(name).read_bytes())
`],{cwd:dir});
  const legacy=importedProject(await importWorker(path.join(dir,'legacy.pptx')));
  await assert.rejects(core.publishWebBundle(legacy,zip,'zip'),e=>{
    log('逐页格式提示',{reason:e.message});
    return /第 1 页.*图元 11.*WMV/.test(e.message)&&/第 1 页.*图元 12.*AVI/.test(e.message);
  });
  assert.ok(!fs.existsSync(zip));
  await verifyCopies(legacy,dir,zip);
  const file=path.join(dir,'voice.pptx'),p=importedProject(await importWorker(file));
  const result=await core.publishLightSingleHtml(p,html,undefined,yes);
  const one=path.join(dir,'too-large.html');
  p.scenes[p.homeSceneId].html+='x'.repeat(8*1024*1024-result.sizeBytes+1);
  await assert.rejects(core.publishLightSingleHtml(p,one,undefined,yes),/8 MiB/);
  assert.ok(!fs.existsSync(one));
  fs.renameSync(file,file+'.detached');
  await coldOpen(html,async page=>{
    const sounds=page.locator('audio');
    assert.equal(await sounds.count(),2);
    const levels=await sounds.evaluateAll(async clips=>{
      const ctx=new AudioContext(), nodes=clips.map(el=>{
        const analyser=ctx.createAnalyser();
        ctx.createMediaElementSource(el).connect(analyser).connect(ctx.destination);
        return analyser;
      });
      await ctx.resume();
      await new Promise(r=>setTimeout(r,350));
      const result=clips.map((el,i)=>{
        const wave=new Float32Array(2048);
        nodes[i].getFloatTimeDomainData(wave);
        return {muted:el.muted,volume:el.volume,time:el.currentTime,peak:Math.max(...wave)};
      });
      await ctx.close();
      return result;
    });
    log('单页原声信号',{levels});
    assert.deepEqual(levels.map(l=>[l.muted,l.volume]),[[false,.37],[true,0]]);
    assert.ok(levels.every(l=>l.time>0)&&levels[0].peak>.01&&levels[1].peak===0);
  });
});

async function verifyCopies(p,dir,zip) {
  const tools=new core.MediaToolQueue(), picked=[];
  for (const file of ['old.wmv','old.avi']) {
    const asset=Object.values(Object.values(p.sources)[0].assets).find(a=>a.partPath.endsWith(file));
    const out=path.join(dir,file+'.mp4'),original=path.join(dir,file);
    const {probe}=await tools.optimizeVideoForPlayback(original,out,fs.statSync(original).size);
    asset.optimizedFilePath=out;
    asset.optimizedSha256=sha(fs.readFileSync(out));
    if (file.endsWith('avi')) asset.optimizedProof={source:asset.sha256,copy:asset.optimizedSha256,
      width:probe.width,height:probe.height,videoCodec:'h264',audioTracks:probe.audioTracks};
    picked.push(asset);
  }
  for (const key of ['ffmpegPath','ffprobePath']) {
    const absent=new core.MediaToolQueue();
    absent[key]=path.join(dir,'absent');
    await assert.rejects(absent.optimizeVideoForPlayback('','',0),/请安装.*ffmpeg.*ffprobe.*原生放映.*网页/);
  }
  const a=picked[0],good={...a};
  const reject=async()=>{
    await assert.rejects(core.publishWebBundle(p,zip,'zip',undefined,yes),/优化副本/);
    assert.ok(!fs.existsSync(zip));
  };
  a.optimizedSha256='0'.repeat(64);
  await reject();
  for (const [size,codec] of [['160x120','libx264'],['80x60','mpeg4']]) {
    const out=path.join(dir,codec+'.mp4');
    execFileSync('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i','color=size='+size+':duration=1','-c:v',codec,out]);
    a.optimizedFilePath=out;
    a.optimizedSha256=sha(fs.readFileSync(out));
    await reject();
  }
  Object.assign(a,good);
  await core.publishWebBundle(p,zip,'zip',undefined,yes);
  const dest=path.join(dir,'同尺寸 # %'),entries=unzip(zip,dest);
  for (const asset of picked) {
    const file='assets/'+asset.optimizedSha256+'.mp4';
    assert.ok(entries.includes(file)&&!entries.some(n=>n.includes(asset.sha256)));
    assert.equal(sha(fs.readFileSync(path.join(dest,file))),asset.optimizedSha256);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(dest,'deck-data.js'),'utf8'),/old\.(avi|wmv)|video\/x-ms-|optimizedFilePath/i);
  const play=async page=>{
    const hint=page.locator('.ds-video-loading');
    if(page.url().startsWith('http:')) await hint.first().waitFor();
    const videos=page.locator('[data-slide-slot=incoming] video');
    await videos.nth(1).waitFor({state:'attached'});
    assert.equal(await videos.count(),2);
    await videos.evaluateAll(vs=>new Promise((resolve,reject)=>{
      const tick=()=>vs.every(v=>v.videoWidth===80&&v.videoHeight===60&&v.currentTime>.05)?resolve():requestAnimationFrame(tick);
      setTimeout(()=>reject(Error('优化副本未起播')),5000);tick();
    }));
    assert.equal(await hint.count(),0);
    if(!page.url().startsWith('http:')) return;
    // 同页两路都卡在元数据前，纯手动的一路没有播放命令，不应跟着亮提示。
    const hold=Promise.withResolvers();
    const stalled=async route=>{await hold.promise;await route.abort().catch(()=>{});};
    await page.route('**/*.mp4',stalled);
    const startWaiting=async()=>{
      await page.reload();
      await page.evaluate(()=>{
        const p=window.__DECKSTAGE_DATA__;
        p.scenes[p.homeSceneId].mediaSlots[1].autoPlay=false;
      });
      await page.locator('#start').click();
      await hint.first().waitFor();
      await page.waitForTimeout(120);
    };
    try {
      await startWaiting();
      const state=await videos.evaluateAll(vs=>vs.map(v=>[v.readyState,!!v.parentElement.querySelector('.ds-video-loading')]));
      assert.deepEqual(state,[[0,true],[0,false]]);
      // 原手动等待提示与清退用健康场次验证，故障场次不得翻页绕过保护。
      await videos.nth(1).evaluate(v=>{void v.play().catch(()=>{});});
      await hint.nth(1).waitFor();
      await page.keyboard.press('PageDown');
      await page.locator('[data-slide-slot=incoming] .pp-slide[data-index="1"]').waitFor();
      await hint.first().waitFor({state:'detached'});
      await startWaiting();
      await videos.first().evaluate(v=>{v.src='data:video/mp4;base64,AAAA';v.load();});
      await hint.first().waitFor({state:'detached'});
      const retry=page.getByRole('button',{name:'重试'});
      await retry.waitFor();
      assert.equal(await page.locator('[data-stage-black]').count(),1);
      assert.doesNotMatch(await page.locator('body').innerText(),/图元|第 1 页|\/assets\/|播放失败/);
      for(const k of ['PageDown','Enter','Space','b','f']) await page.keyboard.press(k);
      assert.equal(await page.locator('[data-slide-slot=incoming] .pp-slide[data-index="0"]').count(),1);
      assert.equal(await retry.isVisible(),true);
      hold.resolve();
      await page.unroute('**/*.mp4',stalled);
      await retry.click();
      await retry.waitFor({state:'detached'});
      await page.locator('#root[aria-busy=false] [data-stage-black]').waitFor();
      assert.equal(await retry.count(),0);
      assert.deepEqual(await videos.evaluateAll(vs=>vs.map(v=>v.paused&&v.muted&&v.readyState>=2)),[true,true]);
      await page.keyboard.press('b');
      await page.locator('[data-stage-output=hold]').waitFor();
      await page.keyboard.press('f');
      await page.locator('[data-stage-output=live]').waitFor();
      log('手动等待与清退',{state,error:true,exit:true,retry:true});
    } finally {hold.resolve();}
  };
  await coldOpen(path.join(dest,entry),play);
  const server=http.createServer(async(req,res)=>{
    const name=decodeURIComponent(req.url.slice(1));
    if(!entries.includes(name)){res.writeHead(404).end();return;}
    if (name.endsWith('.mp4')) await new Promise(resolve=>setTimeout(resolve,950));
    const data=fs.readFileSync(path.join(dest,name));
    res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.html')?'text/html':name.endsWith('.mp4')?'video/mp4':'image/png');
    res.setHeader('Accept-Ranges','bytes');
    const range=req.headers.range&&core.parseSingleByteRange(req.headers.range,data.length);
    if(range&&range!=='invalid'){
      res.setHeader('Content-Range','bytes '+range.start+'-'+range.end+'/'+data.length);
      res.writeHead(206).end(data.subarray(range.start,range.end+1));
    }else res.end(data);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try { await coldOpen('http://127.0.0.1:'+server.address().port+'/'+encodeURIComponent(entry),play); }
  finally { server.close(); }
  log('选用副本',{copies:picked.length,rejected:3,missingTools:2});
}
