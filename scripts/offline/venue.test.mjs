import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { core, directory, log } from '../p0/support.mjs';
import { audienceWindow, withApp } from '../p0/electron.mjs';
import { sample, importedProject, importWorker } from '../p0/pptx.mjs';
import storage from '../storage/session.cjs';

const button = (page, name) => page.getByRole('button',{name, exact:typeof name === 'string'});
const boot = page => page.evaluate(() => window.deckstage.getWindowBootstrap());
const state = async page => (await boot(page)).state;
// Electron 桥返回原生 Promise，必须核对其解析结果，不能把 Promise 对象本身当成就绪。
const until = async (read, accepts) => {
  const end = performance.now() + 15000;
  let data;
  do {
    data = await read();
    if (accepts(data)) return data;
    await new Promise(ok=>setTimeout(ok,35));
  } while(performance.now()<end);
  throw Error('未确认现场 ' + JSON.stringify(data?.live ?? data?.state?.live ?? '未收到记录'));
};
const ready = (page, scene, mode='live') => until(()=>state(page), actual=>
  actual.currentMainSceneId === scene && actual.live.mode === mode &&
  !actual.live.pending && !actual.live.fault && !actual.live.closingForNavigation);
const windowFor = async (app, role, previous) => {
  const start = Date.now();
  while (Date.now()-start < 15000) {
    const page = app.windows().find(w => w !== previous && !w.isClosed() && w.url().endsWith('?role='+role));
    if (page) {
      page.setDefaultTimeout(8000);
      await page.waitForFunction(() => !!window.deckstage);
      return page;
    }
    await new Promise(ok=>setTimeout(ok,50));
  }
  throw Error('缺少放映窗口 ' + role);
};

async function displays(app, mode) {
  await app.evaluate(({screen}, mode) => {
    // 独立测试进程的虚拟操作屏在左侧。避免 macOS 让屏外观众窗进入无刷新源的原生全屏。
    const target = screen.__venueTarget ??= screen.getPrimaryDisplay();
    const left = {...target, id:target.id+1,
      bounds:{...target.bounds,x:target.bounds.x-target.bounds.width},
      workArea:{...target.workArea,x:target.workArea.x-target.bounds.width}};
    screen.getPrimaryDisplay = () => mode === 'single' ? target : left;
    const extra = {...target,id:target.id+2,bounds:{...target.bounds,x:target.bounds.x+target.bounds.width}};
    screen.getAllDisplays = () => mode === 'single' ? [target] : mode === 'mirror' ?
      [left,{...target,bounds:left.bounds}] : mode === 'third' ? [left,target,extra] : [left,target];
    screen.emit(mode === 'third' ? 'display-added' : 'display-metrics-changed',{},mode === 'third' ? extra : target,['bounds']);
  },mode);
}

