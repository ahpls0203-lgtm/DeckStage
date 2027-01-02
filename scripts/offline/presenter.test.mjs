import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { core,directory,log,dist,desktop } from '../p0/support.mjs';
import { present,withApp } from '../p0/electron.mjs';
import { sample,importedProject,importWorker } from '../p0/pptx.mjs';
import { geometry } from '../fidelity/surface.mjs';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { openEditor,preview,confirm,save } from '../source-update/ui.mjs';
import storage from '../storage/session.cjs';
import { deckStageIcon, deckStageIconForTheme } from '../../packages/ui/src/brand.ts';

const rect={x:.13,y:.16,width:.44,height:.49};
const local={x:.63,y:.2,width:.29,height:.38};
const hot=(hostSceneId,id)=>({hotspotId:id,hostSceneId,rect,action:{type:'popup-group',groupId:id}});
const group=(id,...items)=>({groupId:id,name:'讲者专用 · '+id,hotspotId:id,items});
const card=(itemId,ids,cue={type:'immediate'})=>({itemId,sceneId:ids[0],pages:ids.map((sceneId,i)=>({pageId:itemId+i,sceneId})),
  stageRect:rect,cue,enterEffect:'none'});
const readClock=async line=>Number((await line.innerText()).match(/(\d+\.\d) 秒/)?.[1]);

