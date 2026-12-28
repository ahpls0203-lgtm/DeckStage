import { resolveVideoCue } from './media-cues.js';
import type { DeckProject, MediaSlotRef, PageSound, SlideScene, SourceRevision } from './schema.js';

type Sound = Pick<MediaSlotRef, 'muted' | 'volume'>;
type Layer = NonNullable<MediaSlotRef['layer']>;
// 仅离线网页在装入已核对的清单后登记。工程 JSON 无法提供此符号，也不能把任意本地路径当作资源。
export const webMediaSources = Symbol('webMediaSources');
declare const __DECKSTAGE_WEB__: boolean;
type MediaScene = { html: string; playerSlideData?: unknown; sceneId: string; mediaSlots: MediaSlotRef[];
  [webMediaSources]?: ReadonlyMap<string, string>;
  elementAnchors?: Array<{ elementId: string; creationId?: string }> };
type Behaviour = { spid?: string; type?: string; media?: string; mute?: boolean; vol?: number };
type Step = { behaviours?: Behaviour[] };
export interface MediaObject {
  objectId: string;
  layer: Layer;
  kind: MediaSlotRef['kind'];
  assetId: string;
}

// 仅接受项目实际使用的可携带标记和本机 Range 地址。海报、资源名或相近前缀都不能代替源 ID。
export function mediaAssetId(src: string): string {
  const id = /^(?:deckstage-media:\/\/|http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/)([^"'\s<>/?#]+)$/i.exec(src)?.[1];
  try { return id ? decodeURIComponent(id) : ''; } catch { return ''; }
}

export function mediaObject(layer: string, objectId: string, tag: string, src: string, scene?: MediaScene): MediaObject | undefined {
  const urls = scene?.[webMediaSources];
  const assetId = typeof __DECKSTAGE_WEB__ !== 'undefined' && __DECKSTAGE_WEB__
    ? urls?.get(src) : mediaAssetId(src);
  if (!assetId || !objectId || (layer !== 'slide' && layer !== 'layout' && layer !== 'master') ||
    (tag !== 'video' && tag !== 'audio')) return;
  return { objectId, layer, kind: tag, assetId };
}

// 冷开旧工程时只有持久化的 pptx2html 结构。只认图元直属的媒体标签，音频前可有独立海报。
export function mediaObjects(html: string, scene?: MediaScene): MediaObject[] {
  const objects: MediaObject[] = [];
  const container = /<div\b([^>]*\bdata-media="(video|audio)"[^>]*)>\s*(?:<img\b[^>]*>\s*)?<(video|audio)\b([^>]*)>/gi;
  for (const [, owner, kind, tag, attrs] of html.matchAll(container)) {
    if (kind !== tag) continue;
    const ref = mediaObject(/\sdata-layer="([^"]+)"/.exec(owner)?.[1] ?? '',
      /\sdata-spid="([^"]+)"/.exec(owner)?.[1] ?? '', tag, /\ssrc="([^"]*)"/.exec(attrs)?.[1] ?? '', scene);
    if (ref) objects.push(ref);
  }
  return objects;
}

export function sourceSound(data: unknown, ref: Pick<MediaObject, 'layer' | 'objectId' | 'kind'>): Sound | undefined {
  if (ref.layer !== 'slide') return { muted: false, volume: 1 };
  const { timing, mediaSounds } = (data as { mediaSounds?: Behaviour[];
    timing?: { main?: Step[]; triggers?: { steps?: Step[] }[] } } | undefined) ?? {};
  // 老工程只保留动画行为。继续核对每条已有行为，包括媒体种类和互相冲突的声明。
  const steps = [...(timing?.main ?? []), ...(timing?.triggers ?? []).flatMap(t => t.steps ?? [])];
  let result: Sound | undefined;
  for (const step of steps) {
    for (const b of step.behaviours ?? []) {
      if (b.type !== 'media' || String(b.spid) !== ref.objectId) continue;
      const { mute: muted, vol: volume } = b;
      if ((b.media && b.media !== ref.kind) || typeof muted !== 'boolean' || typeof volume !== 'number' ||
        !Number.isFinite(volume) || volume < 0 || volume > 1 ||
        (result && (muted !== result.muted || volume !== result.volume))) return;
      result = { muted, volume };
    }
  }
  // 按图元而非素材匹配。同一声明省略的字段沿用原值，显式 false 和 0 不能被默认值替换。
  let muted = result?.muted, volume = result?.volume;
  if (mediaSounds !== undefined && !Array.isArray(mediaSounds)) return;
  for (const item of mediaSounds ?? []) {
    if (!item || typeof item.spid !== 'string' || !item.spid) return;
    if (item.spid !== ref.objectId) continue;
    if (item.media !== ref.kind || (item.mute === undefined && item.vol === undefined)) return;
    if (item.mute !== undefined) {
      if (typeof item.mute !== 'boolean' || (muted !== undefined && muted !== item.mute)) return;
      muted = item.mute;
    }
    if (item.vol !== undefined) {
      if (!Number.isFinite(item.vol) || item.vol < 0 || item.vol > 1 ||
          (volume !== undefined && volume !== item.vol)) return;
      volume = item.vol;
    }
  }
  return { muted: muted ?? false, volume: volume ?? 1 };
}

