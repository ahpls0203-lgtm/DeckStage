// 单实例隐藏 Electron 真走沙箱桥、预检与观众舞台。显示器、键盘焦点为模拟，系统始终静音。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { createSyntheticPptx } from '../scripts/e2e/make-synthetic-fixtures.mjs';
import { importPptxFile } from '../packages/pptx/dist/index.js';
import { createEmptyProject, DeckProjectSchema } from '../packages/project/dist/index.js';

const desktop = path.resolve('apps/desktop'), pkg = createRequire(path.join(desktop, 'package.json'));
const { build } = pkg('esbuild');
fs.mkdirSync('test-results', { recursive: true });
const dir = fs.mkdtempSync(path.resolve('test-results/rehearsal-'));
const temp = file => path.join(dir, file);
const filePath = temp('rehearsal.pptx');
let app;
try {
  createSyntheticPptx(filePath, { prefix: 'RehearsalPrivate', slideCount: 3, withVideo: true,
    videosPerSlide1: 2, videoBuffer: fs.readFileSync('tests/tone.mp4') });
  const { source, scenes, css } = await importPptxFile({ filePath });
  const project = createEmptyProject('RehearsalPrivate');
  project.sources[source.sourceId] = { ...source, role: 'primary' };
  project.sourceStyles = { [source.sourceId]: css };
  for (const scene of scenes) project.scenes[scene.sceneId] = scene;
  project.mainOrder = scenes.slice(0, 2).map(s => s.sceneId);
  project.homeSceneId = project.mainOrder[0];
  const [first, , inner] = scenes;
  first.mediaSound = { [first.mediaSlots[0].slotId]: { volume: .37 }, [first.mediaSlots[1].slotId]: { muted: true } };
  const rect = { x: .25, y: .15, width: .48, height: .52 };
  project.hotspots.open = { hotspotId: 'open', hostSceneId: first.sceneId, rect,
    action: { type: 'popup-group', groupId: 'demo' } };
  project.popupGroups.demo = { groupId: 'demo', hotspotId: 'open', name: 'RehearsalPrivate', items: [
    { itemId: 'card', sceneId: inner.sceneId, stageRect: rect, backgroundMode: 'glass' },
  ] };
  const compile = (file, contents, browser = false) => build({
    stdin: { contents, loader: 'tsx', resolveDir: desktop }, bundle: true, outfile: temp(file),
    platform: browser ? 'browser' : 'node', format: browser ? 'iife' : 'cjs',
    target: 'es2022', external: ['electron'], loader: { '.woff2': 'empty', '.woff': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  await compile('preload.cjs', "import './src/preload/rehearsal.ts';");
  await compile('viewer.js', `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {RehearsalRoot} from './src/renderer/RehearsalRoot.tsx';
    document.hasFocus=()=>true;
    createRoot(document.getElementById('root')).render(<RehearsalRoot/>);
  `, true);
  fs.writeFileSync(temp('viewer.html'), '<!DOCTYPE html><meta charset="utf-8"/><link rel="stylesheet" href="viewer.css"><div id="root"></div><script src="viewer.js"></script>');
  await compile('app.cjs', `
    import {app, BrowserWindow, screen, session} from 'electron';
    import {registerRehearsal} from './src/main/rehearsal.ts';
    import {LocalAssetServer} from '@deckstage/assets';
    if (process.platform==='darwin') app.setActivationPolicy('prohibited');
    app.setPath('userData',__dirname+'/profile');
    app.setPath('sessionData',__dirname+'/profile');
    app.setPath('crashDumps',__dirname);
    app.setAppLogsPath(__dirname+'/logs');
    app.on('browser-window-created',(_,w)=>{
      w.show=w.showInactive=w.focus=w.setAlwaysOnTop=()=>{};
      w.setFocusable(false);
      let rect=w.getBounds();
      w.setBounds=r=>{rect=r};
      w.getBounds=()=>rect;
    });
    app.whenReady().then(async()=>{
      session.defaultSession.webRequest.onBeforeRequest((r,done)=>{
        const u=new URL(r.url);
        done({cancel:!['file:','blob:','about:','data:'].includes(u.protocol)&&u.hostname!=='127.0.0.1'});
      });
      const display=(id,x,width,height)=>{
        const bounds={x,y:0,width,height};
        return {id,bounds,workArea:bounds,scaleFactor:1,displayFrequency:60,rotation:0};
      };
      const screens=[display(1,0,960,640),display(2,960,800,450)];
      screen.getPrimaryDisplay=()=>screens[0];
      screen.getAllDisplays=()=>screens;
      globalThis.unplug=()=>{screens.pop();screen.emit('display-removed')};
      const preload=__dirname+'/preload.cjs';
      const assetServer=new LocalAssetServer(__dirname+'/media');
      await assetServer.start();
      const studio=new BrowserWindow({show:false,webPreferences:{preload,sandbox:true,contextIsolation:true,backgroundThrottling:false}});
      globalThis.gate=registerRehearsal({assetServer,studio:()=>studio,busy:()=>false,getPreloadPath:()=>preload,
        detectGpuHardwareCompositing:()=>true,loadWindowContent:(w,role)=>w.loadFile(__dirname+'/viewer.html',{query:{role}})});
      await studio.loadURL('about:blank');
    });
  `);
  fs.mkdirSync(temp('profile'));
  const env = { ...process.env, HOME: dir, TMPDIR: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: pkg('electron'), cwd: dir, env,
    args: [temp('app.cjs'), '--user-data-dir=' + temp('profile'), '--disable-background-networking', '--mute-audio'] });
  const studio = await app.firstWindow();
  const find = async role => {
    const until = Date.now() + 15000;
    while (Date.now() < until) {
      const page = app.windows().find(w => !w.isClosed() && w.url().endsWith('?role=' + role));
      if (page) {
        page.setDefaultTimeout(10000);
        await page.getByTestId(role).waitFor();
        return page;
      }
      await delay(30);
    }
    throw Error('未找到 ' + role);
  };
  await studio.waitForFunction(() => !!window.deckstageRehearsal);
  await studio.evaluate(p => window.deckstageRehearsal.open(p), DeckProjectSchema.parse(project));
  const control = await find('rehearsal'), output = await find('rehearsal-output');
  const button = label => control.getByRole('button', { name: label, exact: true });
  const tab = name => control.locator('nav button').filter({ hasText: name }).click();
  const state = () => control.evaluate(() => window.deckstageRehearsal.read());
  const waitState = async predicate => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const view = await state();
      if (predicate(view)) return view;
      await delay(50);
    }
    throw Error('未收到观众窗回执 ' + predicate);
  };
  const snapshot = async (page, name) => {
    if (process.env.DS_REHEARSAL_PREVIEW) await page.screenshot({ path: path.resolve('test-results',name+'.png') });
  };
  const muted = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w =>
    w.webContents.getURL().endsWith('?role=rehearsal-output')).webContents.isAudioMuted());
  assert.ok(await muted());
  assert.equal(await control.evaluate(() => window.deckstageRehearsal.catalog(1)), null);
  await snapshot(control, 'screens');
  await button('发送测试图').click();
  await output.getByTestId('output-pattern').waitFor();
  await button('确认扩展显示').click();
  const preflight = await waitState(view => view.verified && view.check !== 'checking');
  if (preflight.check !== 'ready') console.log(await control.evaluate(v => window.deckstageRehearsal.catalog(v), preflight.permission));
  assert.equal(preflight.check, 'ready');
  console.log('独立预加载、完整预检、认屏、初始静音通过');
  await tab('试笔');
  const press = key => control.keyboard.press(key);
  await control.getByTestId('pen-result').waitFor();
  await control.keyboard.down('PageDown');
  await control.keyboard.down('PageDown');
  await control.keyboard.up('PageDown');
  await output.locator('[data-page="3"]').waitFor();
  await press('ArrowLeft');
  await button('回到首页').click();
  await output.locator('[data-page="1"]').waitFor();
  await press('PageDown');
  await press('PageDown');
  await output.locator('[data-page="3"]').waitFor();
  await button('打开搜索').click();
  const search = control.getByLabel('搜索测试页');
  await search.fill('中');
  await press('ArrowLeft');
  assert.equal((await state()).penPage, 3);
  await press('PageUp');
  await output.locator('[data-page="2"]').waitFor();
  assert.equal(await search.inputValue(), '中');
  await snapshot(control,'pen');
  await button('确认翻页正常').click();
  console.log('三页试笔、长按、快按、搜索区分通过');
  const accept = async () => {
    if (await control.locator('.rh-consent input').count()) await control.locator('.rh-consent input').check();
    await control.getByTestId('rehearsal-play').click();
  };
  await tab('听音');
  await accept();
  const sounding = await waitState(view => view.latest?.tracks.some(t => t.audible));
  assert.equal(await muted(), false);
  const readings = sounding.latest.tracks;
  assert.equal(readings.length, 2);
  assert.ok(readings.some(t => t.muted));
  assert.ok(readings.some(t => Math.abs(t.volume - .37) < .000001));
  await button('切到停声测试页').click();
  await button('确认声音正常、切页已停声').click();
  await waitState(view => view.mode === 'idle');
  assert.ok(await muted());
  console.log('两路原视频采样、作者音量和静音、停声切页通过', readings);
  await tab('试重页');
  await accept();
  await waitState(view => view.latest?.windows > 0);
  assert.ok(await muted());
  await control.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await snapshot(control,'heavy');
  await button('收回弹窗').click();
  await waitState(view => view.latest?.closed);
  await button('确认画面正常').click();
  console.log('高负载推荐、真实热区联动、收窗与逐路实播通过');
  await tab('听音');
  await accept();
  await waitState(view => view.mode === 'sound');
  await output.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')));
  await waitState(view => view.mode === 'idle');
  assert.ok(await muted());
  await app.evaluate(() => globalThis.unplug());
  if (!control.isClosed()) await control.waitForEvent('close');
  const single = await find('rehearsal');
  assert.ok(!await single.evaluate(() => document.body.innerText.includes('RehearsalPrivate')));
  assert.equal(await single.evaluate(() => window.deckstageRehearsal.catalog(1)), null);
  await single.getByText('退出彩排', {exact:true}).click();
  await single.getByText('返回工作台', {exact:true}).click();
  assert.ok(await app.evaluate(() => !globalThis.gate.active()));
  console.log('换声卡静音、断屏隐私隔离和退出清理通过');
} catch (error) {
  for (const w of app?.windows() ?? []) if (!w.isClosed() && w.url().endsWith('?role=rehearsal')) {
    console.error('故障现场', await w.evaluate(async () => [document.body.innerText.slice(0,680), (await window.deckstageRehearsal?.read())?.latest]));
  }
  throw error;
} finally {
  if (app) await app.evaluate(({app}) => app.exit(0)).catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}
