// 复用原隔离入口，实测检查耗时、真实工作窗、原稿脱离与拒绝确认。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import storage from '../storage/session.cjs';
import { directory, log, read, root, sha } from '../p0/support.mjs';
import { digest, fixture, importWorker, importedProject, sample } from '../p0/pptx.mjs';
import { audienceWindow, present } from '../p0/electron.mjs';
import { directPage, isolated } from '../fidelity/surface.mjs';

const consent = dir => fs.writeFileSync(path.join(dir,'accept-fonts'),'仅限本次隔离用例',{flag:'wx'});
const startShow = (ui,p) => ui.page.evaluate(p=>window.deckstage.startPresentation(p,p.homeSceneId),p);
const boot = page => page.evaluate(()=>window.deckstage.getWindowBootstrap());

test('内嵌字从 PPTX 实际加载，移去字库后出现逐页回退告警',async()=>{
  // 只读复用随当前 Playwright 安装的小型图标字库，试件随隔离目录一起回收。
  const assets=path.join(root,'node_modules/playwright-core/lib/vite/traceViewer');
  const font=path.join(assets,fs.readdirSync(assets).find(name=>/^codicon[.-].*\.ttf$/.test(name)));
  const dir=directory('embedded'), source=path.join(dir,'embedded.pptx');
  const seed=fixture(dir,'font').file;
  execFileSync('python3',['-IB','-c',`
from pathlib import Path
from zipfile import ZipFile
import sys,re
seed,dst,font=sys.argv[1:]
with ZipFile(seed) as z,ZipFile(dst,'x') as out:
    for name in z.namelist():
        data=z.read(name)
        if name=='ppt/presentation.xml':
            data=data.replace(b'</p:presentation>',b'<p:embeddedFontLst><p:embeddedFont><p:font typeface="DS-Missing-Face-8817"/><p:regular r:id="rIdFont"/></p:embeddedFont></p:embeddedFontLst></p:presentation>')
        elif name=='ppt/_rels/presentation.xml.rels':
            data=data.replace(b'</Relationships>',b'<Relationship Id="rIdFont" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font.fntdata"/></Relationships>')
        elif name=='[Content_Types].xml':
            data=data.replace(b'</Types>',b'<Default Extension="fntdata" ContentType="application/x-fontdata"/></Types>')
        elif name=='ppt/slides/slide1.xml':
            data=re.sub(b'<a:t>[^<]+</a:t>',b'<a:t>'+chr(0xea60).encode()+b'</a:t>',data.replace(b'b="1"',b'b="0"'))
        out.writestr(name,data)
    out.writestr('ppt/fonts/font.fntdata',Path(font).read_bytes())
`,seed,source,font]);
  const p=importedProject(await importWorker(source));
  const scene=p.scenes[p.homeSceneId], css=p.sourceStyles[scene.sourceId];
  assert.ok(css.includes(fs.readFileSync(font).toString('base64')));
  assert.ok(scene.fonts.includes('DS-Missing-Face-8817'));
  await isolated(dir,false,async ui=>{
    const inspect=async project=>(await ui.page.evaluate(q=>window.deckstage.inspectDelivery(q),project))
      .diagnostics.filter(d=>d.code==='FONT_SUBSTITUTION' && d.sceneId===scene.sceneId);
    const noFace=structuredClone(p);
    noFace.sourceStyles[scene.sourceId]=css.replace(/@font-face\{[^}]+\}/g,'');
    const fallback=await inspect(noFace);
    assert.ok(fallback.some(d=>d.severity==='warning' && d.message.includes('DS-Missing-Face-8817')));
    assert.deepEqual(await inspect(p),[]);
    const html=path.join(dir,'font.html');
    await ui.app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},html);
    const result=await ui.page.evaluate(q=>window.deckstage.publishLightHtml(q),p);
    assert.equal(result.outputPath,html,result.error);
    const web=await directPage(ui,html,1280,720);
    await web.locator('#start').click();
    const loaded=await web.locator('span[style*="DeckStage-"]').first().evaluate(async el=>{
      await document.fonts.ready;
      return [...document.fonts].some(f=>el.style.fontFamily.includes(f.family)&&f.status==='loaded');
    });
    assert.equal(loaded,true);
    await web.close();
    assert.ok((await startShow(ui,p)).ok);
    const page=await audienceWindow(ui);
    const span=page.locator('span[style*="DeckStage-"]').first();
    const info=await span.evaluate(async el=>{
      await document.fonts.ready;
      const active=[...document.fonts].filter(f=>el.style.fontFamily.includes(f.family)&&f.status==='loaded');
      return {glyph:el.textContent.codePointAt(0),count:active.length};
    });
    log('内嵌字库',{...info,web:loaded,fallback:fallback.map(d=>d.message)});
    assert.equal(info.glyph,0xea60);
    assert.ok(info.count>0);
  });
});
const take = async (page, name, role, t) => {
  await page.locator('.pp-slide').first().waitFor({state:'attached'});
  const mounted = performance.now()-t;
  const data = await boot(page);
  const check = data.startupCheckMs;
  assert.equal(data.role,role);
  assert.equal(data.project.mainOrder.length,name==='six'?6:19);
  log('开播实测',{name,role,check,mounted});
  assert.ok(check>0 && check<500);
  return data;
};
for (const name of ['six','nineteen']) test('真稿放映、完整包脱源冷开及原流复核 '+name,async()=>{
  const dir=directory(name), dest=directory(name+'-bundle'), source=path.join(dir,name+'.pptx');
  const input=storage.clone(await sample(name),source);
  const p=importedProject(await importWorker(source));
  const src=Object.values(p.sources)[0];
  assert.equal(input.sha,src.packageHash);
  assert.equal(src.quickHash.length,64);
  let delivery;
  await isolated(dir,false,async ui=>{
    if (name==='nineteen'){
      await assert.rejects(startShow(ui,p), /尚未确认字体回退/);
      const warning=JSON.parse(fs.readFileSync(path.join(dir,'fonts.jsonl'),'utf8').trim());
      assert.equal(warning.response,0);
      assert.match(warning.detail,/第 \d+ 页.*→/);
      assert.doesNotMatch(warning.detail,/未核实|无法确认/);
      assert.ok(!ui.app.windows().some(w=>w.url().includes('role=audience')));
    }
    consent(dir);
    const pages=p.mainOrder.map(id=>p.scenes[id]);
    const index=pages.findIndex(sc=>sc.mediaSlots.some(s=>s.kind==='video'&&src.assets[s.assetId]?.compressionMethod===8));
    const near=index>0?index-1:index+1;
    const t=performance.now();
    const result=name==='six'
      ? await ui.page.evaluate(([p,id])=>window.deckstage.startPresentation(p,id),[p,pages[near].sceneId])
      : await startShow(ui,p);
    assert.ok(result.ok,result.error);
    const audience=await audienceWindow(ui);
    await take(audience,name,'audience',t);
    if (name==='six') {
      assert.ok(index>=0);
      assert.equal((await boot(audience)).state.currentMainSceneId,pages[near].sceneId);
      const slot=pages[index].mediaSlots.find(s=>s.kind==='video'&&src.assets[s.assetId]?.compressionMethod===8);
      const asset=src.assets[slot.assetId];
      assert.ok(!pages[near].mediaSlots.some(s=>s.assetId===slot.assetId));
      const cached=path.join(ui.profile,'asset-cache','media',asset.sha256+'-'+asset.uncompressedSize+path.extname(asset.partPath));
      const goto=i=>audience.evaluate(sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId}),pages[i].sceneId);
      const started=performance.now();
      while(!fs.existsSync(cached)&&performance.now()-started<18000) await audience.waitForTimeout(100);
      assert.equal(fs.statSync(cached).size,asset.uncompressedSize);
      const ready=performance.now();
      await goto(index);
      const video=audience.locator('[data-slide-slot=incoming] .pp-media[data-spid="'+slot.objectId+'"] video').first();
      await video.evaluate(v=>new Promise((resolve,reject)=>{
        const tick=()=>v.error?reject(Error(v.error.message)):v.currentTime>.08?resolve():requestAnimationFrame(tick);
        setTimeout(()=>reject(Error('视频未起播')),8000);tick();
      }));
      assert.equal(await audience.locator('.ds-video-loading').count(),0);
      log('相邻页预热',{page:index+1,from:near+1,bytes:asset.uncompressedSize,readyMs:ready-started,startMs:performance.now()-ready});
    }
    await ui.page.evaluate(()=>window.deckstage.stopPresentation());
    const output=path.join(dir,'output');
    fs.mkdirSync(output);
    await ui.select(output);
    const publishStart=performance.now();
    delivery = await ui.page.evaluate(p=>window.deckstage.publishOfflineBundle(p),p);
    assert.ok(delivery.outputPath,delivery.error);
    const cache=path.join(ui.profile,'deckstage-media-checks');
    const files=fs.readdirSync(cache).filter(f=>f.endsWith('.json'));
    const facts=files.map(f=>read(path.join(cache,f)));
    for(const asset of Object.values(src.assets)){
      assert.ok(facts.some(f=>f.key.endsWith(asset.sha256) &&
        (asset.mimeType.startsWith('video/')?f.result.video===3:f.result.pictures>0)),asset.partPath);
    }
    log('发布与缓存',{name,ms:performance.now()-publishStart,count:facts.length,results:facts.map(f=>f.result)});
  });
  fs.renameSync(path.join(delivery.outputPath,'show'),path.join(dest,'show'));
  fs.renameSync(source,source+'.disconnected');
  const disk=read(path.join(dest,'show/manifest.json'));
  for(const item of Object.values(disk.sources)){
    assert.equal(await digest(fs.createReadStream(path.join(dest,item.originalPath))),input.sha);
    for(const asset of Object.values(item.assets))assert.equal(asset.sha256,src.assets[asset.assetId].sha256);
  }
  consent(dest);
  const time=performance.now();
  await isolated(dest,false,async ui=>{
    const data=await take(ui.page,name,'show-offline',time);
    assert.ok(data.isOfflineShowMode);
    for(const s of Object.values(data.project.sources))assert.ok(s.originalPath.startsWith(dest+'/show/'));
    if(name==='nineteen')for(const [index,id] of data.project.mainOrder.entries()){
      if(index)await ui.page.evaluate(sceneId=>window.deckstage.sendPlaybackCommand({type:'nav-goto',sceneId}),id);
      await ui.page.locator('[data-slide-slot=incoming] .pp-slide[data-index="'+index+'"]').waitFor({state:'attached'});
      await ui.page.locator('[data-slide-slot=outgoing]').waitFor({state:'detached'});
    }
  },'show-offline');
  assert.equal(await digest(fs.createReadStream(source+'.disconnected')),input.sha);
});

