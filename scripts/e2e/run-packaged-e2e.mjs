#!/usr/bin/env node
/**
 * DeckStage One-Command Real-Package E2E, Window & Screenshot Baseline (v1.6.2)
 *
 * Default entry: apps/desktop/dist/main/index.cjs (dev-bundle) when no executable is given.
 * Release verification: pass `--exe <path>` or set `DECKSTAGE_EXECUTABLE=/path/to/DeckStage.exe`.
 *
 * Uses an isolated temporary --user-data-dir profile and in-repo synthetic fixtures
 * (never touches the user's real DeckStage library or projects).
 */
import fs from 'node:fs';
import storage from '../storage/session.cjs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { generateAllFixtures } from './make-synthetic-fixtures.mjs';

const require = createRequire(import.meta.url);
const repoRoot = process.cwd();

function parseArgs(argv) {
  const opts = { exe: process.env.DECKSTAGE_EXECUTABLE || '', help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--exe' && argv[i + 1]) {
      opts.exe = argv[i + 1];
      i++;
    } else if (arg.startsWith('--exe=')) {
      opts.exe = arg.slice('--exe='.length);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  console.log(`Usage:
  pnpm test:e2e
  node scripts/e2e/run-packaged-e2e.mjs [--exe /path/to/DeckStage.exe]

Environment:
  DECKSTAGE_EXECUTABLE   Optional packaged executable path (overrides default dev-bundle entry)
`);
  process.exit(0);
}

storage.guard();
const managed = process.platform === 'darwin';
const outDir = managed ? process.env.DS_STORAGE_RUN : path.join(repoRoot, 'test-results', 'e2e');
const screenshotDir = path.join(outDir, 'screenshots');
fs.mkdirSync(screenshotDir, { recursive: true });

const isolatedProfile = managed ? path.join(outDir,'profile') : fs.mkdtempSync(path.join(os.tmpdir(), 'deckstage-e2e-profile-'));
if (managed) fs.mkdirSync(isolatedProfile);
const fixtureDir = path.join(isolatedProfile, 'fixtures');
const fixtures = generateAllFixtures(fixtureDir);

function resolveLaunchOptions(executablePath) {
  const appEntry = path.join(repoRoot, 'apps/desktop/dist/main/index.cjs');
  if (executablePath) {
    return {
      mode: 'packaged-executable',
      target: executablePath,
      launchOpts: {
        executablePath,
        args: [`--user-data-dir=${isolatedProfile}`],
        env: { ...process.env, DECKSTAGE_E2E: '1' },
      },
    };
  }
  let electronBin;
  try {
    electronBin = require(require.resolve('electron', {
      paths: [path.join(repoRoot, 'apps/desktop'), repoRoot],
    }));
  } catch {
    electronBin = undefined;
  }
  return {
    mode: 'dev-bundle',
    target: appEntry,
    launchOpts: {
      ...(typeof electronBin === 'string' ? { executablePath: electronBin } : {}),
      args: [appEntry, `--user-data-dir=${isolatedProfile}`],
      env: { ...process.env, DECKSTAGE_E2E: '1' },
    },
  };
}

async function safeCloseApp(app) {
  if (!app) return;
  const proc = app.process();
  const exited = proc
    ? new Promise((resolve) => {
        if (proc.exitCode !== null || proc.killed) {
          resolve();
          return;
        }
        proc.once('exit', () => resolve());
      })
    : Promise.resolve();
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  } finally {
    if (proc && proc.pid && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {}
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
}

function cleanupIsolatedProfile(dirPath) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      return;
    } catch (err) {
      if (attempt === 4) {
        console.warn('[E2E] Warning: cleanup profile failed:', err instanceof Error ? err.message : String(err));
      }
    }
  }
}

async function dropPptxIntoStudio(win, filePath, expectedTabCount = 1) {
  const cdp = await win.context().newCDPSession(win);
  try {
    const data = { items: [], files: [filePath], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 270, data });
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
  await win.waitForFunction(
    (minTabs) =>
      document.querySelectorAll('.ds-left-panel .ds-surface').length > 0 &&
      document.querySelectorAll('.ds-ppt-tab').length >= minTabs,
    expectedTabCount,
    { timeout: 15000 }
  );
  await win.waitForTimeout(200);
}

