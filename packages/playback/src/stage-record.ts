import {
  AnimationRecoveryStateSchema, MediaPlaybackRecoveryStateSchema,
  type DeckProject, type MediaPlaybackRecoveryState, type RecoverySnapshot,
} from '@deckstage/project';
import type { LiveStageState, StagePlaybackState, StageSample } from './types.js';

export type SessionState = StagePlaybackState & { live: LiveStageState };

// 只保存放映状态，场景、原媒体及热区定义始终只读引用工程。
export interface SceneRecord {
  state: SessionState;
  sample?: StageSample;
  savedAt: string;
}

function popupLayer(group: string, item: string, page?: string) {
  return `${group}:${item}` + (page === undefined ? '' : `:page:${encodeURIComponent(page)}`);
}

function layers(state: StagePlaybackState) {
  const entries = [];
  if (state.currentMainSceneId) entries.push({ layer: 'main', sceneId: state.currentMainSceneId });
  for (const group of state.activeGroups) {
    if (group.closing) continue;
    for (const item of group.items) {
      if (item.status !== 'visible' && item.status !== 'entering') continue;
      const page = item.pages[item.activePageIndex];
      entries.push({
        layer: popupLayer(group.runtimeInstanceId, item.itemId, item.pages.length > 1 ? page?.pageId : undefined),
        sceneId: item.sceneId,
        mediaRunId: item.mediaRunId,
      });
    }
  }
  return entries;
}

// 冷启动的旧记录可同时带有多张内页的位置。先核对当前全部实例，再只剔除已知的非当前页。
// 缺动画仍按旧记录降级；缺路、错代次和未知键不能借此绕过恢复核验。
export function dropInactivePageMedia(project: DeckProject, state: StagePlaybackState, media: StageSample['mediaStates']) {
  const extra = new Set(Object.keys(media));
  for (const { layer, sceneId, mediaRunId } of layers(state)) {
    const scene = project.scenes[sceneId];
    if (!scene) return;
    for (const slot of scene.mediaSlots) {
      const key = `${layer}:${sceneId}:${slot.slotId}`;
      if (!extra.delete(key)) return;
      const run = media[key].mediaRunId;
      if (mediaRunId && run && run !== mediaRunId) return;
    }
  }
  if (!extra.size) return;
  for (const group of state.activeGroups) {
    for (const item of group.items) {
      if (item.status !== 'visible' || item.pages.length < 2) continue;
      for (const [index, page] of item.pages.entries()) {
        if (index === item.activePageIndex) continue;
        const layer = popupLayer(group.runtimeInstanceId, item.itemId, page.pageId);
        for (const slot of project.scenes[page.sceneId]?.mediaSlots ?? []) {
          const key = `${layer}:${page.sceneId}:${slot.slotId}`;
          if (extra.has(key)) delete media[key];
        }
      }
    }
  }
}

// 只认本次实际可见的实例。不能用同文件另一路时码或上一轮的媒体快照补齐采集。
export function readSample(
  project: DeckProject, state: StagePlaybackState, report: Partial<StageSample>, priorInk?: string
): StageSample | undefined {
  const sample: StageSample = { mediaStates: {}, animationStates: {}, ink: report.ink ?? priorInk };
  if (sample.ink !== undefined && (typeof sample.ink !== 'string' ||
      (sample.ink !== '' && !sample.ink.startsWith('data:image/png;base64,')))) return;
  for (const { layer, sceneId, mediaRunId } of layers(state)) {
    const scene = project.scenes[sceneId];
    if (!scene) return;
    const key = `${layer}:${sceneId}`;
    const timing = (scene.playerSlideData as { timing?: unknown } | undefined)?.timing;
    if (timing || report.animationStates?.[key]) {
      const step = AnimationRecoveryStateSchema.safeParse(report.animationStates?.[key]);
      if (!step.success) return;
      sample.animationStates[key] = step.data;
    }
    for (const slot of scene.mediaSlots) {
      const id = `${key}:${slot.slotId}`;
      const source = report.mediaStates?.[id];
      if (!source || !Number.isFinite(source.currentTime) || typeof source.paused !== 'boolean' ||
          typeof source.ended !== 'boolean' || (mediaRunId && source.mediaRunId && source.mediaRunId !== mediaRunId)) return;
      const result = MediaPlaybackRecoveryStateSchema.safeParse(source);
      if (!result.success || sample.mediaStates[id]) return;
      sample.mediaStates[id] = result.data;
    }
  }
  return sample;
}

