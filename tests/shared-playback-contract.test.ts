import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject, type DeckProject, type SlideScene } from '../packages/project/src/index.js';
import { PlaybackEngine } from '../packages/playback/src/index.js';

function makeScene(sceneId: string, title: string, hasVideo = false): SlideScene {
  return {
    sceneId,
    sourceId: 'src_contract',
    identity: {
      originalSlideNumber: 1,
      contentHash: `hash_${sceneId}`,
    },
    title,
    width: 1280,
    height: 720,
    html: `<div class="slide">${title}</div>`,
    css: '',
    fonts: [],
    missingFonts: [],
    diagnostics: [],
    mediaSlots: hasVideo
      ? [
          {
            slotId: `vid_${sceneId}`,
            partPath: `ppt/media/${sceneId}.mp4`,
            assetId: `asset_${sceneId}`,
            kind: 'video',
            mimeType: 'video/mp4',
            crc32: 'deadbeef',
            byteLength: 1024,
            trimInMs: 0,
            loop: false,
            muted: false,
            volume: 0.4,
            autoPlay: true,
          },
        ]
      : [],
    elementAnchors: [],
  };
}

function buildContractProject(): DeckProject {
  const project = createEmptyProject('Stage 3 Playback Contract Project');
  const s1 = makeScene('s1', 'Main 1', true);
  const s2 = makeScene('s2', 'Main 2');
  const pA = makeScene('pA', 'Popup A');
  const pB = makeScene('pB', 'Popup B');
  const pC = makeScene('pC', 'Popup C');
  const pD = makeScene('pD', 'Drilldown D');
  const pK = makeScene('pK', 'Retained K');

  for (const s of [s1, s2, pA, pB, pC, pD, pK]) {
    project.scenes[s.sceneId] = s;
  }
  project.mainOrder = ['s1', 's2'];
  project.homeSceneId = 's1';

  project.hotspots['hs_g1'] = {
    hotspotId: 'hs_g1',
    hostSceneId: 's1',
    label: 'Group 1',
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    anchorMode: 'fixed',
    action: { type: 'popup-group', groupId: 'g1' },
    disabled: false,
  };
  project.popupGroups['g1'] = {
    groupId: 'g1',
    hotspotId: 'hs_g1',
    name: 'Group 1',
    items: [
      {
        itemId: 'iA',
        sceneId: 'pA',
        pages: [
          { pageId: 'pg1', sceneId: 'pA', label: 'Page 1' },
          { pageId: 'pg2', sceneId: 'pB', label: 'Page 2' },
        ],
        pageSwitchMode: 'auto',
        pageIntervalMs: 2000,
        pageTransition: 'fade',
        label: 'Window A',
        stageRect: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.6,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'hero-zoom',
        exitEffect: 'fade',
        retainAcrossPages: false,
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
        replaceItemIds: [],
      },
      {
        itemId: 'iB',
        sceneId: 'pB',
        pages: [],
        pageSwitchMode: 'manual',
        pageIntervalMs: 4000,
        pageTransition: 'fade',
        label: 'Window B',
        stageRect: { x: 0.52, y: 0.1, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'glass',
        glassIntensity: 0.7,
        lowerVideoPolicy: 'pause',
        playEndMode: 'hold',
        enterEffect: 'glass-reveal',
        exitEffect: 'fade',
        retainAcrossPages: false,
        cue: { type: 'afterDelay', base: 'group', delayMs: 1000 },
        replaceItemIds: [],
      },
      {
        itemId: 'iK',
        sceneId: 'pK',
        pages: [],
        pageSwitchMode: 'manual',
        pageIntervalMs: 4000,
        pageTransition: 'fade',
        label: 'Retained K',
        stageRect: { x: 0.1, y: 0.55, width: 0.35, height: 0.35 },
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.6,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'hero-zoom',
        exitEffect: 'fade',
        retainAcrossPages: true,
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
        replaceItemIds: [],
      },
    ],
  };

  project.hotspots['hs_drill'] = {
    hotspotId: 'hs_drill',
    hostSceneId: 'pA',
    label: 'Drill D',
    rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
    anchorMode: 'fixed',
    action: { type: 'popup-group', groupId: 'g_drill' },
    disabled: false,
  };
  project.popupGroups['g_drill'] = {
    groupId: 'g_drill',
    hotspotId: 'hs_drill',
    name: 'Drill Group',
    items: [
      {
        itemId: 'iD',
        sceneId: 'pD',
        pages: [],
        pageSwitchMode: 'manual',
        pageIntervalMs: 4000,
        pageTransition: 'fade',
        label: 'Drilldown D',
        stageRect: { x: 0.25, y: 0.25, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.6,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'hero-zoom',
        exitEffect: 'fade',
        retainAcrossPages: false,
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
        replaceItemIds: [],
      },
    ],
  };

  return project;
}

function getVisibleItemIds(engine: PlaybackEngine): string[] {
  return engine
    .getState()
    .activeGroups.filter((g) => !g.closing)
    .flatMap((g) => g.items.filter((i) => i.status === 'visible').map((i) => i.itemId))
    .sort();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Stage 3 Shared Playback Contract Suite (Locked Before Implementation Replacement)', () => {
  it('Contract 1: immediate + afterDelay cues, glass blocking & lowerVideoPolicy per visible window', () => {
    vi.useFakeTimers();
    const project = buildContractProject();
    const engine = new PlaybackEngine(project);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_g1' });

    // Immediately: A (clear, continue) and K (clear, continue) are visible; B (glass, pause) is waiting
    let st = engine.getState();
    expect(getVisibleItemIds(engine)).toEqual(['iA', 'iK']);
    expect(st.pausedVideoLayers.includes('main')).toBe(false);
    expect(st.topmostGlassGroupId).toBeNull();

    // After 1000ms: B (glass, pause) becomes visible -> main video paused & glass mask active
    vi.advanceTimersByTime(1050);
    st = engine.getState();
    expect(getVisibleItemIds(engine)).toEqual(['iA', 'iB', 'iK']);
    expect(st.pausedVideoLayers.includes('main')).toBe(true);
    expect(st.topmostGlassGroupId).not.toBeNull();

    // Close B -> clear base clickable & lower video continues again
    const grp1 = st.activeGroups.find((g) => g.groupId === 'g1')!;
    engine.dispatch({ type: 'close-popup-item', runtimeInstanceId: grp1.runtimeInstanceId, itemId: 'iB' });
    vi.advanceTimersByTime(350);
    st = engine.getState();
    expect(getVisibleItemIds(engine)).toEqual(['iA', 'iK']);
    expect(st.pausedVideoLayers.includes('main')).toBe(false);
    expect(st.topmostGlassGroupId).toBeNull();
    engine.destroy();
  });

  it('Contract 2: mixed retainAcrossPages clears non-retained parent & its drilldown child while preserving retained sibling', () => {
    vi.useFakeTimers();
    const project = buildContractProject();
    const engine = new PlaybackEngine(project);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_g1' });

    const grp1 = engine.getState().activeGroups.find((g) => g.groupId === 'g1')!;
    engine.dispatch({
      type: 'trigger-hotspot',
      hostInstanceId: `${grp1.runtimeInstanceId}:iA`,
      hotspotId: 'hs_drill',
    });
    expect(getVisibleItemIds(engine)).toEqual(['iA', 'iD', 'iK']);

    // Turn page to Main 2 -> iA and drilldown iD MUST clear, iK MUST remain!
    engine.dispatch({ type: 'nav-next' });
    vi.advanceTimersByTime(400);
    const afterTurn = engine.getState();
    expect(afterTurn.currentMainSceneId).toBe('s2');
    expect(getVisibleItemIds(engine)).toEqual(['iK']);
    engine.destroy();
  });

  it('Contract 3: two-tier internal pages auto-advance, pause at last page, and lock/reset via page circle', () => {
    vi.useFakeTimers();
    const project = buildContractProject();
    const engine = new PlaybackEngine(project);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_g1' });

    const grp1 = engine.getState().activeGroups.find((g) => g.groupId === 'g1')!;
    const itemA = grp1.items.find((i) => i.itemId === 'iA')!;
    expect(itemA.activePageIndex).toBe(0);
    expect(itemA.pagePinned).toBe(false);

    // Advance 2000ms -> moves to page 2 (index 1) and stops at last page
    vi.advanceTimersByTime(2050);
    const updatedA = engine.getState().activeGroups.find((g) => g.groupId === 'g1')!.items.find((i) => i.itemId === 'iA')!;
    expect(updatedA.activePageIndex).toBe(1);

    // 末页没有自动下一页。点当前圈仍停在末页且不可固定。
    engine.dispatch({
      type: 'switch-popup-page',
      runtimeInstanceId: grp1.runtimeInstanceId,
      itemId: 'iA',
      targetPageIndex: 1,
      source: 'circle',
    });
    const pinnedA = engine.getState().activeGroups.find((g) => g.groupId === 'g1')!.items.find((i) => i.itemId === 'iA')!;
    expect(pinnedA.pagePinned).toBe(false);
    expect(pinnedA.activePageIndex).toBe(1);
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: grp1.runtimeInstanceId,
      itemId: 'iA', targetPageIndex: 0, source: 'circle' });
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: grp1.runtimeInstanceId,
      itemId: 'iA', targetPageIndex: 0, source: 'circle' });
    expect(engine.getState().activeGroups[0].items[0].pagePinned).toBe(true);
    engine.destroy();
  });

  it('Contract 4: manually closed delayed window stays replaced and NEVER resurrects after recovery & resume', () => {
    vi.useFakeTimers();
    const project = buildContractProject();
    const engine1 = new PlaybackEngine(project);
    engine1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_g1' });
    vi.advanceTimersByTime(1050);

    const grp1 = engine1.getState().activeGroups.find((g) => g.groupId === 'g1')!;
    engine1.dispatch({ type: 'close-popup-item', runtimeInstanceId: grp1.runtimeInstanceId, itemId: 'iB' });
    vi.advanceTimersByTime(350);
    const snapshot = engine1.exportRecoverySnapshot();
    engine1.destroy();

    const engine2 = new PlaybackEngine(project);
    engine2.dispatch({ type: 'restore-snapshot', snapshot, pauseOnRestore: true });
    expect(getVisibleItemIds(engine2)).toEqual(['iA', 'iK']);

    engine2.dispatch({ type: 'resume-from-recovery' });
    vi.advanceTimersByTime(2000);
    expect(getVisibleItemIds(engine2)).toEqual(['iA', 'iK']);
    engine2.destroy();
  });

  it('Contract 5: exact media timecode recovery pauses until explicit resume vs legacy fallback without timecodes', () => {
    const project = buildContractProject();
    const engine1 = new PlaybackEngine(project);
    const snapWithMedia = engine1.exportRecoverySnapshot(
      {},
      {
        'main:s1:vid_s1': { currentTime: 5.42, paused: false, ended: false },
      }
    );
    engine1.destroy();

    const engine2 = new PlaybackEngine(project);
    engine2.dispatch({ type: 'restore-snapshot', snapshot: snapWithMedia, pauseOnRestore: true });
    const restored = engine2.getState();
    expect(restored.awaitingRecoveryResume).toBe(true);
    expect(restored.pausedVideoLayers.includes('main')).toBe(true);
    expect(restored.recoveryMediaMode).toBe('exact');
    expect(restored.restoredMediaStates?.['main:s1:vid_s1']?.currentTime).toBeCloseTo(5.42, 2);

    engine2.dispatch({ type: 'resume-from-recovery' });
    expect(engine2.getState().awaitingRecoveryResume).toBe(false);
    expect(engine2.getState().pausedVideoLayers.includes('main')).toBe(false);
    engine2.destroy();

    // Legacy snapshot without mediaStates -> explicit fallback-start mode
    const legacySnap = { ...snapWithMedia, mediaStates: undefined };
    const engine3 = new PlaybackEngine(project);
    engine3.dispatch({ type: 'restore-snapshot', snapshot: legacySnap, pauseOnRestore: true });
    expect(engine3.getState().recoveryMediaMode).toBe('fallback-start');
    engine3.destroy();
  });
});
