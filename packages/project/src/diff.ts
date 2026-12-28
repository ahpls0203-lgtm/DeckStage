import { copyScenesForSource, retainPlayback } from './media-instances.js';
import { getPopupItemPages, resolveSceneCss, type DeckProject, type Hotspot, type NormalizedRect,
  type SlideElementAnchor, type SlideScene, type SourceRevision } from './schema.js';
import { clampNormalizedRect } from './geometry.js';
import { checkSourceMedia, mediaKey, rebindCopy, sceneReferences } from './scene-assets.js';
import { matchSource, type SlideMatchResult } from './source-match.js';

export type { SlideMatchResult };

export interface SourceUpdateChoices {
  pages?: Record<string, number | 'keep'>;
  anchors?: Record<string, number | 'fixed' | 'disable' | 'keep'>;
  append?: boolean;
}

export interface HotspotRemapPreview {
  hotspotId: string;
  hostSceneId: string;
  status: 'kept-fixed' | 'followed-element' | 'needs-confirmation' | 'target-deleted' | 'disabled' | 'confirmed';
  oldRect: NormalizedRect;
  newRect: NormalizedRect;
  anchorRef?: Hotspot['anchorRef'];
  reason?: string;
}

export interface SourceUpdatePlan {
  sourceId: string;
  baseRevision: string;
  incomingIds: string[];
  choices: SourceUpdateChoices;
  copies: Record<string, string>;
  slideMatches: SlideMatchResult[];
  addedSlideIndices: number[];
  hotspotPreviews: HotspotRemapPreview[];
  summary: {
    matched: number;
    added: number;
    deleted: number;
    ambiguous: number;
    moved: number;
    modified: number;
    followedElements: number;
    hotspotsNeedConfirm: number;
  };
}

export function bindElement(rect: NormalizedRect, anchor: SlideElementAnchor): NonNullable<Hotspot['anchorRef']> {
  const { rect: box, transform: _transform, ...identity } = anchor;
  return { ...identity, relativeRect: {
    x: (rect.x - box.x) / box.width, y: (rect.y - box.y) / box.height,
    width: rect.width / box.width, height: rect.height / box.height,
  } };
}

function findAnchor(hs: Hotspot, before: SlideScene, after: SlideScene) {
  const ref = hs.anchorRef;
  if (!ref) return;
  const unique = (anchors: SlideElementAnchor[], predicate: (a: SlideElementAnchor) => boolean) => {
    const hits = anchors.filter(predicate);
    return hits.length === 1 ? hits[0] : undefined;
  };
  const previous = unique(before.elementAnchors, a => a.elementId === ref.elementId);
  if (!previous) return;
  if (ref.creationId) {
    const isOriginal = (a: SlideElementAnchor) => a.creationId === ref.creationId;
    const target = unique(after.elementAnchors, isOriginal);
    if (unique(before.elementAnchors, isOriginal) !== previous || !target ||
      (ref.kind && target.kind !== ref.kind)) return;
    return target;
  }
  const target = unique(after.elementAnchors, a => a.elementId === ref.elementId);
  if (!target || (ref.kind && ref.kind !== target.kind)) return;
  if ((ref.textHash && ref.textHash === target.textHash) ||
      (ref.resourceHash && ref.resourceHash === target.resourceHash)) return target;
  // 1.6.6 记录没有资源指纹，须从原图元回查。名称、页号和空文本都不能独立确认。
  const parts = (sc: SlideScene) => sceneReferences(sc).filter(r => r.objectId === ref.elementId)
    .map(r => mediaKey(r.assetId)).join('|');
  const original = parts(before);
  if (original && original === parts(after)) return target;
}

// 在组内先逆变换到原图元局部坐标，再按新稿的组合、翻转和旋转映射四角。
function followRect(hs: Hotspot, old: SlideScene, anchor: SlideElementAnchor): NormalizedRect {
  const before = old.elementAnchors.find(a => a.elementId === hs.anchorRef?.elementId)?.transform;
  const rel = hs.anchorRef?.relativeRect ?? { x: 0, y: 0, width: 1, height: 1 };
  if (before && anchor.transform && !(rel.x === 0 && rel.y === 0 && rel.width === 1 && rel.height === 1)) {
    const [a,b,c,d,e,f] = before;
    const [u,v,w,z,x,y] = anchor.transform;
    const det = a * d - b * c;
    if (Math.abs(det) > 1e-12) {
      const xs: number[] = [], ys: number[] = [];
      for (const left of [hs.rect.x, hs.rect.x + hs.rect.width]) {
        for (const top of [hs.rect.y, hs.rect.y + hs.rect.height]) {
          const rx = (d * (left - e) - c * (top - f)) / det;
          const ry = (a * (top - f) - b * (left - e)) / det;
          xs.push(u * rx + w * ry + x);
          ys.push(v * rx + z * ry + y);
        }
      }
      const left = Math.min(...xs), top = Math.min(...ys);
      return clampNormalizedRect({ x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }, 0);
    }
  }
  return clampNormalizedRect({
    x: anchor.rect.x + rel.x * anchor.rect.width, y: anchor.rect.y + rel.y * anchor.rect.height,
    width: rel.width * anchor.rect.width, height: rel.height * anchor.rect.height,
  }, 0);
}