// 沿用已登记的源修订、页面内容摘要及每个媒体流摘要，未登记 SHA 的旧稿回退到可用的流标识。
function fingerprint(project: DeckProject, sceneId: string): string {
  const scene = project.scenes[sceneId];
  if (!scene) return '';
  const source = project.sources[scene.sourceId];
  return JSON.stringify([scene.identity.contentHash, scene.sourceId, source?.revisionId,
    scene.mediaSlots.map(slot => {
      const asset = source?.assets?.[slot.assetId];
      return [slot.slotId, slot.assetId, asset?.sha256, asset?.crc32 ?? slot.crc32,
        asset?.uncompressedSize ?? slot.byteLength, slot.trimInMs, slot.trimOutMs, slot.loop];
    })]);
}

export function snapshotMatches(project: DeckProject, snapshot: RecoverySnapshot): boolean {
  // 运行实例一律按先宿主、再子窗写出。损坏的自环、孤儿和重号不可进入下层暂停链。
  const groups = new Set<string>();
  const hosts = new Set(['main']);
  for (const group of snapshot.activeGroups) {
    const def = project.popupGroups[group.groupId];
    if (!def || groups.has(group.runtimeInstanceId) || !hosts.has(group.hostInstanceId)) return false;
    groups.add(group.runtimeInstanceId);
    for (const itemId of group.visibleItemIds) {
      if (!def.items.some(item => item.itemId === itemId)) return false;
      hosts.add(group.runtimeInstanceId + ':' + itemId);
    }
  }
  return Boolean(project.scenes[snapshot.currentMainSceneId]) && snapshot.projectRevision === project.activeRevision &&
    (snapshot.projectId === undefined || snapshot.projectId === project.projectId) &&
    (!snapshot.mainOrder || (snapshot.mainOrder.length === project.mainOrder.length &&
      snapshot.mainOrder.every((id, index) => project.mainOrder[index] === id))) &&
    Object.entries(snapshot.sceneFingerprints ?? {}).every(([id, value]) =>
      value !== '' && fingerprint(project, id) === value);
}

export function serializeScene(
  project: DeckProject, record: SceneRecord,
  mediaTimes: Record<string, number> = {}, states?: Record<string, MediaPlaybackRecoveryState>
): RecoverySnapshot {
  const { state, sample, savedAt } = record;
  const mediaStates: Record<string, MediaPlaybackRecoveryState> = {};
  const times = { ...mediaTimes };
  for (const [key, value] of Object.entries(states ?? sample?.mediaStates ?? state.restoredMediaStates ?? {})) {
    if (!Number.isFinite(value?.currentTime) || value.currentTime < 0) continue;
    mediaStates[key] = { ...value, paused: Boolean(value.paused), ended: Boolean(value.ended) };
    times[key] = value.currentTime;
  }
  return {
    formatVersion: 1, savedAt, projectId: project.projectId, projectRevision: project.activeRevision,
    mainOrder: [...project.mainOrder], currentMainSceneId: state.currentMainSceneId ?? '',
    sceneFingerprints: Object.fromEntries(layers(state).map(({ sceneId }) => [sceneId, fingerprint(project, sceneId)])),
    instanceId: state.live.instanceId, epoch: state.live.epoch, mode: state.live.mode, fault: state.live.fault,
    mainTransitionKey: state.mainTransitionKey, showAudienceHotspotHints: state.showAudienceHotspotHints,
    mediaStates: Object.keys(mediaStates).length ? mediaStates : undefined,
    animationStates: structuredClone(sample?.animationStates ?? state.restoredAnimationStates),
    ink: sample?.ink ?? state.restoredInk,
    activeGroups: state.activeGroups.filter(group => !group.closing).map(group => ({
      runtimeInstanceId: group.runtimeInstanceId, groupId: group.groupId, hotspotId: group.hotspotId,
      hostInstanceId: group.hostInstanceId, retained: group.retained,
      originRect: group.originRect && { ...group.originRect },
      visibleItemIds: group.items.filter(item => item.status === 'visible').map(item => item.itemId),
      mediaTimes: times, pinnedItemId: group.pinnedItemId, focusedItemId: group.focusedItemId, paused: group.paused,
      itemStates: Object.fromEntries(group.items.map(item => [item.itemId, {
        activePageIndex: item.activePageIndex, activePageId: item.pages[item.activePageIndex]?.pageId,
        mediaRunId: item.mediaRunId, pageTransitionKey: item.pageTransitionKey, zOrder: item.zOrder,
        pagePinned: item.pagePinned, pageManualTakeover: item.pageManualTakeover,
        pageRemainingMs: item.pageRemainingMs, remainingDelayMs: item.remainingDelayMs,
        delayStarted: item.delayStarted, status: item.status,
      }])),
    })),
  };
}