test('重叠元素实点选取、移位跟随、显示框独立及编辑区缩放',async()=>{
  const dir=directory('anchors'),doc=path.join(dir,'project.deckstage');
  createSyntheticPptx(path.join(dir,'seed.pptx'),{slideCount:3});
  execFileSync('python3',['-IB','-c',`
import re,zipfile
with zipfile.ZipFile('seed.pptx') as src:
    for name in ['old.pptx','move.pptx']:
        with zipfile.ZipFile(name,'w') as dst:
            for entry in src.namelist():
                data=src.read(entry)
                if entry=='ppt/slides/slide1.xml':
                    pic=re.search(rb'<p:pic>.*?</p:pic>',data,re.S).group()
                    base=pic if name=='old.pptx' else pic.replace(b'x="914400"',b'x="2133600"')
                    data=data.replace(pic,base+pic.replace(b'id="3"',b'id="5"'))
                dst.writestr(entry,data)
`],{cwd:dir});
  const p=importedProject(await importWorker(path.join(dir,'old.pptx')));
  const [home,a]=p.mainOrder, image=p.scenes[home].elementAnchors.find(e=>e.elementId==='3').rect;
  const mark={x:image.x+image.width*.2,y:image.y+image.height*.2,width:image.width*.3,height:image.height*.4};
  p.hotspots.follow={...hot(home,'follow'),rect:mark};
  p.popupGroups.follow=group('follow',{...card('panel',[a]),stageRect:local});
  fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(p)));
  await withApp(dir,async ui=>{
    const page=ui.page;
    await geometry(page,1440,900);
    const {version}=JSON.parse(fs.readFileSync(new URL('../../apps/desktop/package.json',import.meta.url),'utf8'));
    await page.getByText('v'+version+' ·').waitFor();
    const brand=page.locator('.ds-topbar-brand img');
    const verifyThemes=async()=>{
      const theme=await page.locator('html').getAttribute('data-theme');
      assert.ok(['light','dark'].includes(theme));
      for (const expected of [theme,theme==='dark'?'light':'dark',theme]) {
        if (await page.locator('html').getAttribute('data-theme')!==expected) {
          await page.locator('.ds-topbar button[title^="切换"][title$="主题"]').click();
        }
        await page.locator('html[data-theme="'+expected+'"]').waitFor({state:'attached'});
        await brand.evaluate(img=>img.decode());
        assert.equal(await brand.getAttribute('src'),deckStageIconForTheme(expected));
      }
    };
    assert.equal(deckStageIconForTheme('light'),deckStageIcon);
    assert.notEqual(deckStageIconForTheme('dark'),deckStageIcon);
    await verifyThemes();
    const folder=path.join(dist,'brand');
    const size=await ui.app.evaluate(({nativeImage},file)=>nativeImage.createFromPath(file).getSize(),path.join(folder,'deckstage.png'));
    assert.deepEqual(size,{width:2048,height:2048});
    const {createRequire}=await import('node:module');
    const api=createRequire(createRequire(desktop.resolve('electron-builder')).resolve('app-builder-lib'))('resedit');
    const hook=desktop(path.join(folder,'after-pack.cjs'));
    const seed=api.NtExecutable.createEmpty(false,false),tab=api.NtExecutableResource.from(seed);
    tab.entries.push({type:'INTEGRITY',id:1,lang:1033,codepage:0,bin:Uint8Array.from([1,2,3]).buffer});
    tab.outputResource(seed);
    const ico=fs.readFileSync(path.join(folder,'deckstage.ico'));
    const pe=hook.stamp(api,hook.stamp(api,Buffer.from(seed.generate()),ico),ico);
    const entries=api.NtExecutableResource.from(api.NtExecutable.from(pe)).entries;
    const sizes=[16,20,24,32,40,48,64,96,128,256];
    assert.deepEqual(api.Data.IconFile.from(ico).icons.map(i=>i.data.width),sizes);
    assert.equal(entries.filter(e=>e.type===3).length,sizes.length);
    assert.ok(entries.some(e=>e.type==='INTEGRITY'));
    await openEditor(ui,doc);
    await verifyThemes();
    log('桌面图标',{version,size,sizes,sections:['项目库','编辑工作台']});
    const stage=page.getByTestId('studio-stage-box'), box=stage.locator('.ds-stage-trigger-box[data-hotspot-id="follow"]');
    await box.click();
    await ui.button('跟随元素').click();
    const bounds=await stage.boundingBox();
    await page.mouse.click(bounds.x+bounds.width*(image.x+image.width/2),bounds.y+bounds.height*(image.y+image.height/2));
    const choices=page.getByRole('group',{name:'选择重叠元素'});
    await choices.getByRole('button',{name:/图元 3/}).click();
    assert.equal((await save(ui,doc)).hotspots.follow.anchorRef.elementId,'3');
    await preview(ui,path.join(dir,'move.pptx'));
    await confirm(ui);
    const updated=await save(ui,doc), moved=updated.hotspots.follow.rect;
    assert.ok(Math.abs(moved.x-mark.x-.1)<1e-5);
    assert.deepEqual(updated.popupGroups.follow.items[0].stageRect,local);
    const grids=[];
    for (const [width,height] of [[960,640],[1440,900],[1920,1080]]) for (const scale of [1,1.25,1.5]) {
      await geometry(page,Math.round(width/scale),Math.round(height/scale));
      const m=await box.evaluate((el,mark)=>{
        const b=el.getBoundingClientRect(),s=el.closest('[data-testid="studio-stage-box"]').getBoundingClientRect();
        const v=document.querySelector('.ds-stage-viewport').getBoundingClientRect(),bar=document.querySelector('.ds-topbar');
        const pub=bar.querySelector('button.ds-btn-primary').getBoundingClientRect();
        return {overflow:bar.scrollWidth-bar.clientWidth,publish:pub.width>0&&pub.right<=innerWidth&&pub.bottom<=bar.getBoundingClientRect().bottom,
          edge:Math.max(v.left-s.left,s.right-v.right,v.top-s.top,s.bottom-v.bottom),
          error:Math.max(Math.abs(b.left-s.left-s.width*mark.x),Math.abs(b.top-s.top-s.height*mark.y))};
      },moved);
      grids.push({width,scale,...m});
    }
    log('编辑区实测',{grids});
    assert.ok(grids.every(m=>m.publish&&m.overflow<=1&&m.edge<=1&&m.error<=1),JSON.stringify(grids));
  });
});