function sameOwner(a: MediaSlotRef | MediaObject, b: MediaObject) {
  return a.layer === b.layer && a.objectId === b.objectId;
}

// 只允许一对一。既验证归属，也验证原流，不能把换错素材的控制记录应用到另一个元素上。
export function matchMediaInstance(scene: MediaScene, refs: MediaObject[], ref: MediaObject) {
  const source = sourceSound(scene.playerSlideData, ref);
  if (refs.filter(r => sameOwner(r, ref)).length !== 1 || !source) return;
  const candidates = scene.mediaSlots.filter(s => sameOwner(s, ref));
  if (candidates.length !== 1) return;
  const [slot] = candidates;
  if (slot.sourceSound && (source.muted !== slot.sourceSound.muted || source.volume !== slot.sourceSound.volume)) return;
  if (slot.kind !== ref.kind || slot.assetId !== ref.assetId || !slot.slotId ||
      scene.mediaSlots.filter(s => s.slotId === slot.slotId).length !== 1) return;
  return slot;
}

export function mediaBindingValid(scene: MediaScene) {
  if (!scene.mediaSlots.length && !/<(?:video|audio)\b/i.test(scene.html)) return true;
  const refs = mediaObjects(scene.html, scene);
  return refs.length === scene.mediaSlots.length && refs.length === (scene.html.match(/<(?:video|audio)\b/gi)?.length ?? 0)
    && refs.every(ref => matchMediaInstance(scene, refs, ref));
}

// 1.6.6 导入的槽统一为 false / 1。单个旧槽关联多个图元时，只有纯自动默认槽可无损拆开。
// 旧合并槽的编号不转给任一路，避免把已有的结束触发或恢复时间静默指给第一个图元。
export function upgradeLegacyMedia(scene: MediaScene): MediaSlotRef[] {
  const slots = scene.mediaSlots;
  if (!slots.some(s => !s.objectId)) return slots;
  const refs = mediaObjects(scene.html);
  return slots.flatMap(slot => {
    if (slot.objectId || slot.layer || slot.sourceSound || slot.soundOverrides) return [slot];
    const matches = refs.filter(r => r.kind === slot.kind && r.assetId === slot.assetId);
    if (!matches.length || slots.filter(s => s.assetId === slot.assetId && s.kind === slot.kind).length !== 1) return [slot];
    const automatic = /^slot_\d+_\d+$/.test(slot.slotId);
    if (matches.length > 1 && (!automatic || slot.muted || slot.volume !== 1 || slot.loop || !slot.autoPlay ||
      slot.trimInMs !== 0 || slot.trimOutMs !== undefined || slot.posterUrl)) return [slot];
    const upgraded: MediaSlotRef[] = [];
    for (const ref of matches) {
      const sound = sourceSound(scene.playerSlideData, ref);
      if (!sound || refs.filter(r => sameOwner(r, ref)).length !== 1) return [slot];
      const patch: Partial<Sound> = {};
      if (!automatic || slot.muted) patch.muted = slot.muted;
      if (!automatic || slot.volume !== 1) patch.volume = slot.volume;
      const anchors = scene.elementAnchors?.filter(a => a.elementId === ref.objectId);
      upgraded.push({ ...slot, ...ref, ...sound, ...patch, sourceSound: sound,
        creationId: anchors?.length === 1 ? anchors[0].creationId : undefined,
        ...(Object.keys(patch).length ? { soundOverrides: patch } : {}),
        slotId: matches.length === 1 ? slot.slotId : `${scene.sceneId}_${ref.layer}_${ref.objectId}` });
    }
    return upgraded;
  });
}

// 克隆和更新也可直接接收旧 JSON。沿用冷开时的图元识别，不改变输入或其他源稿。
// 同一来源里还有历史副本和未匹配页，这些页同样需要参与后续的原流检查。
export function copyScenesForSource(project: DeckProject, sourceId: string) {
  const scenes = { ...project.scenes };
  for (const [id, scene] of Object.entries(scenes)) {
    if (scene.sourceId !== sourceId) continue;
    const mediaSlots = upgradeLegacyMedia(scene);
    if (mediaSlots !== scene.mediaSlots) scenes[id] = { ...scene, mediaSlots };
  }
  return scenes;
}

