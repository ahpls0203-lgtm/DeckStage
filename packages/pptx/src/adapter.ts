import crypto from 'node:crypto';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import {
  buildMediaAssetManifest,
  buildSlimPptxBuffer,
  indexPptxZip,
  verifySourceBytes,
  quickFileHash,
  isVideoOrAudioPart,
  isWebImagePart,
  type LocalAssetServer,
} from '@deckstage/assets';
import {
  createId,
  mediaKey,
  sourceSound,
  requiredFonts,
  sceneFingerprint,
  sceneReferences,
  type AssetEntry,
  type Diagnostic,
  type MediaReference,
  type MediaSlotRef,
  type SlideElementAnchor,
  type SlidePlateInfo,
  type SlideScene,
  type SourceRevision,
} from '@deckstage/project';
import { loadPresentation, renderSlides } from '../vendor/pptx2html/src/index.js';

export interface ImportPptxOptions {
  filePath: string;
  sourceId?: string;
  assetServer?: LocalAssetServer;
  onProgress?: (stage: string, pct: number) => void;
}

export interface ImportPptxResult {
  source: SourceRevision;
  scenes: SlideScene[];
  css: string;
  stats: {
    originalSize: number;
    slimSize: number;
    videoBytesSkipped: number;
    slideCount: number;
    videoCount: number;
    elapsedMs: number;
  };
}