test('讲者与观众双窗独立计时、真稿缩放及按键隔离',async()=>{
  const dir=directory('presenter'),file=path.join(dir,'real.pptx'),doc=path.join(dir,'show.deckstage');
  storage.clone(await sample('nineteen'),file);
  const p=importedProject(await importWorker(file));
  const [home,a,b,c]=p.mainOrder;
  p.hotspots.outer=hot(home,'outer');
  p.hotspots.nested=hot(a,'nested');
  p.popupGroups.outer=group('outer',
    {...card('a',[a,b,c]),pageSwitchMode:'auto',pageIntervalMs:6200},
    {...card('b',[b,c],{type:'afterDelay',delayMs:9700}),stageRect:local},
    {...card('c',[c],{type:'afterDelay',base:'prevItem',baseItemId:'b',delayMs:3700}),stageRect:local});
  p.popupGroups.nested=group('nested',{...card('d',[b]),stageRect:local});
  fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(p)));
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  await withApp(dir,async ui=>{
    // 只替换隔离进程的显示器清单，生产主进程自己建窗、分配角色和发送状态。
    await ui.app.evaluate(({screen})=>{
      // 隐藏的观众全屏仍需真实刷新源，模拟的操作屏放在主屏左侧。
      const target=screen.getPrimaryDisplay(), x=target.bounds.x-target.bounds.width;
      const main={...target,id:target.id+101,bounds:{...target.bounds,x},workArea:{...target.workArea,x}};
      screen.getPrimaryDisplay=()=>main;
      screen.getAllDisplays=()=>[main,target];
    });
    const audience=await present(ui,doc);
    // 给隐藏的观众窗建立与网页对照相同的画面网格。
    await geometry(audience,1280,720);
    const speaker=ui.app.windows().find(w=>w.url().endsWith('?role=presenter'));
    assert.ok(speaker);
    speaker.setDefaultTimeout(5200);
    const schedule=speaker.locator('.ds-presenter-schedule');
    await schedule.waitFor();
    await speaker.getByTitle('点击触发热区').click();
    const panel=schedule.locator('article').first(),win=audience.locator('.ds-popup-anchor').first();
    const row=n=>panel.locator('[data-window="'+n+'"]'), first=row(1),wait=row(2),after=row(3);
    const square=win.locator('.ds-popup-win-square').first();
    const ring=win.locator('.ds-popup-page-ring[data-active="true"]');
    await win.waitFor();
    await square.click();
    await ring.click();
    await panel.getByText(/外层固定/).waitFor();
    await first.getByText(/内页固定/).waitFor();
    assert.match(await panel.innerText(),/已开 1 \/ 3/);
    assert.match(await after.innerText(),/等第 2 窗出场后 3.7 秒/);
    const frozen=[await readClock(first),await readClock(wait)];
    assert.ok(frozen[0]>0&&frozen[1]>0);
    const grids=[];
    for (const [width,height] of [[960,640],[1440,900],[1920,1080]]) for (const scale of [1,1.25,1.5]) {
      await geometry(speaker,Math.round(width/scale),Math.round(height/scale));
      const metrics=await speaker.evaluate(()=>{
        const boxes=[...document.querySelectorAll('.ds-presenter-header,.ds-presenter-nav,.ds-schedule-actions,.ds-presenter-schedule')];
        const area=document.querySelector('.ds-presenter-body button[title="点击触发热区"]');
        const a=area.getBoundingClientRect(),b=area.parentElement.getBoundingClientRect();
        return {overflow:Math.max(...boxes.map(el=>el.scrollWidth-el.clientWidth)),hit:(a.x-b.x)/b.width,
          preview:b.width,controls:boxes.slice(0,3).every(el=>[...el.querySelectorAll('button')].every(b=>b.clientHeight>=38))};
      });
      assert.ok(metrics.overflow<=1&&Math.abs(metrics.hit-rect.x)<.001&&metrics.preview>0&&metrics.controls,JSON.stringify({width,height,scale,...metrics}));
      grids.push({width,height,scale,...metrics});
    }
    assert.deepEqual([await readClock(first),await readClock(wait)],frozen);
    log('讲者缩放实窗',{grids,frozen});
    await panel.getByRole('button',{name:'继续'}).click();
    await wait.getByText(/出场倒计时/).waitFor();
    await speaker.waitForTimeout(460);
    const resumed=await readClock(wait);
    assert.ok(resumed<frozen[1]&&resumed>frozen[1]-1.5,JSON.stringify({frozen,resumed}));
    assert.equal(await readClock(first),frozen[0]);
    assert.equal(await square.getAttribute('data-pinned'),'false');
    await panel.getByRole('button',{name:'暂停'}).click();
    await ring.click();
    await first.getByText(/自动翻页/).waitFor();
    await win.locator('.ds-audience-hotspot[title="点击交互"]').click();
    await schedule.locator('[data-depth="2"]').waitFor();
    await win.getByTitle('下一页',{exact:true}).click();
    await first.getByText('手动接管').waitFor();
    assert.match(await first.innerText(),/第 2 \/ 3 页/);
    await schedule.locator('[data-depth="2"]').waitFor({state:'detached'});
    await ring.click();
    await first.getByText(/自动翻页/).waitFor();
    assert.ok(await readClock(first)>5.6);
    const delay=await readClock(wait);
    await speaker.waitForTimeout(420);
    assert.equal(await readClock(wait),delay);
    assert.ok(await readClock(first)<6);
    await panel.getByRole('button',{name:'立即显示下一窗'}).click();
    await wait.getByText('手动翻页').waitFor();
    await panel.getByRole('button',{name:'继续'}).click();
    await after.getByText(/出场倒计时/).waitFor();
    assert.ok(await readClock(after)>3);
    await win.locator('.ds-popup-page-ring').last().click();
    await first.getByText('末页停留').waitFor();
    const bootstrap=page=>page.evaluate(async()=> (await window.deckstage.getWindowBootstrap()).state);
    const publicState=await bootstrap(audience),privateState=await bootstrap(speaker);
    assert.ok(privateState.activeGroups[0].items[2].delayDueAt);
    assert.ok(!JSON.stringify(publicState).includes('DueAt'));
    assert.doesNotMatch(await audience.locator('body').innerText(),/讲者专用|弹窗调度|外层固定|内页固定|手动接管|出场倒计时|末页停留/);
    await panel.getByRole('button',{name:'收回'}).click();
    await win.waitFor({state:'detached'});
    for (const [page,i] of [[speaker,1],[audience,2]]) {
      await page.keyboard.press('PageDown');
      await audience.locator('[data-slide-slot=incoming] .pp-slide[data-index="'+i+'"]').waitFor();
      assert.equal((await bootstrap(speaker)).currentMainSceneId,p.mainOrder[i]);
    }
    // 仅在测试进程内模拟扩展转镜像。拦住全屏和移窗操作，不碰物理显示器。
    const privacy=await ui.app.evaluate(({screen,BrowserWindow})=>{
      const [a,b]=screen.getAllDisplays();
      const find=role=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('?role='+role));
      const guest=find('audience'),owner=find('presenter');
      let closedFirst=false;
      guest.isFullScreen=()=>true;
      guest.setBounds=()=>{closedFirst=owner.isDestroyed();};
      screen.emit('display-removed',{},{id:b.id+1});
      const separate=!owner.isDestroyed();
      screen.getAllDisplays=()=>[a,{...b,bounds:a.bounds}];
      screen.emit('display-metrics-changed',{},b,['bounds']);
      return {separate,closedFirst,playing:!guest.isDestroyed()};
    });
    assert.deepEqual(privacy,{separate:true,closedFirst:true,playing:true});
    log('双窗调度',{frozen,resumed,delay,depth:2,remote:2,private:true,privacy});
  });
});