export function changeSound(slot: MediaSlotRef, change: Partial<Sound> | null): MediaSlotRef {
  if (!slot.sourceSound) throw Error('未找到此媒体图元的原稿声音设置。');
  const { soundOverrides, ...rest } = slot;
  const next = change ? { ...soundOverrides, ...change } : undefined;
  return { ...rest, ...slot.sourceSound, ...next, ...(next ? { soundOverrides: next } : {}) };
}

// 主页面和每个弹窗内页各持有自己的覆盖值。原稿控制槽与媒体流始终共享且只读。
export function pageSound(current: PageSound | undefined, slotId: string, patch: Partial<Sound> | null) {
  const next = { ...current };
  if (patch) next[slotId] = { ...next[slotId], ...patch };
  else delete next[slotId];
  return Object.keys(next).length ? next : undefined;
}

export function soundForPage(scene: SlideScene, sound: PageSound | undefined) {
  if (!sound) return scene;
  if (Object.keys(sound).some(id => !scene.mediaSlots.some(s => s.slotId === id))) return { ...scene, mediaSlots: [] };
  const mediaSlots = scene.mediaSlots.map(s => sound[s.slotId] ? { ...s, ...sound[s.slotId] } : s);
  return { ...scene, mediaSlots };
}

// 每一处独立编辑都要有去向，不能只核原稿槽。按使用位置汇总，供预检和热更共同使用。
export function soundLocations(project: DeckProject, scene: SlideScene) {
  const locations = new Map<string, string[]>();
  const collect = (sound: PageSound | undefined, name: string) => {
    for (const id of Object.keys(sound ?? {})) locations.set(id, [...(locations.get(id) ?? []), name]);
  };
  collect(scene.mediaSound, '主页面');
  for (const group of Object.values(project.popupGroups)) for (const item of group.items) {
    for (const page of item.pages ?? []) if (page.sceneId === scene.sceneId && page.mediaSound) {
      collect(page.mediaSound, `弹窗「${group.name || group.groupId}」${item.label}（${item.itemId}/${page.pageId}）`);
    }
  }
  return locations;
}

export function retainPlayback(project: DeckProject, old: SlideScene, fresh: SlideScene, source: SourceRevision): MediaSlotRef[] {
  if (!mediaBindingValid(old) || !mediaBindingValid(fresh)) throw Error('媒体图元与控制记录无法唯一对应，请先检查原稿。');
  const locations = soundLocations(project, old);
  for (const group of Object.values(project.popupGroups)) for (const item of group.items) {
    if (item.cue.type !== 'afterMediaEnd') continue;
    const bound = resolveVideoCue(project, group, item);
    if (bound?.page.sceneId !== old.sceneId) continue;
    const id = bound.slot.slotId;
    locations.set(id, [...(locations.get(id) ?? []), `弹窗「${group.name}」的播完出场条件（${item.itemId}）`]);
  }
  for (const s of old.mediaSlots) if (s.soundOverrides) locations.set(s.slotId,
    [...(locations.get(s.slotId) ?? []), '旧稿作者设置']);
  const consumed = new Set<string>();
  const updated = fresh.mediaSlots.map(slot => {
    const matches = old.mediaSlots.filter(s => s.layer === slot.layer && s.kind === slot.kind &&
      (s.creationId || slot.creationId ? s.creationId === slot.creationId : s.objectId === slot.objectId));
    if (!matches.length) return slot;
    if (matches.length > 1 || consumed.has(matches[0].slotId)) throw Error('媒体图元标识重复，不能自动覆盖。');
    const [prior] = matches;
    // 双方均无创建标识时，还必须能证明同图元的原流未被替换。
    if (!slot.creationId && locations.has(prior.slotId)) {
      const before = project.sources[old.sourceId]?.assets[prior.assetId]?.sha256;
      if (!before || before !== source.assets[slot.assetId]?.sha256) return slot;
    }
    consumed.add(prior.slotId);
    // 源稿改动按字段继承。只携带用户明确编辑过的值，包括恰好等于旧默认的 0、1 或 false。
    const result = prior.soundOverrides ? changeSound(slot, prior.soundOverrides) : slot;
    return { ...result, slotId: prior.slotId, autoPlay: prior.autoPlay, loop: prior.loop,
      trimInMs: prior.trimInMs, trimOutMs: prior.trimOutMs, posterUrl: prior.posterUrl ?? slot.posterUrl };
  });
  const failures = [...locations].filter(([id]) => !consumed.has(id)).map(([id, names]) =>
    `图元 ${old.mediaSlots.find(s => s.slotId === id)?.objectId ?? id}（${names.join('、')}）`);
  if (failures.length) throw Error(`第 ${old.identity.originalSlideNumber} 页的 ${failures.join('、')} 无法确认是原来的媒体，未覆盖声音设置或出场条件。`);
  return updated;
}
