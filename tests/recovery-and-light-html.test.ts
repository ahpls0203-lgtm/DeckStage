import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPage } from '../apps/desktop/src/main/decode-media.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compilePopupChrome, createEmptyProject, type DeckProject, type PopupItem, type SlideScene } from '../packages/project/src/index.js';
import { PlaybackEngine } from '../packages/playback/src/index.js';
import { RecoveryStore } from '../apps/desktop/src/main/recovery-store.js';
import { LiveRecoveryCoordinator } from '../apps/desktop/src/main/live-recovery-coordinator.js';
import { publishLightSingleHtml } from '../apps/desktop/src/main/publisher.js';

function makeSlide(id: string, title: string): SlideScene {
  return {
    sceneId: id,
    sourceId: 'src_1',
    title,
    identity: { contentHash: id, originalSlideNumber: 1 },
    width: 1280,
    height: 720,
    html: `<div class="pp-slide" data-label="${title}">${title}</div>`,
    css: '',
    mediaSlots: [],
    fonts: [],
    missingFonts: [],
    elementAnchors: [],
    diagnostics: [],
  };
}

function makeTwoSlideProject(name: string): DeckProject {
  const p = createEmptyProject(name);
  p.scenes.M = makeSlide('M', 'Main M');
  p.scenes.Z = makeSlide('Z', 'Main Z');
  p.mainOrder = ['M', 'Z'];
  p.homeSceneId = 'M';
  return p;
}