async function dragBox(win, boxEl, relX1, relY1, relX2, relY2) {
  const rect = await boxEl.boundingBox();
  if (!rect) throw new Error('Stage box boundingBox unavailable');
  const x1 = rect.x + rect.width * relX1;
  const y1 = rect.y + rect.height * relY1;
  const x2 = rect.x + rect.width * relX2;
  const y2 = rect.y + rect.height * relY2;
  await win.mouse.move(x1, y1);
  await win.mouse.down();
  await win.mouse.move(x2, y2, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(100);
}

async function run() {
  let playwright;
  try {
    playwright = require('playwright-core');
  } catch {
    console.error('[E2E] playwright-core is not installed. Run `pnpm install` first.');
    process.exitCode = 2;
    return;
  }

  const electron = playwright._electron;
  const launchMeta = resolveLaunchOptions(opts.exe);

  const report = {
    version: opts.exe ? null : JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/desktop/package.json'), 'utf8')).version,
    startedAt: new Date().toISOString(),
    entryMode: launchMeta.mode,
    target: launchMeta.target,
    isolatedProfile,
    checks: [],
    screenshots: [],
    error: null,
  };

  function record(name, pass, detail = undefined) {
    report.checks.push({ name, pass: Boolean(pass), ...(detail !== undefined ? { detail } : {}) });
    if (!pass) {
      throw new Error(`E2E assertion failed: ${name} (${JSON.stringify(detail)})`);
    }
  }

  let app, ticket;
  try {
    ticket = storage.begin(isolatedProfile);
    app = await electron.launch(launchMeta.launchOpts);
    storage.started(ticket,app.process());
    if (opts.exe) report.version = await app.evaluate(({ app }) => app.getVersion());
    let win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForFunction(() => Boolean(window.deckstage && document.body?.innerText.includes('空白工作台')), null, {
      timeout: 15000,
    });

    // 1. 960x640 Library Baseline & No Horizontal Overflow
    await win.setViewportSize({ width: 960, height: 640 });
    await win.waitForTimeout(300);
    const shotLib = path.join(screenshotDir, '01-library-960x640.png');
    await win.screenshot({ path: shotLib });
    report.screenshots.push(shotLib);

    const overflowLib = await win.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    record('960x640-library-no-overflow', overflowLib.scrollWidth <= overflowLib.clientWidth + 2, overflowLib);

    // 2. Open "空白工作台", expand left rail at 960px, & Drop Real Synthetic 24-slide PPTX
    await win.locator('button:has-text("空白工作台")').first().click();
    await win.waitForTimeout(300);

    await win.evaluate(() => {
      const body = document.querySelector('.ds-workspace-body');
      if (body?.getAttribute('data-left-collapsed') === 'true') {
        document.querySelector('button[title="收起/展开左侧栏"]')?.click();
      }
    });
    await win.waitForTimeout(200);

    await dropPptxIntoStudio(win, fixtures.primary24, 1);
    const studioReady = await win.evaluate(() => ({
      leftRail: Boolean(document.querySelector('[data-testid="studio-left-rail"]')),
      stageViewport: Boolean(document.querySelector('[data-testid="studio-stage-viewport"]')),
      inspector: Boolean(document.querySelector('[data-testid="studio-right-inspector"]')),
      leftSlides: document.querySelectorAll('.ds-left-panel .ds-surface').length,
      popupHotspotEnabled: [...document.querySelectorAll('button')].some((b) => b.textContent?.includes('弹窗热区') && !b.disabled),
    }));
    record(
      'workbench-4-part-and-24-slides-imported',
      studioReady.leftRail && studioReady.stageViewport && studioReady.inspector && studioReady.leftSlides === 24 && studioReady.popupHotspotEnabled,
      studioReady
    );

    // Dark & Light theme screenshots at 960x640
    const shotWbDark = path.join(screenshotDir, '02-workbench-960x640-dark.png');
    await win.screenshot({ path: shotWbDark });
    report.screenshots.push(shotWbDark);

    const themeBtn = win.locator('button[title*="主题"]').first();
    if (await themeBtn.isVisible().catch(() => false)) {
      await themeBtn.click();
      await win.waitForTimeout(200);
      const shotWbLight = path.join(screenshotDir, '03-workbench-960x640-light.png');
      await win.screenshot({ path: shotWbLight });
      report.screenshots.push(shotWbLight);
      record('960x640-light-theme-rendered', true);
      await themeBtn.click();
      await win.waitForTimeout(150);
    }

    const rectBefore = await win.locator('[data-testid="studio-stage-viewport"]').boundingBox();

    // 3. Two-step Draw (Redraw x -> Confirm ✓), Timeline Appearance & Stage Geometry Invariance, Collapse Overlay, Undo/Redo
    await win.locator('button:has-text("弹窗热区")').first().click();
    await win.waitForTimeout(150);
    const stageBox = win.locator('[data-testid="studio-stage-box"]').first();

    // Step 1: draw trigger -> click redraw (x) -> verify trigger not committed
    await dragBox(win, stageBox, 0.08, 0.15, 0.22, 0.28);
    await win.locator('button[title="重新绘制"]').click();
    await win.waitForTimeout(120);
    const confirmTriggerGone = (await win.locator('button[title^="确认热区"]').count()) === 0;
    record('two-step-draw-redraw-cancels', confirmTriggerGone, { confirmTriggerGone });

    // Step 2: draw trigger -> confirm ✓ -> draw display -> redraw x -> draw display -> confirm ✓ -> bind slide
    await dragBox(win, stageBox, 0.10, 0.16, 0.25, 0.29);
    await win.locator('button[title^="确认热区"]').click();
    await win.waitForTimeout(120);

    await dragBox(win, stageBox, 0.34, 0.24, 0.62, 0.60);
    await win.locator('button[title="重新绘制弹窗区"]').click();
    await win.waitForTimeout(120);
    const confirmDisplayGone = (await win.locator('button[title^="确认弹窗显示区"]').count()) === 0;
    record('two-step-display-redraw-cancels', confirmDisplayGone, { confirmDisplayGone });

    await dragBox(win, stageBox, 0.35, 0.25, 0.64, 0.62);
    await win.locator('button[title^="确认弹窗显示区"]').click();
    await win.waitForTimeout(120);

    await win.locator('button:has-text("添加 PPT 页")').first().click();
    await win.waitForTimeout(120);
    await win.evaluate(() => {
      document.querySelectorAll('.ds-left-panel .ds-surface')[1]?.click();
    });
    await win.waitForTimeout(200);

    const rectAfter = await win.locator('[data-testid="studio-stage-viewport"]').boundingBox();
    const hasTimeline = await win.locator('[data-testid="studio-bottom-timeline"]').isVisible();
    record(
      'stage-geometry-invariant-after-timeline-appears',
      Boolean(
        hasTimeline &&
          rectBefore &&
          rectAfter &&
          Object.keys(rectBefore).every((key) => Math.abs(rectBefore[key] - rectAfter[key]) <= 1)
      ),
      { rectBefore, rectAfter, hasTimeline }
    );

    const triggerCount = await win.locator('.ds-stage-trigger-box').count();
    const displayCount = await win.locator('.ds-stage-display-box').count();
    record('two-step-draw-committed', triggerCount >= 1 && displayCount >= 1, { triggerCount, displayCount });

    // Collapse overlay by clicking empty corner of base stage
    const sbRect = await stageBox.boundingBox();
    if (sbRect) {
      await win.mouse.click(sbRect.x + sbRect.width * 0.04, sbRect.y + sbRect.height * 0.92);
      await win.waitForTimeout(120);
    }

    // Undo / Redo
    await win.locator('button[title^="撤销 ("]').first().click();
    await win.waitForTimeout(150);
    const redoEnabled = await win.locator('button[title^="重做 ("]:not([disabled])').isVisible();
    await win.locator('button[title^="重做 ("]').first().click();
    await win.waitForTimeout(150);
    const afterRedoCount = await win.locator('.ds-stage-trigger-box').count();
    record('undo-redo-hotspot', redoEnabled && afterRedoCount === triggerCount, {
      redoEnabled,
      triggerCount,
      afterRedoCount,
    });

    // 4. Cross-deck Drop Import & Batch Navigation + Status Feedback
    await dropPptxIntoStudio(win, fixtures.secondary24, 2);
    await win.locator('.ds-ppt-tab').first().click();
    await win.waitForTimeout(150);

    await win.locator('.ds-topbar button:has-text("导航热区")').first().click();
    await win.waitForSelector('[role="menuitem"]', { timeout: 5000 });
    await win.locator('[role="menuitem"]:has-text("跳转下一页")').first().click();
    await win.waitForTimeout(120);
    await dragBox(win, stageBox, 0.06, 0.80, 0.20, 0.93);
    await win.locator('button[title^="确认热区"]').click();
    await win.waitForTimeout(150);

    const batchBtn = win.locator('button:has-text("应用到所有主页面")').first();
    await batchBtn.click();
    await win.waitForTimeout(200);
    const statusText = (await win.locator('[role="status"]').first().textContent().catch(() => '')) || '';
    record('batch-navigation-status-feedback', statusText.trim().length > 0, { statusText });

    // 5. Audience Presentation Window (matched by URL role=audience): Popup Chrome (.ds-audience-hotspot) + Small x Close
    await win.locator('button:has-text("放映当前稿")').first().click();
    let audienceWin = null;
    for (let i = 0; i < 30; i++) {
      const match = app.windows().find((candidate) => candidate.url().includes('role=audience'));
      if (match) {
        audienceWin = match;
        break;
      }
      await win.waitForTimeout(150);
    }
    record('audience-window-opened', Boolean(audienceWin));

    await audienceWin.waitForSelector('.ds-audience-hotspot, button[title]', { timeout: 10000 });
    const popupTrigger = audienceWin.locator('.ds-audience-hotspot').first();
    await popupTrigger.click();
    await audienceWin.waitForSelector('.ds-popup-close-small', { timeout: 5000 });
    await audienceWin.locator('.ds-popup-close-small').first().click();
    await audienceWin.waitForTimeout(600);
    const remainingPopups = await audienceWin.locator('.ds-popup-anchor').count();
    record('audience-popup-open-and-small-close', remainingPopups === 0, { remainingPopups });
    await audienceWin.close().catch(() => {});

    // 6. Restore 1440x900 so "保存" (.ds-topbar-hide-narrow) is visible, Save Project, Return to Library & Independent Cover States
    await win.setViewportSize({ width: 1440, height: 900 });
    await win.waitForTimeout(200);
    await win.locator('button:has-text("保存")').first().click();
    await win.waitForTimeout(350);
    await win.locator('button[title="返回项目库"]').first().click();
    await win.waitForTimeout(350);

    const readyCovers = await win.locator('[data-testid="library-card-cover"][data-cover-status="ready"]').count();
    record('library-independent-cover-ready', readyCovers >= 1, { readyCovers });

    // Delete primary24 source file on disk & reload -> cover still ready, source missing badge shown
    fs.rmSync(fixtures.primary24, { force: true });
    const libIndexPath = path.join(isolatedProfile, 'library', 'index.json');
    if (fs.existsSync(libIndexPath)) {
      const existing = JSON.parse(fs.readFileSync(libIndexPath, 'utf8'));
      const legacyProjPath = path.join(isolatedProfile, 'library', 'projects', 'legacy-missing.deckstage');
      fs.mkdirSync(path.dirname(legacyProjPath), { recursive: true });
      fs.writeFileSync(
        legacyProjPath,
        JSON.stringify({ id: 'legacy-missing', name: 'LegacyMissing', scenes: {}, mainOrder: [], sources: {} })
      );
      existing.push({
        id: 'legacy-missing',
        name: 'LegacyMissing',
        filePath: legacyProjPath,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        slideCount: 1,
        mainSlideCount: 1,
        coverSourcePath: path.join(isolatedProfile, 'deleted-legacy.pptx'),
      });
      fs.writeFileSync(libIndexPath, JSON.stringify(existing, null, 2));
    }
    await win.reload();
    await win.waitForTimeout(450);

    const missingBadgeCount = await win.locator('[data-testid="library-source-badge-missing"]').count();
    const placeholderCount = await win.locator('[data-testid="library-cover-placeholder"]').count();
    const stillReadyAfterDelete = await win.locator('[data-testid="library-card-cover"][data-cover-status="ready"]').count();
    record(
      'cover-missing-source-and-legacy-placeholder',
      missingBadgeCount >= 1 && placeholderCount >= 1 && stillReadyAfterDelete >= 1,
      { missingBadgeCount, placeholderCount, stillReadyAfterDelete }
    );

    // 7. Live Video Presentation Force-Kill (SIGKILL) Crash Recovery
    const { createEmptyProject, DeckProjectSchema } = await import(
      path.join(repoRoot, 'packages/project/dist/index.js')
    );
    const importedVideo = await win.evaluate(async (p) => window.deckstage.importPptxPath(p), fixtures.videoDeck);
    record('video-deck-imported', Boolean(importedVideo && !importedVideo.error && importedVideo.scenes?.length > 0));

    const baseProject = createEmptyProject('E2E Crash Recovery Video');
    const vidScene = {
      ...importedVideo.scenes[0],
      sceneId: 'Z',
      title: 'Z Video Crash Test',
      mediaSlots: importedVideo.scenes[0].mediaSlots.map((slot) => ({
        ...slot,
        muted: true,
        volume: 0.4,
        loop: true,
        autoPlay: true,
      })),
    };
    baseProject.sources = { [importedVideo.source.sourceId]: importedVideo.source };
    baseProject.sourceStyles = { [importedVideo.source.sourceId]: importedVideo.css };
    baseProject.scenes = { Z: vidScene };
    baseProject.mainOrder = ['Z'];
    baseProject.homeSceneId = 'Z';
    const normalizedProj = DeckProjectSchema.parse(baseProject);

    const started = await win.evaluate((p) => window.deckstage.startPresentation(p,'Z'), normalizedProj);
    record('crash-test-start-confirmed', started.ok);

    let crashAudWin = null;
    for (let i = 0; i < 30; i++) {
      const match = app.windows().find((candidate) => candidate.url().includes('role=audience'));
      if (match) {
        crashAudWin = match;
        break;
      }
      await win.waitForTimeout(150);
    }
    record('crash-test-audience-window-opened', Boolean(crashAudWin));

    // 每一场都有单独的恢复目录。必须亲自确认本场的磁盘文件，避免误认另一场或旧根记录。
    let liveSnapPath, preKillVideo = null;
    const readWritten = file => {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.projectId !== normalizedProj.projectId || saved.playbackSnapshot?.currentMainSceneId !== 'Z') return;
      return Object.values(saved.playbackSnapshot.mediaStates ?? {}).find(s => s.currentTime > .5 && !s.paused);
    };
    for (let i = 0; i < 40; i++) {
      const vids = await crashAudWin.evaluate(() =>
        [...document.querySelectorAll('div')]
          .flatMap((o) => [...(o.shadowRoot?.querySelectorAll('video') ?? [])])
          .map((v) => ({ time: Number(v.currentTime.toFixed(3)), paused: v.paused, ready: v.readyState }))
      );
      if (vids.some((v) => v.time > 2.2 && !v.paused)) {
        const info = await win.evaluate(() => window.deckstage.checkRecovery());
        const key = info.liveShow?.cursor?.key;
        if (info.liveShow?.projectId === normalizedProj.projectId && /^[a-f0-9-]{36,64}$/.test(key)) {
          liveSnapPath = path.join(isolatedProfile, 'recovery', key, 'deckstage-live-snapshot.json');
          if (fs.existsSync(liveSnapPath) && readWritten(liveSnapPath)) {
            preKillVideo = vids;
            break;
          }
        }
      }
      await win.waitForTimeout(250);
    }
    record('crash-test-video-playing-and-snapshot-flushed', Boolean(preKillVideo), { preKillVideo });

    // Force-kill Electron (SIGKILL)
    const proc = app.process();
    const sent = proc && proc.pid && storage.interrupt(ticket,proc);
    await safeCloseApp(app);
    if (ticket) storage.ended(ticket,proc.exitCode,proc.signalCode,sent === true);
    app = null;

    const lastWritten = readWritten(liveSnapPath);
    record('crash-test-interrupted-with-video', Boolean(sent && lastWritten));
    // 从同一个隔离目录重启并恢复上次落盘的位置。
    ticket = storage.begin(isolatedProfile);
    app = await electron.launch(launchMeta.launchOpts);
    storage.started(ticket,app.process());
    win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForFunction(() => Boolean(window.deckstage), null, { timeout: 15000 });
    const resumePausedBtn = win.locator('button:has-text("恢复现场（暂停待继续）")').first();
    await resumePausedBtn.waitFor({state:'visible',timeout:10000});
    const hasLiveRecovery = await resumePausedBtn.isVisible().catch(() => false);
    record('crash-recovery-card-visible', hasLiveRecovery);

    await resumePausedBtn.click();
    let recAudWin = null;
    for (let i = 0; i < 30; i++) {
      const match = app.windows().find((candidate) => candidate.url().includes('role=audience'));
      if (match) {
        recAudWin = match;
        break;
      }
      await win.waitForTimeout(150);
    }
    record('crash-recovery-audience-opened', Boolean(recAudWin));

    // 单屏只保留明确操作，双屏把恢复入口放在本机。直接核对舞台锁和逐路时码。
    await recAudWin.waitForSelector('[data-stage-output="hold"]', {timeout:10000});
    const control = app.windows().find(w => w.url().endsWith('?role=presenter')) ?? recAudWin;
    const resume = control.getByRole('button', {name:'继续',exact:true}).first();
    await resume.waitFor({state:'visible',timeout:10000});
    for (const key of ['PageDown','Enter','Space']) await recAudWin.keyboard.press(key);
    await recAudWin.waitForTimeout(600);
    const frozen = await recAudWin.evaluate(async () => (await window.deckstage.getWindowBootstrap()).state);
    record('crash-recovery-still-held', frozen.awaitingRecoveryResume && frozen.live?.mode === 'hold' &&
      !frozen.live.pending && !frozen.live.fault && frozen.currentMainSceneId === 'Z');
    const pausedState = await recAudWin.evaluate(() =>
      [...document.querySelectorAll('div')]
        .flatMap((o) => [...(o.shadowRoot?.querySelectorAll('video') ?? [])])
        .map((v) => ({ time: Number(v.currentTime.toFixed(3)), paused: v.paused }))
    );
    const shotRecovery = path.join(screenshotDir, '04-crash-recovery-paused.png');
    await recAudWin.screenshot({ path: shotRecovery });
    report.screenshots.push(shotRecovery);
    record(
      'crash-recovery-held-paused-nonzero',
      pausedState.some((v) => v.paused && v.time > 0.5),
      { pausedState }
    );

    const errorMs = Math.abs(pausedState[0].time - lastWritten.currentTime) * 1000;
    record('crash-recovery-accurate', errorMs <= 50, {errorMs});
    await resume.click();
    await recAudWin.waitForTimeout(1100);
    const resumedState = await recAudWin.evaluate(() =>
      [...document.querySelectorAll('div')]
        .flatMap((o) => [...(o.shadowRoot?.querySelectorAll('video') ?? [])])
        .map((v) => ({ time: Number(v.currentTime.toFixed(3)), paused: v.paused }))
    );
    const advanced =
      resumedState.some((v, idx) => !v.paused && v.time - (pausedState[idx]?.time ?? 0) >= 0.5);
    record('crash-recovery-resumed-advances', advanced, { pausedState, resumedState });

    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(outDir, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    report.finishedAt = new Date().toISOString();
    if (app) {
      try {
        const w = app.windows()[0];
        if (w) {
          const failShot = path.join(screenshotDir, '99-failure.png');
          await w.screenshot({ path: failShot }).catch(() => {});
          report.screenshots.push(failShot);
        }
      } catch {}
    }
    fs.writeFileSync(path.join(outDir, 'e2e-report.json'), JSON.stringify(report, null, 2));
    console.error('[E2E] Failed:', report.error);
    process.exitCode = 1;
  } finally {
    await safeCloseApp(app);
    if (app && ticket) storage.ended(ticket,app.process().exitCode,app.process().signalCode);
    if (!managed) cleanupIsolatedProfile(isolatedProfile);
  }
}

run();
