import { trimEndpoint } from '../packages/ui/src/runtime/media-playback.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyProject, type DeckProject, type SlideScene } from '../packages/project/src/index.js';
import { PlaybackEngine } from '../packages/playback/src/index.js';
import {
  buildStableMediaKey,
  computeSafeSeekTarget,
  resolveRestoredMediaState,
} from '../packages/ui/src/components/SlideRenderer.js';

function makeSlide(id: string, title: string): SlideScene {
  return {
    sceneId: id,
    sourceId: 'src_1',
    title,
    identity: { contentHash: id, originalSlideNumber: 1 },
    width: 1280,
    height: 720,
    html: `<div>${title}</div>`,
    css: '',
    mediaSlots: [],
    fonts: [],
    missingFonts: [],
    elementAnchors: [],
    diagnostics: [],
  };
}

function buildTestDeck(): DeckProject {
  const p = createEmptyProject('放映测试');
  p.scenes = {
    main1: makeSlide('main1', '主1'),
    main2: makeSlide('main2', '主2'),
    pop1: makeSlide('pop1', '弹窗1'),
    pop2: makeSlide('pop2', '弹窗2'),
    pop3: makeSlide('pop3', '弹窗3'),
  };
  p.mainOrder = ['main1', 'main2'];
  p.homeSceneId = 'main1';

  p.hotspots.hs_group = {
    hotspotId: 'hs_group',
    hostSceneId: 'main1',
    label: '热区1',
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    anchorMode: 'fixed',
    action: { type: 'popup-group', groupId: 'grp_1' },
    disabled: false,
  };

  p.popupGroups.grp_1 = {
    groupId: 'grp_1',
    hotspotId: 'hs_group',
    name: '组合弹窗',
    items: [
      {
        itemId: 'i1',
        sceneId: 'pop1',
        label: '窗1',
        stageRect: { x: 0.05, y: 0.1, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.6,
        lowerVideoPolicy: 'pause',
        playEndMode: 'hold',
        enterEffect: 'hero-zoom',
        exitEffect: 'hero-zoom',
        retainAcrossPages: false,
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
        replaceItemIds: [],
      },
      {
        itemId: 'i2',
        sceneId: 'pop2',
        label: '窗2',
        stageRect: { x: 0.5, y: 0.1, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.6,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'glass-reveal',
        exitEffect: 'glass-reveal',
        retainAcrossPages: true,
        cue: { type: 'afterDelay', base: 'group', delayMs: 1500 },
        replaceItemIds: [],
      },
      {
        itemId: 'i3',
        sceneId: 'pop3',
        label: '窗3',
        stageRect: { x: 0.5, y: 0.52, width: 0.4, height: 0.4 },
        fitMode: 'contain',
        backgroundMode: 'glass',
        glassIntensity: 0.7,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'bottom-sheet',
        exitEffect: 'bottom-sheet',
        retainAcrossPages: false,
        cue: { type: 'afterMediaEnd', base: 'group', delayMs: 0, sourceItemId: 'i1' },
        replaceItemIds: ['i1'],
      },
    ],
  };

  return p;
}

// 正向用例必须有能与图元一一对应的视频和来源，原空媒体工程留作拒绝对照。
function buildVideoDeck(): DeckProject {
  const deck = buildTestDeck();
  const sourceId = 'src_1', assetId = 'video_1', partPath = 'ppt/media/video1.mp4', mimeType = 'video/mp4';
  deck.sources[sourceId] = {
    sourceId, revisionId: 'rev_1', fileName: '原稿.pptx', originalPath: '原稿.pptx', fileSize: 124678,
    mtimeMs: 0, importedAt: deck.createdAt, slideCount: 5, diagnostics: [],
    assets: { [assetId]: { assetId, partPath, mimeType, crc32: 337467570,
      uncompressedSize: 124678, compressedSize: 124678, compressionMethod: 0, localHeaderOffset: 0 } },
  };
  deck.scenes.pop1.html = '<div class="pp-media" data-layer="slide" data-spid="11" data-media="video"><video src="deckstage-media://video_1"></video></div>';
  deck.scenes.pop1.mediaSlots = [{
    slotId: 'slot_1', layer: 'slide', objectId: '11', partPath, assetId, kind: 'video', mimeType,
    trimInMs: 0, loop: false, muted: false, volume: 1, autoPlay: true,
  }];
  Object.assign(deck.popupGroups.grp_1.items[2].cue, {
    mediaSlotId: 'slot_1', sourcePageId: 'i1_p1', sourceSceneId: 'pop1',
  });
  return deck;
}

describe('@deckstage/playback', () => {
  it('1A 接管只停本窗，2A 留在本页按完整时长重计，末页停留且纯手动不启表', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const [a,b,c] = deck.popupGroups.grp_1.items;
    const pages = ['pop1','pop2','pop3'].map(sceneId => ({pageId:sceneId,sceneId,label:sceneId}));
    Object.assign(a,{pages,pageSwitchMode:'auto',pageIntervalMs:1200});
    Object.assign(b,{pages,pageSwitchMode:'auto',pageIntervalMs:1000,cue:a.cue});
    Object.assign(c,{pages,pageSwitchMode:'manual',cue:a.cue,replaceItemIds:[]});
    const engine = new PlaybackEngine(deck);
    engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'hs_group'});
    const group = () => engine.getState().activeGroups[0];
    const {runtimeInstanceId} = group();
    const click = (itemId:string,source:'hotspot'|'circle',targetPageIndex?:number) =>
      engine.dispatch({type:'switch-popup-page',runtimeInstanceId,itemId,source,delta:1,targetPageIndex});
    vi.advanceTimersByTime(900);
    click('i1','circle',0);
    expect(group().items[0]).toMatchObject({pagePinned:true,pageRemainingMs:300});
    click('i1','hotspot');
    click('i3','hotspot');
    click('i3','circle',1);
    vi.advanceTimersByTime(3000);
    const [taken,other,manual]=group().items;
    expect(taken).toMatchObject({activePageIndex:1,pageManualTakeover:true,pagePinned:false});
    expect(other.activePageIndex).toBe(2);
    expect(manual).toMatchObject({activePageIndex:1,pageManualTakeover:false,pagePinned:false});
    click('i3','circle',1);
    expect(group().items[2]).toMatchObject({activePageIndex:1,pagePinned:false,mediaRunId:manual.mediaRunId});
    click('i1','circle',1);
    expect(group().items[0]).toMatchObject({activePageIndex:1,pageManualTakeover:false,pagePinned:false,
      pageRemainingMs:1200,pageTransitionKey:taken.pageTransitionKey,mediaRunId:taken.mediaRunId});
    vi.advanceTimersByTime(1199);
    expect(group().items[0].activePageIndex).toBe(1);
    vi.advanceTimersByTime(1);
    expect(group().items[0].activePageIndex).toBe(2);
    click('i1','hotspot');
    expect(group().items[0].activePageIndex).toBe(0);
    engine.dispatch({type:'switch-popup-page',runtimeInstanceId,itemId:'i1',source:'hotspot',delta:-1});
    click('i1','circle',2);
    vi.advanceTimersByTime(5000);
    expect(group().items[0]).toMatchObject({activePageIndex:2,pagePinned:false,pageManualTakeover:false,pageRemainingMs:0});
    expect(group().items[2].activePageIndex).toBe(1);
    engine.destroy();
  });

  it('方框跨窗转移保持余时，圆圈独立，暂停期间的媒体结束仅放行一次', () => {
    vi.useFakeTimers();
    const deck=buildVideoDeck();
    const items=deck.popupGroups.grp_1.items;
    items[2].replaceItemIds=[];
    items.push({...items[0],itemId:'peer',pages:['pop2','pop3'].map(sceneId=>({sceneId,pageId:sceneId,label:sceneId})),
      pageSwitchMode:'auto',pageIntervalMs:1000});
    const engine=new PlaybackEngine(deck);
    engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'hs_group'});
    const group=()=>engine.getState().activeGroups[0];
    const {runtimeInstanceId}=group();
    const square=(sourceItemId:string,targetItemId=sourceItemId)=>
      engine.dispatch({type:'click-popup-square',runtimeInstanceId,sourceItemId,targetItemId});
    const circle=()=>engine.dispatch({type:'switch-popup-page',runtimeInstanceId,itemId:'peer',source:'circle',targetPageIndex:0});
    const clocks=()=>engine.getPresenterState().activeGroups[0].items;
    vi.advanceTimersByTime(750);
    expect(clocks()[1].delayDueAt).toBe(Date.now()+750);
    expect(clocks()[3].pageDueAt).toBe(Date.now()+250);
    expect(group().items[1]).not.toHaveProperty('delayDueAt');
    expect(group().items[3]).not.toHaveProperty('pageDueAt');
    square('i1');
    circle();
    expect(clocks()[1]).not.toHaveProperty('delayDueAt');
    expect(clocks()[3]).not.toHaveProperty('pageDueAt');
    expect(group()).toMatchObject({paused:true,pinnedItemId:'i1'});
    vi.advanceTimersByTime(3000);
    const ended={type:'media-ended' as const,runtimeInstanceId,itemId:'i1',mediaSlotId:'slot_1'};
    engine.dispatch(ended);
    square('peer');
    expect(group().pinnedItemId).toBe('peer');
    expect(group().items[2].status).toBe('ready-while-paused');
    circle();
    vi.advanceTimersByTime(250);
    expect(group().items[3].activePageIndex).toBe(1);
    expect(group().items[1]).toMatchObject({status:'waiting',remainingDelayMs:750});
    square('peer');
    expect(clocks()[1].delayDueAt).toBe(Date.now()+750);
    const once=group().items[2];
    expect(once.status).toBe('visible');
    vi.advanceTimersByTime(749);
    engine.dispatch(ended);
    expect(group().items[2].activatedAt).toBe(once.activatedAt);
    expect(group().items[1].status).toBe('waiting');
    vi.advanceTimersByTime(1);
    expect(group().items[1].status).toBe('visible');
    engine.destroy();
  });

  it('前窗尚未出场时解除组固定不能偷跑，提前唤出取消旧任务且不重排后窗', () => {
    vi.useFakeTimers();
    const deck=buildTestDeck();
    const items=deck.popupGroups.grp_1.items;
    items[2].cue={type:'afterDelay',base:'prevItem',baseItemId:'i2',delayMs:350};
    items[2].replaceItemIds=[];
    const engine=new PlaybackEngine(deck);
    engine.dispatch({type:'trigger-hotspot',hostInstanceId:'main',hotspotId:'hs_group'});
    const group=()=>engine.getState().activeGroups[0];
    const {runtimeInstanceId}=group();
    const square=(targetItemId:string)=>engine.dispatch({type:'click-popup-square',runtimeInstanceId,sourceItemId:'i1',targetItemId});
    square('i1'); square('i1');
    vi.advanceTimersByTime(400);
    expect(group().items[2].status).toBe('waiting');
    square('i1'); square('i2');
    const appeared=group().items[1];
    expect(appeared.status).toBe('visible');
    expect(group().paused).toBe(false);
    vi.advanceTimersByTime(349);
    expect(group().items[2].status).toBe('waiting');
    vi.advanceTimersByTime(1);
    expect(group().items[2].status).toBe('visible');
    square('i2');
    expect(group().focusedItemId).toBe('i2');
    vi.advanceTimersByTime(2000);
    expect(group().items[1].activatedAt).toBe(appeared.activatedAt);
    expect(group().items.every(it=>it.status==='visible')).toBe(true);
    engine.destroy();
  });

  it('空媒体窗口收到孤儿结束通知不能激活后窗或替换前窗', () => {
    const engine = new PlaybackEngine(buildTestDeck());
    try {
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
      const { runtimeInstanceId } = engine.getState().activeGroups[0];
      engine.dispatch({ type: 'media-ended', runtimeInstanceId, itemId: 'i1', mediaSlotId: 'slot_1' });
      expect(engine.getState().activeGroups[0].items.map(item => item.status)).toEqual(['visible', 'waiting', 'waiting']);
    } finally { engine.destroy(); }
  });
  it('同页两路独立故障，切页同槽的旧失败、恢复和结束都不能串用', () => {
    const deck = buildVideoDeck();
    const scene = deck.scenes.pop1;
    scene.html += scene.html.replace('data-spid="11"', 'data-spid="12"');
    scene.mediaSlots.push({ ...scene.mediaSlots[0], slotId: 'slot_2', objectId: '12' });
    const [source, first, second] = deck.popupGroups.grp_1.items;
    source.pages = ['i1_p1', 'i1_p2'].map(pageId => ({ pageId, sceneId: 'pop1', label: pageId }));
    first.cue = { ...second.cue };
    second.cue.mediaSlotId = 'slot_2';
    const engine = new PlaybackEngine(deck);
    try {
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
      const group = () => engine.getState().activeGroups[0];
      const { runtimeInstanceId } = group();
      const failed = () => group().items.slice(1).map(st => st.waitingReason?.includes('失败'));
      const at = (mediaSlotId: string) => ({
        runtimeInstanceId, itemId: 'i1', mediaSlotId, mediaRunId: group().items[0].mediaRunId,
        pageTransitionKey: group().items[0].pageTransitionKey,
      });
      const old = at('slot_1');
      engine.dispatch({ type: 'media-failed', ...old });
      engine.dispatch({ type: 'media-failed', ...at('slot_2') });
      expect(failed()).toEqual([true, true]);
      engine.dispatch({ type: 'media-recovered', ...old });
      expect(failed()).toEqual([false, true]);
      for (const targetPageIndex of [1, 0]) {
        engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId, itemId: 'i1', source: 'circle', targetPageIndex });
        engine.dispatch({ type: 'media-failed', ...old });
        engine.dispatch({ type: 'media-ended', ...old });
        expect(failed()).toEqual([false, false]);
        expect(group().items.map(st => st.status)).toEqual(['visible', 'waiting', 'waiting']);
      }
      engine.dispatch({ type: 'media-failed', ...at('slot_1') });
      engine.dispatch({ type: 'media-recovered', ...old });
      expect(failed()).toEqual([true, false]);
      engine.dispatch({ type: 'media-recovered', ...at('slot_1') });
      engine.dispatch({ type: 'media-ended', ...at('slot_1') });
      expect(group().items.map(st => st.status)).toEqual(['visible', 'visible', 'waiting']);
    } finally { engine.destroy(); }
  });
  it('外层固定期间只排队一次，恢复为循环时不能兑现旧的出场条件', () => {
    const deck = buildVideoDeck();
    const engine = new PlaybackEngine(deck);
    try {
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
      const group = () => engine.getState().activeGroups[0];
      const { runtimeInstanceId } = group();
      const { mediaRunId, pageTransitionKey } = group().items[0];
      engine.dispatch({ type: 'pause-group', runtimeInstanceId });
      for (let i = 0; i < 2; i++) engine.dispatch({
        type: 'media-ended', runtimeInstanceId, itemId: 'i1', mediaSlotId: 'slot_1', mediaRunId, pageTransitionKey,
      });
      expect(group().items[2].status).toBe('ready-while-paused');
      const snapshot = engine.exportRecoverySnapshot();
      const changed = buildVideoDeck();
      changed.popupGroups.grp_1.items[0].playEndMode = 'loop';
      engine.updateProject(changed);
      engine.dispatch({ type: 'restore-snapshot', snapshot, pauseOnRestore: true });
      engine.dispatch({ type: 'resume-from-recovery' });
      engine.dispatch({ type: 'resume-group', runtimeInstanceId });
      expect(group().items[2].status).toBe('waiting');
      expect(group().items[2].waitingReason).toContain('循环');
    } finally { engine.destroy(); }
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('executes immediate, afterDelay, afterMediaEnd, replace, lower-video pause & big × visibility', () => {
    vi.useFakeTimers();
    const deck = buildVideoDeck();
    const engine = new PlaybackEngine(deck);

    // Trigger popup group
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    let st = engine.getState();
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].items[0].status).toBe('visible');
    expect(st.activeGroups[0].items[1].status).toBe('waiting');
    expect(st.activeGroups[0].items[2].status).toBe('waiting');
    // lowerVideoPolicy='pause' pauses 'main'
    expect(st.pausedVideoLayers).toContain('main');
    expect(st.showGlobalCloseAll).toBe(false);

    // Advance 1.5s -> item 2 becomes visible -> >=2 windows visible -> global big × shows
    vi.advanceTimersByTime(1500);
    st = engine.getState();
    expect(st.activeGroups[0].items[1].status).toBe('visible');
    expect(st.showGlobalCloseAll).toBe(true);

    // Fire media-ended on item 1 -> item 3 appears and replaces item 1
    engine.dispatch({
      type: 'media-ended',
      runtimeInstanceId: st.activeGroups[0].runtimeInstanceId,
      itemId: 'i1',
      mediaSlotId: 'slot_1',
    });
    st = engine.getState();
    expect(st.activeGroups[0].items[2].status).toBe('visible');
    expect(st.activeGroups[0].items[0].status).toBe('replaced');
    // Item 3 has backgroundMode='glass'
    expect(st.topmostGlassGroupId).toBe(st.activeGroups[0].runtimeInstanceId);

    engine.destroy();
  });

  it.each([false, true])(
    'keeps a nested retained window only while its host survives a main turn (host retained=%s)',
    (retainParent) => {
      vi.useFakeTimers();
      const deck = buildTestDeck();
      const [first] = deck.popupGroups.grp_1.items;
      deck.popupGroups.grp_1.items = [
        { ...first, retainAcrossPages: retainParent, lowerVideoPolicy: 'continue' },
      ];
      for (const [id, host, scene] of [
        ['child', 'pop1', 'pop2'],
        ['grandchild', 'pop2', 'pop3'],
        ['independent', 'main1', 'pop3'],
      ] as const) {
        deck.hotspots[id] = {
          ...deck.hotspots.hs_group,
          hotspotId: id,
          hostSceneId: host,
          action: { type: 'popup-group', groupId: id },
        };
        deck.popupGroups[id] = {
          groupId: id,
          name: id,
          hotspotId: id,
          items: [
            {
              ...first,
              itemId: id,
              sceneId: scene,
              retainAcrossPages: true,
              lowerVideoPolicy: id === 'grandchild' ? 'pause' : 'continue',
            },
          ],
        };
      }
      const engine = new PlaybackEngine(deck);
      try {
        const open = (hotspotId: string, hostInstanceId = 'main') => {
          engine.dispatch({ type: 'trigger-hotspot', hostInstanceId, hotspotId });
          return engine.getState().activeGroups.find((g) => g.hotspotId === hotspotId)!
            .runtimeInstanceId;
        };
        const parent = open('hs_group');
        const child = open('child', `${parent}:i1`);
        open('grandchild', `${child}:child`);
        open('independent');
        const all = ['grp_1', 'child', 'grandchild', 'independent'];
        const expected = retainParent ? all : ['independent'];
        expect(engine.getState().activeGroups.map((g) => g.groupId)).toEqual(all);
        engine.dispatch({ type: 'nav-next' });
        expect(engine.exportRecoverySnapshot().activeGroups.map((g) => g.groupId)).toEqual(
          expected
        );
        vi.advanceTimersByTime(500);
        expect(engine.getState().currentMainSceneId).toBe('main2');
        expect(engine.getState().activeGroups.map((g) => g.groupId)).toEqual(expected);
        expect(engine.getState().pausedVideoLayers.includes('main')).toBe(retainParent);
        expect(engine.getState().showGlobalCloseAll).toBe(retainParent);
      } finally {
        engine.destroy();
      }
    }
  );

  it('closes retained children hosted on an exiting non-retained item in a mixed group while keeping retained sibling subtree', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const [baseItem] = deck.popupGroups.grp_1.items;
    deck.popupGroups.grp_1.items = [
      { ...baseItem, itemId: 'iX', sceneId: 'pop1', retainAcrossPages: false, lowerVideoPolicy: 'continue' },
      { ...baseItem, itemId: 'iK', sceneId: 'pop2', retainAcrossPages: true, lowerVideoPolicy: 'continue' },
    ];
    for (const [id, host] of [
      ['child_of_x', 'pop1'],
      ['child_of_k', 'pop2'],
    ] as const) {
      deck.hotspots[id] = {
        ...deck.hotspots.hs_group,
        hotspotId: id,
        hostSceneId: host,
        action: { type: 'popup-group', groupId: id },
      };
      deck.popupGroups[id] = {
        groupId: id,
        name: id,
        hotspotId: id,
        items: [
          {
            ...baseItem,
            itemId: id,
            sceneId: 'pop3',
            retainAcrossPages: true,
            lowerVideoPolicy: id === 'child_of_x' ? 'pause' : 'continue',
          },
        ],
      };
    }

    const engine = new PlaybackEngine(deck);
    try {
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
      const mixedId = engine.getState().activeGroups[0].runtimeInstanceId;
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${mixedId}:iX`, hotspotId: 'child_of_x' });
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${mixedId}:iK`, hotspotId: 'child_of_k' });
      expect(engine.getState().activeGroups.map((g) => g.groupId)).toEqual([
        'grp_1',
        'child_of_x',
        'child_of_k',
      ]);

      engine.dispatch({ type: 'nav-next' });
      expect(engine.exportRecoverySnapshot().activeGroups.map((g) => g.groupId)).toEqual([
        'grp_1',
        'child_of_k',
      ]);
      vi.advanceTimersByTime(500);
      expect(engine.getState().currentMainSceneId).toBe('main2');
      expect(engine.getState().activeGroups.map((g) => g.groupId)).toEqual(['grp_1', 'child_of_k']);
      expect(engine.getState().activeGroups[0].items.map(i => [i.itemId, i.status]))
        .toEqual([['iX', 'replaced'], ['iK', 'visible']]);
      expect(engine.getState().pausedVideoLayers.includes('main')).toBe(false);
    } finally {
      engine.destroy();
    }
  });

  it('preserves retainAcrossPages popups when navigating to next main slide and clears all on close-all', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const engine = new PlaybackEngine(deck);

    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    vi.advanceTimersByTime(1500);

    // Navigate to main2 -> item 1 enters exiting immediately; after 240ms main2 activates and retained item 2 stays visible
    engine.dispatch({ type: 'nav-next' });
    let st = engine.getState();
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].retained).toBe(true);
    expect(st.activeGroups[0].items.find((i) => i.itemId === 'i1')?.status).toBe('exiting');

    vi.advanceTimersByTime(250);
    st = engine.getState();
    expect(st.currentMainSceneId).toBe('main2');
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].items.filter((i) => i.status === 'visible')).toHaveLength(1);
    expect(st.activeGroups[0].items.find((i) => i.itemId === 'i1')?.status).toBe('replaced');

    // Close all cancels timers and empties stack after exit animation
    engine.dispatch({ type: 'close-all' });
    vi.advanceTimersByTime(450);
    st = engine.getState();
    expect(st.activeGroups).toHaveLength(0);

    engine.destroy();
  });

  it.each([0, 350, 2000])('翻页后 %i ms 取快照，连续恢复仍只显示保留项', (elapsed) => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const [a, b] = deck.popupGroups.grp_1.items;
    deck.popupGroups.grp_1.items = [{ ...a, retainAcrossPages: true }, { ...b, retainAcrossPages: false },
      { ...a, itemId: 'ordinary', retainAcrossPages: false }];
    const engine = new PlaybackEngine(deck);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    engine.dispatch({ type: 'nav-next' });
    vi.advanceTimersByTime(elapsed);
    const snap = engine.exportRecoverySnapshot();
    const items = snap.activeGroups[0].itemStates!;
    expect(items.i2.status).toBe('replaced');
    expect(items.ordinary.status).toBe(elapsed ? 'replaced' : 'exiting');
    if (elapsed === 2000) delete items.i2;
    for (const snapshot of [snap, undefined]) {
      engine.dispatch({ type: 'restore-snapshot', snapshot: snapshot ?? engine.exportRecoverySnapshot() });
      engine.dispatch({ type: 'resume-from-recovery' });
      vi.advanceTimersByTime(5000);
      expect(engine.getState().activeGroups[0].items.map(i => i.status)).toEqual(['visible','replaced','replaced']);
    }
    engine.destroy();
  });

  it('supports presenter pause, resume, and advance-next-item', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const engine = new PlaybackEngine(deck);

    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine.getState().activeGroups[0].runtimeInstanceId;

    engine.dispatch({ type: 'pause-group', runtimeInstanceId: gid });
    vi.advanceTimersByTime(2000);
    // Still paused -> item 2 must not appear yet
    expect(engine.getState().activeGroups[0].items[1].status).not.toBe('visible');

    // Presenter manually clicks "立即显示下一窗"
    engine.dispatch({ type: 'advance-next-item', runtimeInstanceId: gid });
    expect(engine.getState().activeGroups[0].items[1].status).toBe('visible');

    engine.destroy();
  });

  it('preserves a newly opened popup group when reopened within 300ms after close-all', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const engine = new PlaybackEngine(deck);

    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const firstGid = engine.getState().activeGroups[0].runtimeInstanceId;

    engine.dispatch({ type: 'close-all' });
    vi.advanceTimersByTime(100);

    // Reopen before the 300ms close-all exit animation finishes
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const secondGid = engine.getState().activeGroups.find((g) => g.runtimeInstanceId !== firstGid)?.runtimeInstanceId;
    expect(secondGid).toBeTruthy();

    vi.advanceTimersByTime(400);
    const st = engine.getState();
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].runtimeInstanceId).toBe(secondGid);
    expect(st.activeGroups[0].items[0].status).toBe('visible');

    engine.destroy();
  });

  it('cascades closure to nested child popup groups when parent item is replaced', () => {
    vi.useFakeTimers();
    const deck = buildVideoDeck();
    deck.scenes.childPop = makeSlide('childPop', '二层弹窗');
    deck.hotspots.hs_child = {
      hotspotId: 'hs_child',
      hostSceneId: 'pop1',
      label: '下钻热区',
      rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_child' },
      disabled: false,
    };
    deck.popupGroups.grp_child = {
      groupId: 'grp_child',
      hotspotId: 'hs_child',
      name: '二层组',
      items: [
        {
          itemId: 'ci1',
          sceneId: 'childPop',
          label: '二层窗1',
          stageRect: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.5,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'hero-zoom',
          exitEffect: 'hero-zoom',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
        },
      ],
    };

    const engine = new PlaybackEngine(deck);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const parentGid = engine.getState().activeGroups[0].runtimeInstanceId;

    // Open child group hosted inside parent item i1
    engine.dispatch({
      type: 'trigger-hotspot',
      hostInstanceId: `${parentGid}:i1`,
      hotspotId: 'hs_child',
    });
    expect(engine.getState().activeGroups).toHaveLength(2);

    // Media ends on i1 -> i3 replaces i1 -> child group hosted on parentGid:i1 must close
    engine.dispatch({
      type: 'media-ended',
      runtimeInstanceId: parentGid,
      itemId: 'i1',
      mediaSlotId: 'slot_1',
    });
    vi.advanceTimersByTime(400);
    const st = engine.getState();
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].runtimeInstanceId).toBe(parentGid);

    engine.destroy();
  });

  it('preserves parent-child runtimeInstanceId linkage across crash recovery so closing parent cascades to child', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.hotspots.hs_child = {
      hotspotId: 'hs_child',
      hostSceneId: 's_p1',
      label: '下钻子弹窗',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_child' },
      disabled: false,
    };
    deck.popupGroups.grp_child = {
      groupId: 'grp_child',
      hotspotId: 'hs_child',
      name: '子弹窗组',
      items: [
        {
          itemId: 'c1',
          sceneId: 's_p2',
          label: '子卡',
          stageRect: { x: 0.3, y: 0.2, width: 0.4, height: 0.4 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'fade',
          exitEffect: 'fade',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
        },
      ],
    };

    const engine1 = new PlaybackEngine(deck);
    // Open & close once so next runtimeInstanceId starts at grp_rt_2 (reproducing non-1 ID drift)
    engine1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const firstId = engine1.getState().activeGroups[0].runtimeInstanceId;
    engine1.dispatch({ type: 'close-group', runtimeInstanceId: firstId });
    vi.advanceTimersByTime(400);

    // Open parent (grp_rt_2) and nested child (grp_rt_3) hosted on grp_rt_2:i1
    engine1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const parentId = engine1.getState().activeGroups[0].runtimeInstanceId;
    expect(parentId).toBe('grp_rt_2');
    engine1.dispatch({
      type: 'trigger-hotspot',
      hostInstanceId: `${parentId}:i1`,
      hotspotId: 'hs_child',
    });
    expect(engine1.getState().activeGroups).toHaveLength(2);
    const childId = engine1.getState().activeGroups[1].runtimeInstanceId;
    expect(childId).toBe('grp_rt_3');

    const snapshot = engine1.exportRecoverySnapshot();
    engine1.destroy();

    // Restore into a fresh PlaybackEngine
    const engine2 = new PlaybackEngine(deck);
    engine2.dispatch({ type: 'restore-snapshot', snapshot });
    const restored = engine2.getState();
    expect(restored.activeGroups).toHaveLength(2);
    expect(restored.activeGroups[0].runtimeInstanceId).toBe(parentId);
    expect(restored.activeGroups[1].runtimeInstanceId).toBe(childId);
    expect(restored.activeGroups[1].hostInstanceId).toBe(`${parentId}:i1`);
    expect(restored.activeGroups[0].depth).toBe(1);
    expect(restored.activeGroups[1].depth).toBe(2);

    // 恢复核准前，即使直接派发关闭命令也不能破坏父子现场。
    engine2.dispatch({ type: 'close-group', runtimeInstanceId: parentId });
    vi.advanceTimersByTime(400);
    expect(engine2.getState().activeGroups).toEqual(restored.activeGroups);
    engine2.dispatch({ type: 'resume-from-recovery' });

    // Closing parent group MUST cascade and close child group with zero orphans
    engine2.dispatch({ type: 'close-group', runtimeInstanceId: parentId });
    vi.advanceTimersByTime(400);
    expect(engine2.getState().activeGroups).toHaveLength(0);

    engine2.destroy();
  });

  it('supports two-tier popups: internal multi-page auto-advance pausing at last page, cyclic nav takeover, exact-ms circle pin/unpin, Option A circle restart, top-left square pin/unpin, and single-window close', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.scenes.pop1b = makeSlide('pop1b', '窗1-第2页');
    deck.scenes.pop1c = makeSlide('pop1c', '窗1-第3页');
    deck.hotspots.hs_pop1_prev = {
      hotspotId: 'hs_pop1_prev',
      hostSceneId: 'pop1',
      label: '上一页',
      rect: { x: 0.02, y: 0.9, width: 0.05, height: 0.05 },
      anchorMode: 'fixed',
      action: { type: 'nav-prev' },
      disabled: false,
    };
    deck.hotspots.hs_pop1c_next = {
      hotspotId: 'hs_pop1c_next',
      hostSceneId: 'pop1c',
      label: '下一页',
      rect: { x: 0.92, y: 0.9, width: 0.05, height: 0.05 },
      anchorMode: 'fixed',
      action: { type: 'nav-next' },
      disabled: false,
    };

    // Tier 1: 2 independent popup windows (i1 immediate, i2 afterDelay 1200ms)
    // Tier 2: i1 has 3 internal pages with auto-advance every 1000ms
    deck.popupGroups.grp_1.items = [
      {
        ...deck.popupGroups.grp_1.items[0],
        itemId: 'i1',
        sceneId: 'pop1',
        pages: [
          { pageId: 'pp1', sceneId: 'pop1', label: '页1' },
          { pageId: 'pp2', sceneId: 'pop1b', label: '页2' },
          { pageId: 'pp3', sceneId: 'pop1c', label: '页3' },
        ],
        pageSwitchMode: 'auto',
        pageIntervalMs: 1000,
        pageTransition: 'fade',
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
      },
      {
        ...deck.popupGroups.grp_1.items[1],
        itemId: 'i2',
        sceneId: 'pop2',
        pages: [{ pageId: 'i2_pp1', sceneId: 'pop2', label: '窗2-页1' }],
        pageSwitchMode: 'manual',
        pageIntervalMs: 4000,
        pageTransition: 'fade',
        cue: { type: 'afterDelay', base: 'group', delayMs: 1200 },
      },
    ];

    const engine = new PlaybackEngine(deck);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine.getState().activeGroups[0].runtimeInstanceId;

    // 1) Top-left square pin/unpin on focused window i1 freezes group timeline (i2 afterDelay 1200ms)
    vi.advanceTimersByTime(400); // 400ms elapsed -> 800ms remaining for i2, 600ms remaining for i1 page 0->1
    engine.dispatch({ type: 'click-popup-square', runtimeInstanceId: gid, targetItemId: 'i1' });
    expect(engine.getState().activeGroups[0].pinnedItemId).toBe('i1');
    vi.advanceTimersByTime(2000);
    // Group timeline stayed frozen -> i2 is still waiting!
    expect(engine.getState().activeGroups[0].items[1].status).toBe('waiting');
    // Unpin top-left square -> i2 appears after exact remaining 800ms
    engine.dispatch({ type: 'click-popup-square', runtimeInstanceId: gid, targetItemId: 'i1' });
    expect(engine.getState().activeGroups[0].pinnedItemId).toBeNull();
    vi.advanceTimersByTime(700);
    expect(engine.getState().activeGroups[0].items[1].status).toBe('waiting');
    vi.advanceTimersByTime(150);
    expect(engine.getState().activeGroups[0].items[1].status).toBe('visible');

    // 2) Internal multi-pages auto-advanced to last page (index 2) and paused there (never loops)
    vi.advanceTimersByTime(3000);
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(2);
    expect(engine.getState().activeGroups[0].items[0].sceneId).toBe('pop1c');

    // 3) Bottom-right nav-next hotspot on last page (index 2) wraps to page 0 AND triggers manual takeover
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${gid}:i1`, hotspotId: 'hs_pop1c_next' });
    let i1Rt = engine.getState().activeGroups[0].items[0];
    expect(i1Rt.activePageIndex).toBe(0);
    expect(i1Rt.pageManualTakeover).toBe(true);
    // Manual takeover stops auto-advance
    vi.advanceTimersByTime(2500);
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(0);

    // Bottom-left nav-prev on page 0 wraps to last page (index 2)
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${gid}:i1`, hotspotId: 'hs_pop1_prev' });
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(2);

    // 4) Option A: clicking a different top-right circle (index 0) jumps, clears manual takeover & restarts fresh 1000ms timer
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: gid, itemId: 'i1', targetPageIndex: 0, source: 'circle' });
    i1Rt = engine.getState().activeGroups[0].items[0];
    expect(i1Rt.activePageIndex).toBe(0);
    expect(i1Rt.pageManualTakeover).toBe(false);
    expect(i1Rt.pagePinned).toBe(false);

    // 5) Exact remaining-ms page circle pin/unpin: advance 400ms (600ms left), pin, wait 2000ms, unpin -> advances after 600ms
    vi.advanceTimersByTime(400);
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: gid, itemId: 'i1', targetPageIndex: 0, source: 'circle' });
    expect(engine.getState().activeGroups[0].items[0].pagePinned).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(0);
    // Unpin circle -> resumes with exact 600ms remaining
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: gid, itemId: 'i1', targetPageIndex: 0, source: 'circle' });
    expect(engine.getState().activeGroups[0].items[0].pagePinned).toBe(false);
    vi.advanceTimersByTime(500);
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(0);
    vi.advanceTimersByTime(150);
    expect(engine.getState().activeGroups[0].items[0].activePageIndex).toBe(1);

    // 6) Per-window small × closes ONLY i2 while keeping multi-page window i1 alive
    engine.dispatch({ type: 'close-popup-item', runtimeInstanceId: gid, itemId: 'i2' });
    vi.advanceTimersByTime(320);
    const st = engine.getState();
    expect(st.activeGroups).toHaveLength(1);
    expect(st.activeGroups[0].items.find((i) => i.itemId === 'i1')?.status).toBe('visible');
    expect(st.activeGroups[0].items.find((i) => i.itemId === 'i2')?.status).toBe('replaced');

    engine.destroy();
  });

  it('ends the entire group and cancels waiting delayed windows when closing the last visible window', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.popupGroups.grp_1.items = [
      {
        ...deck.popupGroups.grp_1.items[0],
        itemId: 'i1',
        sceneId: 'pop1',
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
      },
      {
        ...deck.popupGroups.grp_1.items[1],
        itemId: 'i2',
        sceneId: 'pop2',
        cue: { type: 'afterDelay', base: 'group', delayMs: 900 },
      },
    ];
    const engine = new PlaybackEngine(deck);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine.getState().activeGroups[0].runtimeInstanceId;
    expect(engine.getState().activeGroups[0].items[0].status).toBe('visible');
    expect(engine.getState().activeGroups[0].items[1].status).toBe('waiting');

    // Close the ONLY visible window i1 -> must end entire group & cancel i2's 900ms timer
    engine.dispatch({ type: 'close-popup-item', runtimeInstanceId: gid, itemId: 'i1' });
    vi.advanceTimersByTime(1500);
    expect(engine.getState().activeGroups).toHaveLength(0);

    engine.destroy();
  });

  it('closes non-retained child drill-down popups while keeping retainAcrossPages children on internal page switch, preserves exact 45ms pin/unpin, and round-trips full recovery snapshot', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.scenes.pop1b = makeSlide('pop1b', '窗1-页B');
    deck.scenes.childNormal = makeSlide('childNormal', '普通下钻');
    deck.scenes.childRetain = makeSlide('childRetain', '跨页保留下钻');

    deck.popupGroups.grp_1.items = [
      {
        ...deck.popupGroups.grp_1.items[0],
        itemId: 'i1',
        sceneId: 'pop1',
        pages: [
          { pageId: 'ppA', sceneId: 'pop1', label: '页A' },
          { pageId: 'ppB', sceneId: 'pop1b', label: '页B' },
        ],
        pageSwitchMode: 'auto',
        pageIntervalMs: 500,
        pageTransition: 'fade',
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
      },
    ];
    deck.hotspots.hs_child_norm = {
      hotspotId: 'hs_child_norm',
      hostSceneId: 'pop1',
      label: '普通下钻',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_norm' },
      disabled: false,
    };
    deck.hotspots.hs_child_ret = {
      hotspotId: 'hs_child_ret',
      hostSceneId: 'pop1',
      label: '保留下钻',
      rect: { x: 0.4, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_ret' },
      disabled: false,
    };
    deck.popupGroups.grp_norm = {
      groupId: 'grp_norm',
      hotspotId: 'hs_child_norm',
      name: '普通下钻组',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'cn1',
          sceneId: 'childNormal',
          pages: [{ pageId: 'cn1_p0', sceneId: 'childNormal', label: '普通下钻' }],
          retainAcrossPages: false,
        },
      ],
    };
    deck.popupGroups.grp_ret = {
      groupId: 'grp_ret',
      hotspotId: 'hs_child_ret',
      name: '保留下钻组',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'cr1',
          sceneId: 'childRetain',
          pages: [{ pageId: 'cr1_p0', sceneId: 'childRetain', label: '保留下钻' }],
          retainAcrossPages: true,
        },
      ],
    };

    const engine = new PlaybackEngine(deck);
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine.getState().activeGroups[0].runtimeInstanceId;

    // 1) Exact 45ms remaining-ms pin/unpin (455ms elapsed out of 500ms -> 45ms left)
    vi.advanceTimersByTime(455);
    engine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: gid, itemId: 'i1', targetPageIndex: 0, source: 'circle' });
    expect(engine.getState().activeGroups[0].items[0].pagePinned).toBe(true);
    expect(engine.getState().activeGroups[0].items[0].pageRemainingMs).toBe(45);

    // Open both child drill-down popups while on page A
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${gid}:i1`, hotspotId: 'hs_child_norm' });
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${gid}:i1`, hotspotId: 'hs_child_ret' });
    expect(engine.getState().activeGroups).toHaveLength(3);

    // 2) Snapshot round-trip preserves page index, pinned state, and exact 45ms remaining (default paused until resume-from-recovery)
    const snap = engine.exportRecoverySnapshot();
    const restoredEngine = new PlaybackEngine(deck);
    restoredEngine.dispatch({ type: 'restore-snapshot', snapshot: snap });
    const restoredState = restoredEngine.getState();
    expect(restoredState.awaitingRecoveryResume).toBe(true);
    expect(restoredState.pausedVideoLayers).toContain('main');
    expect(restoredState.pausedVideoLayers).toContain(`${gid}:i1`);
    const restoredI1 = restoredState.activeGroups[0].items[0];
    expect(restoredI1.activePageIndex).toBe(0);
    expect(restoredI1.pagePinned).toBe(true);
    expect(restoredI1.pageRemainingMs).toBe(45);

    // 3) Explicitly click "继续" (resume-from-recovery), then unpin -> stays on page 0 at 30ms, auto-advances to page 1 at 50ms
    restoredEngine.dispatch({ type: 'resume-from-recovery' });
    expect(restoredEngine.getState().awaitingRecoveryResume).toBe(false);
    restoredEngine.dispatch({ type: 'switch-popup-page', runtimeInstanceId: gid, itemId: 'i1', targetPageIndex: 0, source: 'circle' });
    vi.advanceTimersByTime(30);
    expect(restoredEngine.getState().activeGroups[0].items[0].activePageIndex).toBe(0);
    vi.advanceTimersByTime(20);
    expect(restoredEngine.getState().activeGroups[0].items[0].activePageIndex).toBe(1);
    expect(restoredEngine.getState().activeGroups[0].items[0].sceneId).toBe('pop1b');

    // 4) After close animation, non-retained child is gone while retainAcrossPages child stays visible
    vi.advanceTimersByTime(350);
    const activeGroupIds = restoredEngine.getState().activeGroups.map((g) => g.groupId);
    expect(activeGroupIds).toContain('grp_1');
    expect(activeGroupIds).toContain('grp_ret');
    expect(activeGroupIds).not.toContain('grp_norm');

    engine.destroy();
    restoredEngine.destroy();
  });

  it('v1.5.2 recovery pauseOnRestore defaults to safe-pause holding all media & timers until resume-from-recovery, and supports explicit direct resume (pauseOnRestore=false)', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    const engine1 = new PlaybackEngine(deck);
    engine1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine1.getState().activeGroups[0].runtimeInstanceId;
    vi.advanceTimersByTime(500); // i2 has 1000ms remaining delay
    const snap = engine1.exportRecoverySnapshot();
    engine1.destroy();

    // Default restore (pauseOnRestore omitted -> true): media paused & delayed i2 held indefinitely
    const pausedEngine = new PlaybackEngine(deck);
    pausedEngine.dispatch({ type: 'restore-snapshot', snapshot: snap });
    let st = pausedEngine.getState();
    expect(st.awaitingRecoveryResume).toBe(true);
    expect(st.pausedVideoLayers).toContain('main');
    expect(st.pausedVideoLayers).toContain(`${gid}:i1`);

    vi.advanceTimersByTime(5000);
    expect(pausedEngine.getState().activeGroups[0].items[1].status).toBe('waiting');

    // Speaker clicks "继续" -> awaitingRecoveryResume clears, i1 media unpauses, and i2 appears after remaining 1000ms
    pausedEngine.dispatch({ type: 'resume-from-recovery' });
    st = pausedEngine.getState();
    expect(st.awaitingRecoveryResume).toBe(false);
    expect(st.pausedVideoLayers).not.toContain(`${gid}:i1`);
    // i1 has lowerVideoPolicy='pause', so 'main' stays paused by policy
    expect(st.pausedVideoLayers).toContain('main');
    vi.advanceTimersByTime(1050);
    expect(pausedEngine.getState().activeGroups[0].items[1].status).toBe('visible');
    pausedEngine.destroy();

    // Explicit direct resume (pauseOnRestore: false): no recovery hold, i2 fires after 1000ms immediately
    const directEngine = new PlaybackEngine(deck);
    directEngine.dispatch({ type: 'restore-snapshot', snapshot: snap, pauseOnRestore: false });
    expect(directEngine.getState().awaitingRecoveryResume).toBe(false);
    expect(directEngine.getState().pausedVideoLayers).not.toContain(`${gid}:i1`);
    vi.advanceTimersByTime(1050);
    expect(directEngine.getState().activeGroups[0].items[1].status).toBe('visible');
    directEngine.destroy();
  });

  it('v1.5.3 #1: preserves real media timecodes & paused state across recovery, and explicitly marks legacy snapshots without timecodes as fallback-start', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.scenes.main1.mediaSlots = [
      {
        slotId: 'slot_vid1',
        assetId: 'asset_vid1',
        partPath: 'ppt/media/media1.mp4',
        kind: 'video',
        autoPlay: true,
        loop: false,
        muted: false,
        volume: 0.4,
      },
    ];
    deck.scenes.pop1.mediaSlots = [
      {
        slotId: 'slot_pop1',
        assetId: 'asset_pop1',
        partPath: 'ppt/media/media2.mp4',
        kind: 'video',
        autoPlay: true,
        loop: false,
        muted: false,
        volume: 0.8,
      },
    ];

    const engine1 = new PlaybackEngine(deck);
    engine1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid = engine1.getState().activeGroups[0].runtimeInstanceId;
    const mainKey = buildStableMediaKey('main', 'main1', 'slot_vid1');
    const popKey = buildStableMediaKey(`${gid}:i1`, 'pop1', 'slot_pop1');

    const snap = engine1.exportRecoverySnapshot(undefined, {
      [mainKey]: { currentTime: 2.86, paused: false, ended: false },
      [popKey]: { currentTime: 4.12, paused: true, ended: false },
    });
    expect(snap.mediaStates?.[mainKey]).toEqual({ currentTime: 2.86, paused: false, ended: false });
    expect(snap.mediaStates?.[popKey]).toEqual({ currentTime: 4.12, paused: true, ended: false });
    expect(snap.activeGroups[0].mediaTimes[mainKey]).toBe(2.86);
    engine1.destroy();

    // Restore into new engine: exact timecode mode + safe-pause hold
    const engine2 = new PlaybackEngine(deck);
    engine2.dispatch({ type: 'restore-snapshot', snapshot: snap });
    const st2 = engine2.getState();
    expect(st2.awaitingRecoveryResume).toBe(true);
    expect(st2.recoveryMediaMode).toBe('exact');
    expect(st2.pausedVideoLayers).toContain('main');
    expect(st2.pausedVideoLayers).toContain(`${gid}:i1`);
    expect(resolveRestoredMediaState(st2.restoredMediaStates, 'main', 'main1', 'slot_vid1')).toEqual({
      currentTime: 2.86,
      paused: false,
      ended: false,
    });
    expect(resolveRestoredMediaState(st2.restoredMediaStates, `${gid}:i1`, 'pop1', 'slot_pop1')).toEqual({
      currentTime: 4.12,
      paused: true,
      ended: false,
    });
    expect(computeSafeSeekTarget(2.86, 10)).toBeCloseTo(2.86, 2);
    expect(computeSafeSeekTarget(9.99, 10)).toBeCloseTo(9.95, 2);
    expect(computeSafeSeekTarget(-1, 10)).toBe(0);
    engine2.destroy();

    // Legacy snapshot lacking mediaStates/mediaTimes on a media slide -> explicit fallback-start
    const legacySnap = {
      ...snap,
      mediaStates: undefined,
      activeGroups: snap.activeGroups.map((g) => ({ ...g, mediaTimes: {} })),
    };
    const engine3 = new PlaybackEngine(deck);
    engine3.dispatch({ type: 'restore-snapshot', snapshot: legacySnap });
    const st3 = engine3.getState();
    expect(st3.awaitingRecoveryResume).toBe(true);
    expect(st3.recoveryMediaMode).toBe('fallback-start');
    expect(st3.restoredMediaStates).toBeUndefined();
    engine3.destroy();
  });

  it('v1.5.3 #2: manually closed (replaced) delayed popup never resurrects after recovery, while genuinely waiting delayed popup still fires on remaining time', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.popupGroups.grp_1.items = [
      {
        ...deck.popupGroups.grp_1.items[0],
        itemId: 'iA',
        sceneId: 'pop1',
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
      },
      {
        ...deck.popupGroups.grp_1.items[1],
        itemId: 'iB',
        sceneId: 'pop2',
        cue: { type: 'afterDelay', base: 'group', delayMs: 1000 },
      },
    ];

    // Case 1: Both A & B become visible, user closes B via small ×, B becomes replaced -> export -> restore -> resume
    const eng1 = new PlaybackEngine(deck);
    eng1.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    const gid1 = eng1.getState().activeGroups[0].runtimeInstanceId;
    vi.advanceTimersByTime(1100);
    expect(eng1.getState().activeGroups[0].items.find((i) => i.itemId === 'iA')?.status).toBe('visible');
    expect(eng1.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('visible');

    eng1.dispatch({ type: 'close-popup-item', runtimeInstanceId: gid1, itemId: 'iB' });
    vi.advanceTimersByTime(350);
    expect(eng1.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('replaced');
    const closedSnap = eng1.exportRecoverySnapshot();
    expect(closedSnap.activeGroups[0].itemStates?.iB?.status).toBe('replaced');
    eng1.destroy();

    const engRestored1 = new PlaybackEngine(deck);
    engRestored1.dispatch({ type: 'restore-snapshot', snapshot: closedSnap });
    engRestored1.dispatch({ type: 'resume-from-recovery' });
    vi.advanceTimersByTime(5000);
    expect(engRestored1.getState().activeGroups[0].items.find((i) => i.itemId === 'iA')?.status).toBe('visible');
    expect(engRestored1.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('replaced');
    engRestored1.destroy();

    // Case 2: B is genuinely still waiting (400ms elapsed, 600ms left) -> export -> restore -> resume -> fires at 600ms
    const eng2 = new PlaybackEngine(deck);
    eng2.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
    vi.advanceTimersByTime(400);
    expect(eng2.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('waiting');
    const waitingSnap = eng2.exportRecoverySnapshot();
    expect(waitingSnap.activeGroups[0].itemStates?.iB?.status).toBe('waiting');
    eng2.destroy();

    const engRestored2 = new PlaybackEngine(deck);
    engRestored2.dispatch({ type: 'restore-snapshot', snapshot: waitingSnap });
    engRestored2.dispatch({ type: 'resume-from-recovery' });
    vi.advanceTimersByTime(500);
    expect(engRestored2.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('waiting');
    vi.advanceTimersByTime(150);
    expect(engRestored2.getState().activeGroups[0].items.find((i) => i.itemId === 'iB')?.status).toBe('visible');
    engRestored2.destroy();
  });

  it('v1.5.3 #3: recursively closes orphaned drill-down descendants of exiting non-retained item X while keeping retained K and K subtree on both circle-click and auto internal page switch', () => {
    vi.useFakeTimers();
    const deck = buildTestDeck();
    deck.scenes.parentB = makeSlide('parentB', '父窗页B');
    deck.scenes.childK = makeSlide('childK', '保留子窗K');
    deck.scenes.childX = makeSlide('childX', '普通子窗X');
    deck.scenes.subK = makeSlide('subK', 'K的子孙窗');
    deck.scenes.subD = makeSlide('subD', 'X的下钻子窗D');
    deck.scenes.subD2 = makeSlide('subD2', 'D的下钻孙窗D2');

    deck.popupGroups.grp_1.items = [
      {
        ...deck.popupGroups.grp_1.items[0],
        itemId: 'parentA',
        sceneId: 'pop1',
        pages: [
          { pageId: 'pA', sceneId: 'pop1', label: '页A' },
          { pageId: 'pB', sceneId: 'parentB', label: '页B' },
        ],
        pageSwitchMode: 'auto',
        pageIntervalMs: 600,
        pageTransition: 'fade',
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
      },
    ];

    deck.hotspots.hs_mixed = {
      hotspotId: 'hs_mixed',
      hostSceneId: 'pop1',
      label: '混合子组',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_mixed' },
      disabled: false,
    };
    deck.popupGroups.grp_mixed = {
      groupId: 'grp_mixed',
      hotspotId: 'hs_mixed',
      name: '混合子组(K保留+X普通)',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'itemK',
          sceneId: 'childK',
          pages: [{ pageId: 'k0', sceneId: 'childK', label: 'K' }],
          retainAcrossPages: true,
        },
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'itemX',
          sceneId: 'childX',
          pages: [{ pageId: 'x0', sceneId: 'childX', label: 'X' }],
          retainAcrossPages: false,
        },
      ],
    };

    deck.hotspots.hs_sub_k = {
      hotspotId: 'hs_sub_k',
      hostSceneId: 'childK',
      label: 'K的下钻',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_sub_k' },
      disabled: false,
    };
    deck.popupGroups.grp_sub_k = {
      groupId: 'grp_sub_k',
      hotspotId: 'hs_sub_k',
      name: 'K子树',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'itemSubK',
          sceneId: 'subK',
          pages: [{ pageId: 'sk0', sceneId: 'subK', label: 'SubK' }],
          retainAcrossPages: false,
        },
      ],
    };

    deck.hotspots.hs_sub_d = {
      hotspotId: 'hs_sub_d',
      hostSceneId: 'childX',
      label: 'X的下钻D',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_sub_d' },
      disabled: false,
    };
    deck.popupGroups.grp_sub_d = {
      groupId: 'grp_sub_d',
      hotspotId: 'hs_sub_d',
      name: 'D子树',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'itemD',
          sceneId: 'subD',
          pages: [{ pageId: 'd0', sceneId: 'subD', label: 'D' }],
          retainAcrossPages: false,
        },
      ],
    };

    deck.hotspots.hs_sub_d2 = {
      hotspotId: 'hs_sub_d2',
      hostSceneId: 'subD',
      label: 'D的下钻D2',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_sub_d2' },
      disabled: false,
    };
    deck.popupGroups.grp_sub_d2 = {
      groupId: 'grp_sub_d2',
      hotspotId: 'hs_sub_d2',
      name: 'D2孙树',
      items: [
        {
          ...deck.popupGroups.grp_1.items[0],
          itemId: 'itemD2',
          sceneId: 'subD2',
          pages: [{ pageId: 'd20', sceneId: 'subD2', label: 'D2' }],
          retainAcrossPages: true,
        },
      ],
    };

    const runScenario = (mode: 'circle' | 'auto') => {
      const eng = new PlaybackEngine(deck);
      eng.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs_group' });
      const parentGid = eng.getState().activeGroups[0].runtimeInstanceId;
      eng.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${parentGid}:parentA`, hotspotId: 'hs_mixed' });
      const mixedGid = eng.getState().activeGroups.find((g) => g.groupId === 'grp_mixed')!.runtimeInstanceId;
      eng.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${mixedGid}:itemK`, hotspotId: 'hs_sub_k' });
      eng.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${mixedGid}:itemX`, hotspotId: 'hs_sub_d' });
      const dGid = eng.getState().activeGroups.find((g) => g.groupId === 'grp_sub_d')!.runtimeInstanceId;
      eng.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${dGid}:itemD`, hotspotId: 'hs_sub_d2' });
      expect(eng.getState().activeGroups).toHaveLength(5);

      if (mode === 'circle') {
        eng.dispatch({
          type: 'switch-popup-page',
          runtimeInstanceId: parentGid,
          itemId: 'parentA',
          targetPageIndex: 1,
          source: 'circle',
        });
      } else {
        vi.advanceTimersByTime(650);
      }

      vi.advanceTimersByTime(350);
      const st = eng.getState();
      const activeIds = st.activeGroups.map((g) => g.groupId);
      expect(st.activeGroups.find((g) => g.groupId === 'grp_1')?.items[0].activePageIndex).toBe(1);
      // K and K's subtree remain visible
      expect(activeIds).toContain('grp_mixed');
      expect(activeIds).toContain('grp_sub_k');
      const mixedGrp = st.activeGroups.find((g) => g.groupId === 'grp_mixed')!;
      expect(mixedGrp.items.find((i) => i.itemId === 'itemK')?.status).toBe('visible');
      expect(mixedGrp.items.find((i) => i.itemId === 'itemX')?.status).toBe('replaced');
      const restored = new PlaybackEngine(deck);
      restored.dispatch({ type: 'restore-snapshot', snapshot: eng.exportRecoverySnapshot(), pauseOnRestore: false });
      vi.advanceTimersByTime(5000);
      expect(restored.getState().activeGroups.find(g => g.groupId === 'grp_mixed')?.items.map(i => i.status))
        .toEqual(['visible', 'replaced']);
      restored.destroy();
      // X's drill-down D and grandchild D2 MUST be recursively closed (zero orphans)
      expect(activeIds).not.toContain('grp_sub_d');
      expect(activeIds).not.toContain('grp_sub_d2');
      eng.destroy();
    };

    runScenario('circle');
    runScenario('auto');
  });
});

describe('工程绝对出点与原稿裁尾', () => {
  it('取较早有效值，超片长的出点由原生结束事件处理', () => {
    expect(trimEndpoint(3, 900, 0)).toBe(.9);
    expect(trimEndpoint(3, undefined, 2100)).toBeCloseTo(.9);
    expect(trimEndpoint(3, 1100, 2100)).toBeCloseTo(.9);
    expect(trimEndpoint(3, 800, 2100)).toBe(.8);
    expect(trimEndpoint(3, 3100, 0)).toBeUndefined();
  });
});