describe('P1 RecoveryStore & Light Single-HTML Regression Suite', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('P1-1: live presentation snapshot at Z is NEVER shadowed by an older edit base at M', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-live-'));
    tempDirs.push(dir);
    const store = new RecoveryStore(dir);
    const proj = makeTwoSlideProject('现场演练');

    // 1. Save edit base at M
    const baseRes = await store.saveBase(proj, 'M');
    expect(baseRes.ok).toBe(true);

    // 2. Advance live engine to Z and write live snapshot with a strictly newer timestamp
    const engine = new PlaybackEngine(proj);
    engine.dispatch({ type: 'nav-goto', sceneId: 'Z' });
    const snap = engine.exportRecoverySnapshot();
    snap.savedAt = new Date(Date.now() + 2000).toISOString();
    const liveRes = await store.saveLiveSnapshot(proj, snap);
    expect(liveRes.ok).toBe(true);

    // 3. checkRecovery MUST return the live snapshot at Z with playbackSnapshot populated
    const rec = await store.checkRecovery();
    expect(rec.available).toBe(true);
    expect(rec.source).toBe('live');
    expect(rec.lastMainSceneId).toBe('Z');
    expect(rec.playbackSnapshot?.currentMainSceneId).toBe('Z');
    engine.destroy();
  });

  it('P1-2: WAL repairs a torn trailing fragment before appending so confirmed writes are NEVER lost', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-wal-'));
    tempDirs.push(dir);
    const store = new RecoveryStore(dir);
    const proj = makeTwoSlideProject('初始工程');

    expect((await store.saveBase(proj, 'M')).ok).toBe(true);

    const { sources: _s, scenes: _sc, sourceStyles: _ss, ...patch1 } = {
      ...proj,
      name: 'well-formed 1',
    };
    expect((await store.saveDelta(patch1, 'M')).ok).toBe(true);

    // Inject torn trailing JSON fragment WITHOUT trailing newline (simulating hard power loss)
    fs.appendFileSync(store.getWalPath(), '{"seq":99,"savedAt":"2026-12-10T00:00:00Z","patch":{"projectId":"' + proj.projectId + '","name":"torn', 'utf8');

    // Reading before next write must still recover 'well-formed 1'
    const afterTorn = await store.checkRecovery();
    expect(afterTorn.available).toBe(true);
    expect(afterTorn.project?.name).toBe('well-formed 1');

    // Now append a new valid patch: must repair torn tail first, return ok:true, and immediately replay 'repaired 2'!
    const { sources: _s2, scenes: _sc2, sourceStyles: _ss2, ...patch2 } = {
      ...proj,
      name: 'repaired 2',
    };
    const receipt = await store.saveDelta(patch2, 'Z');
    expect(receipt.ok).toBe(true);

    const afterRepair = await store.checkRecovery();
    expect(afterRepair.available).toBe(true);
    expect(afterRepair.project?.name).toBe('repaired 2');
    expect(afterRepair.lastMainSceneId).toBe('Z');
  });

  it('P1-3: Light Single-HTML closes non-retained drill-down child on internal page switch AND cascades on parent close', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-light-drill-'));
    tempDirs.push(dir);

    const p = createEmptyProject('轻单页下钻回归');
    p.scenes.M = makeSlide('M', 'Main');
    p.scenes.A = makeSlide('A', 'PopupPageA');
    p.scenes.B = makeSlide('B', 'PopupPageB');
    p.scenes.C = makeSlide('C', 'PopupPageC');
    p.scenes.D = makeSlide('D', 'DelayedSiblingD');
    p.scenes.E = makeSlide('E', 'ChildDrillE');
    p.mainOrder = ['M'];
    p.homeSceneId = 'M';

    p.hotspots.hs_open_parent = {
      hotspotId: 'hs_open_parent',
      hostSceneId: 'M',
      label: '打开父窗',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_parent' },
      disabled: false,
    };
    p.hotspots.hs_open_child = {
      hotspotId: 'hs_open_child',
      hostSceneId: 'A',
      label: '打开子窗E',
      rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_child' },
      disabled: false,
    };

    p.popupGroups.grp_parent = {
      groupId: 'grp_parent',
      hotspotId: 'hs_open_parent',
      name: '父弹窗组',
      items: [
        {
          itemId: 'win_main',
          sceneId: 'A',
          label: '主弹窗',
          stageRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.5,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'glass-reveal',
          exitEffect: 'fade',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
          pages: [
            { pageId: 'pa', sceneId: 'A', label: 'A' },
            { pageId: 'pb', sceneId: 'B', label: 'B' },
            { pageId: 'pc', sceneId: 'C', label: 'C' },
          ],
          pageSwitchMode: 'manual',
          pageIntervalMs: 5000,
          pageTransitionEffect: 'fade',
        },
        {
          itemId: 'win_delayed',
          sceneId: 'D',
          label: '延时窗D',
          stageRect: { x: 0.65, y: 0.1, width: 0.25, height: 0.4 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.5,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'glass-reveal',
          exitEffect: 'fade',
          retainAcrossPages: false,
          cue: { type: 'afterDelay', base: 'group', delayMs: 5000 },
          replaceItemIds: [],
        },
      ],
    };

    p.popupGroups.grp_child = {
      groupId: 'grp_child',
      hotspotId: 'hs_open_child',
      name: '下钻子窗E',
      items: [
        {
          itemId: 'win_e',
          sceneId: 'E',
          label: '子窗E',
          stageRect: { x: 0.3, y: 0.3, width: 0.4, height: 0.4 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.5,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'glass-reveal',
          exitEffect: 'fade',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
        },
      ],
    };

    const htmlPath = path.join(dir, 'light-drill.html');
    await publishLightSingleHtml(p, htmlPath);
    const html = fs.readFileSync(htmlPath, 'utf8');
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).toBeTruthy();

    // 直接双击件进入同一 Chromium 放映组件，以实窗和超过延时的实钟核对级联关闭。
    const [result] = await runPage<string[][]>(dir,htmlPath,[`
      (async()=>{
        const buttons = s => [...document.querySelectorAll(s)];
        const click = (selector,index=0) => buttons(selector)[index].click();
        const observed=[];
        async function record(ms=460) {
          await new Promise(r=>setTimeout(r,ms));
          observed.push(buttons('.ds-popup-anchor').map(el=>{
            // 同步交接期间，旧层在下，新页插在最后。无窗口检查页可能尚未触发旧层退出动画。
            const host=[...el.querySelectorAll('*')].filter(e=>e.shadowRoot).at(-1);
            return host.shadowRoot.querySelector('.pp-slide').textContent;
          }));
        }
        click('#start');
        if (buttons('.ds-audience-hotspot').length!==1) throw Error('主页面热区数量错误');
        click('.ds-audience-hotspot');
        await record();
        click('.ds-popup-anchor .ds-audience-hotspot[title="点击交互"]');
        await record();
        click('.ds-popup-page-ring',1);
        await record();
        click('.ds-popup-page-ring');
        await record();
        click('.ds-popup-anchor .ds-audience-hotspot[title="点击交互"]');
        await record();
        click('.ds-popup-close-small');
        await record(680);
        await record(2800);
        return observed;
      })()
    `]);
    expect(result).toEqual([
      ['PopupPageA'],['PopupPageA','ChildDrillE'],['PopupPageB'],['PopupPageA'],
      ['PopupPageA','ChildDrillE'],[],[],
    ]);
  });

  it('v1.5.2 Batch1-1: edit draft newer than live snapshot NEVER hides liveShow; both candidates returned independently with scoped clear', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-dual-'));
    tempDirs.push(dir);
    const store = new RecoveryStore(dir);
    const proj = makeTwoSlideProject('年度汇报');

    // 1. Live snapshot saved at Z at t0
    const engine = new PlaybackEngine(proj);
    engine.dispatch({ type: 'nav-goto', sceneId: 'Z' });
    const snap = engine.exportRecoverySnapshot();
    snap.savedAt = new Date(Date.now() - 5000).toISOString();
    expect((await store.saveLiveSnapshot(proj, snap)).ok).toBe(true);
    engine.destroy();

    // 2. Newer edit draft saved at M at t0 + 5s
    const editedProj = { ...proj, updatedAt: new Date(Date.now() + 2000).toISOString() };
    expect((await store.saveBase(editedProj, 'M')).ok).toBe(true);

    // 3. checkRecovery MUST expose BOTH editDraft (M) AND liveShow (Z) independently
    const rec = await store.checkRecovery();
    expect(rec.available).toBe(true);
    expect(rec.editDraft).toBeDefined();
    expect(rec.liveShow).toBeDefined();
    expect(rec.editDraft?.projectName).toBe('年度汇报');
    expect(rec.editDraft?.lastMainSceneId).toBe('M');
    expect(rec.editDraft?.lastMainSceneTitle).toBe('Main M');
    expect(rec.liveShow?.projectName).toBe('年度汇报');
    expect(rec.liveShow?.lastMainSceneId).toBe('Z');
    expect(rec.liveShow?.lastMainSceneTitle).toBe('Main Z');
    expect(rec.liveShow?.playbackSnapshot?.currentMainSceneId).toBe('Z');

    // 4. Clearing edit draft MUST NOT delete liveShow
    await store.clearScope('edit');
    const afterClearEdit = await store.checkRecovery();
    expect(afterClearEdit.available).toBe(true);
    expect(afterClearEdit.editDraft).toBeNull();
    expect(afterClearEdit.liveShow?.lastMainSceneId).toBe('Z');

    // 5. Clearing liveShow leaves no recovery candidates
    await store.clearScope('live');
    const afterClearAll = await store.checkRecovery();
    expect(afterClearAll.available).toBe(false);
  });

  it('v1.5.2 Batch1-2: strict projectId and projectRevision isolation prevents cross-project or cross-revision mixing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-iso-'));
    tempDirs.push(dir);
    const store = new RecoveryStore(dir);

    const projA = makeTwoSlideProject('工程A');
    const projB = makeTwoSlideProject('工程B');
    projA.activeRevision = 3;
    projB.activeRevision = 7;

    // Save live snapshot for Project A at Z
    const engineA = new PlaybackEngine(projA);
    engineA.dispatch({ type: 'nav-goto', sceneId: 'Z' });
    const snapA = engineA.exportRecoverySnapshot();
    expect((await store.saveLiveSnapshot(projA, snapA)).ok).toBe(true);
    engineA.destroy();

    // Save edit draft for Project B at M
    expect((await store.saveBase(projB, 'M')).ok).toBe(true);

    const rec = await store.checkRecovery();
    expect(rec.available).toBe(true);
    expect(rec.liveShow?.projectId).toBe(projA.projectId);
    expect(rec.liveShow?.projectName).toBe('工程A');
    expect(rec.liveShow?.project?.projectId).toBe(projA.projectId);
    expect(rec.liveShow?.projectRevision).toBe(3);

    expect(rec.editDraft?.projectId).toBe(projB.projectId);
    expect(rec.editDraft?.projectName).toBe('工程B');
    expect(rec.editDraft?.project?.projectId).toBe(projB.projectId);
    expect(rec.editDraft?.projectRevision).toBe(7);

    // Tamper live file to claim projectId of A while embedding project B -> MUST be rejected (no mixing)
    const livePath = store.getLiveSnapshotPath();
    const rawLive = JSON.parse(fs.readFileSync(livePath, 'utf8'));
    rawLive.projectId = projA.projectId;
    rawLive.project = projB;
    fs.writeFileSync(livePath, JSON.stringify(rawLive), 'utf8');

    const afterTamper = await store.checkRecovery();
    expect(afterTamper.available).toBe(true);
    expect(afterTamper.liveShow).toBeNull();
    expect(afterTamper.editDraft?.projectId).toBe(projB.projectId);
  });

  it('v1.5.2 Batch1-3: migrates legacy deckstage-recovery.json (both edit-only and live-snapshot formats)', async () => {
    // Subcase 1: legacy edit-only
    const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-leg1-'));
    tempDirs.push(dir1);
    const proj1 = makeTwoSlideProject('旧版编辑工程');
    fs.writeFileSync(
      path.join(dir1, 'deckstage-recovery.json'),
      JSON.stringify({
        savedAt: '2026-12-09T10:00:00.000Z',
        project: proj1,
        lastMainSceneId: 'M',
      }),
      'utf8'
    );
    const store1 = new RecoveryStore(dir1);
    const rec1 = await store1.checkRecovery();
    expect(rec1.available).toBe(true);
    expect(rec1.editDraft?.projectName).toBe('旧版编辑工程');
    expect(rec1.editDraft?.lastMainSceneId).toBe('M');
    expect(rec1.liveShow).toBeNull();

    // Subcase 2: legacy with playbackSnapshot
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-rec-leg2-'));
    tempDirs.push(dir2);
    const proj2 = makeTwoSlideProject('旧版现场工程');
    const eng = new PlaybackEngine(proj2);
    eng.dispatch({ type: 'nav-goto', sceneId: 'Z' });
    const snap = eng.exportRecoverySnapshot();
    eng.destroy();
    fs.writeFileSync(
      path.join(dir2, 'deckstage-recovery.json'),
      JSON.stringify({
        savedAt: '2026-12-09T11:00:00.000Z',
        project: proj2,
        lastMainSceneId: 'Z',
        playbackSnapshot: snap,
      }),
      'utf8'
    );
    const store2 = new RecoveryStore(dir2);
    const rec2 = await store2.checkRecovery();
    expect(rec2.available).toBe(true);
    expect(rec2.liveShow?.projectName).toBe('旧版现场工程');
    expect(rec2.liveShow?.lastMainSceneId).toBe('Z');
    expect(rec2.liveShow?.playbackSnapshot?.currentMainSceneId).toBe('Z');
  });

  it('v1.5.2 Batch1-4: frosted-glass keeps default 8px protection and supports opt-in solidFallbackOnHeavyLoad', () => {
    const baseItem: PopupItem = {
      itemId: 'fg1',
      sceneId: 'M',
      label: '磨砂窗',
      stageRect: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
      fitMode: 'contain',
      backgroundMode: 'clear',
      glassIntensity: 0.5,
      lowerVideoPolicy: 'continue',
      playEndMode: 'hold',
      enterEffect: 'fade',
      exitEffect: 'fade',
      retainAcrossPages: false,
      cue: { type: 'immediate', base: 'group', delayMs: 0 },
      replaceItemIds: [],
      surface: {
        mode: 'frosted-glass',
        blurPx: 20,
        tintOpacity: 0.35,
        tintMode: 'auto',
        solidFallbackOnHeavyLoad: false,
      },
    };

    // Default under 3-video + 2-frosted heavy load: stays frosted with <= 8px protection
    const defaultHeavy = compilePopupChrome(baseItem, 500, 320, undefined, {
      concurrentVideos: 3,
      frostedCardCount: 2,
      cardIndex: 0,
      gpuHardwareCompositing: true,
    });
    expect(defaultHeavy.isFrosted).toBe(true);
    expect(defaultHeavy.blurPx).toBe(8);
    expect(defaultHeavy.plateRgba).toContain('rgba(');

    // Opt-in solidFallbackOnHeavyLoad under heavy load: solid high-contrast plate with blurPx=0 while preserving content/hit semantics
    const optInItem: PopupItem = {
      ...baseItem,
      surface: { ...baseItem.surface!, solidFallbackOnHeavyLoad: true },
    };
    const optInHeavy = compilePopupChrome(optInItem, 500, 320, undefined, {
      concurrentVideos: 3,
      frostedCardCount: 2,
      cardIndex: 0,
      gpuHardwareCompositing: true,
    });
    expect(optInHeavy.isFrosted).toBe(true);
    expect(optInHeavy.blurPx).toBe(0);
    expect(optInHeavy.plateRgba).toBe('rgba(15, 23, 42, 0.94)');
    expect(optInHeavy.stripCss).toContain('.pp-slide');

    // Opt-in under light load (0 videos, 1 card): stays frosted at requested 20px
    const optInLight = compilePopupChrome(optInItem, 500, 320, undefined, {
      concurrentVideos: 0,
      frostedCardCount: 1,
      cardIndex: 0,
      gpuHardwareCompositing: true,
    });
    expect(optInLight.isFrosted).toBe(true);
    expect(optInLight.blurPx).toBe(20);
  });

  it('v1.5.4 #1: continuous 350ms media reporting over 8.4s writes deckstage-live-snapshot.json on a bounded interval and survives abrupt crash without normal exit for both main & popup media', async () => {
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-v154-crash-'));
    tempDirs.push(dir);
    const store = new RecoveryStore(dir);

    const proj = makeTwoSlideProject('中断恢复压测');
    proj.scenes.pop1 = makeSlide('pop1', '视频弹窗');
    proj.scenes.Z.mediaSlots = [
      {
        slotId: 'slot_main',
        assetId: 'asset_main_mp4',
        partPath: 'ppt/media/media1.mp4',
        kind: 'video',
        mimeType: 'video/mp4',
        autoPlay: true,
        loop: false,
        muted: false,
        volume: 0.4,
        trimInMs: 0,
      },
    ];
    proj.scenes.pop1.mediaSlots = [
      {
        slotId: 'slot_pop',
        assetId: 'asset_pop_mp4',
        partPath: 'ppt/media/media2.mp4',
        kind: 'video',
        mimeType: 'video/mp4',
        autoPlay: true,
        loop: false,
        muted: false,
        volume: 0.7,
        trimInMs: 0,
      },
    ];
    proj.hotspots.hs_pop = {
      hotspotId: 'hs_pop',
      hostSceneId: 'Z',
      label: '开视频弹窗',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_vid' },
      disabled: false,
    };
    proj.popupGroups.grp_vid = {
      groupId: 'grp_vid',
      hotspotId: 'hs_pop',
      name: '视频弹窗组',
      items: [
        {
          itemId: 'i1',
          sceneId: 'pop1',
          label: '弹窗视频',
          stageRect: { x: 0.45, y: 0.15, width: 0.45, height: 0.45 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.5,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'hero-zoom',
          exitEffect: 'fade',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
          pages: [{ pageId: 'p1', sceneId: 'pop1', label: '弹窗视频' }],
          pageSwitchMode: 'manual',
          pageIntervalMs: 5000,
          pageTransition: 'fade',
        },
      ],
    };

    // Save edit draft at M first (matching empty-profile repro)
    expect((await store.saveBase(proj, 'M')).ok).toBe(true);

    const engine = new PlaybackEngine(proj);
    engine.dispatch({ type: 'nav-goto', sceneId: 'Z' });

    let writeCount = 0;
    let lastPersistPromise: Promise<unknown> = Promise.resolve();
    const coordinator = new LiveRecoveryCoordinator({
      persist: async (portable, snapshot) => {
        writeCount += 1;
        const p = store.saveLiveSnapshot(portable, snapshot);
        lastPersistPromise = p;
        return p;
      },
      stateDebounceMs: 600,
      mediaIntervalMs: 1500,
      maxWaitMs: 1500,
    });

    const audienceSender = { id: 'audience-win-1' };
    coordinator.beginSession({
      audienceSender,
      portableProject: proj,
      exportSnapshot: (mediaStates) => engine.exportRecoverySnapshot(undefined, mediaStates),
    });

    // Simulate continuous 350ms timeupdate ticks over 8.4s (24 ticks), opening popup at ~2.1s
    let popupGid = '';
    for (let tick = 1; tick <= 24; tick += 1) {
      await vi.advanceTimersByTimeAsync(350);
      await lastPersistPromise;
      const elapsedSec = (tick * 350) / 1000;
      if (tick === 6) {
        engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_pop' });
        popupGid = engine.getState().activeGroups[0].runtimeInstanceId;
        coordinator.notifyPlaybackStateChanged();
      }
      const mediaPayload: Record<string, { currentTime: number; paused: boolean; ended: boolean }> = {
        'main:Z:slot_main': { currentTime: Number(elapsedSec.toFixed(2)), paused: false, ended: false },
      };
      if (popupGid) {
        mediaPayload[`${popupGid}:i1:pop1:slot_pop`] = {
          currentTime: Number((elapsedSec - 2.1).toFixed(2)),
          paused: false,
          ended: false,
        };
      }
      expect(coordinator.reportMediaStates(audienceSender, mediaPayload)).toBe(true);

      // Mid-playback check at ~2.8s: live snapshot file MUST already exist on disk!
      if (tick === 8) {
        await lastPersistPromise;
        expect(fs.existsSync(store.getLiveSnapshotPath())).toBe(true);
      }
    }
    await lastPersistPromise;

    // Bounded write frequency: never starved (0) and never spammed (24)
    expect(writeCount).toBeGreaterThanOrEqual(4);
    expect(writeCount).toBeLessThanOrEqual(7);

    // Simulate abrupt hard-kill / crash (DO NOT call coordinator.endSession()!)
    coordinator.abortForTest();
    engine.destroy();

    // Fresh process reopen with a brand-new RecoveryStore reading from disk
    const reopenedStore = new RecoveryStore(dir);
    const rec = await reopenedStore.checkRecovery();
    expect(rec.available).toBe(true);
    expect(rec.editDraft?.lastMainSceneId).toBe('M');
    expect(rec.liveShow?.lastMainSceneId).toBe('Z');
    const recoveredMedia = rec.liveShow?.playbackSnapshot?.mediaStates;
    expect(recoveredMedia).toBeDefined();
    expect(recoveredMedia!['main:Z:slot_main']?.currentTime).toBeGreaterThanOrEqual(6.0);
    expect(recoveredMedia![`${popupGid}:i1:pop1:slot_pop`]?.currentTime).toBeGreaterThanOrEqual(4.0);
  });

  it('v1.5.4 #2: binds media reports strictly to active audience window & session, clears stale state on switch/close, and performs at most one exit flush', async () => {
    vi.useFakeTimers();
    const proj = makeTwoSlideProject('会话隔离验证');
    const engine1 = new PlaybackEngine(proj);
    engine1.dispatch({ type: 'nav-goto', sceneId: 'Z' });

    const persisted: Array<{ sceneId: string; mediaKeys: string[] }> = [];
    const coordinator = new LiveRecoveryCoordinator({
      persist: async (_portable, snap) => {
        persisted.push({
          sceneId: snap.currentMainSceneId,
          mediaKeys: Object.keys(snap.mediaStates ?? {}),
        });
      },
      stateDebounceMs: 600,
      mediaIntervalMs: 1500,
      maxWaitMs: 1500,
    });

    const audience1 = { id: 'aud-1' };
    const presenter1 = { id: 'pres-1' };
    const audience2 = { id: 'aud-2' };

    coordinator.beginSession({
      audienceSender: audience1,
      portableProject: proj,
      exportSnapshot: (ms) => engine1.exportRecoverySnapshot(undefined, ms),
    });

    // Non-audience sender must be rejected
    expect(
      coordinator.reportMediaStates(presenter1, {
        'main:Z:slot_bad': { currentTime: 9.9, paused: false, ended: false },
      })
    ).toBe(false);

    // Active audience1 report accepted
    expect(
      coordinator.reportMediaStates(audience1, {
        'main:Z:slot_s1': { currentTime: 3.2, paused: false, ended: false },
      })
    ).toBe(true);

    // Advance 700ms -> initial flush completes; session is now clean
    await vi.advanceTimersByTimeAsync(700);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].mediaKeys).toEqual(['main:Z:slot_s1']);

    // Ending a clean session triggers ZERO extra writes
    await coordinator.endSession();
    expect(persisted).toHaveLength(1);
    expect(coordinator.getActiveMediaStates()).toEqual({});

    // Late report from closed audience1 is ignored
    expect(
      coordinator.reportMediaStates(audience1, {
        'main:Z:slot_stale': { currentTime: 8.8, paused: false, ended: false },
      })
    ).toBe(false);

    // Start Session 2 with audience2 -> stale audience1 reports rejected & Session 1 state never leaks
    const engine2 = new PlaybackEngine(proj);
    coordinator.beginSession({
      audienceSender: audience2,
      portableProject: proj,
      exportSnapshot: (ms) => engine2.exportRecoverySnapshot(undefined, ms),
    });
    expect(
      coordinator.reportMediaStates(audience1, {
        'main:Z:slot_leak': { currentTime: 5.5, paused: false, ended: false },
      })
    ).toBe(false);
    expect(
      coordinator.reportMediaStates(audience2, {
        'main:M:slot_s2': { currentTime: 1.4, paused: false, ended: false },
      })
    ).toBe(true);

    // Ending dirty Session 2 performs exactly ONE final exit flush with only Session 2's media
    await coordinator.endSession();
    expect(persisted).toHaveLength(2);
    expect(persisted[1]).toEqual({ sceneId: 'M', mediaKeys: ['main:M:slot_s2'] });

    engine1.destroy();
    engine2.destroy();
  });
});