test('跨稿 Shift 连选、整批撤销、单页快捷添加与四级关系树实窗联动',async()=>{
  const dir=directory('pages'),doc=path.join(dir,'project.deckstage'),file=path.join(dir,'main.pptx'),extra=path.join(dir,'extra.pptx');
  storage.clone(await sample('nineteen'),file);
  createSyntheticPptx(extra,{prefix:'素材',slideCount:3});
  const p=importedProject(await importWorker(file)),m=importedProject(await importWorker(extra));
  const [home,a]=p.mainOrder, last=p.mainOrder.at(-1), [b,c,d]=m.mainOrder;
  const source=Object.values(m.sources)[0];
  p.sources[source.sourceId]={...source,role:'material'};
  Object.assign(p.scenes,m.scenes);
  Object.assign(p.sourceStyles,m.sourceStyles);
  p.hotspots.cards=hot(home,'cards');
  p.popupGroups.cards=group('cards',{...card('window',[a]),stageRect:local});
  fs.writeFileSync(doc,JSON.stringify(core.DeckProjectSchema.parse(p)));
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  await withApp(dir,async ui=>{
    const page=ui.page;
    await geometry(page,1440,900);
    await openEditor(ui,doc);
    const rail=page.getByTestId('studio-left-rail'),inspector=page.getByTestId('studio-right-inspector');
    const display=page.locator('.ds-stage-display-box[data-item-id="window"]');
    const pick=(id,range=false)=>rail.locator('[data-scene-id="'+id+'"]').click({modifiers:range?['Shift']:[]});
    const left=name=>rail.getByRole('button',{name,exact:true});
    const prompt=async()=>{
      await display.getByLabel('更多添加选项').click();
      await page.getByRole('menuitem',{name:'添加同位置页面'}).click();
    };
    await page.locator('[data-hotspot-id="cards"]').click();
    await display.getByTitle('在同热区新增下一个弹窗显示区').click();
    await page.keyboard.press('Escape');
    await prompt();
    await left('批量添加').click();
    await pick(last);
    await left('取消').click();
    await page.locator('.ds-topbar').getByText('已保存',{exact:true}).waitFor();
    await inspector.getByText('添加页面（同位置切换）').click();
    await left('批量添加').click();
    await pick(last);
    await rail.locator('.ds-ppt-tab[title*="extra.pptx"]').click();
    await pick(c,true);
    await pick(b);
    await pick(d);
    assert.equal(await rail.locator('[data-scene-id="'+c+'"]').getAttribute('data-batch-order'),'2');
    await left('确认添加 3 页').click();
    const pages=q=>q.popupGroups.cards.items[0].pages.map(x=>x.sceneId);
    const navs=q=>Object.values(q.hotspots).filter(h=>h.autoPopupNavGroupId==='cards');
    const batch=await save(ui,doc);
    assert.deepEqual(pages(batch),[a,last,c,d]);
    assert.ok(!batch.mainOrder.includes(last));
    assert.equal(navs(batch).length,8);
    for(const id of pages(batch)) for(const type of ['nav-prev','nav-next']){
      const pair=navs(batch).filter(h=>h.hostSceneId===id&&h.action.type===type);
      assert.equal(pair.length,1);
      assert.deepEqual(pair[0].rect,core.popupNavRect(type));
    }
    await page.getByTitle('撤销 (Ctrl/Cmd+Z)').click();
    const undone=await save(ui,doc);
    assert.deepEqual(pages(undone),[a]);
    assert.deepEqual(undone.mainOrder,p.mainOrder);
    assert.equal(navs(undone).length,0);
    await page.getByTitle(/重做/).click();
    await prompt();
    await pick(c);
    const single=await save(ui,doc);
    assert.deepEqual(pages(single),[a,last,c,d,c]);
    assert.equal(navs(single).length,8);
    await left('关系树').click();
    const tree=rail.getByRole('navigation',{name:'页面关系树'});
    await tree.locator('[data-level="1"] > div button[title]').nth(1).click();
    const node=tree.locator('[data-level="1"]').first();
    await node.locator(':scope > div button[title]').click();
    await node.locator('[data-level="4"] button[title]').nth(2).click();
    await inspector.getByText('共 5 页 · 第 3 页').waitFor();
    await display.locator('.pp-slide[data-index="1"]').waitFor();
    assert.equal(await display.getAttribute('data-preview-index'),'2');
    assert.equal(await node.locator('[data-active=true]').count(),4);
    log('跨稿实点',{main:p.mainOrder.length,material:m.mainOrder.length,undo:pages(undone).length,pages:pages(single).length,corners:navs(single).length});
  });
});
