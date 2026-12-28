import { getPopupItemPages, type Cue, type DeckProject, type MediaSlotRef, type PopupGroup, type PopupItem, type PopupPage, type SlideScene } from './schema.js';
import { mediaBindingValid } from './media-instances.js';

export interface CueVideo {
  source: PopupItem;
  page: PopupPage;
  scene: SlideScene;
  slot: MediaSlotRef;
  label: string;
  looping: boolean;
}

// 先展开实际承载页，再按该页的独立图元取候选。不能按资源或标题去重。
export function cueVideos(project: DeckProject, group: PopupGroup, target: PopupItem) {
  const videos: CueVideo[] = [];
  const index = group.items.indexOf(target);
  if (index < 1) return videos;
  for (const [pos, source] of group.items.slice(0, index).entries()) {
    if (!source.itemId || group.items.filter(it => it.itemId === source.itemId).length !== 1) continue;
    const pages = getPopupItemPages(source);
    for (const [n, page] of pages.entries()) {
      if (!page.pageId || pages.filter(it => it.pageId === page.pageId).length !== 1) continue;
      const scene = project.scenes[page.sceneId];
      if (!scene?.mediaSlots.length || scene.sceneId !== page.sceneId || !mediaBindingValid(scene)) continue;
      for (const slot of scene.mediaSlots) {
        const asset = project.sources[scene.sourceId]?.assets[slot.assetId];
        if (slot.kind !== 'video' || !asset || asset.assetId !== slot.assetId ||
          asset.partPath !== slot.partPath || !asset.uncompressedSize) continue;
        const looping = slot.loop || source.playEndMode === 'loop';
        const label = `窗 ${pos + 1} · 第 ${n + 1} 页「${scene.title}」· 图元 ${slot.objectId}` +
          (slot.layer === 'master' ? '（母版）' : slot.layer === 'layout' ? '（版式）' : '') +
          (looping ? '（循环）' : '');
        videos.push({ source, page, scene, slot, label, looping });
      }
    }
  }
  return videos;
}

export function videoCue(cue: Cue, video: CueVideo): Cue {
  return {
    ...cue, type: 'afterMediaEnd', sourceItemId: video.source.itemId,
    sourcePageId: video.page.pageId, sourceSceneId: video.scene.sceneId, mediaSlotId: video.slot.slotId,
  };
}

// 旧稿只有前窗时仅接受唯一解。已写入但失效的标识不能回落到“当前唯一”。
export function resolveVideoCue(project: DeckProject, group: PopupGroup, target: PopupItem) {
  const cue = target.cue;
  if (cue.type !== 'afterMediaEnd' || !cue.sourceItemId) return;
  const candidates = cueVideos(project, group, target).filter(({ source, page, scene, slot }) =>
    source.itemId === cue.sourceItemId &&
    (cue.sourcePageId === undefined || cue.sourcePageId === page.pageId) &&
    (cue.sourceSceneId === undefined || cue.sourceSceneId === scene.sceneId) &&
    (cue.mediaSlotId === undefined || cue.mediaSlotId === slot.slotId)
  );
  if (candidates.length !== 1) return;
  const [match] = candidates;
  // 缺资源的第二路也算在歧义内，不能因为只能播放一路就把旧引用自动转给它。
  if (cue.sourcePageId === undefined || cue.mediaSlotId === undefined) {
    let count = 0;
    for (const page of getPopupItemPages(match.source)) {
      if (cue.sourcePageId !== undefined && page.pageId !== cue.sourcePageId) continue;
      if (cue.sourceSceneId !== undefined && page.sceneId !== cue.sourceSceneId) continue;
      const scene = project.scenes[page.sceneId];
      if (!scene || !mediaBindingValid(scene)) return;
      count += scene.mediaSlots.filter(slot => slot.kind === 'video' &&
        (cue.mediaSlotId === undefined || slot.slotId === cue.mediaSlotId)).length;
    }
    if (count !== 1) return;
  }
  return match;
}

export function cueProblem(item: PopupItem) {
  const { sourceItemId, sourcePageId, mediaSlotId } = item.cue;
  return `找不到唯一的前窗视频（窗 ${sourceItemId || '未指定'}、页 ${sourcePageId || '未指定'}、视频 ${mediaSlotId || '未指定'}），请在出场顺序中重新选择。`;
}

// 只为唯一可证明的旧引用补齐缺项，保留歧义、失效及作者显式指定的全部标识。
export function bindVideoCues(project: DeckProject): DeckProject {
  let result = project;
  for (const [id, group] of Object.entries(project.popupGroups)) {
    let changed = false;
    const items = group.items.map(item => {
      const cue = item.cue;
      if (cue.type !== 'afterMediaEnd' || (cue.sourcePageId && cue.sourceSceneId && cue.mediaSlotId)) return item;
      const match = resolveVideoCue(project, group, item);
      if (!match) return item;
      changed = true;
      return { ...item, cue: videoCue(cue, match) };
    });
    if (changed) {
      if (result === project) result = { ...project, popupGroups: { ...project.popupGroups } };
      result.popupGroups[id] = { ...group, items };
    }
  }
  return result;
}