test('会场真稿操作、唯一返回点、黑屏、断屏隐私、重接、声卡与退出确认',async()=>{
  const dir = directory('venue');
  const file = path.join(dir,'source.pptx');
  storage.clone(await sample('nineteen'),file);
  const doc = importedProject(await importWorker(file));
  const ids = doc.mainOrder;
  assert.equal(ids.length,19);
  doc.name = '私有控制内容';
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  await withApp(dir, async ({app,page})=>{
    await displays(app,'extended');
    const result = await page.evaluate(([p,id])=>window.deckstage.startPresentation(p,id),
      [core.DeckProjectSchema.parse(doc),ids[14]]);
    assert.equal(result.dualScreen,true);
    const audience = await audienceWindow({app,page});
    const desk = await windowFor(app,'presenter');
    await ready(audience,ids[14]);
    await button(desk,'空间总览').click();
    await button(desk,'临时查看').click();
    const query = desk.getByRole('textbox',{name:'搜索页面'});
    await query.fill('6');
    await query.press('ArrowRight');
    assert.equal((await state(desk)).currentMainSceneId,ids[14]);
    await query.press('PageDown');
    await ready(audience,ids[15]);
    assert.equal(await query.inputValue(),'6');
    await desk.locator('.ds-overview-tile').filter({has:desk.locator('b',{hasText:/^06$/})}).click();
    assert.equal((await state(audience)).currentMainSceneId,ids[15]);
    await button(desk,'送到大屏').click();
    assert.equal((await ready(audience,ids[5])).live.returnSceneId,ids[15]);
    await desk.keyboard.press('PageDown');
    await desk.keyboard.press('PageDown');
    await ready(audience,ids[7]);
    await button(desk,'黑屏').click();
    await ready(audience,ids[7],'black');
    await audience.locator('[data-stage-black]').waitFor();
    for (const key of ['Escape','PageDown','ArrowRight','Space','Enter']) await audience.keyboard.press(key);
    assert.equal((await state(desk)).currentMainSceneId,ids[7]);
    await button(desk,/返回原现场/).click();
    const returned = await ready(audience,ids[15],'black');
    assert.equal(returned.live.returnSceneId,undefined);
    await button(desk,'撤黑').click();
    await ready(audience,ids[15],'hold');
    await audience.keyboard.press('PageDown');
    await button(desk,'继续').click();
    await ready(audience,ids[15]);
    await desk.keyboard.press('Escape');
    await audience.keyboard.press('Escape');
    await displays(app,'third');
    assert.equal((await state(desk)).live.mode,'live');
    await displays(app,'extended');
    await button(desk,'空间总览').click();
    await query.fill('私有搜索内容');
    await displays(app,'mirror');
    await until(()=>boot(audience), data=>!data.output.dual);
    assert.equal((await state(audience)).live.mode,'black');
    assert.doesNotMatch(await audience.locator('body').innerText(),/私有搜索内容|私有控制内容|空间总览|输出设备异常|讲者控制台/);
    assert.equal((await boot(audience)).mediaWarning,undefined);
    await displays(app,'extended');
    const back = await windowFor(app,'presenter',desk);
    await button(back,'核对输出').click();
    await button(back,'发送测试图').click();
    await audience.getByTestId('output-pattern').waitFor();
    await back.getByRole('checkbox').check();
    await button(back,'确认输出').click();
    await ready(audience,ids[15],'black');
    await button(back,'撤黑').click();
    await ready(audience,ids[15],'hold');
    await button(back,'继续').click();
    await ready(audience,ids[15]);
    await audience.evaluate(()=>window.deckstage.outputAction({type:'device-change'}));
    assert.equal((await state(audience)).live.mode,'hold');
    await button(back,'核对设备').or(button(back,'核对屏幕与声音')).first().click();
    await back.getByRole('checkbox').check();
    await button(back,'确认输出').click();
    await ready(audience,ids[15],'hold');
    await button(back,'继续').click();
    await ready(audience,ids[15]);
    await button(back,'结束放映').click();
    await back.keyboard.press('Escape');
    await app.evaluate(({app})=>app.quit());
    await button(back,'确认结束').waitFor();
    await back.keyboard.press('Escape');
    await button(back,'确认结束').waitFor({state:'hidden'});
    assert.equal((await state(audience)).currentMainSceneId,ids[15]);
    assert.equal((await state(audience)).live.mode,'live');
    // 隔离进程内真实终止观众渲染器，同时注入上一代的迟到回执。
    const before = await state(audience);
    const identify = async crash => app.evaluate(({BrowserWindow},crash)=>{
      const w = BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('?role=audience'));
      const current = {id:w.webContents.id,muted:w.webContents.isAudioMuted()};
      if (crash) w.webContents.forcefullyCrashRenderer();
      return current;
    },crash);
    const previous = await identify(true);
    const replacement = await windowFor(app,'audience',audience);
    const change = await identify(false);
    assert.notEqual(change.id,previous.id);
    assert.equal(change.muted,true);
    await replacement.evaluate(({epoch,instanceId})=>window.deckstage.sendPlaybackCommand({
      type:'stage-ready',epoch,instanceId,mediaStates:{},animationStates:{}
    }),before.live);
    assert.equal((await state(replacement)).live.mode,'black');
    await button(back,'核对输出').click();
    await button(back,'发送测试图').click();
    await replacement.getByTestId('output-pattern').waitFor();
    await back.getByRole('checkbox').check();
    await button(back,'确认输出').click();
    await ready(replacement,ids[15],'black');
    await button(back,'撤黑').click();
    await ready(replacement,ids[15],'hold');
    await button(back,'继续').click();
    await ready(replacement,ids[15]);
    await button(back,'结束放映').click();
    assert.equal(await back.evaluate(()=>document.activeElement?.textContent),'取消');
    await Promise.all([replacement.waitForEvent('close'),button(back,'确认结束').click()]);
    await until(()=>page.evaluate(()=>window.deckstage.checkRecovery()),data=>!data.liveShow);
    log('会场控制',{source:'nineteen',path:[15,16,6,7,8,16],mirror:true,audioChange:true,
      rendererCrash:true,confirmedEnd:true,realHardware:false});
  });
});