function sha1Short(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function normalizePartPath(partName?: string): string {
  if (!partName) return '';
  return partName.replace(/^\/+/, '');
}

function extractTextFromModel(textNode: unknown): string {
  if (typeof textNode === 'string') return textNode.trim();
  if (!textNode || typeof textNode !== 'object') return '';
  const obj = textNode as Record<string, unknown>;
  if (Array.isArray(obj.paragraphs)) {
    return obj.paragraphs
      .map((p) => {
        if (!p || typeof p !== 'object') return '';
        const runs = (p as Record<string, unknown>).runs;
        if (!Array.isArray(runs)) return '';
        return runs
          .map((r) => (r && typeof r === 'object' ? String((r as Record<string, unknown>).text ?? '') : ''))
          .join('');
      })
      .join(' ')
      .trim();
  }
  return '';
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function parseColorLuminance(colorStr: string): number | null {
  const hex6 = colorStr.match(/#([0-9a-f]{6})\b/i);
  if (hex6) {
    const v = parseInt(hex6[1], 16);
    return relativeLuminance((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  const hex3 = colorStr.match(/#([0-9a-f]{3})\b/i);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => parseInt(c + c, 16));
    return relativeLuminance(r, g, b);
  }
  const rgb = colorStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    return relativeLuminance(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
  }
  return null;
}

function detectPngHasAlpha(base64Data: string): boolean {
  try {
    const buf = Buffer.from(base64Data.slice(0, 64), 'base64');
    if (buf.length > 25 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const colorType = buf[25];
      return colorType === 4 || colorType === 6;
    }
  } catch {
    // ignore malformed base64
  }
  return false;
}

function analyzeSlidePlate(
  html: string,
  elements: Array<Record<string, unknown>>,
  slideW: number,
  slideH: number
): SlidePlateInfo {
  let bgLuminance = 1;
  const bgMatch = html.match(/class="[^"]*pp-bg[^"]*"[^>]*style="([^"]+)"/i);
  if (bgMatch) {
    const lum = parseColorLuminance(bgMatch[1]);
    if (lum !== null) bgLuminance = lum;
  }

  let lightChars = 0;
  let darkChars = 0;
  const spanRe = /style="[^"]*\bcolor\s*:\s*([^;"]+)[^"]*"[^>]*>([^<]+)</gi;
  let sm: RegExpExecArray | null;
  while ((sm = spanRe.exec(html)) !== null) {
    const lum = parseColorLuminance(sm[1]);
    const len = sm[2].trim().length;
    if (lum !== null && len > 0) {
      if (lum > 0.58) lightChars += len;
      else if (lum < 0.42) darkChars += len;
    }
  }
  const totalInkChars = lightChars + darkChars;
  let ink: 'light' | 'dark' | 'mixed';
  if (totalInkChars > 0) {
    if (lightChars / totalInkChars >= 0.7) ink = 'light';
    else if (darkChars / totalInkChars >= 0.7) ink = 'dark';
    else ink = 'mixed';
  } else {
    ink = bgLuminance < 0.45 ? 'light' : 'dark';
  }

  const hideElementIds: string[] = [];
  const opaquePictureIds: string[] = [];
  const slideArea = Math.max(1, slideW * slideH);
  let contentElCount = 0;

  for (let idx = 0; idx < elements.length; idx++) {
    const el = elements[idx];
    const ew = typeof el.w === 'number' ? el.w : 0;
    const eh = typeof el.h === 'number' ? el.h : 0;
    const elId = String(el.id ?? `el_${idx}`);
    const kind = String(el.kind ?? el.type ?? '').toLowerCase();
    const text = extractTextFromModel(el.text);
    if (ew <= 4 || eh <= 4) continue;
    contentElCount++;

    const isFullBleed = ew >= slideW * 0.92 && eh >= slideH * 0.92;
    const hasEmbeddedMedia = Boolean(el.media);
    const isPic = kind === 'pic' || kind === 'image' || kind === 'picture';
    const isChartOrTableOrMedia =
      hasEmbeddedMedia ||
      isPic ||
      kind === 'chart' ||
      kind === 'table' ||
      kind === 'video' ||
      kind === 'audio';
    const escapedId = elId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const htmlHasMediaTag =
      isFullBleed &&
      new RegExp(`data-spid="${escapedId}"[\\s\\S]{0,1200}?<(?:video|audio)\\b`, 'i').test(html);

    if (isFullBleed && !text && !isChartOrTableOrMedia && !htmlHasMediaTag) {
      hideElementIds.push(elId);
    }

    if (isPic && !hasEmbeddedMedia && (ew * eh) / slideArea >= 0.3) {
      const imgBlockRe = new RegExp(`data-spid="${escapedId}"[\\s\\S]{0,600}?src="data:image\\/(jpeg|jpg|png);base64,([^"]{16,80})`, 'i');
      const imgMatch = html.match(imgBlockRe);
      if (imgMatch) {
        const fmt = imgMatch[1].toLowerCase();
        const isOpaque = fmt === 'jpeg' || fmt === 'jpg' || !detectPngHasAlpha(imgMatch[2]);
        if (isOpaque) opaquePictureIds.push(elId);
      }
    }
  }

  const wouldHideAll = contentElCount > 0 && hideElementIds.length >= contentElCount;

  return {
    bgLuminance: Number(bgLuminance.toFixed(3)),
    ink,
    hideElementIds,
    opaquePictureIds,
    wouldHideAll,
  };
}

// 子节点已由 pptx2html 映射到群组局部尺寸；与其 CSS 相同，先翻转再绕中心旋转。
type ElementModel = Record<string, unknown>;
type Transform = (x: number, y: number) => [number, number];

function collectAnchors(elements: ElementModel[], width: number, height: number, html: string) {
  const anchors: SlideElementAnchor[] = [];
  const refs = sceneReferences({ html });
  const px = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;
  function visit(nodes: ElementModel[], parent: Transform) {
    for (const el of nodes) {
      const x = px(el.x), y = px(el.y), w = px(el.w), h = px(el.h);
      const rad = px(el.rot) * Math.PI / 180;
      const transform: Transform = (ox, oy) => {
        const dx = (ox - w / 2) * (el.flipH ? -1 : 1);
        const dy = (oy - h / 2) * (el.flipV ? -1 : 1);
        return parent(x + w / 2 + dx * Math.cos(rad) - dy * Math.sin(rad),
          y + h / 2 + dx * Math.sin(rad) + dy * Math.cos(rad));
      };
      if (el.id && w > 0 && h > 0 && el.layer === 'slide') {
        const corners = [transform(0, 0), transform(w, 0), transform(0, h), transform(w, h)];
        const xs = corners.map(p => p[0] / width), ys = corners.map(p => p[1] / height);
        const left = Math.max(0, Math.min(...xs)), top = Math.max(0, Math.min(...ys));
        const right = Math.min(1, Math.max(...xs)), bottom = Math.min(1, Math.max(...ys));
        const text = extractTextFromModel(el.text);
        const media = refs.filter(r => r.objectId === String(el.id)).map(r => mediaKey(r.assetId));
        if (right > left && bottom > top) anchors.push({
          elementId: String(el.id), kind: String(el.kind),
          creationId: typeof el.creationId === 'string' ? el.creationId : undefined,
          name: typeof el.name === 'string' ? el.name : undefined,
          textHash: text ? sha1Short(text) : undefined,
          resourceHash: media.length ? sha1Short(JSON.stringify(media)) : undefined,
          transform: [xs[1] - xs[0], ys[1] - ys[0], xs[2] - xs[0], ys[2] - ys[0], xs[0], ys[0]],
          rect: { x: left, y: top, width: right - left, height: bottom - top },
        });
      }
      if (Array.isArray(el.children)) visit(el.children, transform);
    }
  }
  visit(elements, (x, y) => [x, y]);
  return anchors;
}

/**
 * Import a PPTX (up to 5GB+ ZIP64) cleanly:
 * 1. Index ZIP64 central directory via yauzl (zero full-file memory allocation)
 * 2. Resolve STORE byte offsets & register assets with LocalAssetServer (HTTP 206)
 * 3. Stream-build a lightweight slim PPTX with tiny valid MP4 stubs for PPTX2HTML
 * 4. Run PPTX2HTML loadPresentation + renderSlides with mediaUrl rewritten to 127.0.0.1 Range URLs
 * 5. Extract SlideScenes, animation timing trees, element anchors, and diagnostics
 */
export async function importPptxFile(options: ImportPptxOptions): Promise<ImportPptxResult> {
  const startedAt = Date.now();
  const { filePath, assetServer, onProgress } = options;
  const sourceId = options.sourceId ?? createId('src');
  const revisionId = createId('rev');

  onProgress?.('读取 ZIP64 中央目录索引…', 10);
  const zipIndex = await indexPptxZip(filePath);

  onProgress?.('构建媒体字节区间索引…', 25);
  const assetManifest = await buildMediaAssetManifest(zipIndex, sourceId, revisionId);
  onProgress?.('核对原稿内容，准备页面与图像…', 45);
  // 结构副本仅在内存中准备。两路都收尾后才可解析或注册，原流错误优先返回。
  const [verified, prepared] = await Promise.allSettled([
    verifySourceBytes(filePath, assetManifest),
    buildSlimPptxBuffer(filePath),
  ]);
  if (verified.status === 'rejected') throw verified.reason;
  if (prepared.status === 'rejected') throw prepared.reason;
  const packageHash = verified.value;
  const slim = prepared.value;

  const assetByPartPath = new Map<string, AssetEntry>();
  for (const entry of Object.values(assetManifest)) {
    assetByPartPath.set(normalizePartPath(entry.partPath).toLowerCase(), entry);
  }

  onProgress?.('解析母版、版式、图形与动画时间树…', 70);
  const pres = loadPresentation(slim.buffer) as unknown as {
    width: number;
    height: number;
    slides: Array<Record<string, unknown>>;
    diagnostics?: { list?: () => Array<Record<string, unknown>> };
  };
  if (!Array.isArray(pres.slides) || pres.slides.length === 0) {
    throw new Error('未在该 PPTX 文件中解析到有效幻灯片，请确认文件未损坏且为标准 .pptx 文稿。');
  }

  const rendered = renderSlides(pres as never, {
    mediaUrl: (media: Record<string, unknown>) => {
      const partName = typeof media?.partName === 'string' ? media.partName : '';
      const norm = normalizePartPath(partName).toLowerCase();
      if (isVideoOrAudioPart(norm) || isWebImagePart(norm)) {
        const asset = assetByPartPath.get(norm);
        if (asset && assetServer) {
          return assetServer.getMediaUrl(asset.assetId);
        }
        if (asset) {
          return `deckstage-media://${encodeURIComponent(asset.assetId)}`;
        }
      }
      return undefined;
    },
  } as never) as unknown as {
    slides: string[];
    css: string;
    data: { slides?: Array<Record<string, unknown>> };
  };

  onProgress?.('装配页面模型与热区锚点…', 90);

  const rawDiagnostics = pres.diagnostics?.list?.() ?? [];
  const sourceDiagnostics: Diagnostic[] = rawDiagnostics.map((d, idx) => ({
    id: `${revisionId}_diag_${idx}`,
    severity: d.kind === 'error' ? 'error' : d.kind === 'warn' || d.kind === 'warning' ? 'warning' : 'info',
    code: String(d.kind ?? 'PPTX_PARSE'),
    message: String(d.message ?? '解析提示'),
    sourceId,
  }));

  const slideW = pres.width || 1280;
  const slideH = pres.height || 720;
  const scenes: SlideScene[] = [];
  let videoCount = 0;
  const dataSlides = rendered.data?.slides ?? [];

  const themes = [...zipIndex.entries.values()].filter(e => e.partPath.startsWith('ppt/theme/')).map(e => e.crc32);
  for (let i = 0; i < pres.slides.length; i++) {
    const slide = pres.slides[i];
    const html = rendered.slides[i] ?? '';
    const slideData = dataSlides[i];

    const plainText = html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#\d+;|&[a-z]+;/gi, ' ')
      .replace(/[\u200B-\u200D\uFEFF▶]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const firstLine = plainText.slice(0, 28);
    const slideName = typeof slide.name === 'string' ? slide.name.trim() : '';
    const title = slideName || firstLine || `第 ${i + 1} 页`;

    const mediaSlots: MediaSlotRef[] = [];
    const sceneId = createId('scn');
    const diagnostics: Diagnostic[] = [];
    const missing = rawDiagnostics.filter(d => d.kind === 'missing' && Array.isArray(d.parts) &&
      [slide.part, slide.layoutPart, slide.masterPart].some(part => part && (d.parts as unknown[]).includes(part)));
    const absentImages = missing.map(d => String(d.message)).filter(m => /^image (part|relationship) /.test(m));
    const mediaReferences: MediaReference[] = [];
    const accounted = new Set<string>();
    const markMissing = (objectId: string, label: string, ref?: MediaReference) => diagnostics.push({
      id: 'missing_' + sceneId + '_' + diagnostics.length, severity: 'error', code: 'MEDIA_UNAVAILABLE',
      sceneId, sourceId, objectId, relationshipId: ref?.relationshipId, sourcePart: ref?.sourcePart,
      partPath: ref?.partPath, assetId: ref?.assetId,
      message: path.basename(filePath) + ' · 第 ' + (i + 1) + ' 页「' + title + '」图元 ' + objectId +
        ' 的' + label + '缺失或在原稿外' +
        (ref ? '（' + [ref.sourcePart, ref.relationshipId, ref.partPath].filter(Boolean).join(' → ') + '）' : '') +
        '，请补齐后重新导入。',
    });
    const register = (value: unknown, objectId: string, role: MediaReference['role']) => {
      type Raw = Pick<MediaReference, 'sourcePart' | 'relationshipId' | 'partPath'> & { missing: boolean };
      const refs = (value as { mediaReferences?: Raw[] } | undefined)?.mediaReferences ?? [];
      for (const raw of refs) {
        const partPath = raw.partPath && normalizePartPath(raw.partPath);
        const asset = partPath ? assetByPartPath.get(partPath.toLowerCase()) : undefined;
        const ref = { objectId, role, partPath, sourcePart: raw.sourcePart,
          relationshipId: raw.relationshipId, assetId: asset?.assetId };
        if (mediaReferences.some(r => r.objectId === objectId && r.role === role &&
          r.sourcePart === ref.sourcePart && r.relationshipId === ref.relationshipId)) continue;
        mediaReferences.push(ref);
        if (raw.missing || !asset) {
          markMissing(objectId, role === 'poster' ? '媒体海报' : role === 'picture' ? '图片' : '音视频来源', ref);
          accounted.add('image relationship ' + raw.relationshipId + ' not found');
          if (raw.partPath) accounted.add('image part ' + raw.partPath + ' not found');
        }
      }
      return refs.length;
    };
    register((slide.background as ElementModel | undefined)?.fill, '背景', 'picture');
    const elements = Array.isArray(slide.elements) ? slide.elements as ElementModel[] : [];
    // 使用解析器已经解析的 OOXML 关系和图元，资源字节可共享，控制和播放实例不可共享。
    const visitMedia = (nodes: ElementModel[]) => {
      for (const el of nodes) {
        if (Array.isArray(el.children)) visitMedia(el.children);
        const media = el.media as { kind?: string; src?: { partName?: string } } | undefined;
        const picture = el.blip as { image?: { external?: boolean } } | undefined;
        const owner = String(el.id);
        const declared = register(picture, owner, media ? 'poster' : 'picture');
        register(el.fill, owner, 'picture');
        if (!declared && !media && el.kind === 'pic' && !picture?.image) markMissing(owner, '图片');
        if (media && !register(media, owner, media.kind === 'audio' ? 'audio' : 'video') && !media.src?.partName)
          markMissing(owner, '音视频来源');
        const layer = el.layer;
        const kind = media?.kind;
        if (!media?.src?.partName || !el.id || (kind !== 'video' && kind !== 'audio') ||
          (layer !== 'slide' && layer !== 'layout' && layer !== 'master')) continue;
        const asset = assetByPartPath.get(normalizePartPath(media.src.partName).toLowerCase());
        if (!asset || !isVideoOrAudioPart(asset.partPath)) continue;
        const objectId = String(el.id);
        const sound = sourceSound(slideData, { objectId, layer, kind });
        if (kind === 'video') videoCount++;
        const ext = path.extname(asset.partPath).toLowerCase();
        mediaSlots.push({
          slotId: createId('slot'), layer, objectId,
          creationId: typeof el.creationId === 'string' ? el.creationId : undefined,
          partPath: asset.partPath, assetId: asset.assetId, kind, mimeType: asset.mimeType,
          crc32: asset.crc32, byteLength: asset.uncompressedSize,
          trimInMs: 0, loop: false, autoPlay: true,
          sourceSound: sound, muted: sound?.muted ?? true, volume: sound?.volume ?? 0,
          codecWarning: ['.wmv', '.avi', '.wma'].includes(ext)
            ? `格式 ${ext.toUpperCase()} 无法在内置 Chromium 播放器直接解码，请在发布检查中“按需优化视频”。`
            : undefined,
        });
      }
    };
    visitMedia(elements);
    for (const issue of absentImages) {
      if (!accounted.has(issue)) markMissing('背景或样式', '图片（' + issue + '）');
    }
    const elementAnchors = collectAnchors(elements, slideW, slideH, html);
    // 幻灯片 XML 含图形和动画。连同其关系、版式、母版、主题及实际渲染的媒体实体一起核对。
    const dependencies = [slide.part, slide.layoutPart, slide.masterPart].flatMap(value => {
      const part = normalizePartPath(String(value ?? ''));
      const rels = path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels');
      return [part, rels].map(p => zipIndex.entries.get(p)?.crc32);
    });
    const rawMedia = sceneReferences({ html }).map(r => assetManifest[r.assetId]?.sha256);
    const contentHash = crypto.createHash('sha256').update(JSON.stringify([themes, dependencies, rawMedia,
      sceneFingerprint({ width: slideW, height: slideH, html, playerSlideData: slideData })])).digest('hex');

    const plate = analyzeSlidePlate(html, elements, slideW, slideH);

    scenes.push({
      sceneId,
      sourceId,
      title,
      identity: {
        creationId: typeof slide.creationId === 'string' ? slide.creationId : undefined,
        slideId: slide.id !== undefined ? String(slide.id) : undefined,
        contentHash,
        originalSlideNumber: i + 1,
      },
      width: slideW,
      height: slideH,
      html,
      css: '',
      playerSlideData: slideData,
      mediaSlots,
      mediaReferences,
      fonts: requiredFonts({ html, fonts: [] }),
      missingFonts: [],
      elementAnchors,
      plate,
      diagnostics,
    });
  }

  const quickHash = await quickFileHash(filePath);
  const now = await stat(filePath);
  if (now.size !== zipIndex.fileSize || now.mtimeMs !== zipIndex.mtimeMs) throw Error('解析期间源稿发生变化，请重新选择。');
  assetServer?.registerAssets(filePath, assetManifest);
  const source: SourceRevision = {
    packageHash, quickHash,
    sourceId,
    revisionId,
    fileName: path.basename(filePath),
    originalPath: filePath,
    fileSize: zipIndex.fileSize,
    mtimeMs: zipIndex.mtimeMs,
    importedAt: new Date().toISOString(),
    slideCount: scenes.length,
    assets: assetManifest,
    diagnostics: sourceDiagnostics,
  };

  onProgress?.('导入完成', 100);

  return {
    source,
    scenes,
    css: rendered.css,
    stats: {
      originalSize: zipIndex.fileSize,
      slimSize: slim.buffer.byteLength,
      videoBytesSkipped: slim.originalVideoBytesSkipped,
      slideCount: scenes.length,
      videoCount,
      elapsedMs: Date.now() - startedAt,
    },
  };
}