test('六页真稿首页冷开，自动定位等元数据期间有提示、就绪即消退',async()=>{
  const dir=directory('first-frame'),source=path.join(dir,'six.pptx'),doc=path.join(dir,'show.deckstage');
  storage.clone(await sample('six'),source);
  const p=importedProject(await importWorker(source)),scene=p.scenes[p.homeSceneId];
  const slot=scene.mediaSlots.find(s=>s.kind==='video'&&p.sources[scene.sourceId].assets[s.assetId].compressionMethod===8);
  assert.equal(p.homeSceneId,p.mainOrder[0]);
  assert.ok(slot?.autoPlay);
  fs.writeFileSync(doc,JSON.stringify(p));
  consent(dir);
  await isolated(dir,false,async ui=>{
    const page=await present(ui,doc);
    const video=page.locator('[data-slide-slot=incoming] .pp-media[data-spid="'+slot.objectId+'"] video').first();
    const result=await video.evaluate(v=>new Promise((resolve,reject)=>{
      const start=performance.now(),host=v.parentElement;
      const state={pausedWait:false,hintMs:null,readyMs:null,firstMoveMs:null};
      const tick=()=>{
        const t=Math.round(performance.now()-start);
        if(v.error||t>18000)return reject(Error(v.error?.message||'首页起播超时'));
        const label=host.querySelector('.ds-video-loading');
        if(v.paused&&v.readyState===0){
          state.pausedWait=true;
          if(label?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&label.textContent.includes('视频加载中')){
            const b=label.getBoundingClientRect();
            if(b.width>0&&b.height>0&&b.left>=0&&b.right<=innerWidth&&b.top>=0&&b.bottom<=innerHeight) state.hintMs??=t;
          }
        }
        if(v.readyState>=2) state.readyMs??=t;
        if(v.currentTime>.08&&!v.paused){
          state.firstMoveMs=t;
          return resolve({...state,residual:!!label});
        }
        requestAnimationFrame(tick);
      };
      tick();
    }));
    log('首页冷启提示',result);
    assert.ok(result.pausedWait&&result.hintMs!==null&&result.hintMs<result.readyMs);
    assert.equal(result.residual,false);
  });
});

