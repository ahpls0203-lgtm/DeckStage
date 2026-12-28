import { describe, expect, it } from 'vitest';
import {
  applyNavHotspotToAllMain,
  applySourceUpdatePlan,
  buildShadowStripCss,
  buildSourceUpdatePlan,
  cloneSceneToMainFlow,
  commitHistory,
  compilePopupChrome,
  computeEffectiveBlurPx,
  computeFitLayout,
  createEmptyProject,
  createHistory,
  DeckProjectSchema,
  getSourceReferenceSummary,
  redoHistory,
  removeSourceFromProject,
  resolveSceneCss,
  runPreflightCheck,
  snapStageRectToNativeRatio,
  syncMultiPagePopupNavHotspots,
  undoHistory,
  type PopupItem,
  type SlideScene,
} from '../packages/project/src/index.js';

function makeScene(id: string, title: string, overrides: Partial<SlideScene> = {}): SlideScene {
  return {
    sceneId: id,
    sourceId: 'src_1',
    title,
    identity: {
      creationId: `cid_${id}`,
      slideId: `sid_${id}`,
      contentHash: `hash_${id}`,
      originalSlideNumber: 1,
    },
    width: 1280,
    height: 720,
    html: `<div class="slide">${title}</div>`,
    css: '',
    mediaSlots: [],
    fonts: [],
    missingFonts: [],
    elementAnchors: [
      {
        elementId: 'el_1',
        creationId: 'el_cid_1',
        name: 'Title Box',
        textHash: 'txt_1',
        rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.2 },
      },
    ],
    diagnostics: [],
    ...overrides,
  };
}