function previewHotspots(project: DeckProject, incoming: SlideScene[], matches: SlideMatchResult[],
  choices: SourceUpdateChoices) {
  const lookup = new Map(matches.map(m => [m.oldSceneId, m]));
  const affected = (id: string) => lookup.get(id)?.newSlideIndex === null;
  const previews: HotspotRemapPreview[] = [];
  for (const hs of Object.values(project.hotspots)) {
    const { hotspotId, hostSceneId, action, rect } = hs;
    const match = lookup.get(hostSceneId);
    const broken = (action.type === 'nav-goto' && affected(action.targetSceneId)) ||
      (action.type === 'nav-home' && project.homeSceneId && affected(project.homeSceneId)) ||
      (action.type === 'popup-group' && project.popupGroups[action.groupId]?.items
        .some(item => getPopupItemPages(item).some(p => affected(p.sceneId))));
    if (!match && !broken) continue;
    const preview: HotspotRemapPreview = { hotspotId, hostSceneId, oldRect: rect, newRect: rect, status: 'kept-fixed' };
    previews.push(preview);
    const decision = choices.anchors?.[hotspotId];
    if (decision === 'disable' || hs.disabled) {
      preview.status = 'disabled';
      continue;
    }
    if (broken || match?.newSlideIndex === null) {
      preview.status = decision === 'keep' ? 'confirmed' : 'target-deleted';
      preview.reason = broken ? '导航或弹窗目标在新版中缺失，原路由已保留' : '所在页已删除或待确认，原页已保留';
      if (preview.status !== 'confirmed' || !match || match.newSlideIndex === null) continue;
    }
    if (!match || match.newSlideIndex === null || hs.anchorMode === 'fixed' || decision === 'fixed') continue;
    const slide = incoming[match.newSlideIndex];
    const anchor = typeof decision === 'number' ? slide.elementAnchors[decision]
      : findAnchor(hs, project.scenes[hostSceneId], slide);
    if (!anchor) {
      preview.status = 'needs-confirmation';
      preview.reason = '元素缺失、重复或重画，请确认对应图元';
      continue;
    }
    preview.newRect = followRect(hs, project.scenes[hostSceneId], anchor);
    preview.anchorRef = bindElement(preview.newRect, anchor);
    preview.status = 'followed-element';
  }
  return previews;
}

export function buildSourceUpdatePlan(project: DeckProject, sourceId: string, incoming: SlideScene[],
  choices: SourceUpdateChoices = {}): SourceUpdatePlan {
  const base = project.sources[sourceId];
  if (!base || !incoming.length || incoming.some(s => s.sourceId !== sourceId) ||
    new Set(incoming.map(s => s.sceneId)).size !== incoming.length) throw Error('源稿归属或新版页面清单不完整。');
  const { copies, slideMatches, addedSlideIndices } = matchSource(project, sourceId, incoming, choices.pages ?? {});
  const hotspotPreviews = previewHotspots(project, incoming, slideMatches, choices);
  return {
    sourceId, baseRevision: base.revisionId, incomingIds: incoming.map(s => s.sceneId),
    choices, copies, slideMatches, addedSlideIndices, hotspotPreviews,
    summary: {
      matched: slideMatches.filter(m => m.newSlideIndex !== null).length,
      added: addedSlideIndices.length,
      deleted: slideMatches.filter(m => m.confidence === 'deleted').length,
      ambiguous: slideMatches.filter(m => m.confidence === 'ambiguous').length,
      moved: slideMatches.filter(m => m.moved).length,
      modified: slideMatches.filter(m => m.modified).length,
      followedElements: hotspotPreviews.filter(p => p.status === 'followed-element').length,
      hotspotsNeedConfirm: hotspotPreviews.filter(p => p.status === 'needs-confirmation' || p.status === 'target-deleted').length,
    },
  };
}