test('生成优化件保留旧注册原流，实播解码失败精确定位到主页面和图元',async()=>{
  const dir=directory('decode');
  const {file}=fixture(dir,'shared');
  const p=importedProject(await importWorker(file));
  const doc=path.join(dir,'live.deckstage');
  fs.writeFileSync(doc,JSON.stringify(p));
  await isolated(dir,false,async ui=>{
    // 故障详情只能出现在独立的操作屏。
    await ui.app.evaluate(({screen})=>{
      const target=screen.getPrimaryDisplay(), x=target.bounds.x-target.bounds.width;
      const main={...target,id:target.id+101,bounds:{...target.bounds,x},workArea:{...target.workArea,x}};
      screen.getPrimaryDisplay=()=>main;
      screen.getAllDisplays=()=>[main,target];
    });
    const page=await present(ui,doc);
    const control=ui.app.windows().find(w=>w.url().endsWith('?role=presenter'));
    assert.ok(control);
    const scene=p.scenes[p.homeSceneId];
    const slot=scene.mediaSlots[0];
    const video=page.locator('.pp-media[data-spid="'+slot.objectId+'"] video').first();
    await video.waitFor({state:'attached'});
    const url=await video.evaluate(v=>v.currentSrc||v.src);
    const readStream=async()=>sha(Buffer.from(await (await fetch(url,{cache:'no-store'})).arrayBuffer()));
    const before=await readStream();
    assert.equal(before,p.sources[scene.sourceId].assets[slot.assetId].sha256);
    const copy=await ui.page.evaluate(([p,id])=>window.deckstage.optimizeVideo(p,id),[p,slot.assetId]);
    assert.ok(copy.ok,copy.error);
    assert.notEqual(copy.optimizedSha256,before);
    assert.equal(await readStream(),before);
    await video.evaluate(v=>{v.src=URL.createObjectURL(new Blob(['broken'],{type:'video/mp4'}));v.load();});
    await control.waitForFunction(()=>!!document.querySelector('[data-testid=live-media-warning]'),null,{timeout:3500});
    assert.equal((await boot(page)).mediaWarning,undefined);
    assert.equal(await page.locator('[data-testid=live-media-warning]').count(),0);
    assert.equal((await boot(page)).state.live.mode,'black');
    const message=(await boot(control)).mediaWarning;
    assert.match(message,new RegExp('第 1 页.*图元 '+slot.objectId+' '));
    assert.ok(!message.includes('图元 '+scene.mediaSlots[1].objectId+' '));
    await video.evaluate(async(v,url)=>{v.src=url;await v.play();},url);
    assert.equal((await boot(page)).state.live.mode,'black');
    await control.getByRole('button',{name:/重试/}).first().click();
    await control.locator('[data-testid=live-media-warning]').waitFor({state:'detached'});
    assert.equal((await boot(page)).state.live.mode,'black');
    assert.equal((await boot(page)).state.live.fault,undefined);
    log('播放故障与恢复',{message,before,copy:copy.optimizedSha256});
  });
});