test('独立包直开、断电续播、撤黑核准、正常结束与下次直开',async()=>{
  const input=directory('bundle-input'), dir=directory('bundle');
  const file=path.join(input,'source.pptx');
  storage.clone(await sample('nineteen'),file);
  const project=importedProject(await importWorker(file));
  await core.publishOfflineBundleDir(project,dir,{
    execPath:process.execPath,isPackaged:false,
    // 仅在一次性测试包中明确确认字体提示。字体阻断另由交付专项覆盖。
    confirmFonts:async warnings=>{log('隔离稿明确确认字体提示',{count:warnings.length});return true;},
  });
  fs.renameSync(file,file+'.disconnected');
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  const prompt=path.join(dir,'offline-question.json');
  const records=()=>{
    const root=path.join(dir,'profile','standalone-recovery');
    return fs.existsSync(root) ? fs.readdirSync(root,{recursive:true})
      .filter(f=>/[/\\]live[/\\](first|second)\.json$/.test(f))
      .map(f=>JSON.parse(fs.readFileSync(path.join(root,f),'utf8')).body)
      .sort((a,b)=>b.seq-a.seq) : [];
  };
  await withApp(dir,async ui=>{
    const {page}=ui;
    await ready(page,project.mainOrder[0]);
    assert.equal(fs.existsSync(prompt),false);
    await page.keyboard.press('PageDown');
    await ready(page,project.mainOrder[1]);
    await page.keyboard.press('b');
    await ready(page,project.mainOrder[1],'black');
    const [last]=await until(records, items=>items[0]?.snapshot?.mode==='black' &&
      items[0].snapshot.currentMainSceneId===project.mainOrder[1]);
    log('中断前最后存档',{mode:last.snapshot.mode,seq:last.seq,age:Date.now()-Date.parse(last.snapshot.savedAt)});
    await ui.stop(true);
  },'show-offline');
  fs.writeFileSync(path.join(dir,'recover-standalone'),'');
  await withApp(dir,async ({app,page})=>{
    const alert=JSON.parse(fs.readFileSync(prompt,'utf8'));
    assert.match(alert.detail,/第 2 页/);
    assert.match(alert.detail,/黑屏/);
    assert.equal(alert.buttons[alert.defaultId],'取消');
    const recovered=await ready(page,project.mainOrder[1],'black');
    assert.equal(recovered.awaitingRecoveryResume,true);
    assert.ok(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()
      .filter(w=>w.webContents.getURL().includes('role=show-offline')).every(w=>w.webContents.isAudioMuted())));
    await page.keyboard.press('PageDown');
    await page.keyboard.press('b');
    await ready(page,project.mainOrder[1],'hold');
    await button(page,'继续').click();
    await ready(page,project.mainOrder[1]);
    await page.keyboard.press('Control+Shift+q');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('alertdialog').waitFor({state:'detached'});
    await page.keyboard.press('Control+Shift+q');
    await Promise.all([app.waitForEvent('close',{timeout:10000}),button(page,'结束放映').click()]);
  },'show-offline');
  assert.deepEqual(records(),[]);
  fs.unlinkSync(prompt);
  await withApp(dir,async({page,app,pid,profile})=>{
    await ready(page,project.mainOrder[0]);
    assert.equal(fs.existsSync(prompt),false);
    assert.equal((await state(page)).awaitingRecoveryResume,false);
    log('独立包恢复',{original:2,verifiedBlack:true,cleanEnd:true,reopened:1});
    // 只移走本次测试包自己的标记。清档和释放都失去权限时，保留现场并且只退出一次。
    await until(records,items=>items.length>0);
    const root=path.join(profile,'standalone-recovery'),marker=path.join(dir,'finish.log');
    const owner=path.join(root,fs.readdirSync(root)[0],'owner'),[id]=fs.readdirSync(owner);
    assert.ok(id.startsWith(pid+'-') && fs.realpathSync(owner)===owner && profile===path.join(dir,'profile'));
    await app.evaluate(({app,dialog},file)=>{
      const note=value=>process.getBuiltinModule('fs').appendFileSync(file,value);
      dialog.showMessageBox=async options=>{note(options.message);return {response:0};};
      app.on('will-quit',()=>note('退'));
    },marker);
    fs.renameSync(path.join(owner,id),path.join(owner,'foreign-marker'));
    const saved=records(), proc=app.process();
    await page.keyboard.press('Control+Shift+q');
    await page.getByRole('alertdialog').waitFor();
    await Promise.all([app.waitForEvent('close',{timeout:10000}),button(page,'结束放映').click()]);
    assert.equal(await until(()=>proc.exitCode,value=>value!==null),0);
    assert.equal(fs.readFileSync(marker,'utf8'),'放映已结束，未能清除这次记录。退');
    assert.deepEqual(fs.readdirSync(owner),['foreign-marker']);
    assert.deepEqual(records(),saved);
    log('独立包占用变更',{warning:true,kept:saved.length,ownerPreserved:true,exit:proc.exitCode});
  },'show-offline');
});

