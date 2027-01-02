import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { rebuildSourceIndex, SourceMismatch, QUICK_LIMIT, quickFileHash } from '@deckstage/assets';
import { inspectStreams, verifyVideoCopy } from './decode-media.js';
import {
  deliveryReferences, mediaKey, requiredFonts, runPreflightCheck, sceneReferences,
  type DeckProject, type Diagnostic, type SlideScene, type SourceRevision,
} from '@deckstage/project';

export type FontSubstitution = { sceneId: string; family: string; fallback: string };
export type FontProbe = (families: string[], project: DeckProject) => Promise<(string | FontSubstitution)[]>;
export type ConfirmFonts = (warnings: Diagnostic[]) => Promise<boolean>;
interface CheckOptions {
  mode?: 'quick' | 'full';
  baseDir?: string;
  offline?: boolean;
  web?: boolean;
  fontProbe?: FontProbe;
  confirmFonts?: ConfirmFonts;
  onCheckedFiles?: (files: ReadonlyMap<string, string>) => void;
  signal?: AbortSignal;
}

export async function fileDigest(file: string, io = fs, signal?: AbortSignal) {
  const hash = createHash('sha256');
  for await (const bytes of io.createReadStream(file, { signal })) hash.update(bytes);
  return hash.digest('hex');
}

// 交付清单只认包内原件，不能借用工作台、同名文件或旧缓存。
async function resolveFile(value: string, opts: CheckOptions, folder: 'sources' | 'media') {
  if (!value) throw Error('文件名为空');
  if (!opts.offline) return opts.baseDir ? path.resolve(opts.baseDir, value) : value;
  if (!opts.baseDir || !value.startsWith('show/' + folder + '/') ||
    path.posix.basename(value) !== value.slice(('show/' + folder + '/').length) || /[\\:]/.test(value)) {
    throw Error('离线清单中的路径不属于交付目录。');
  }
  const root = await fsp.realpath(opts.baseDir);
  const file = path.join(root, value);
  if (path.dirname(file) !== path.join(root, 'show', folder) || await fsp.realpath(file) !== file) {
    throw Error('交付文件路径与清单不符。');
  }
  return file;
}

function location(scene: SlideScene) {
  return `第 ${scene.identity.originalSlideNumber} 页「${scene.title}」`;
}

export function sourceIssues(project: DeckProject, src: SourceRevision, message: string, parts: string[],
  code = 'MEDIA_SOURCE_CHANGED', offset = 0) {
  const errors: Diagnostic[] = [];
  const report = (scene?: SlideScene, objectId?: string, assetId?: string) => {
    const member = assetId && src.assets[assetId]?.partPath;
    const relations = scene?.mediaReferences?.filter(r => r.assetId === assetId && r.objectId === objectId) ?? [];
    for (const sourcePart of new Set(relations.length ? relations.map(r => r.sourcePart) : [undefined])) {
      const ids = relations.filter(r => r.sourcePart === sourcePart).map(r => r.relationshipId);
      errors.push({
        id: `pf_bytes_${src.sourceId}_${offset + errors.length}`, severity: 'error', code,
        sourceId: src.sourceId, sceneId: scene?.sceneId, objectId, assetId,
        sourcePart, relationshipId: ids[0], partPath: member,
        message: [src.fileName, scene && location(scene), objectId && '图元 ' + objectId,
          sourcePart, ids.join('、'), member, message].filter(Boolean).join(' · '),
      });
    }
  };
  for (const scene of Object.values(project.scenes)) {
    if (scene.sourceId !== src.sourceId) continue;
    const refs = deliveryReferences(scene, project.sourceStyles?.[src.sourceId]);
    if (!refs.length && !parts.length) report(scene);
    for (const ref of refs) {
      if (!parts.length || parts.includes(src.assets[ref.assetId]?.partPath)) report(scene, ref.objectId, ref.assetId);
    }
  }
  if (!errors.length) report();
  return errors;
}

export async function fileStamp(file: string) {
  const st = await fsp.stat(file, { bigint: true });
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
}

