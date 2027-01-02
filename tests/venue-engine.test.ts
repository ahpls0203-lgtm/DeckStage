import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyProject, HotspotSchema, PopupGroupSchema, SlideSceneSchema, RecoverySnapshotSchema,
} from '../packages/project/src/index.js';
import { PlaybackEngine, type StageSample } from '../packages/playback/src/index.js';

const open = { type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'detail' } as const;
const send = { type: 'stage-send', sceneId: 'selection' } as const;
const sample: StageSample = {
  mediaStates: {
    'main:original:movie': { currentTime: 8.125, paused: false, ended: false, muted: true, volume: 0.2 },
    'main:original:paused': { currentTime: 6, paused: true, ended: false, directlyControlled: true },
    'main:original:finished': { currentTime: 12, paused: true, ended: true },
  },
  animationStates: { 'main:original': {
    step: 2, elapsedMs: -60, lastMainMediaAgoMs: 120, doneCommands: ['play'],
    triggers: [{ index: 0, step: 1, elapsedMs: 80 }],
  } },
  ink: 'data:image/png;base64,aW5r',
};
const empty: StageSample = { mediaStates: {}, animationStates: {} };

function deck() {
  const project = createEmptyProject();
  project.mainOrder = ['before', 'original', 'selection', 'next', 'last'];
  project.homeSceneId = 'original';
  for (const sceneId of [...project.mainOrder, 'detail', 'extra']) {
    project.scenes[sceneId] = SlideSceneSchema.parse({
      sceneId, sourceId: 'deck', title: sceneId, width: 1280, height: 720, html: '',
      identity: { originalSlideNumber: 1, contentHash: sceneId },
      ...(sceneId === 'original' ? {
        playerSlideData: { timing: { main: [] } },
        mediaSlots: ['movie', 'paused', 'finished'].map(slotId => ({
          slotId, assetId: 'same', kind: 'video', mimeType: 'video/mp4', partPath: 'same.mp4',
        })),
      } : {}),
    });
  }
  const stageRect = { x: 0, y: 0, width: 0.5, height: 0.5 };
  project.hotspots.detail = HotspotSchema.parse({
    ...open, hostSceneId: 'original', rect: stageRect, action: { type: 'popup-group', groupId: 'panel' },
  });
  project.popupGroups.panel = PopupGroupSchema.parse({
    groupId: 'panel', hotspotId: 'detail', items: [
      { itemId: 'pages', sceneId: 'detail', stageRect, pageSwitchMode: 'auto', pageIntervalMs: 1000,
        pages: ['detail', 'extra'].map(sceneId => ({ sceneId, pageId: sceneId })) },
      { itemId: 'later', sceneId: 'extra', stageRect, cue: { type: 'afterDelay', delayMs: 1200 } },
    ],
  });
  return project;
}