test('单屏连续两次观众进程退出后保持独立黑幕，取消结束及手工重试',async()=>{
  const dir=directory('rescue');
  const file=path.join(dir,'source.pptx');
  storage.clone(await sample('nineteen'),file);
  const doc=importedProject(await importWorker(file));
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  await withApp(dir,async({page,app})=>{
    await displays(app,'single');
    const result=await page.evaluate(p=>window.deckstage.startPresentation(p,p.homeSceneId),doc);
    assert.equal(result.ok,true);
    assert.equal(result.dualScreen,false);
    const first=await audienceWindow({app,page});
    await ready(first,doc.homeSceneId);
    const crash=()=>app.evaluate(({BrowserWindow})=>{
      const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('?role=audience'));
      w.webContents.forcefullyCrashRenderer();
    });
    await crash();
    const next=await windowFor(app,'audience',first);
    await button(next,'核对输出').waitFor();
    await crash();
    const shield=await until(()=>app.windows().find(w=>!w.isClosed()&&w.url().startsWith('data:text/html')),Boolean);
    await shield.getByText('重试恢复').waitFor({timeout:5000});
    assert.equal(await shield.evaluate(()=>typeof window.deckstage),'undefined');
    assert.doesNotMatch(await shield.locator('body').innerText(),/标题|文件|控制|PPT|用户|详情|错误/);
    await app.evaluate(({dialog})=>{
      dialog.showMessageBox=async(_w,opts)=>{
        if(opts.message!=='结束放映？'||opts.buttons[opts.defaultId]!=='取消') throw Error('确认框未默认取消');
        dialog.cancelled=true;
        return {response:opts.cancelId};
      };
    });
    await shield.getByText('结束放映').click();
    await until(()=>app.evaluate(({dialog})=>dialog.cancelled),Boolean);
    assert.equal(await shield.getByRole('link').count(),2);
    assert.equal(app.windows().filter(w=>w.url().startsWith('about:blank?')).length,0);
    await shield.getByText('重试恢复').click();
    const fresh=await windowFor(app,'audience',next);
    await button(fresh,'核对输出').click();
    await button(fresh,'发送测试图').click();
    await fresh.getByRole('checkbox').check();
    await button(fresh,'确认输出').click();
    await ready(fresh,doc.homeSceneId,'black');
    await fresh.keyboard.press('b');
    await ready(fresh,doc.homeSceneId,'hold');
    await fresh.keyboard.press('f');
    await ready(fresh,doc.homeSceneId);
    log('独立保护窗',{crashes:2,retry:true,ready:true});
  });
});

test('明确退出工作台与结束放映清理重叠时，等实际清档后只退出一次',async()=>{
  const dir=directory('last-window'),file=path.join(dir,'source.pptx');
  storage.clone(await sample('nineteen'),file);
  const doc=importedProject(await importWorker(file));
  fs.writeFileSync(path.join(dir,'accept-fonts'),'');
  const marker=path.join(dir,'clear.log');
  await withApp(dir,async({app,page})=>{
    await displays(app,'extended');
    const started=await page.evaluate(p=>window.deckstage.startPresentation(p,p.homeSceneId),doc);
    assert.ok(started.ok && started.dualScreen);
    const desk=await windowFor(app,'presenter');
    await ready(await audienceWindow({app,page}),doc.homeSceneId);
    // 仅在本轮私有目录内让真正的清档等到末窗关闭。即使机器很快也能验证重叠路径。
    await app.evaluate(({app},marker)=>{
      const fs=process.getBuiltinModule('fs'), path=process.getBuiltinModule('path');
      const unlink=fs.promises.unlink, root=app.getPath('userData')+path.sep;
      const last=new Promise(resolve=>app.once('window-all-closed',resolve));
      app.on('will-quit',()=>fs.appendFileSync(marker,'退'));
      fs.promises.unlink=async file=>{
        if(typeof file==='string' && file.startsWith(root) && path.basename(file)==='deckstage-live-snapshot.json'){
          fs.appendFileSync(marker,'等');
          await last;
          await unlink(file);
          fs.appendFileSync(marker,'清');
        }else await unlink(file);
      };
    },marker);
    await button(desk,'结束放映').click();
    await button(desk,'确认结束').click();
    await until(()=>fs.existsSync(marker),Boolean);
    assert.equal(fs.readFileSync(marker,'utf8'),'等');
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('?role=studio')).close());
    const proc=app.process();
    await Promise.all([app.waitForEvent('close',{timeout:8000}),button(page,'直接退出').click()]);
    assert.equal(fs.readFileSync(marker,'utf8'),'等清退');
    const code=await until(()=>proc.exitCode,value=>value!==null);
    assert.equal(code,0);
  });
});
