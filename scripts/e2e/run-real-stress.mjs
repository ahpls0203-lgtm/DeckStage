#!/usr/bin/env node
/**
 * DeckStage Real-Package GUI & Video Stress Suite
 *
 * Distinct from `pnpm test:stress` (node-synthetic-import-only).
 * Supports `--exe <path>` / `DECKSTAGE_EXECUTABLE` for Windows 11 or macOS packaged binaries,
 * and `--pptx <path>` for custom real-world PPTX material.
 *
 * Covers:
 *   1. >4 GiB sparse ZIP64 PPTX via real LocalAssetServer + importPptxFile (100/100 Range 206)
 *   2. Dual-24 & Dual-50 ZIP64 real Electron GUI 8-round editing (rAF p50/p95/max + main app.getAppMetrics)
 *   3. 3x 1080p Shadow DOM video + 2x frosted-glass popups real decode, rAF & dropped frames
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import storage from '../storage/session.cjs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  createOver4GiBZip64Pptx,
  createSyntheticPptx,
  generateAllFixtures,
  tryGenerate1080pMp4Buffer,
} from './make-synthetic-fixtures.mjs';

const require = createRequire(import.meta.url);
const repoRoot = process.cwd();

function parseArgs(argv) {
  const opts = { exe: process.env.DECKSTAGE_EXECUTABLE || '', pptx: '', help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--exe' && argv[i + 1]) {
      opts.exe = argv[i + 1];
      i++;
    } else if (arg.startsWith('--exe=')) {
      opts.exe = arg.slice('--exe='.length);
    } else if (arg === '--pptx' && argv[i + 1]) {
      opts.pptx = argv[i + 1];
      i++;
    } else if (arg.startsWith('--pptx=')) {
      opts.pptx = arg.slice('--pptx='.length);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  console.log(`Usage:
  pnpm test:stress:real
  node scripts/e2e/run-real-stress.mjs [--exe /path/to/DeckStage.exe] [--pptx /path/to/deck.pptx]
`);
  process.exit(0);
}

storage.guard();
const managed = process.platform === 'darwin';
const outDir = managed ? process.env.DS_STORAGE_RUN : path.join(repoRoot, 'test-results', 'stress');
fs.mkdirSync(outDir, { recursive: true });

function isolatedInput(input, folder) {
  const file = path.resolve(input);
  assert.equal(path.dirname(file), process.env.DS_VERIFY_INPUTS);
  const target = path.join(folder,'custom.pptx');
  const copy = storage.clone(file,target);
  storage.input(target,{file,sha:copy.sha});
  return target;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function summarize(samples) {
  const s = [...samples].filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  return {
    count: s.length,
    p50Ms: percentile(s, 50),
    p95Ms: percentile(s, 95),
    maxMs: s.length ? Number(s[s.length - 1].toFixed(2)) : 0,
    over33: s.filter((t) => t > 33.33).length,
    over50: s.filter((t) => t > 50).length,
  };
}

async function safeCloseApp(app) {
  if (!app) return;
  const proc = app.process();
  try {
    await Promise.race([
      app.close().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  } finally {
    if (proc && proc.pid && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {}
    }
  }
}

async function dropPptxIntoStudio(win, filePath, expectedTabCount) {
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
    { timeout: 20000 }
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
  await win.mouse.move(x2, y2, { steps: 6 });
  await win.mouse.up();
  await win.waitForTimeout(60);
}

async function runRealOver4GiBRangeCheck(workDir) {
  const { LocalAssetServer } = await import(path.join(repoRoot, 'packages/assets/dist/index.js'));
  const { importPptxFile } = await import(path.join(repoRoot, 'packages/pptx/dist/index.js'));

  const pptxPath = createOver4GiBZip64Pptx(path.join(workDir, 'over-4gib-50x100mib.pptx'), {
    prefix: 'Over4GiB',
    slideCount: 50,
    chunkSizeBytes: 100 * 1024 * 1024,
  });

  if (managed) storage.input(pptxPath,{recipe:'zip64'});
  const server = new LocalAssetServer(path.join(workDir, 'asset-cache'));
  await server.start();
  try {
    const tImport = performance.now();
    const res = await importPptxFile({ filePath: pptxPath, assetServer: server });
    const importMs = Number((performance.now() - tImport).toFixed(2));
    const assets = Object.values(res.source.assets)
      .filter((a) => a.mimeType === 'video/mp4')
      .sort((a, b) => Number(a.partPath.match(/media(\d+)/)[1]) - Number(b.partPath.match(/media(\d+)/)[1]));

    assert.equal(res.scenes.length, 50, 'Expected 50 scenes in >4GiB ZIP64 PPTX');
    assert.equal(assets.length, 50, 'Expected 50 media assets in >4GiB ZIP64 PPTX');
    const lastOffset = assets.at(-1).dataOffset;
    assert.ok(lastOffset > 2 ** 32, `Expected last asset offset > 4 GiB, got ${lastOffset}`);

    // 100 HTTP 206 Range requests (50 assets x 2 passes) via real LocalAssetServer
    let passed = 0;
    const tasks = [...assets, ...assets].map((a, idx) => ({ a, mediaNum: (idx % 50) + 1 }));
    const tRange = performance.now();
    for (let g = 0; g < tasks.length; g += 10) {
      await Promise.all(
        tasks.slice(g, g + 10).map(async ({ a, mediaNum }) => {
          const url = server.getMediaUrl(a.assetId);
          const resp = await fetch(url, { headers: { Range: 'bytes=-32' }, signal: AbortSignal.timeout(4000) });
          assert.equal(resp.status, 206);
          const text = await resp.text();
          assert.ok(text.startsWith(`Over4GiB-MEDIA-${String(mediaNum).padStart(3, '0')}`));
          passed++;
        })
      );
    }
    return {
      importMs,
      scenes: res.scenes.length,
      assets: assets.length,
      lastDataOffsetBytes: lastOffset,
      requests: 100,
      passed,
      rangeMs: Number((performance.now() - tRange).toFixed(2)),
      pass: passed === 100,
    };
  } finally {
    await server.stop();
    if (!managed) fs.rmSync(pptxPath, { force: true });
  }
}

async function run() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deckstage-real-stress-'));
  const inputs = managed ? storage.newArea(workDir) : workDir;
  const isolatedProfile = path.join(workDir, 'profile');
  fs.mkdirSync(isolatedProfile, { recursive: true });

  const report = {
    version: opts.exe ? null : JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps/desktop/package.json'), 'utf8')).version,
    benchmarkKind: 'real-package-gui-and-video-stress',
    startedAt: new Date().toISOString(),
    range4GiBCheck: null,
    guiDual24: null,
    guiDual50Zip64: null,
    video3x1080pWith2GlassPopups: null,
    error: null,
  };

  let app, ticket;
  try {
    // 1. >4 GiB ZIP64 PPTX via real LocalAssetServer + importPptxFile
    report.range4GiBCheck = await runRealOver4GiBRangeCheck(inputs);
    assert.ok(report.range4GiBCheck.pass, '>4 GiB Range 100/100 check failed');

    // 2. Generate fixtures + real 1080p MP4
    const fixtures = generateAllFixtures(managed ? inputs : path.join(workDir, 'fixtures'));
    if (managed) for (const f of Object.values(fixtures)) storage.input(f,{recipe:'fixtures'});
    const video1080Buf = opts.pptx ? null : tryGenerate1080pMp4Buffer(inputs);
    if (!opts.pptx && !video1080Buf) {
      throw new Error('ffmpeg is required to generate 1920x1080 MP4 fixture when --pptx is not specified');
    }
    const triple1080Pptx =
      opts.pptx && fs.existsSync(opts.pptx)
        ? (managed ? isolatedInput(opts.pptx,inputs) : opts.pptx)
        : createSyntheticPptx(path.join(managed ? inputs : path.join(workDir,'fixtures'), 'triple-1080p.pptx'), {
            prefix: 'Triple1080p',
            slideCount: 4,
            withVideo: true,
            videosPerSlide1: 3,
            videoBuffer: video1080Buf,
          });

    if (managed && video1080Buf) {
      storage.input(path.join(inputs,'synthetic-1080p-6s.mp4'),{recipe:'1080p'});
      storage.input(triple1080Pptx,{recipe:'1080p'});
    }
    let playwright;
    try {
      playwright = require('playwright-core');
    } catch {
      report.error = 'playwright-core missing';
      fs.writeFileSync(path.join(outDir, 'real-stress-report.json'), JSON.stringify(report, null, 2));
      process.exitCode = 2;
      return;
    }

    const appEntry = path.join(repoRoot, 'apps/desktop/dist/main/index.cjs');
    let electronBin;
    try {
      electronBin = require(require.resolve('electron', { paths: [path.join(repoRoot, 'apps/desktop'), repoRoot] }));
    } catch {}

    const launchOpts = opts.exe
      ? { executablePath: opts.exe, args: [`--user-data-dir=${isolatedProfile}`], env: { ...process.env, DECKSTAGE_E2E: '1' } }
      : {
          ...(typeof electronBin === 'string' ? { executablePath: electronBin } : {}),
          args: [appEntry, `--user-data-dir=${isolatedProfile}`],
          env: { ...process.env, DECKSTAGE_E2E: '1' },
        };

    ticket = storage.begin(isolatedProfile);
    app = await playwright._electron.launch(launchOpts);
    storage.started(ticket,app.process());
    if (opts.exe) report.version = await app.evaluate(({ app }) => app.getVersion());
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.waitForFunction(() => Boolean(window.deckstage && document.body?.innerText.includes('空白工作台')), null, {
      timeout: 15000,
    });
    await win.setViewportSize({ width: 1280, height: 800 });

    async function runDualDeck8RoundGuiEdit(primaryPath, secondaryPath, expectedSlidesPerDeck) {
      // Return to library or start clean blank workbench
      const backBtn = win.locator('button[title="返回项目库"]').first();
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click();
        await win.waitForTimeout(250);
      }
      await win.locator('button:has-text("空白工作台")').first().click();
      await win.waitForTimeout(250);

      await dropPptxIntoStudio(win, primaryPath, 1);
      await dropPptxIntoStudio(win, secondaryPath, 2);
      await win.locator('.ds-ppt-tab').first().click();
      await win.waitForTimeout(200);

      const leftCount = await win.locator('.ds-left-panel .ds-surface').count();
      assert.equal(leftCount, expectedSlidesPerDeck, `Expected ${expectedSlidesPerDeck} slides in left rail`);

      // Start rAF collector inside renderer
      await win.evaluate(() => {
        window.__dsStressFrames = [];
        window.__dsStressRunning = true;
        let prev = performance.now();
        function tick(now) {
          window.__dsStressFrames.push(now - prev);
          prev = now;
          if (window.__dsStressRunning) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });

      const stageBox = win.locator('[data-testid="studio-stage-box"]').first();
      const roundDurations = [];
      for (let r = 0; r < 8; r++) {
        await win.evaluate((idx) => {
          document.querySelectorAll('.ds-left-panel .ds-surface')[idx]?.click();
        }, r);
        await win.waitForTimeout(60);

        const t0 = performance.now();
        await win.locator('button:has-text("弹窗热区")').first().click();
        await dragBox(win, stageBox, 0.08, 0.16, 0.20, 0.30);
        await win.locator('button[title^="确认热区"]').click();
        await dragBox(win, stageBox, 0.35, 0.28, 0.75, 0.68);
        await win.locator('button[title^="确认弹窗显示区"]').click();
        await win.locator('button:has-text("添加 PPT 页")').first().click();
        await win.locator('.ds-ppt-tab').nth(1).click();
        await win.waitForTimeout(60);
        await win.evaluate((idx) => {
          document.querySelectorAll('.ds-left-panel .ds-surface')[idx]?.click();
        }, r);
        await win.waitForTimeout(80);
        await win.locator('.ds-ppt-tab').first().click();
        roundDurations.push(Number((performance.now() - t0).toFixed(1)));
      }

      const frameSamples = await win.evaluate(() => {
        window.__dsStressRunning = false;
        return window.__dsStressFrames || [];
      });
      const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics());
      const totalWorkingSetMB = Number(
        metrics.reduce((sum, m) => sum + (m.memory?.workingSetSize || 0) / 1024, 0).toFixed(1)
      );
      const hotspotsCount = await win.locator('.ds-stage-trigger-box').count();
      assert.ok(hotspotsCount >= 1, 'Expected committed hotspots on stage');

      return {
        rounds: 8,
        slidesPerDeck: expectedSlidesPerDeck,
        roundEditMs: roundDurations,
        frameIntervals: summarize(frameSamples),
        totalWorkingSetMB,
      };
    }

    report.guiDual24 = await runDualDeck8RoundGuiEdit(fixtures.primary24, fixtures.secondary24, 24);
    report.guiDual50Zip64 = await runDualDeck8RoundGuiEdit(fixtures.primary50Zip64, fixtures.secondary50Zip64, 50);

    // 3. 3x 1080p Shadow DOM Video + 2x Frosted Glass Popups (per package-play-v160.mjs)
    const { createEmptyProject, mediaObjects, mediaBindingValid, syncMultiPagePopupNavHotspots } = await import(
      path.join(repoRoot, 'packages/project/dist/index.js')
    );
    const src = await win.evaluate(async (f) => window.deckstage.importPptxPath(f), triple1080Pptx);
    const vidSlide = src.scenes[0];
    const clips = [...vidSlide.html.matchAll(/<video[^>]*src="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(clips.length, 3, `Expected 3 real video URLs in triple-1080p fixture, got ${clips.length}`);

    const panel = (id, color) => ({
      sceneId: id,
      sourceId: src.source.sourceId,
      title: id,
      identity: { contentHash: id, originalSlideNumber: 1 },
      width: 1280,
      height: 720,
      html: `<div class="pp-slide" data-screen="${id}" style="background:${color};color:white;font-size:96px">${id}</div>`,
      css: '',
      mediaSlots: [],
      fonts: [],
      missingFonts: [],
      elementAnchors: [],
      diagnostics: [],
      plate: { bgLuminance: 0.2, ink: 'light', wouldHideAll: false, opaquePictureIds: [], hideElementIds: [] },
    });

    const p = createEmptyProject('1080p Triple + 2 Glass Popups');
    p.sources = { [src.source.sourceId]: src.source };
    p.mainOrder = ['M'];
    p.homeSceneId = 'M';
    for (const [id, color] of Object.entries({ A: '#42638d', B: '#63599b', C: '#48806d', D: '#676170' })) {
      p.scenes[id] = panel(id, color);
    }
    // 三列重排保留原图元归属；裸视频无法与导入时的播放控制槽一一对应。
    const owners = mediaObjects(vidSlide.html).filter((item) => item.kind === 'video');
    assert.equal(owners.length, clips.length);
    const strip = clips
      .map((url, i) => {
        const { layer, objectId } = owners[i];
        return `<div class="pp-media" data-media="video" data-layer="${layer}" data-spid="${objectId}" style="position:absolute;left:${i * 426}px;width:426px;top:0;height:720px">
          <video muted loop autoplay playsinline src="${url}" style="width:100%;height:100%;object-fit:cover"></video>
        </div>`;
      })
      .join('');
    p.scenes.M = {
      ...panel('M', '#080e16'),
      html: `<div class="pp-slide" data-screen="M">${strip}</div>`,
      playerSlideData: vidSlide.playerSlideData,
      mediaSlots: vidSlide.mediaSlots
        .filter((v) => v.kind === 'video')
        .map((v) => ({ ...v, muted: true, volume: 0, loop: true, autoPlay: true })),
    };
    assert.ok(mediaBindingValid(p.scenes.M), '三路视频必须与原稿图元和播放控制槽唯一匹配');

    const rect = (x, y, width, height) => ({ x, y, width, height });
    const glassItem = (id, sid, stageRect, delay) => ({
      itemId: id,
      sceneId: sid,
      label: id,
      stageRect,
      fitMode: 'contain',
      backgroundMode: 'clear',
      glassIntensity: 0.6,
      lowerVideoPolicy: 'continue',
      playEndMode: 'hold',
      enterEffect: 'hero-zoom',
      exitEffect: 'fade',
      retainAcrossPages: false,
      cue: delay ? { type: 'afterDelay', base: 'group', delayMs: delay } : { type: 'immediate', base: 'group', delayMs: 0 },
      replaceItemIds: [],
      surface: {
        mode: 'frosted-glass',
        tint: 'dark',
        opacity: 0.3,
        blurPx: 18,
        hairline: true,
        stripPlates: true,
        keepChartPlate: false,
      },
      // 现行矩形按短边比例定义圆角，保留 1280 × 720 测试画面中的 16 像素半径。
      shape: { kind: 'rect', radius: 16 / Math.min(stageRect.width * 1280, stageRect.height * 720) },
    });

    p.popupGroups = {
      G: {
        groupId: 'G',
        hotspotId: 'open',
        name: 'Two Glass Popups',
        items: [
          {
            ...glassItem('one', 'A', rect(0.12, 0.23, 0.35, 0.5), 0),
            pages: ['A', 'B', 'C'].map((s) => ({ pageId: `p${s}`, sceneId: s })),
            pageSwitchMode: 'auto',
            pageIntervalMs: 1600,
            pageTransition: 'wipe',
          },
          glassItem('two', 'D', rect(0.55, 0.23, 0.34, 0.48), 1100),
        ],
      },
    };
    p.hotspots = {
      open: {
        hotspotId: 'open',
        hostSceneId: 'M',
        label: 'Open stack',
        rect: rect(0.035, 0.045, 0.1, 0.12),
        anchorMode: 'fixed',
        action: { type: 'popup-group', groupId: 'G' },
      },
    };

    await win.evaluate(async (proj) => await window.deckstage.startPresentation(proj, 'M'), syncMultiPagePopupNavHotspots(p, 'G'));

    let audWin = null;
    for (let i = 0; i < 30; i++) {
      const match = app.windows().find((candidate) => candidate.url().includes('role=audience'));
      if (match) {
        audWin = match;
        break;
      }
      await win.waitForTimeout(150);
    }
    assert.ok(audWin, 'Audience window did not open');
    await audWin.setViewportSize({ width: 1280, height: 720 });

    // The six-second fixtures can loop during 90 rAFs on slower displays.
    // Track observed end-to-start wraps per DOM node, never infer a wrap from wall time.
    const videoClocks = await audWin.evaluateHandle(() => new WeakMap());
    const readShadowVideos = () =>
      audWin.evaluate((clocks) =>
        [...document.querySelectorAll('div')]
          .flatMap((o) => [...(o.shadowRoot?.querySelectorAll('video') ?? [])])
          .map((v) => {
            if (!clocks.has(v)) {
              let last = v.currentTime;
              let offset = 0;
              const sample = () => {
                const t = v.currentTime;
                if (
                  v.loop &&
                  Number.isFinite(v.duration) &&
                  v.duration > 0 &&
                  last > v.duration * 0.8 &&
                  t < v.duration * 0.2
                ) {
                  offset += v.duration;
                }
                last = t;
                return offset + t;
              };
              clocks.set(v, sample);
              v.addEventListener('timeupdate', sample);
            }
            const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null;
            return {
              w: v.videoWidth,
              h: v.videoHeight,
              sec: Number(v.currentTime.toFixed(3)),
              elapsedSec: Number(clocks.get(v)().toFixed(3)),
              paused: v.paused,
              totalFrames: q ? q.totalVideoFrames : 0,
              droppedFrames: q ? q.droppedVideoFrames : 0,
              ready: v.readyState,
            };
          }), videoClocks
      );

    let firstVideos = null;
    for (let i = 0; i < 40; i++) {
      const vids = await readShadowVideos();
      if (vids.length === 3 && vids.every((v) => !v.paused && v.w === 1920 && v.h === 1080 && v.sec > 0.3)) {
        firstVideos = vids;
        break;
      }
      await audWin.waitForTimeout(250);
    }
    assert.ok(firstVideos, 'Expected 3x 1920x1080 Shadow DOM videos playing (>0.3s)');

    // Open both frosted-glass popups and wait for entrance animations to settle so both visible plates have computed blur(...)
    await audWin.locator('button[title="Open stack"]').first().click();
    await audWin.waitForFunction(
      () => {
        const anchors = [...document.querySelectorAll('.ds-popup-anchor')];
        if (anchors.length !== 2) return false;
        return anchors.every((o) => {
          const plate = o.querySelector('.ds-popup-plate');
          if (!plate) return false;
          const cs = getComputedStyle(plate);
          const bf = cs.backdropFilter || plate.style.backdropFilter || '';
          return bf.includes('blur') && Number(cs.opacity || '1') >= 0.95;
        });
      },
      null,
      { timeout: 6000 }
    );

    const popupPlates = await audWin.evaluate(() =>
      [...document.querySelectorAll('.ds-popup-anchor')].map((o) => {
        const plate = o.querySelector('.ds-popup-plate');
        const cs = plate ? getComputedStyle(plate) : null;
        const page = [...o.querySelectorAll('div')]
          .map((d) => d.shadowRoot?.querySelector('[data-screen]')?.dataset.screen)
          .find(Boolean);
        return {
          page: page || null,
          inlineBackdropFilter: plate?.style.backdropFilter || 'none',
          computedBackdropFilter: cs?.backdropFilter || 'none',
          opacity: cs?.opacity || null,
          visibility: cs?.visibility || null,
        };
      })
    );
    assert.equal(popupPlates.length, 2, 'Expected 2 open popup windows');
    assert.ok(
      popupPlates.every((pItem) => pItem.computedBackdropFilter.includes('blur')),
      `Expected both popups to have computed frosted-glass blur: ${JSON.stringify(popupPlates)}`
    );

    // Measure 90 animation frames while 3x1080p + 2x frosted-glass popups run concurrently
    const frameIntervals = await audWin.evaluate(
      () =>
        new Promise((resolve) => {
          const samples = [];
          let prev = performance.now();
          let count = 0;
          function step(now) {
            samples.push(now - prev);
            prev = now;
            count++;
            if (count >= 90) resolve(samples);
            else requestAnimationFrame(step);
          }
          requestAnimationFrame(step);
        })
    );

    await audWin.waitForTimeout(2000);
    const afterVideos = await readShadowVideos();
    await videoClocks.dispose().catch(() => {});
    assert.ok(
      afterVideos.length === 3 &&
        afterVideos.every(
          (v, idx) =>
            !v.paused &&
            v.w === 1920 &&
            v.h === 1080 &&
            v.elapsedSec >= firstVideos[idx].elapsedSec + 1.5 &&
            v.totalFrames - v.droppedFrames > firstVideos[idx].totalFrames - firstVideos[idx].droppedFrames
        ),
      `Expected all 3x 1080p videos to advance >=1.5s with effective frames: before=${JSON.stringify(firstVideos)}, after=${JSON.stringify(afterVideos)}`
    );

    const audMetrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics());
    const audWorkingSetMB = Number(
      audMetrics.reduce((sum, m) => sum + (m.memory?.workingSetSize || 0) / 1024, 0).toFixed(1)
    );

    report.video3x1080pWith2GlassPopups = {
      usedFfmpeg1080p: Boolean(video1080Buf),
      glassPopupCount: popupPlates.length,
      popupPlates,
      frameIntervals: summarize(frameIntervals),
      workingSetMB: audWorkingSetMB,
      firstVideos,
      afterVideos,
    };

    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(outDir, 'real-stress-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(outDir, 'real-stress-report.json'), JSON.stringify(report, null, 2));
    console.error('[RealStress] Failed:', report.error);
    process.exitCode = 1;
  } finally {
    await safeCloseApp(app);
    if (app && ticket) storage.ended(ticket,app.process().exitCode,app.process().signalCode);
    if (!managed) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

run();