describe('会场输出与唯一返回点', () => {
  let engine: PlaybackEngine;
  const state = () => engine.getState();
  const id = () => ({ epoch: state().live.epoch, instanceId: state().live.instanceId });
  const dispatch = (command: Parameters<PlaybackEngine['dispatch']>[0]) => engine.dispatch(command);
  const ack = (data = state().currentMainSceneId === 'original' ? sample : empty) =>
    dispatch({ type: 'stage-ready', ...id(), ...data });
  const capture = () => dispatch({ type: 'stage-captured', ...id(), ...sample });
  const items = () => state().activeGroups[0].items;
  beforeEach(() => {
    vi.useFakeTimers();
    engine = new PlaybackEngine(deck(), { requireStageAck: true });
  });
  afterEach(() => {
    engine.destroy();
    vi.useRealTimers();
  });

  it('观众进程丢失时恢复最后一份完整时码和批注，认屏后等待新进程逐路回执', () => {
    const stale = id();
    dispatch({ type: 'stage-sample', ...stale, ...sample });
    dispatch({ type: 'stage-protect', reason: '画面中断', black: true, rendererLost: true });
    expect(state().restoredMediaStates).toEqual(sample.mediaStates);
    expect(state().restoredAnimationStates).toEqual(sample.animationStates);
    expect(state().restoredInk).toBe(sample.ink);
    dispatch({ type: 'stage-protect', reason: '认屏', black: true });
    dispatch({ type: 'stage-clear-fault' });
    dispatch({ type: 'stage-ready', ...stale, ...sample });
    dispatch({ type: 'stage-unblack' });
    expect(state().live).toMatchObject({mode: 'black', pending: 'restoring'});
    ack();
    expect(state().live.pending).toBeUndefined();
    expect(state().live.mode).toBe('black');
  });

  it('只保留一次独立快按，焦点丢失清空，切换代次不跨保护', () => {
    const first = id();
    for (let i = 0; i < 3; i++) dispatch({ type: 'nav-next', ...first });
    expect(state().currentMainSceneId).toBe('selection');
    const second = id();
    ack();
    expect(state().currentMainSceneId).toBe('next');
    dispatch({ type: 'stage-ready', ...second });
    expect(state().live.pending).toBe('navigate');
    dispatch({ type: 'nav-next' });
    dispatch({ type: 'stage-cancel-queue' });
    ack();
    expect(state().currentMainSceneId).toBe('next');
    const stale = id();
    dispatch({ type: 'stage-hold' });
    dispatch({ type: 'stage-resume' });
    ack();
    dispatch({ type: 'nav-next', ...stale });
    expect(state().currentMainSceneId).toBe('next');
  });

  it('观众回执前的指定页跳转只保留一个，拒绝错代和错实例', () => {
    const stale = id();
    dispatch({ type: 'nav-goto', sceneId: 'selection' });
    dispatch({ type: 'nav-goto', sceneId: 'before', ...stale });
    dispatch({ type: 'nav-goto', sceneId: 'before', ...id(), instanceId: 'other' });
    dispatch({ type: 'nav-goto', sceneId: 'last' });
    dispatch({ type: 'nav-next' });
    dispatch({ type: 'stage-ready', ...stale });
    expect(state().currentMainSceneId).toBe('selection');
    ack();
    expect(state().currentMainSceneId).toBe('last');
    expect(state().live.pending).toBe('navigate');
    dispatch({ type: 'nav-goto', sceneId: 'before' });
    dispatch({ type: 'stage-protect', reason: '认屏', black: true });
    dispatch({ type: 'stage-clear-fault' }); dispatch({ type: 'stage-unblack' });
    dispatch({ type: 'stage-resume' }); ack();
    expect(state().currentMainSceneId).toBe('selection');
  });

  it('明确点回原页时立即撤回在途转场，必须重新核准，旧回执不能放行', () => {
    dispatch({ type: 'stage-sample', ...id(), ...sample });
    dispatch({ type: 'nav-goto', sceneId: 'selection' });
    const first = id();
    vi.advanceTimersByTime(85);
    dispatch({ type: 'nav-goto', sceneId: 'original', ...first });
    expect(state()).toMatchObject({ currentMainSceneId: 'original', live: { pending: 'navigate' } });
    expect(id()).toEqual({ ...first, epoch: first.epoch + 1 });
    expect(engine.exportStableRecoverySnapshot().mediaStates).toEqual(sample.mediaStates);
    dispatch({ type: 'stage-ready', ...first });
    dispatch({ type: 'stage-failed', ...first, reason: '迟到' });
    expect(state().live).toMatchObject({ mode: 'live', pending: 'navigate' });
    ack();
    expect(state().live.pending).toBeUndefined();
  });

  it.each(['nav-next', 'nav-prev'] as const)('%s 后独立反向键等首跳回执，原层只留到回切', step => {
    dispatch({ type: step });
    const first = state().currentMainSceneId;
    dispatch({ type: step === 'nav-next' ? 'nav-prev' : 'nav-next', ...id() });
    expect(state()).toMatchObject({ currentMainSceneId: first, retainOutgoingSceneId: 'original' });
    expect(engine.exportStableRecoverySnapshot()).not.toHaveProperty('retainOutgoingSceneId');
    const changes: unknown[] = [];
    engine.subscribe(s => changes.push([s.currentMainSceneId, s.live?.pending]));
    ack();
    expect(changes).toEqual([[first, 'navigate'], ['original', 'navigate']]);
    expect(state().retainOutgoingSceneId).toBeUndefined();
    expect(engine.exportStableRecoverySnapshot().currentMainSceneId).toBe(first);
    dispatch({ type: 'stage-black' });
    expect(state()).toMatchObject({ currentMainSceneId: first, live: { mode: 'black' } });
  });

  it('失焦清除反向留层，已有第二次前进时不能被第三次后退或点回抢占', () => {
    dispatch({ type: 'nav-next' }); dispatch({ type: 'nav-prev' });
    dispatch({ type: 'stage-cancel-queue' });
    expect(state().retainOutgoingSceneId).toBeUndefined();
    dispatch({ type: 'nav-next' }); dispatch({ type: 'nav-prev' });
    dispatch({ type: 'nav-goto', sceneId: 'original' });
    expect(state().currentMainSceneId).toBe('selection');
    expect(state().retainOutgoingSceneId).toBeUndefined();
    ack();
    expect(state().currentMainSceneId).toBe('next');
  });

  it('明确送出接管反向待办，只在当前页核准后采集', () => {
    dispatch({ type: 'nav-next' }); dispatch({ type: 'nav-prev' });
    dispatch({ type: 'stage-send', sceneId: 'last' });
    expect(state().retainOutgoingSceneId).toBeUndefined();
    expect(state().live.pending).toBe('navigate');
    ack();
    expect(state()).toMatchObject({ currentMainSceneId: 'selection', live: { pending: 'capture' } });
  });

  it('原路返回待办遇到首跳失败时清除，迟到回执不能解黑', () => {
    dispatch({ type: 'nav-next' }); dispatch({ type: 'nav-prev' });
    const first = id();
    dispatch({ type: 'stage-failed', ...first, reason: '转场画面不完整' });
    dispatch({ type: 'stage-ready', ...first });
    expect(state().retainOutgoingSceneId).toBeUndefined();
    expect(state()).toMatchObject({ currentMainSceneId: 'original', live: { mode: 'black', retryable: true } });
  });

  it('跨页跳转后方向键只回退一页，不复用非目标层', () => {
    dispatch({ type: 'nav-goto', sceneId: 'last' }); dispatch({ type: 'nav-prev' });
    expect(state().retainOutgoingSceneId).toBeUndefined();
    ack();
    expect(state().currentMainSceneId).toBe('next');
  });

  it.each([0, 101, 260])('收窗或已提交未确认时 %i ms 保护，完整原页、原窗、余时都在', elapsed => {
    dispatch(open);
    vi.advanceTimersByTime(700);
    dispatch({ type: 'stage-sample', ...id(), ...sample });
    dispatch({ type: 'nav-next' });
    dispatch(send);
    const stale = id();
    vi.advanceTimersByTime(elapsed);
    const snapshot = engine.exportRecoverySnapshot();
    expect(snapshot.currentMainSceneId).toBe('original');
    expect(snapshot.activeGroups[0].visibleItemIds).toEqual(['pages']);
    expect(snapshot.mediaStates).toEqual(sample.mediaStates);
    dispatch({ type: 'stage-black' });
    dispatch({ type: 'stage-ready', ...stale });
    dispatch({ type: 'stage-resume' });
    dispatch(send);
    dispatch({ type: 'nav-goto', sceneId: 'next' });
    vi.advanceTimersByTime(5000);
    expect(state().live.mode).toBe('black');
    expect(state().currentMainSceneId).toBe('original');
    expect(items()[0]).toMatchObject({ status: 'visible', pageRemainingMs: 300 });
    dispatch({ type: 'stage-unblack' });
    expect(state().live.mode).toBe('hold');
    expect(engine.handleEscape()).toBe(false);
    dispatch({ type: 'stage-resume' });
    vi.advanceTimersByTime(900);
    expect(state().live.mode).toBe('hold');
    ack();
    vi.advanceTimersByTime(299);
    expect(items()[0].activePageIndex).toBe(0);
    vi.advanceTimersByTime(1);
    expect(items()[0].activePageIndex).toBe(1);
    vi.advanceTimersByTime(200);
    expect(items()[1].status).toBe('visible');
    expect(state().live.returnSceneId).toBeUndefined();
  });

  it('转场后同步取样，连查三页，重复返回不重置媒体、动画或批注', () => {
    dispatch({ type: 'nav-prev' }); ack();
    dispatch({ type: 'nav-next' });
    dispatch({ type: 'nav-goto', sceneId: 'last' }); dispatch(send);
    expect(state().live.pending).toBe('navigate');
    ack();
    expect(state().live.pending).toBe('capture');
    const original = id();
    capture(); ack();
    for (const target of ['next', 'last']) {
      dispatch({ type: 'nav-next' }); ack();
      expect(state().currentMainSceneId).toBe(target);
    }
    dispatch({ type: 'stage-send', sceneId: 'next' }); ack();
    vi.advanceTimersByTime(60_000);
    const persisted = RecoverySnapshotSchema.parse(JSON.parse(JSON.stringify(engine.exportRecoverySnapshot())));
    expect(persisted.currentMainSceneId).toBe('original');
    expect(persisted.reference?.currentMainSceneId).toBe('next');
    expect(persisted.mediaStates).toEqual(sample.mediaStates);
    dispatch({ type: 'stage-return' });
    expect(state().live).toMatchObject({ instanceId: original.instanceId, pending: 'returning' });
    const returning = id();
    dispatch({ type: 'stage-return' });
    expect(id()).toEqual(returning);
    expect(state()).toMatchObject({
      restoredMediaStates: sample.mediaStates, restoredAnimationStates: sample.animationStates, restoredInk: sample.ink,
    });
    ack();
    expect(state().live).toMatchObject({ mode: 'live' });
    expect(state().live.returnSceneId).toBeUndefined();
    dispatch({ type: 'stage-return' });
    expect(id()).toEqual(returning);
  });

  it('冻结送出静止参考页，返回仍为定格，原页双计时与固定内页保持', () => {
    dispatch(open);
    const { runtimeInstanceId } = state().activeGroups[0];
    const pin = { type: 'switch-popup-page', source: 'circle', runtimeInstanceId, itemId: 'pages' } as const;
    vi.advanceTimersByTime(750);
    dispatch(pin);
    const original = items()[0];
    dispatch({ type: 'stage-hold' });
    dispatch(send); capture(); ack();
    expect(state().live.mode).toBe('hold');
    dispatch({ type: 'stage-resume' }); ack();
    vi.advanceTimersByTime(5000);
    dispatch({ type: 'stage-return' }); ack();
    expect(state().live.mode).toBe('hold');
    expect(items()[0]).toEqual(original);
    dispatch({ type: 'stage-resume' }); ack();
    vi.advanceTimersByTime(449);
    expect(items()[1].status).toBe('waiting');
    vi.advanceTimersByTime(1);
    expect(items()[1].status).toBe('visible');
    dispatch(pin);
    vi.advanceTimersByTime(250);
    expect(items()[0].activePageIndex).toBe(1);
  });

  it('残缺、迟到或其他实例的取样不送出，屏幕故障不可用普通重试越过', () => {
    dispatch({ type: 'stage-send', sceneId: 'detail' });
    expect(state().live.pending).toBeUndefined();
    dispatch(send);
    dispatch({ type: 'stage-captured', ...id(), ...sample, instanceId: 'other' });
    expect(state().live.pending).toBe('capture');
    const stale = id();
    dispatch({ type: 'stage-captured', ...id(), ...sample, mediaStates: {} });
    expect(state().live.retryable).toBe(true);
    expect(state().currentMainSceneId).toBe('original');
    dispatch({ type: 'stage-captured', ...stale, ...sample });
    dispatch({ type: 'stage-protect', reason: '认屏', black: true });
    dispatch({ type: 'stage-retry' });
    dispatch({ type: 'stage-unblack' });
    expect(state().live).toMatchObject({ mode: 'black', fault: '认屏' });
    dispatch({ type: 'stage-clear-fault' });
    dispatch({ type: 'stage-unblack' });
    expect(state().live).toMatchObject({ mode: 'black', retryable: true });
    dispatch({ type: 'stage-retry' });
    expect(state().live.pending).toBe('capture');
    capture();
    expect(state().currentMainSceneId).toBe('original');
    expect(state().live.mode).toBe('black');
    dispatch({ type: 'stage-unblack' });
    expect(state().live.mode).toBe('hold');
  });

  it('返回失败保留原主线，重试核准后仍在黑屏下，撤黑不能自动复播', () => {
    dispatch(send); capture(); ack();
    dispatch({ type: 'stage-black' });
    dispatch({ type: 'stage-return' });
    const stale = id();
    dispatch({ type: 'stage-failed', ...stale, reason: '定位失败' });
    expect(state().live).toMatchObject({ mode: 'black', returnSceneId: 'original', retryable: true });
    expect(state().currentMainSceneId).toBe('selection');
    dispatch({ type: 'stage-retry' });
    dispatch({ type: 'stage-ready', ...stale, ...sample });
    expect(state().live.pending).toBe('restoring');
    ack();
    expect(state().currentMainSceneId).toBe('original');
    expect(state().live.returnSceneId).toBeUndefined();
    dispatch({ type: 'stage-unblack' });
    expect(state().live.mode).toBe('hold');
  });

  it('临时查看时重启只还原主线，确认前拒绝导航与关闭，素材不符拒绝套用', () => {
    const project = deck();
    engine.destroy();
    engine = new PlaybackEngine(project, { requireStageAck: true });
    dispatch(open);
    dispatch(send); capture(); ack();
    const snapshot = engine.exportRecoverySnapshot();
    engine.destroy();
    engine = new PlaybackEngine(project, { requireStageAck: true });
    dispatch({ type: 'restore-snapshot', snapshot, pauseOnRestore: false });
    ack();
    dispatch({ type: 'stage-resume' });
    dispatch({ type: 'close-all' });
    dispatch({ type: 'nav-next' });
    vi.advanceTimersByTime(5000);
    expect(state()).toMatchObject({ currentMainSceneId: 'original', awaitingRecoveryResume: true });
    expect(items()[0].activePageIndex).toBe(0);
    dispatch({ type: 'resume-from-recovery' }); ack();
    expect(state().awaitingRecoveryResume).toBe(false);
    project.scenes.original.mediaSlots[0].assetId = 'changed';
    dispatch({ type: 'restore-snapshot', snapshot });
    expect(state().live.fault).toContain('素材');
  });

  it.each(['完整', '缺动画', '缺当前路', '未知键', '漏回执', '错代次', '错时码', '错播停', '错音量'])(
    '冷恢复只忽略同窗另一内页的位置 · %s', scenario => {
      const project = deck();
      project.scenes.detail.mediaSlots = project.scenes.original.mediaSlots.slice(0, 1);
      project.popupGroups.panel.items[0].pages![1].sceneId = 'detail';
      const source = new PlaybackEngine(project);
      source.dispatch(open);
      const group = source.getState().activeGroups[0].runtimeInstanceId;
      const slot = (page: string) => `${group}:pages:page:${page}:detail:movie`;
      const current = { ...sample.mediaStates['main:original:movie'], currentTime: 1 };
      const visible = { ...sample.mediaStates, [slot('detail')]: current };
      const saved: StageSample['mediaStates'] = { ...visible, [slot('extra')]: { ...current, currentTime: 3, paused: true } };
      if (scenario === '错代次') saved[slot('detail')] = { ...current, mediaRunId: 'stale' };
      if (scenario === '错时码') saved[slot('detail')] = { ...current, currentTime: 1.051 };
      if (scenario === '错播停') saved[slot('detail')] = { ...current, paused: true };
      if (scenario === '错音量') saved[slot('detail')] = { ...current, volume: 1 };
      if (scenario === '缺当前路') delete saved[slot('detail')];
      if (scenario === '未知键') saved[slot('unknown')] = current;
      const snapshot = source.exportRecoverySnapshot({}, saved);
      source.destroy();
      if (scenario !== '缺动画') snapshot.animationStates = sample.animationStates;
      engine.destroy();
      engine = new PlaybackEngine(project, { requireStageAck: true });
      dispatch({ type: 'restore-snapshot', snapshot });
      const fallback = ['缺动画', '缺当前路', '错代次'].includes(scenario);
      expect(state().recoveryMediaMode).toBe(fallback ? 'fallback-start' : 'exact');
      ack({ ...sample, mediaStates: scenario === '漏回执' ? sample.mediaStates : visible });
      dispatch({ type: 'resume-from-recovery' });
      if (scenario === '完整' || scenario === '缺动画') {
        expect(state().live.pending).toBe('resume');
        expect(state().restoredMediaStates).toEqual(visible);
        ack({ ...sample, mediaStates: visible });
        expect(state().live.mode).toBe('live');
      } else {
        expect(state().live.fault).toBeTruthy();
        expect(state().awaitingRecoveryResume).toBe(true);
      }
    });

  it('稳定存档入口对纯引擎也保留收窗前的原场景，普通关闭被保护抢断不丢窗', () => {
    engine.destroy();
    engine = new PlaybackEngine(deck());
    dispatch(open);
    dispatch({ type: 'nav-next' });
    expect(engine.exportStableRecoverySnapshot().activeGroups[0].visibleItemIds).toEqual(['pages']);
    dispatch({ type: 'stage-hold' });
    dispatch({ type: 'stage-resume' });
    dispatch({ type: 'close-all' });
    dispatch({ type: 'stage-hold' });
    vi.advanceTimersByTime(2000);
    expect(items()[0].status).toBe('visible');
  });

  it('返回回执即使实例正确也不能放过错时码、错播停或错音量', () => {
    dispatch(send); capture(); ack();
    dispatch({ type: 'stage-return' });
    for (const patch of [{ currentTime: 8.2 }, { paused: true }, { volume: 1 }]) {
      const key = 'main:original:movie';
      ack({ ...sample, mediaStates: { ...sample.mediaStates, [key]: { ...sample.mediaStates[key], ...patch } } });
      expect(state().live).toMatchObject({ mode: 'black', retryable: true, returnSceneId: 'original' });
      dispatch({ type: 'stage-retry' });
    }
    ack();
    expect(state().live.returnSceneId).toBeUndefined();
  });

  it('在参考页翻动中点返回，迟到的换页回执不能取消返回', () => {
    dispatch(send); capture(); ack();
    dispatch({ type: 'nav-next' });
    const stale = id();
    dispatch({ type: 'stage-return' });
    dispatch({ type: 'stage-ready', ...stale });
    expect(state().live.pending).toBe('returning');
    ack();
    expect(state().currentMainSceneId).toBe('original');
  });

  it('回执超时只能进入保护，销毁后清除待办和时钟', () => {
    dispatch(send); capture();
    vi.advanceTimersByTime(20_000);
    expect(state().live).toMatchObject({ mode: 'black', retryable: true });
    expect(state().currentMainSceneId).toBe('original');
    dispatch({ type: 'stage-retry' });
    engine.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
