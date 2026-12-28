import type { DeckProject, Diagnostic, MediaReference, SlideScene, SourceRevision } from './schema.js';
import { mediaAssetId, mediaBindingValid, mediaObjects, soundLocations } from './media-instances.js';

// 1.6.6 的持久化标记和运行时地址只差前缀。按实际图元取引用，海报和视频分别计数。
const urlPattern = /(deckstage-media:\/\/|http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/)([^"'\s<>)]+)/gi;

export function mediaKey(id: string): string {
  return id.match(/__([0-9a-f]+_\d+_.+)$/i)?.[1] ?? id;
}

function decodeId(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function sceneReferences(scene: Pick<SlideScene, 'html'>) {
  const references: Array<{ assetId: string; objectId: string }> = [];
  let objectId = '背景';
  const tokens = new RegExp('data-spid="([^"]*)"|<(video|audio|img)\\b[^>]*?\\bsrc=""|' + urlPattern.source, 'gi');
  for (const item of scene.html.matchAll(tokens)) {
    if (item[1] !== undefined) objectId = item[1] || '未命名图元';
    else references.push({ assetId: item[2] ? '' : decodeId(item[4]), objectId });
  }
  return references;
}

export function sceneFingerprint(scene: Pick<SlideScene, 'width' | 'height' | 'html' | 'playerSlideData'>): string {
  // 消除渲染序号和会话地址，保留母版图层、文字、几何、媒体原始指纹和动画。
  const html = scene.html.replace(urlPattern, (_, _prefix, id) => 'media:' + mediaKey(decodeId(id)))
    .replace(/\b(id="slide-|data-index="|data-number=")\d+"/g, '$1"')
    .replace(/\bs\d+-([slm])-([\w-]+)/g, 's-$1-$2');
  const player = scene.playerSlideData as { timing?: unknown; transition?: unknown; mediaSounds?: unknown } | undefined;
  const parts = [scene.width, scene.height, html, player?.timing, player?.transition];
  if (player?.mediaSounds !== undefined) parts.push(player.mediaSounds);
  return JSON.stringify(parts);
}

// 页面、模板样式和单独保存的海报都可能包含资源引用。所有入口用同一组定位信息。
export function deliveryReferences(scene: SlideScene, styles = '') {
  const refs = sceneReferences(scene);
  for (const css of [scene.css, styles]) {
    for (const item of css.matchAll(urlPattern)) refs.push({ assetId: decodeId(item[2]), objectId: '样式' });
  }
  for (const slot of scene.mediaSlots) {
    if (slot.posterUrl !== undefined) refs.push({ assetId: mediaAssetId(slot.posterUrl), objectId: slot.objectId ?? slot.slotId });
    refs.push({ assetId: slot.assetId, objectId: slot.objectId ?? slot.slotId });
  }
  for (const r of scene.mediaReferences ?? []) {
    if (r.assetId) refs.push({ assetId: r.assetId, objectId: r.objectId });
  }
  // 标签、原始关系与控制槽可指向同一部件。按页内图元和资源归并读取，不归并独立的关系故障。
  return [...new Map(refs.map(ref => [JSON.stringify([ref.objectId, ref.assetId]), ref])).values()];
}

export function sceneMediaErrors(scene: SlideScene, source: SourceRevision | undefined, styles = ''): Diagnostic[] {
  const errors: Diagnostic[] = [];
  const page = `第 ${scene.identity.originalSlideNumber} 页「${scene.title}」`;
  const seen = new Set<string>();
  const report = (code: string, message: string, objectId?: string, assetId?: string, exact?: MediaReference) => {
    const key = JSON.stringify([code, message, objectId, assetId, exact?.sourcePart, exact?.relationshipId]);
    if (seen.has(key)) return;
    seen.add(key);
    const relations = exact ? [exact] : assetId
      ? scene.mediaReferences?.filter(r => r.objectId === objectId && r.assetId === assetId) ?? [] : [];
    const rel = relations[0];
    const detail = relations.map(r => r.relationshipId).join('、');
    errors.push({
      id: 'pf_media_' + scene.sceneId + '_' + errors.length,
      severity: 'error', code, sourceId: scene.sourceId, sceneId: scene.sceneId, objectId, assetId,
      sourcePart: rel?.sourcePart, relationshipId: rel?.relationshipId, partPath: rel?.partPath,
      message: [source?.fileName, page + (objectId ? '图元 ' + objectId : '') + message,
        rel?.sourcePart, detail, rel?.partPath ?? (assetId && mediaKey(assetId))].filter(Boolean).join(' · '),
    });
  };

  const refs = deliveryReferences(scene, styles);
  const rendered = sceneReferences(scene);
  if (!mediaBindingValid(scene)) {
    const owners = new Set([...scene.mediaSlots.map(s => s.objectId ?? s.slotId), ...mediaObjects(scene.html).map(r => r.objectId)]);
    report('MEDIA_BINDING_AMBIGUOUS', '的媒体图元、原流或声音设置不能唯一匹配，请核对原稿。', [...owners].join('、'));
  }
  for (const { assetId, objectId } of refs) {
    if (!assetId) continue; // 空地址由对应标签或海报检查报告。
    const asset = source?.assets[assetId];
    if (!asset || asset.assetId !== assetId || !asset.uncompressedSize) {
      report('MEDIA_UNAVAILABLE', '的图片、视频或音频无法读取，请重新关联媒体。', objectId, assetId);
    }
  }
  for (const r of scene.mediaReferences ?? []) {
    if (!r.assetId) {
      // 完整包不携带编辑期的诊断。已声明关系即使经过另存、精简或丢失索引，也须重新判定。
      if (!scene.diagnostics.some(d => d.code === 'MEDIA_UNAVAILABLE' && d.severity === 'error' &&
        d.objectId === r.objectId && d.sourcePart === r.sourcePart && d.relationshipId === r.relationshipId)) {
        report('MEDIA_UNAVAILABLE', '的原稿关系缺少对应的资源索引。', r.objectId, undefined, r);
      }
      continue;
    }
    const asset = source?.assets[r.assetId];
    const kind = r.role === 'picture' || r.role === 'poster' ? 'image' : r.role;
    if (asset && (r.partPath !== asset.partPath || !asset.mimeType.startsWith(kind + '/'))) {
      report('MEDIA_UNAVAILABLE', '的原稿关系 ' + r.relationshipId + ' 与部件或类型不符。', r.objectId, r.assetId, r);
    }
  }
  for (const anchor of scene.elementAnchors) {
    if (anchor.resourceHash && !rendered.some(ref => ref.objectId === anchor.elementId)) {
      report('MEDIA_OBJECT_MISSING', '原有的媒体引用已丢失，请重新关联原稿。', anchor.elementId);
    }
  }
  for (const slot of scene.mediaSlots) {
    const asset = source?.assets[slot.assetId];
    const owner = slot.objectId ?? slot.slotId;
    if (!slot.assetId || (asset && (slot.partPath !== asset.partPath ||
      (slot.crc32 !== undefined && asset.crc32 !== slot.crc32) ||
      (slot.byteLength !== undefined && asset.uncompressedSize !== slot.byteLength)))) {
      report('MEDIA_UNAVAILABLE', '的媒体槽与原稿不符，请重新关联。', owner, slot.assetId);
    }
    if (slot.posterUrl !== undefined && !source?.assets[mediaAssetId(slot.posterUrl)]?.mimeType.startsWith('image/')) {
      report('MEDIA_POSTER_MISSING', '的海报未指向原稿中的图片。', owner);
    }
  }
  let owner = '背景';
  for (const m of scene.html.matchAll(/data-spid="([^"]*)"|<(video|img|image|audio)\b([^>]*)>/gi)) {
    if (m[1] !== undefined) { owner = m[1]; continue; }
    const tag = m[2].toLowerCase();
    const attr = tag === 'image' ? /\s(?:xlink:)?href=(["'])(.*?)\1/i : /\ssrc=(["'])(.*?)\1/i;
    const url = attr.exec(m[3])?.[2] ?? '';
    const id = mediaAssetId(url);
    if (!id && !/^data:(?:image|audio|video)\/[^,]+,.+/i.test(url)) {
      report('MEDIA_UNAVAILABLE', '的媒体来源为空或无法离线读取。', owner);
    } else if (id && source?.assets[id] && (tag === 'img' || tag === 'image') && !source.assets[id].mimeType.startsWith('image/')) {
      report('MEDIA_UNAVAILABLE', '的图片引用类型不符。', owner, id);
    }
    const poster = /\sposter=(["'])(.*?)\1/i.exec(m[3])?.[2];
    if (poster !== undefined && !/^data:image\/[^,]+,.+/i.test(poster)) {
      const posterId = mediaAssetId(poster);
      if (!source?.assets[posterId]?.mimeType.startsWith('image/')) {
        report('MEDIA_POSTER_MISSING', '的海报已失效，请重新关联图片。', owner, posterId);
      }
    }
  }
  for (const text of [scene.html, scene.css, styles]) {
    if (/@import\b/i.test(text) || [...text.matchAll(/\burl\(\s*['"]?([^'")\s]+)/gi)]
      .some(m => !/^(?:#|data:)/i.test(m[1]) && !mediaAssetId(m[1]))) {
      report('MEDIA_UNAVAILABLE', '的样式依赖外部或无效媒体，请嵌入原稿。', '样式');
    }
  }
  return errors;
}

export function soundErrors(project: DeckProject, scene: SlideScene): Diagnostic[] {
  const errors: Diagnostic[] = [];
  for (const [id, names] of soundLocations(project, scene)) {
    if (scene.mediaSlots.filter(slot => slot.slotId === id).length !== 1) errors.push({
      id: 'pf_sound_' + scene.sceneId + '_' + id, severity: 'error', code: 'MEDIA_SOUND_MISSING',
      sceneId: scene.sceneId, sourceId: scene.sourceId, objectId: id,
      message: `第 ${scene.identity.originalSlideNumber} 页「${scene.title}」${names.join('、')} 的声音设置 ${id} 没有唯一对应的媒体图元，请重新核对。`,
    });
  }
  return errors;
}

export function checkSourceMedia(project: DeckProject, sourceId?: string): void {
  const errors = Object.values(project.scenes).filter(s => !sourceId || s.sourceId === sourceId)
    .flatMap(s => [...sceneMediaErrors(s, project.sources[s.sourceId], project.sourceStyles?.[s.sourceId]), ...soundErrors(project, s)]);
  if (errors.length) throw new Error(errors.map(d => d.message).join('\n'));
}

// 仅在新版含有唯一同实体时重定向旧副本。不能把旧代偏移套在另一份文件上。
export function rebindCopy(scene: SlideScene, previous: SourceRevision, source: SourceRevision,
  repairLegacy: boolean): SlideScene | undefined {
  const ids = new Set([...deliveryReferences(scene).map(r => r.assetId), ...scene.mediaSlots.map(m => m.assetId)]);
  const replacements = new Map<string, string>();
  let unverified = false;
  for (const id of ids) {
    // 旧版错扩的前代索引已丢失，只能从已证实的同内容、同图元、同一原件的另一代恢复。
    const prior = previous.assets[id] ?? (repairLegacy
      ? Object.values(previous.assets).find(a => mediaKey(a.assetId) === mediaKey(id)) : undefined);
    if (!prior) return;
    const matches = Object.values(source.assets).filter(a => a.partPath === prior.partPath &&
      a.uncompressedSize === prior.uncompressedSize && a.crc32 === prior.crc32 &&
      (!prior.sha256 || prior.sha256 === a.sha256));
    if (matches.length !== 1) return;
    if (!prior.sha256 || !matches[0].sha256) unverified = true;
    replacements.set(id, matches[0].assetId);
  }
  const rebind = (text: string) => text.replace(urlPattern, (_, prefix, id) =>
    prefix + encodeURIComponent(replacements.get(decodeId(id))!));
  return {
    ...scene,
    // 仅内存中读取旧 JSON 尚无文件证据时，允许展示待核对的映射，禁止放映或发布。
    diagnostics: unverified ? [...scene.diagnostics, {
      id: 'unverified_' + scene.sceneId, code: 'COPY_UNVERIFIED', severity: 'error', sceneId: scene.sceneId,
      message: '无法核对旧版副本「' + scene.title + '」的原流，请先关联旧源稿并重新更新。',
    }] : scene.diagnostics,
    html: rebind(scene.html),
    mediaReferences: scene.mediaReferences?.map(r => ({ ...r, assetId: r.assetId && replacements.get(r.assetId) })),
    css: rebind(scene.css),
    mediaSlots: scene.mediaSlots.map(slot => ({ ...slot, assetId: replacements.get(slot.assetId)!,
      ...(slot.posterUrl ? { posterUrl: rebind(slot.posterUrl) } : {}) })),
  };
}