export function applySourceUpdatePlan(project: DeckProject, newSource: SourceRevision, incoming: SlideScene[],
  plan: SourceUpdatePlan, css?: string): DeckProject {
  const { sourceId } = plan;
  const prev = project.sources[sourceId];
  if (!prev || prev.revisionId !== plan.baseRevision || newSource.sourceId !== sourceId ||
    incoming.length !== plan.incomingIds.length || incoming.some((s, i) => s.sceneId !== plan.incomingIds[i])) {
    throw Error('更新预览对应的工程或源稿已变化，请重新预览。');
  }
  const verified = buildSourceUpdatePlan(project, sourceId, incoming, plan.choices);
  if (verified.summary.ambiguous || JSON.stringify(verified.slideMatches) !== JSON.stringify(plan.slideMatches)) {
    throw Error('页面匹配尚未确认，不能覆盖原稿。');
  }
  const scenes = copyScenesForSource(project, sourceId), hotspots = { ...project.hotspots };
  const mainOrder = [...project.mainOrder];
  const role = prev.role ?? newSource.role;
  const sources = { ...project.sources, [sourceId]: { ...newSource, role } };
  const sourceStyles = { ...project.sourceStyles };
  if (css !== undefined) sourceStyles[sourceId] = css;
  const replaced = new Set<string>();
  const append = role !== 'material' && plan.choices.append !== false &&
    mainOrder.some(id => scenes[id]?.sourceId === sourceId && !scenes[id].clonedFromSceneId);
  for (const { oldSceneId, newSlideIndex } of verified.slideMatches) {
    if (newSlideIndex === null) continue;
    const old = scenes[oldSceneId], fresh = incoming[newSlideIndex];
    scenes[oldSceneId] = {
      ...fresh, sceneId: oldSceneId, transition: old.transition,
      mediaSound: old.mediaSound,
      mediaSlots: retainPlayback(project, old, fresh, newSource),
      diagnostics: fresh.diagnostics.map(d => ({ ...d, sceneId: oldSceneId })),
    };
    replaced.add(oldSceneId);
  }

  // 删除页、作者克隆和错误扩页都保留原场景 ID。无法在新稿证明实体相同就隔离原稿和样式。
  const frozenId = sourceId + '_preserved_' + prev.revisionId;
  for (const old of Object.values(scenes)) {
    if (old.sourceId !== sourceId || replaced.has(old.sceneId)) continue;
    const copy = { ...old, clonedFromSceneId: old.clonedFromSceneId ?? verified.copies[old.sceneId] ?? old.sceneId,
      css: resolveSceneCss(old, project.sourceStyles) };
    const origin = old.clonedFromSceneId ?? old.sceneId;
    const rebound = rebindCopy(copy, prev, newSource, !!verified.copies[origin] || !!verified.copies[old.sceneId]);
    if (rebound) {
      scenes[old.sceneId] = rebound;
    } else {
      sources[frozenId] = { ...prev, sourceId: frozenId, role: 'material' };
      sourceStyles[frozenId] = project.sourceStyles?.[sourceId] ?? '';
      scenes[old.sceneId] = { ...copy, sourceId: frozenId };
    }
  }
  for (const idx of verified.addedSlideIndices) {
    const slide = incoming[idx];
    if (scenes[slide.sceneId]) throw Error('新增页面与现有场景标识冲突。');
    scenes[slide.sceneId] = slide;
    if (append) mainOrder.push(slide.sceneId);
  }
  for (const p of verified.hotspotPreviews) {
    const hs = hotspots[p.hotspotId];
    const decision = plan.choices.anchors?.[p.hotspotId];
    if (p.status === 'target-deleted' || p.status === 'needs-confirmation') {
      hotspots[p.hotspotId] = { ...hs, tombstoneReason: p.reason };
    } else if (decision === 'disable') {
      hotspots[p.hotspotId] = { ...hs, disabled: true };
    } else if (p.status === 'followed-element') {
      hotspots[p.hotspotId] = { ...hs, rect: p.newRect, anchorRef: p.anchorRef, tombstoneReason: undefined };
    } else if (decision === 'fixed') {
      hotspots[p.hotspotId] = { ...hs, anchorMode: 'fixed', anchorRef: undefined, tombstoneReason: undefined };
    } else if (decision === 'keep') {
      hotspots[p.hotspotId] = { ...hs, tombstoneReason: undefined };
    }
  }
  const result = { ...project, sources, sourceStyles, scenes, mainOrder, hotspots, updatedAt: new Date().toISOString() };
  checkSourceMedia(result, sourceId);
  if (sources[frozenId]) checkSourceMedia(result, frozenId);
  return result;
}
