import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from '@deckstage/playback';
import { createEmptyProject, HotspotSchema, PopupGroupSchema, SlideSceneSchema } from '@deckstage/project';
import { nextTrialAction, suggestions, trialRoutes } from '../apps/desktop/src/shared/rehearsal-plan.js';
import { readyToConfirm, taskStatus } from '../apps/desktop/src/renderer/RehearsalTests.js';

function fixture() {
  const project = createEmptyProject();
  project.mainOrder = ['home', 'quiet'];
  project.homeSceneId = 'home';
  for (const sceneId of ['home', 'quiet', 'card', 'movie', 'detail', 'hidden']) {
    project.scenes[sceneId] = SlideSceneSchema.parse({
      sceneId, title: sceneId, sourceId: 'deck', html: '', width: 1280, height: 720,
      identity: { contentHash: sceneId, originalSlideNumber: 1 },
      mediaSlots: ['movie', 'hidden', 'quiet'].includes(sceneId) ? ['one', 'two'].map(slotId => ({
        slotId, assetId: 'same', kind: 'video', mimeType: 'video/mp4', partPath: 'film.mp4',
      })) : [],
      mediaSound: sceneId === 'quiet' ? { one: { muted: true }, two: { volume: 0 } } : undefined,
    });
  }
  const rect = { x: 0, y: 0, width: .5, height: .5 };
  const link = (hotspotId: string, hostSceneId: string, pages: string[], disabled = false) => {
    project.hotspots[hotspotId] = HotspotSchema.parse({ hotspotId, hostSceneId, disabled, rect,
      action: { type: 'popup-group', groupId: hotspotId } });
    project.popupGroups[hotspotId] = PopupGroupSchema.parse({ groupId: hotspotId, hotspotId, items: [{
      itemId: 'window', stageRect: rect, sceneId: pages[0], backgroundMode: 'glass',
      pages: pages.map(sceneId => ({ sceneId, pageId: sceneId, mediaSound: sceneId === 'movie'
        ? { one: { volume: .31 }, two: { muted: true } } : undefined })),
    }] });
  };
  link('first', 'home', ['card', 'movie']);
  link('deep', 'movie', ['detail']);
  link('disabled', 'home', ['hidden'], true);
  link('orphan', 'hidden', ['hidden']);
  return project;
}

describe('会前彩排的真实可达路径与核准条件', () => {
  afterEach(() => vi.useRealTimers());

  it('列出所有主页面，排除失效热区和孤立素材，按内页实际音量推荐多路试播', () => {
    const routes = trialRoutes(fixture());
    expect(routes.filter(r => !r.steps.length).map(r => r.sceneId)).toEqual(['home', 'quiet']);
    expect(routes.flatMap(r => r.steps).some(s => ['disabled', 'orphan'].includes(s.hotspotId))).toBe(false);
    expect(suggestions(routes, 'sound').map(r => r.sceneId)).toEqual(['home']);
    const [heavy] = suggestions(routes, 'load');
    expect(heavy).toMatchObject({ sceneId: 'home', glass: 2, windows: 2, videos: 2, audible: 1 });
    expect(heavy.tracks.map(t => [t.volume, t.muted])).toEqual([[.31, false], [1, true]]);
  });

  it('同一引擎按主页面热区、第二内页、内层弹窗逐步进入，销毁不改原稿', () => {
    const project = fixture();
    const original = structuredClone(project);
    const engine = new PlaybackEngine(project, { requireStageAck: true });
    const [route] = suggestions(trialRoutes(project), 'load');
    try {
      for (const type of ['trigger-hotspot', 'switch-popup-page', 'trigger-hotspot']) {
        const action = nextTrialAction(route, engine.getState(), project);
        expect(action).toMatchObject({ type });
        if (typeof action !== 'string') engine.dispatch(action);
      }
      const state = engine.getState();
      expect(nextTrialAction(route, state, project)).toBe('done');
      expect(state.activeGroups.map(group => group.items[0].sceneId)).toEqual(['movie', 'detail']);
    } finally { engine.destroy(); }
    expect(project).toEqual(original);
  });

  it('禁用缺证据的核准，实际画面、有人听音和切页结果分别核对', () => {
    const routes = trialRoutes(fixture());
    const [route] = suggestions(routes, 'load');
    const sample = { reached: true, windows: 2, elapsedMs: 1000, tracks: route.tracks.map((track, index) => ({
      index, volume: track.volume, muted: track.muted, audible: !track.muted,
      progressed: true, firstFrameMs: 58, frames: 30, dropped: 0,
    })) };
    expect(readyToConfirm('load', route)).toBe(false);
    expect(readyToConfirm('load', route, { ...sample, tracks: [] })).toBe(false);
    expect(readyToConfirm('load', route, sample)).toBe(true);
    expect(readyToConfirm('sound', route, sample)).toBe(false);
    expect(readyToConfirm('sound', route, { ...sample, cut: true })).toBe(true);
    expect(readyToConfirm('sound', route, { ...sample, cut: true, error: '中断' })).toBe(false);
    const catalog = { routes, errors: [], warnings: [], fontCheck: false };
    expect(taskStatus('load', catalog, {})).toBe('未测');
    expect(taskStatus('load', { ...catalog, errors: ['供稿已变'] }, {})).toBe('阻断');
  });

  it('延迟出场不能绕过，循环热区不会无限扩展', () => {
    vi.useFakeTimers();
    const project = fixture();
    project.popupGroups.first.items[0].cue = { type: 'afterDelay', base: 'group', delayMs: 500 };
    project.popupGroups.deep.items[0].pages![0].sceneId = 'home';
    const routes = trialRoutes(project);
    expect(routes).toHaveLength(5);
    const [route] = suggestions(routes, 'load');
    const engine = new PlaybackEngine(project);
    try {
      engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'first' });
      expect(nextTrialAction(route, engine.getState(), project)).toBe('wait');
      vi.advanceTimersByTime(500);
      expect(nextTrialAction(route, engine.getState(), project)).toMatchObject({ type: 'switch-popup-page' });
    } finally { engine.destroy(); }
  });
});