describe('@deckstage/project', () => {
  it('computes contain, stretch, and native ratio snapping accurately', () => {
    // 4:3 slide inside 16:9 box with contain -> centered horizontally
    const contain = computeFitLayout(800, 450, 1024, 768, 'contain');
    expect(contain.contentRect.height).toBeCloseTo(450, 1);
    expect(contain.contentRect.width).toBeCloseTo(600, 1);
    expect(contain.contentRect.x).toBeCloseTo(100, 1);

    // stretch fills full box
    const stretch = computeFitLayout(800, 450, 1024, 768, 'stretch');
    expect(stretch.contentRect.width).toBe(800);
    expect(stretch.contentRect.height).toBe(450);

    // snap square box on 16:9 stage to 4:3 native ratio
    const snapped = snapStageRectToNativeRatio(
      { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
      1280,
      720,
      1024,
      768
    );
    const pxW = snapped.width * 1280;
    const pxH = snapped.height * 720;
    expect(pxW / pxH).toBeCloseTo(4 / 3, 2);
  });

  it('supports undo/redo history snapshots', () => {
    const p0 = createEmptyProject('初始稿');
    let h = createHistory(p0);
    h = commitHistory(h, { ...h.present, name: '改名1' }, '改名1');
    h = commitHistory(h, { ...h.present, name: '改名2' }, '改名2');
    expect(h.present.name).toBe('改名2');

    h = undoHistory(h);
    expect(h.present.name).toBe('改名1');
    h = undoHistory(h);
    expect(h.present.name).toBe('初始稿');
    h = redoHistory(h);
    expect(h.present.name).toBe('改名1');
  });

  it('remaps slides & element-anchored hotspots cleanly on source PPT hot-reload', () => {
    const base = createEmptyProject('热更新测试');
    const s1 = makeScene('scn_1', '封面');
    const s2 = makeScene('scn_2', '详情');
    base.sources.src_1 = {
      sourceId: 'src_1',
      revisionId: 'rev_1',
      fileName: 'v1.pptx',
      originalPath: '/tmp/v1.pptx',
      fileSize: 1000,
      mtimeMs: 1,
      importedAt: new Date().toISOString(),
      slideCount: 2,
      assets: {},
      diagnostics: [],
    };
    base.scenes = { scn_1: s1, scn_2: s2 };
    base.mainOrder = ['scn_1', 'scn_2'];
    base.hotspots.hs_1 = {
      hotspotId: 'hs_1',
      hostSceneId: 'scn_1',
      label: '跟随标题',
      rect: { x: 0.1, y: 0.1, width: 0.4, height: 0.2 },
      anchorMode: 'element',
      anchorRef: {
        elementId: 'el_1',
        creationId: 'el_cid_1',
        name: 'Title Box',
        textHash: 'txt_1',
        relativeRect: { x: 0, y: 0, width: 1, height: 1 },
      },
      action: { type: 'nav-next' },
      disabled: false,
    };

    // New PPT reorders slides, moves Title Box to x=0.3, y=0.25, and adds a 3rd slide
    const incoming: SlideScene[] = [
      makeScene('new_2', '详情新版', { identity: s2.identity }),
      makeScene('new_1', '封面新版', {
        identity: s1.identity,
        elementAnchors: [
          {
            elementId: 'el_1',
            creationId: 'el_cid_1',
            name: 'Title Box',
            textHash: 'txt_1',
            rect: { x: 0.3, y: 0.25, width: 0.4, height: 0.2 },
          },
        ],
      }),
      makeScene('new_3', '新增页', {
        identity: { creationId: 'cid_new_3', contentHash: 'hash_new_3', originalSlideNumber: 3 },
      }),
    ];

    const plan = buildSourceUpdatePlan(base, 'src_1', incoming);
    expect(plan.summary.matched).toBe(2);
    expect(plan.summary.added).toBe(1);
    expect(plan.summary.followedElements).toBe(1);

    const updated = applySourceUpdatePlan(base, { ...base.sources.src_1, revisionId: 'rev_2' }, incoming, plan);
    expect(updated.scenes.scn_1.title).toBe('封面新版');
    expect(updated.hotspots.hs_1.rect.x).toBeCloseTo(0.3, 3);
    expect(updated.hotspots.hs_1.rect.y).toBeCloseTo(0.25, 3);
    expect(updated.mainOrder).toContain('new_3');
  });

  it('flags unbound popup items and computes light HTML eligibility in preflight', () => {
    const p = createEmptyProject('预检测试');
    p.scenes.scn_1 = makeScene('scn_1', '首页');
    p.mainOrder = ['scn_1'];
    p.hotspots.hs_1 = {
      hotspotId: 'hs_1',
      hostSceneId: 'scn_1',
      label: '空弹窗热区',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_1' },
      disabled: false,
    };
    p.popupGroups.grp_1 = {
      groupId: 'grp_1',
      hotspotId: 'hs_1',
      name: '弹窗组 1',
      items: [
        {
          itemId: 'itm_1',
          sceneId: null,
          label: '未绑定项',
          stageRect: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.6,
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

    const report = runPreflightCheck(p);
    expect(report.blockingCount).toBe(1);
    expect(report.eligibleForSingleHtml).toBe(true);
  });

  it('keeps v1 projects backward-compatible and compiles v1.2.0 frosted surfaces and custom shapes', () => {
    const legacyItem: PopupItem = {
      itemId: 'itm_legacy',
      sceneId: 'scn_1',
      label: '旧版卡片',
      stageRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
      fitMode: 'contain',
      backgroundMode: 'clear',
      glassIntensity: 0.6,
      lowerVideoPolicy: 'continue',
      playEndMode: 'hold',
      enterEffect: 'hero-zoom',
      exitEffect: 'hero-zoom',
      retainAcrossPages: false,
      cue: { type: 'immediate', base: 'group', delayMs: 0 },
      replaceItemIds: [],
    };
    const legacyChrome = compilePopupChrome(legacyItem, 640, 360);
    expect(legacyChrome.isFrosted).toBe(false);
    expect(legacyChrome.blurPx).toBe(0);
    expect(legacyChrome.clipPathCss).toBeNull();
    expect(legacyChrome.borderRadiusCss).toBe('12px');

    const sharpChrome = compilePopupChrome(
      { ...legacyItem, shape: { kind: 'rect', radius: 0 } },
      640,
      360
    );
    expect(sharpChrome.borderRadiusCss).toBe('0px');
    expect(sharpChrome.clipPathCss).toBeNull();

    const ellipseChrome = compilePopupChrome(
      { ...legacyItem, shape: { kind: 'ellipse', lockAspect: true } },
      400,
      400
    );
    expect(ellipseChrome.borderRadiusCss).toBe('50%');
    expect(ellipseChrome.topRightOutside).toBe(true);

    const trapChrome = compilePopupChrome(
      {
        ...legacyItem,
        surface: {
          mode: 'frosted-glass',
          tint: 'adaptive',
          opacity: 0.55,
          blurPx: 18,
          hairline: true,
          stripPlates: true,
          keepChartPlate: false,
        },
        shape: { kind: 'trapezoid', topInset: 0.18 },
      },
      640,
      360,
      {
        bgLuminance: 0.9,
        ink: 'dark',
        hideElementIds: ['el_bg'],
        opaquePictureIds: [],
        wouldHideAll: false,
      }
    );
    expect(trapChrome.isFrosted).toBe(true);
    expect(trapChrome.resolvedTint).toBe('light');
    expect(trapChrome.blurPx).toBe(18);
    expect(trapChrome.clipPathCss).toContain('polygon(');
    expect(trapChrome.svgPointsAttr).toBeTruthy();
    expect(trapChrome.topRightOutside).toBe(true);
    expect(trapChrome.stripCss).toContain('.pp-slide');
    expect(trapChrome.stripCss).toContain('[data-spid="el_bg"]');

    const stripCss = buildShadowStripCss(
      {
        bgLuminance: 0.95,
        ink: 'dark',
        hideElementIds: ['el_bg'],
        opaquePictureIds: [],
        wouldHideAll: false,
      },
      { stripPlates: true, keepChartPlate: false }
    );
    expect(stripCss).toContain('.pp-slide');
    expect(stripCss).toContain('[data-spid="el_bg"]');

    expect(
      computeEffectiveBlurPx(24, {
        concurrentVideos: 3,
        frostedCardCount: 3,
        cardIndex: 0,
        stageWidth: 1920,
        gpuHardwareCompositing: true,
      })
    ).toBe(8);
    expect(
      computeEffectiveBlurPx(24, {
        concurrentVideos: 3,
        frostedCardCount: 3,
        cardIndex: 2,
        stageWidth: 1920,
        gpuHardwareCompositing: true,
      })
    ).toBe(0);
    expect(
      computeEffectiveBlurPx(24, {
        concurrentVideos: 0,
        frostedCardCount: 1,
        cardIndex: 0,
        stageWidth: 3840,
        gpuHardwareCompositing: true,
      })
    ).toBe(16);
    expect(
      computeEffectiveBlurPx(20, {
        concurrentVideos: 0,
        frostedCardCount: 1,
        cardIndex: 0,
        stageWidth: 1920,
        gpuHardwareCompositing: false,
      })
    ).toBe(0);

    const p = createEmptyProject('磨砂诊断');
    p.scenes.scn_1 = makeScene('scn_1', '图表页', {
      plate: {
        bgLuminance: 0.92,
        ink: 'dark',
        hideElementIds: [],
        opaquePictureIds: ['pic_1'],
        wouldHideAll: true,
      },
    });
    p.mainOrder = ['scn_1'];
    p.hotspots.hs_1 = {
      hotspotId: 'hs_1',
      hostSceneId: 'scn_1',
      label: '磨砂热区',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_1' },
      disabled: false,
    };
    p.popupGroups.grp_1 = {
      groupId: 'grp_1',
      hotspotId: 'hs_1',
      name: '磨砂组',
      items: [
        {
          ...legacyItem,
          sceneId: 'scn_1',
          surface: {
            mode: 'frosted-glass',
            tint: 'dark',
            opacity: 0.75,
            blurPx: 16,
            hairline: true,
            stripPlates: true,
            keepChartPlate: false,
          },
        },
      ],
    };
    const parsed = DeckProjectSchema.parse({ ...p, schemaVersion: 1 });
    expect(parsed.schemaVersion).toBe(1);
    const diagCodes = runPreflightCheck(p).diagnostics.map((d) => d.code);
    expect(diagCodes).toContain('FROST_TEXT_CONTRAST');
    expect(diagCodes).toContain('OPAQUE_PICTURE_ON_FROST');
    expect(diagCodes).toContain('FROST_WOULD_HIDE_ALL');

    // 0% opacity frosted glass: truly transparent when blur=0, imperceptible 0.005 alpha when blur>0
    const zeroBlurZeroOpacity = compilePopupChrome(
      {
        ...legacyItem,
        surface: {
          mode: 'frosted-glass',
          tint: 'dark',
          opacity: 0,
          blurPx: 0,
          hairline: true,
          stripPlates: true,
          keepChartPlate: false,
        },
      },
      600,
      400
    );
    expect(zeroBlurZeroOpacity.plateRgba).toBe('transparent');

    const withBlurZeroOpacity = compilePopupChrome(
      {
        ...legacyItem,
        surface: {
          mode: 'frosted-glass',
          tint: 'dark',
          opacity: 0,
          blurPx: 16,
          hairline: true,
          stripPlates: true,
          keepChartPlate: false,
        },
      },
      600,
      400
    );
    expect(withBlurZeroOpacity.plateRgba).toBe('rgba(10, 12, 16, 0.005)');
    expect(withBlurZeroOpacity.stripCss).toContain('#fafafa');
    expect(withBlurZeroOpacity.stripCss).toContain('#f8f8f8');
  });

  it('supports v1.4.0 multi-PPT cloning, safe source removal, per-slide wipe transition & glass-reveal exit', () => {
    const p = createEmptyProject('多 PPT 编排测试');
    p.mainTransition = 'wipe';
    p.sources.src_a = {
      sourceId: 'src_a',
      revisionId: 'rev_a',
      fileName: '主汇报.pptx',
      originalPath: '/tmp/a.pptx',
      fileSize: 100,
      mtimeMs: 1,
      importedAt: new Date().toISOString(),
      slideCount: 1,
      assets: {},
      diagnostics: [],
    };
    p.sources.src_b = {
      sourceId: 'src_b',
      revisionId: 'rev_b',
      fileName: '素材库.pptx',
      originalPath: '/tmp/b.pptx',
      fileSize: 200,
      mtimeMs: 2,
      importedAt: new Date().toISOString(),
      slideCount: 2,
      assets: {},
      diagnostics: [],
    };
    p.scenes.scn_a1 = makeScene('scn_a1', '主封面', { sourceId: 'src_a', transition: 'cover' });
    p.scenes.scn_b1 = makeScene('scn_b1', '素材图1', { sourceId: 'src_b', transition: 'blur-dissolve' });
    p.scenes.scn_b2 = makeScene('scn_b2', '素材图2', { sourceId: 'src_b' });
    p.mainOrder = ['scn_a1'];
    p.homeSceneId = 'scn_a1';
    p.hotspots.hs_cross = {
      hotspotId: 'hs_cross',
      hostSceneId: 'scn_a1',
      label: '跨PPT弹窗',
      rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp_cross' },
      disabled: false,
    };
    p.popupGroups.grp_cross = {
      groupId: 'grp_cross',
      hotspotId: 'hs_cross',
      name: '跨PPT弹窗组',
      items: [
        {
          itemId: 'itm_cross',
          sceneId: 'scn_b2',
          label: '素材图2',
          stageRect: { x: 0.3, y: 0.2, width: 0.5, height: 0.5 },
          fitMode: 'contain',
          backgroundMode: 'clear',
          glassIntensity: 0.65,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'glass-reveal',
          exitEffect: 'glass-reveal',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
        },
      ],
    };

    const parsed = DeckProjectSchema.parse(p);
    expect(parsed.mainTransition).toBe('wipe');
    expect(parsed.scenes.scn_a1.transition).toBe('cover');
    expect(parsed.popupGroups.grp_cross.items[0].exitEffect).toBe('glass-reveal');

    const cloned = cloneSceneToMainFlow(parsed, 'scn_b1', 'scn_a1');
    expect(cloned).not.toBeNull();
    expect(cloned!.project.mainOrder).toEqual(['scn_a1', cloned!.clonedSceneId]);
    expect(cloned!.project.scenes[cloned!.clonedSceneId].title).toBe('素材图1 (副本)');
    expect(cloned!.project.scenes[cloned!.clonedSceneId].clonedFromSceneId).toBe('scn_b1');

    // Add a nav-goto hotspot targeting src_b
    const withNavGoto = {
      ...cloned!.project,
      hotspots: {
        ...cloned!.project.hotspots,
        hs_goto_b: {
          hotspotId: 'hs_goto_b',
          hostSceneId: 'scn_a1',
          label: '跳素材页',
          rect: { x: 0.5, y: 0.5, width: 0.2, height: 0.1 },
          anchorMode: 'fixed' as const,
          action: { type: 'nav-goto' as const, targetSceneId: 'scn_b1' },
          disabled: false,
        },
      },
    };

    const refs = getSourceReferenceSummary(withNavGoto, 'src_b');
    expect(refs.inMainCount).toBe(1);
    expect(refs.inPopupCount).toBe(1);
    expect(refs.inNavGotoCount).toBe(1);
    expect(refs.clonedCount).toBe(1);
    expect(refs.totalScenes).toBe(2);

    const afterRemove = removeSourceFromProject(withNavGoto, 'src_b');
    expect(afterRemove.sources.src_b).toBeUndefined();
    expect(afterRemove.mainOrder).toEqual(['scn_a1']);
    expect(afterRemove.popupGroups.grp_cross.items[0].sceneId).toBeNull();
    expect(afterRemove.hotspots.hs_goto_b.disabled).toBe(true);
  });

  it('preserves per-slide transitions and does not pollute mainOrder on material PPT hot-reload', () => {
    const p = createEmptyProject('素材热更新回归');
    p.sources.src_main = {
      sourceId: 'src_main',
      revisionId: 'rev_m1',
      fileName: '主稿.pptx',
      originalPath: '/tmp/main.pptx',
      role: 'primary',
      fileSize: 100,
      mtimeMs: 1,
      importedAt: new Date().toISOString(),
      slideCount: 1,
      assets: {},
      diagnostics: [],
    };
    p.sources.src_mat = {
      sourceId: 'src_mat',
      revisionId: 'rev_mat1',
      fileName: '素材库.pptx',
      originalPath: '/tmp/mat.pptx',
      role: 'material',
      fileSize: 200,
      mtimeMs: 2,
      importedAt: new Date().toISOString(),
      slideCount: 1,
      assets: {},
      diagnostics: [],
    };
    const m1 = makeScene('scn_m1', '主封面', { sourceId: 'src_main', transition: 'wipe' });
    const mat1 = makeScene('scn_mat1', '素材旧页', { sourceId: 'src_mat', transition: 'cover' });
    p.scenes = { scn_m1: m1, scn_mat1: mat1 };
    p.mainOrder = ['scn_m1'];

    // Hot-reload material PPT with 1 matched slide + 1 brand-new slide
    const incomingMat: SlideScene[] = [
      makeScene('mat_new_1', '素材新版', { sourceId: 'src_mat', identity: mat1.identity }),
      makeScene('mat_new_2', '素材新增页', {
        sourceId: 'src_mat',
        identity: { creationId: 'cid_mat_added', contentHash: 'hash_mat_added', originalSlideNumber: 2 },
      }),
    ];
    const matPlan = buildSourceUpdatePlan(p, 'src_mat', incomingMat);
    const afterMatUpdate = applySourceUpdatePlan(
      p,
      { ...p.sources.src_mat, revisionId: 'rev_mat2', slideCount: 2 },
      incomingMat,
      matPlan
    );

    // mainOrder MUST remain untouched (still length 1: only scn_m1)
    expect(afterMatUpdate.mainOrder).toEqual(['scn_m1']);
    // Matched material slide MUST retain its per-slide transition override
    expect(afterMatUpdate.scenes.scn_mat1.title).toBe('素材新版');
    expect(afterMatUpdate.scenes.scn_mat1.transition).toBe('cover');
    // Added material slide exists in scenes catalog
    expect(afterMatUpdate.scenes.mat_new_2).toBeDefined();

    // Hot-reload primary PPT preserves its per-slide 'wipe' transition AND appends new slide to mainOrder
    const incomingMain: SlideScene[] = [
      makeScene('m_new_1', '主封面新版', { sourceId: 'src_main', identity: m1.identity }),
      makeScene('m_new_2', '主稿新增页', {
        sourceId: 'src_main',
        identity: { creationId: 'cid_m_added', contentHash: 'hash_m_added', originalSlideNumber: 2 },
      }),
    ];
    const mainPlan = buildSourceUpdatePlan(afterMatUpdate, 'src_main', incomingMain);
    const afterMainUpdate = applySourceUpdatePlan(
      afterMatUpdate,
      { ...afterMatUpdate.sources.src_main, revisionId: 'rev_m2', slideCount: 2 },
      incomingMain,
      mainPlan
    );
    expect(afterMainUpdate.scenes.scn_m1.transition).toBe('wipe');
    expect(afterMainUpdate.mainOrder).toEqual(['scn_m1', 'm_new_2']);
  });

  it('syncs multi-page popup nav hotspots ONLY for PopupItems with >=2 internal pages and transfers ownership cleanly', () => {
    const p = createEmptyProject('双层弹窗热区同步');
    p.scenes.m1 = makeScene('m1', '主1');
    p.scenes.p1 = makeScene('p1', '弹1');
    p.scenes.p2 = makeScene('p2', '弹2');
    p.mainOrder = ['m1'];

    const baseItem = {
      stageRect: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      fitMode: 'contain' as const,
      backgroundMode: 'clear' as const,
      glassIntensity: 0.5,
      lowerVideoPolicy: 'continue' as const,
      playEndMode: 'hold' as const,
      enterEffect: 'fade' as const,
      exitEffect: 'fade' as const,
      retainAcrossPages: false,
      cue: { type: 'immediate' as const, base: 'group' as const, delayMs: 0 },
      replaceItemIds: [],
      pageSwitchMode: 'manual' as const,
      pageIntervalMs: 4000,
      pageTransition: 'fade' as const,
    };

    p.hotspots.hs_g1 = {
      hotspotId: 'hs_g1',
      hostSceneId: 'm1',
      label: '组1',
      rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'g1' },
      disabled: false,
    };
    p.popupGroups.g1 = {
      groupId: 'g1',
      hotspotId: 'hs_g1',
      name: '组1',
      items: [
        { ...baseItem, itemId: 'g1_i1', sceneId: 'p1', label: '独立窗1' },
        { ...baseItem, itemId: 'g1_i2', sceneId: 'p2', label: '独立窗2' },
      ],
    };

    // Two separate single-page independent popup windows MUST NOT generate bottom nav hotspots
    let synced = syncMultiPagePopupNavHotspots(p, 'g1');
    expect(Object.values(synced.hotspots).filter((h) => h.autoPopupNavGroupId === 'g1')).toHaveLength(0);

    // Add 2nd internal page to g1_i1 -> creates 4 auto nav hotspots (2 on p1, 2 on p2)
    synced.popupGroups.g1.items[0].pages = [
      { pageId: 'pp1', sceneId: 'p1', label: '弹1' },
      { pageId: 'pp2', sceneId: 'p2', label: '弹2' },
    ];
    synced = syncMultiPagePopupNavHotspots(synced, 'g1');
    const g1Navs = Object.values(synced.hotspots).filter((h) => h.autoPopupNavGroupId === 'g1');
    expect(g1Navs).toHaveLength(4);
    expect(g1Navs.filter((h) => h.hostSceneId === 'p1').map((h) => h.action.type).sort()).toEqual(['nav-next', 'nav-prev']);

    // Cross-group ownership transfer: g2 also has a multi-page item using p1 and p2
    synced.hotspots.hs_g2 = {
      hotspotId: 'hs_g2',
      hostSceneId: 'm1',
      label: '组2',
      rect: { x: 0.3, y: 0.1, width: 0.1, height: 0.1 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'g2' },
      disabled: false,
    };
    synced.popupGroups.g2 = {
      groupId: 'g2',
      hotspotId: 'hs_g2',
      name: '组2',
      items: [
        {
          ...baseItem,
          itemId: 'g2_i1',
          sceneId: 'p1',
          pages: [
            { pageId: 'g2_pp1', sceneId: 'p1', label: '弹1' },
            { pageId: 'g2_pp2', sceneId: 'p2', label: '弹2' },
          ],
          label: '多页窗',
        },
      ],
    };
    synced = syncMultiPagePopupNavHotspots(synced, 'g2');
    expect(Object.values(synced.hotspots).filter((h) => h.autoPopupNavGroupId)).toHaveLength(4);

    // Drop g1_i1 back to 1 page -> auto nav hotspots transfer ownership to g2
    synced.popupGroups.g1.items[0].pages = [{ pageId: 'pp1', sceneId: 'p1', label: '弹1' }];
    synced = syncMultiPagePopupNavHotspots(synced, 'g1');
    const allAutoNavs = Object.values(synced.hotspots).filter((h) => h.autoPopupNavGroupId);
    expect(allAutoNavs).toHaveLength(4);
    expect(allAutoNavs.every((h) => h.autoPopupNavGroupId === 'g2')).toBe(true);
  });

  it('returns exact added, skippedExisting, and skippedPopup counts from applyNavHotspotToAllMain', () => {
    const p = createEmptyProject('批量导航反馈计数');
    p.scenes.m1 = makeScene('m1', '主1');
    p.scenes.m2 = makeScene('m2', '主2');
    p.scenes.m3 = makeScene('m3', '主3');
    p.scenes.p1 = makeScene('p1', '弹窗页');
    p.mainOrder = ['m1', 'm2', 'm3', 'p1'];
    p.hotspots.hs_nav1 = {
      hotspotId: 'hs_nav1',
      hostSceneId: 'm1',
      label: '下一页',
      rect: { x: 0.9, y: 0.9, width: 0.08, height: 0.08 },
      anchorMode: 'fixed',
      action: { type: 'nav-next' },
      disabled: false,
    };
    p.hotspots.hs_nav2 = {
      hotspotId: 'hs_nav2',
      hostSceneId: 'm2',
      label: '已有下一页',
      rect: { x: 0.88, y: 0.88, width: 0.08, height: 0.08 },
      anchorMode: 'fixed',
      action: { type: 'nav-next' },
      disabled: false,
    };
    p.popupGroups.g1 = {
      groupId: 'g1',
      hotspotId: 'hs_dummy',
      name: '弹窗',
      items: [
        {
          itemId: 'i1',
          sceneId: 'p1',
          pages: [{ pageId: 'pp1', sceneId: 'p1', label: '弹窗页' }],
          pageSwitchMode: 'manual',
          pageIntervalMs: 4000,
          pageTransition: 'fade',
          label: '弹窗',
          stageRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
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
        },
      ],
    };

    const res = applyNavHotspotToAllMain(p, 'hs_nav1');
    expect(res.addedCount).toBe(1); // m3
    expect(res.skippedExistingCount).toBe(1); // m2
    expect(res.skippedPopupCount).toBe(1); // p1
  });

  it('resolves shared sourceStyles CSS and falls back to legacy per-scene CSS seamlessly', () => {
    const newScene = makeScene('s_new', '新版共享样式', { sourceId: 'src_1', css: '' });
    const legacyScene = makeScene('s_old', '旧版内嵌样式', { sourceId: 'src_1', css: '.legacy { left: 10px; }' });
    const sourceStyles = { src_1: '.pp-shape { position: absolute; left: 20px; top: 8px; }' };
    expect(resolveSceneCss(newScene, sourceStyles)).toBe(sourceStyles.src_1);
    expect(resolveSceneCss(legacyScene, sourceStyles)).toBe('.legacy { left: 10px; }');
    expect(resolveSceneCss(null, sourceStyles)).toBe('');
  });
});