// 复用导入时已按图元保存的资源摘要。核对同一页中交换两张有效图片或同时删除槽与标签的情况。
function inspectBindings(scene: SlideScene) {
  const refs = sceneReferences(scene);
  const diagnostics: Diagnostic[] = [];
  for (const anchor of scene.elementAnchors) {
    if (!anchor.resourceHash) continue;
    const media = refs.filter(r => r.objectId === anchor.elementId).map(r => mediaKey(r.assetId));
    const current = createHash('sha1').update(JSON.stringify(media)).digest('hex').slice(0, 16);
    if (current !== anchor.resourceHash) diagnostics.push({
      id: 'pf_link_' + scene.sceneId + '_' + anchor.elementId, severity: 'error', code: 'MEDIA_BINDING_CHANGED',
      sceneId: scene.sceneId, sourceId: scene.sourceId, objectId: anchor.elementId,
      message: location(scene) + '图元 ' + anchor.elementId + ' 的图片、海报或视频与导入记录不符，请重新关联原稿。',
    });
  }
  return diagnostics;
}

export function hasSourceEvidence(project: DeckProject, src: SourceRevision) {
  return (!!src.packageHash && Object.values(src.assets).every(a => !!a.sha256)) ||
    !Object.values(project.scenes).some(sc => sc.sourceId === src.sourceId && /^[a-f0-9]{64}$/.test(sc.identity.contentHash));
}

