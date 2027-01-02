import { getPopupItemPages, soundForPage, type DeckProject, type Hotspot, type PopupPage } from '@deckstage/project';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';

// 每步从上一步已呈现的内页进入。存储业务标识，播放时再查本轮生成的运行实例。
type Step = { hotspotId: string; itemId?: string; pageIndex?: number };
export type TrialTrack = {
  sceneId: string; hotspotId?: string; itemId?: string; slotId: string;
  label: string; video: boolean; muted: boolean; volume: number;
};
export interface TrialRoute {
  id: string;
  sceneId: string;
  page: number;
  title: string;
  path: string[];
  steps: Step[];
  tracks: TrialTrack[];
  windows: number;
  glass: number;
  cues: number;
  videos: number;
  audible: number;
  score: number;
}

function describe(project: DeckProject, sceneId: string, page: number, steps: Step[]): TrialRoute {
  const path: string[] = [], tracks: TrialTrack[] = [];
  let windows = 0, glass = 0, cues = 0;
  const include = (id: string, location: string, popup?: PopupPage, hotspotId?: string, itemId?: string) => {
    const scene = project.scenes[id];
    if (!scene) return;
    const source = soundForPage(scene, popup ? popup.mediaSound : scene.mediaSound);
    for (const slot of source.mediaSlots) {
      tracks.push({
        sceneId: id, hotspotId, itemId, slotId: slot.slotId,
        video: slot.kind === 'video', muted: slot.muted, volume: slot.volume,
        label: [location, '原稿第 ' + scene.identity.originalSlideNumber + ' 页',
          slot.partPath.split('/').pop() || slot.slotId, '图元 ' + (slot.objectId ?? slot.slotId)].join(' · '),
      });
    }
  };
  include(sceneId, '主页面');
  for (const step of steps) {
    const hs = project.hotspots[step.hotspotId];
    if (hs?.action.type !== 'popup-group') continue;
    const group = project.popupGroups[hs.action.groupId];
    const selected = group.items.find(item => item.itemId === step.itemId);
    const name = hs.label || group.name || '弹窗';
    path.push(selected ? name + ' / ' + (selected.label || '窗口') + ' 第 ' + (1 + (step.pageIndex ?? 0)) + ' 页' : name);
    for (const item of group.items) {
      const pages = getPopupItemPages(item);
      const index = step.itemId === item.itemId ? step.pageIndex ?? 0 : 0;
      const target = pages[index];
      if (!target) continue;
      windows++;
      if (item.backgroundMode === 'glass') glass++;
      if (item.cue.type !== 'immediate' || item.replaceItemIds.length || pages.length > 1) cues++;
      const location = name + ' / ' + (item.label || item.itemId) + (pages.length > 1 ? ' 内页 ' + (index + 1) : '');
      include(target.sceneId, location, target, step.hotspotId, item.itemId);
    }
  }
  const videos = tracks.filter(t => t.video).length;
  const audible = tracks.filter(t => !t.muted && t.volume > 0).length;
  // 候选只是待测上限。延迟、相互替换和下层暂停会改变实际同播数，结论看观众端逐路样本。
  const score = videos * 10 + glass * 6 + windows * 2 + cues * 3 + Math.max(0, steps.length - 1) * 3;
  return { id: JSON.stringify([sceneId, steps]), page, sceneId, title: project.scenes[sceneId].title,
    path, steps, tracks, windows, glass, cues, videos, audible, score };
}

// 对每个主页面只走一次同一热区的最短路径，避免循环窗口和所有内页的笛卡尔积。
export function trialRoutes(project: DeckProject): TrialRoute[] {
  const byHost = new Map<string, Hotspot[]>();
  for (const hs of Object.values(project.hotspots)) {
    if (hs.disabled || hs.action.type !== 'popup-group' || !project.popupGroups[hs.action.groupId]?.items.length) continue;
    const list = byHost.get(hs.hostSceneId) ?? [];
    list.push(hs);
    byHost.set(hs.hostSceneId, list);
  }
  const routes: TrialRoute[] = [];
  project.mainOrder.forEach((sceneId, index) => {
    if (!project.scenes[sceneId]) return;
    const add = (steps: Step[]) => routes.push(describe(project, sceneId, index + 1, steps));
    add([]);
    const seen = new Set<string>();
    const queue: { host: string; path: Step[] }[] = [{ host: sceneId, path: [] }];
    for (const { host, path } of queue) {
      for (const hs of byHost.get(host) ?? []) {
        const { hotspotId, action } = hs;
        if (seen.has(hotspotId) || action.type !== 'popup-group') continue;
        seen.add(hotspotId);
        const group = project.popupGroups[action.groupId];
        add([...path, { hotspotId }]);
        for (const item of group.items) {
          getPopupItemPages(item).forEach(({ sceneId: inner }, pageIndex) => {
            if (!project.scenes[inner]) return;
            const route = [...path, { hotspotId, itemId: item.itemId, pageIndex }];
            if (pageIndex > 0) add(route);
            if (byHost.has(inner)) queue.push({ host: inner, path: route });
          });
        }
      }
    }
  });
  return routes;
}

export function suggestions(routes: TrialRoute[], task: 'load' | 'sound') {
  const weight = (r: TrialRoute) => task === 'load' ? r.score : r.audible * 100 + r.tracks.length;
  const seen = new Set<string>();
  return routes.filter(route => task === 'load' ? route.videos || route.glass || route.cues || route.windows > 1
    : route.audible > 0).sort((a, b) => weight(b) - weight(a)).filter(route => {
      if (seen.has(route.sceneId)) return false;
      seen.add(route.sceneId);
      return true;
    }).slice(0, 3);
}

// 不跨过延迟、播完或嵌套依赖。只有真实窗口可见才下发下一步。
export function nextTrialAction(route: TrialRoute, state: StagePlaybackState, project: DeckProject): PlaybackCommand | 'wait' | 'done' {
  if (state.currentMainSceneId !== route.sceneId || state.live?.pending || state.live?.fault) return 'wait';
  let host = 'main';
  for (const step of route.steps) {
    const hs = project.hotspots[step.hotspotId];
    const layer = state.activeGroups.find(g => !g.closing && g.hotspotId === step.hotspotId && g.hostInstanceId === host);
    if (!layer) return { type: 'trigger-hotspot', hostInstanceId: host, hotspotId: hs.hotspotId, originRect: hs.rect };
    if (!step.itemId) continue;
    const item = layer.items.find(i => i.itemId === step.itemId && i.status === 'visible');
    if (!item) return 'wait';
    if (step.pageIndex !== undefined && item.activePageIndex !== step.pageIndex) {
      return { type: 'switch-popup-page', runtimeInstanceId: layer.runtimeInstanceId, itemId: item.itemId,
        source: 'circle', targetPageIndex: step.pageIndex };
    }
    host = layer.runtimeInstanceId + ':' + item.itemId;
  }
  return 'done';
}