// 界面预检只展示报告。放映、打包和脱源冷开均重新核实同一快照，不接受上一次成功作为凭证。
export async function inspectDelivery(project: DeckProject, opts: CheckOptions = {}) {
  const quick = opts.mode === 'quick';
  const report = runPreflightCheck(project);
  const sources: DeckProject['sources'] = {};
  const scenes = Object.values(project.scenes);
  const diagnostics = report.diagnostics;
  const stamps = new Map<string, string>();
  for (const scene of scenes) diagnostics.push(...inspectBindings(scene));
  const pageFonts = scenes.map(scene => ({ scene, names: requiredFonts(scene) }));
  const fonts = new Set(pageFonts.flatMap(page => page.names));
  const measureFonts = async () => opts.fontProbe ? opts.fontProbe([...fonts], project) : [...fonts];
  let measured: PromiseSettledResult<Awaited<ReturnType<FontProbe>>> | undefined;
  for (const [id, src] of Object.entries(project.sources)) {
    opts.signal?.throwIfAborted();
    try {
      const file = await resolveFile(src.originalPath, opts, 'sources');
      if (id !== src.sourceId) throw Error('来源标识与工程索引不符。');
      stamps.set(file, await fileStamp(file));
      const index = rebuildSourceIndex(src, file, opts.mode);
      // 只在放映快检时，让独立字形实测与第一份已固定身份的原稿读目录重叠。
      // 两边都收尾后再处理结果，避免把探测异常误报为原稿损坏。
      if (quick && !measured && fonts.size && opts.fontProbe && !opts.signal?.aborted) {
        [, measured] = await Promise.allSettled([index, measureFonts()]);
      }
      const current = await index;
      // 旧稿仅有旧格式页摘要和部件 CRC，不能把缺少原流证明的新格式当作旧稿。
      if (!hasSourceEvidence(project, src)) {
        throw Error('无法核对导入时的原流摘要，请重新关联并预览原稿。');
      }
      for (const asset of Object.values(current.assets)) {
        if (asset.optimizedFilePath === undefined && !asset.optimizedProof) continue;
        try {
          if (!asset.optimizedFilePath) throw Error('副本路径缺失');
          const optimized = await resolveFile(asset.optimizedFilePath, opts, 'media');
          stamps.set(optimized, await fileStamp(optimized));
          const size = (await fsp.stat(optimized)).size;
          const signature = await quickFileHash(optimized);
          if (!asset.mimeType.startsWith('video/') || !asset.optimizedSha256 || !size ||
              (asset.optimizedSize !== undefined && asset.optimizedSize !== size) ||
              (asset.optimizedQuickHash && signature !== asset.optimizedQuickHash) ||
              (size <= QUICK_LIMIT && signature !== asset.optimizedSha256) ||
              (!quick && size > QUICK_LIMIT && await fileDigest(optimized) !== asset.optimizedSha256)) {
            throw Error('副本不一致');
          }
          if (!quick) {
            asset.optimizedQuickHash = signature;
            asset.optimizedSize = size;
          }
          asset.optimizedFilePath = optimized;
          if (!quick && (opts.web || asset.optimizedProof || /\.(wmv|avi|asf)$/i.test(asset.partPath)))
            await verifyVideoCopy(current,asset);
        } catch (error) {
          asset.optimizedFilePath = undefined;
          const reason = error instanceof Error && error.message.includes('ffprobe') ? '旧工程的优化副本需要 ffprobe 补核，请安装 FFmpeg 或重新生成。'
            : '优化副本缺失或无法核实，请核对同尺寸 H.264 MP4、声轨与原稿后重新生成。';
          diagnostics.push(...sourceIssues(project, src, reason,
            [asset.partPath], 'MEDIA_SOURCE_CHANGED', diagnostics.length));
        }
      }
      sources[id] = current;
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT' || !src.originalPath;
      const reason = missing ? '源 PPTX 文件缺失，请重新关联或重新复制完整演示包。'
        : error instanceof Error && !('code' in error) ? error.message : '源稿无法读取，请检查文件及访问权限。';
      diagnostics.push(...sourceIssues(project, src, reason, error instanceof SourceMismatch ? error.parts : [],
        'MEDIA_SOURCE_CHANGED', diagnostics.length));
    }
  }
  opts.signal?.throwIfAborted();
  const streams = quick ? undefined : await inspectStreams(project, sources, opts.signal);
  for (const { source, asset, message } of streams?.issues ?? []) {
    diagnostics.push(...sourceIssues(project, source, message, [asset.partPath], 'MEDIA_DECODE_FAILED', diagnostics.length));
  }
  if (fonts.size) {
    if (measured?.status === 'rejected') throw measured.reason;
    const observations = measured ? measured.value : await measureFonts();
    for (const { scene, names } of pageFonts) {
      const replacements = new Set<string>();
      for (const item of observations) {
        if (typeof item === 'string') {
          if (names.includes(item)) replacements.add(item + ' → 系统回退字族未核实');
        } else if (item.sceneId === scene.sceneId) replacements.add(item.family + ' → ' + item.fallback);
      }
      if (!replacements.size) continue;
      diagnostics.push({
        id: 'pf_face_' + scene.sceneId, severity: 'warning', code: 'FONT_SUBSTITUTION',
        sceneId: scene.sceneId, sourceId: scene.sourceId,
        message: location(scene) + ' 缺少字体或字形，回退情况为 ' + [...replacements].sort().join('，') + '。',
      });
    }
  }
  for (const src of Object.values(sources)) {
    const files = [src.originalPath, ...Object.values(src.assets).flatMap(a => a.optimizedFilePath ?? [])];
    for (const file of files) {
      if (stamps.get(file) !== await fileStamp(file).catch(() => '')) {
        diagnostics.push(...sourceIssues(project, src, '核对期间供稿发生变化，请重新检查。',
          file === src.originalPath ? [] : Object.values(src.assets).filter(a => a.optimizedFilePath === file).map(a => a.partPath),
          'MEDIA_SOURCE_CHANGED', diagnostics.length));
      }
    }
  }
  report.blockingCount = diagnostics.filter(d => d.severity === 'error').length;
  report.warningCount = diagnostics.filter(d => d.severity === 'warning').length;
  opts.signal?.throwIfAborted();
  if (!report.blockingCount) {
    await streams?.commit();
    opts.onCheckedFiles?.(stamps);
  }
  return { ...report, sources };
}

export async function requireDelivery(project: DeckProject, opts?: CheckOptions) {
  let checked: ReadonlyMap<string, string> = new Map();
  const result = await inspectDelivery(project, { ...opts, onCheckedFiles(files) {
    checked = files;
    opts?.onCheckedFiles?.(files);
  } });
  const errors = result.diagnostics.filter(d => d.severity === 'error');
  if (errors.length) throw Error(errors.map(d => d.message).join('\n'));
  const fonts = result.diagnostics.filter(d => ['FONT_SUBSTITUTION', 'MISSING_FONTS'].includes(d.code));
  opts?.signal?.throwIfAborted();
  if (fonts.length && !await opts?.confirmFonts?.(fonts)) {
    throw Error('尚未确认字体回退。\n' + fonts.map(d => d.message).join('\n'));
  }
  // 用户可能长时间停留在确认框。重新比对文件身份后，才允许切换当前放映或写出交付物。
  if (fonts.length) for (const [file, stamp] of checked) {
    if (stamp !== await fileStamp(file).catch(() => '')) {
      throw Error('确认字体期间供稿发生变化，请重新检查原稿和优化副本。');
    }
  }
  opts?.signal?.throwIfAborted();
  return { ...project, sources: result.sources };
}
