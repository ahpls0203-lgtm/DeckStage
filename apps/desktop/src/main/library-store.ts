import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { LibraryTransaction } from './library-transaction.js';
import { assertBinding, digest, missing, optionalRead, readProjectFile, sameStoredValue, writeAtomicFile } from './project-file.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveLocalDataOffset } from '@deckstage/assets';
import {
  DeckProjectSchema,
  resolveSceneCss,
  type AssetEntry,
  type DeckProject,
  type SlideScene,
} from '@deckstage/project';
import { dehydrateMediaUrls } from './publisher.js';
import type {
  ProjectBinding,
  ProjectLibraryEntry,
  ProjectLibrarySourceDescriptor,
} from '../shared/ipc.js';

interface IndependentCoverCache {
  version: 1;
  generatedAt: string;
  scene: SlideScene;
  css: string;
}

const MAX_INLINE_COVER_ASSET_BYTES = 2 * 1024 * 1024; // 2 MiB safety cap per cover image

/**
 * Read a small image asset directly from a PPTX ZIP (STORE or DEFLATE) so the
 * generated cover cache is 100% self-contained even if the source PPTX is later moved or deleted.
 */
async function readZipAssetBuffer(
  pptxPath: string,
  asset: AssetEntry
): Promise<Buffer | null> {
  if (!fs.existsSync(pptxPath)) return null;
  if (asset.uncompressedSize <= 0 || asset.uncompressedSize > MAX_INLINE_COVER_ASSET_BYTES) {
    return null;
  }
  try {
    const dataOffset =
      typeof asset.dataOffset === 'number'
        ? asset.dataOffset
        : await resolveLocalDataOffset(pptxPath, asset.localHeaderOffset);
    const readLen = asset.compressionMethod === 0 ? asset.uncompressedSize : asset.compressedSize;
    if (readLen <= 0 || readLen > MAX_INLINE_COVER_ASSET_BYTES * 2) return null;
    const fh = await fsp.open(pptxPath, 'r');
    try {
      const raw = Buffer.alloc(readLen);
      const { bytesRead } = await fh.read(raw, 0, readLen, dataOffset);
      if (bytesRead < readLen) return null;
      if (asset.compressionMethod === 0) {
        return raw;
      }
      if (asset.compressionMethod === 8) {
        return zlib.inflateRawSync(raw);
      }
      return null;
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

function isCoverInlineableMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return lower.startsWith('image/') && !lower.includes('emf') && !lower.includes('wmf');
}

function stripVideosToPosterForCover(html: string): string {
  return html.replace(/<video\b([^>]*)>[\s\S]*?<\/video>/gi, (_full, attrs: string) => {
    const posterMatch = attrs.match(/\bposter=["']([^"']+)["']/i);
    if (posterMatch?.[1]) {
      return `<img class="ds-vid-poster-img" src="${posterMatch[1]}" alt="" />`;
    }
    return '<div class="ds-vid-thumb-badge">▶ 视频</div>';
  });
}

function extractSourceDescriptors(project: DeckProject): ProjectLibrarySourceDescriptor[] {
  return Object.values(project.sources).map((s) => ({
    sourceId: s.sourceId,
    fileName: s.fileName,
    originalPath: s.originalPath,
  }));
}

function resolveCandidateSourcePath(
  desc: ProjectLibrarySourceDescriptor,
  projectFilePath: string
): { status: 'ok' | 'moved' | 'missing'; resolvedPath: string | null } {
  if (desc.originalPath && fs.existsSync(desc.originalPath)) {
    return { status: 'ok', resolvedPath: desc.originalPath };
  }
  const projectDir = path.dirname(projectFilePath);
  const candidates = [
    path.join(projectDir, desc.fileName),
    desc.originalPath ? path.join(projectDir, path.basename(desc.originalPath)) : '',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return { status: 'moved', resolvedPath: c };
    }
  }
  return { status: 'missing', resolvedPath: null };
}

export function evaluateLibrarySourceStatus(
  descriptors: ProjectLibrarySourceDescriptor[],
  projectFilePath: string
): {
  sourceStatus: 'ok' | 'moved' | 'missing';
  missingSourceNames: string[];
  resolvedBySourceId: Record<string, string>;
} {
  if (descriptors.length === 0) {
    return { sourceStatus: 'ok', missingSourceNames: [], resolvedBySourceId: {} };
  }
  let anyMoved = false;
  const missingSourceNames: string[] = [];
  const resolvedBySourceId: Record<string, string> = {};
  for (const desc of descriptors) {
    const r = resolveCandidateSourcePath(desc, projectFilePath);
    if (r.status === 'ok' && r.resolvedPath) {
      resolvedBySourceId[desc.sourceId] = r.resolvedPath;
    } else if (r.status === 'moved' && r.resolvedPath) {
      anyMoved = true;
      resolvedBySourceId[desc.sourceId] = r.resolvedPath;
    } else {
      missingSourceNames.push(desc.fileName || path.basename(desc.originalPath || '未知源文稿'));
    }
  }
  if (missingSourceNames.length > 0) {
    return { sourceStatus: 'missing', missingSourceNames, resolvedBySourceId };
  }
  return {
    sourceStatus: anyMoved ? 'moved' : 'ok',
    missingSourceNames: [],
    resolvedBySourceId,
  };
}

/**
 * Manages the DeckStage project library index, `.deckstage` files, independent small cover caches
 * (`library/covers/<id>.cover.json`), source availability status (`ok` | `moved` | `missing`),
 * and backward-compatible migration of legacy library index entries.
 */
export class LibraryStore {
  private readonly userDataDir: string;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
  }

  getLibraryDir(): string {
    return path.join(this.userDataDir, 'library');
  }

  getIndexPath(): string {
    return path.join(this.getLibraryDir(), 'index.json');
  }

  getProjectsDir(): string {
    return path.join(this.getLibraryDir(), 'projects');
  }

  getCoversDir(): string {
    return path.join(this.getLibraryDir(), 'covers');
  }

  getCoverCachePath(id: string): string {
    return path.join(this.getCoversDir(), `${id}.cover.json`);
  }

  private queue: Promise<void> = Promise.resolve();

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async loadIndex() {
    await new LibraryTransaction(this.getLibraryDir()).recover();
    const raw = await optionalRead(this.getIndexPath());
    const parsed: unknown = raw ? JSON.parse(raw.toString('utf8')) : null;
    if (!raw || (Array.isArray(parsed) && !parsed.length)) {
      const files = await fsp.readdir(this.getProjectsDir()).catch(error => {
        if (missing(error)) return [];
        throw error;
      });
      if (files.some(f => f.endsWith('.deckstage'))) throw Error('项目库索引缺失，已阻止覆盖');
      return { entries: [] as ProjectLibraryEntry[], hash: raw ? digest(raw) : null };
    }
    const entries = parsed as ProjectLibraryEntry[];
    const ids = new Set<string>();
    if (!Array.isArray(entries)) throw Error('项目库索引格式有误，已阻止覆盖');
    for (const row of entries) {
      if (!row || typeof row.id !== 'string' || !/^[\w-]+$/.test(row.id) ||
          ids.has(row.id) || typeof row.name !== 'string' ||
          row.filePath !== path.join(this.getProjectsDir(), row.id + '.deckstage') ||
          (row.coverCachePath && row.coverCachePath !== this.getCoverCachePath(row.id))) {
        throw Error('项目库条目重复或路径无效，已阻止覆盖');
      }
      ids.add(row.id);
    }
    return { entries, hash: digest(raw) };
  }

  readIndex(): Promise<ProjectLibraryEntry[]> {
    return this.enqueue(async () => (await this.loadIndex()).entries);
  }

  async openProject(id: string) {
    return this.enqueue(async () => {
      const entry = (await this.loadIndex()).entries.find(row => row.id === id);
      if (!entry || !(await fsp.lstat(entry.filePath)).isFile()) throw Error('项目文件不存在或已被移除');
      return readProjectFile(entry.filePath, id);
    });
  }

  private async buildIndependentCoverCache(
    id: string,
    portable: DeckProject,
    projectFilePath: string
  ): Promise<{ content?: string; coverCachePath?: string; coverScene: SlideScene | null; coverCss: string }> {
    const firstId =
      portable.homeSceneId ?? portable.mainOrder[0] ?? Object.keys(portable.scenes)[0] ?? null;
    const rawFirst = firstId ? portable.scenes[firstId] ?? null : null;
    if (!rawFirst) {
      return { coverScene: null, coverCss: '' };
    }

    const coverCss = resolveSceneCss(rawFirst, portable.sourceStyles);
    const src = portable.sources[rawFirst.sourceId];
    let coverHtml = stripVideosToPosterForCover(rawFirst.html);

    if (src) {
      const resolvedSrc = resolveCandidateSourcePath(
        { sourceId: src.sourceId, fileName: src.fileName, originalPath: src.originalPath },
        projectFilePath
      ).resolvedPath;

      const mediaRegex = /deckstage-media:\/\/([^"'\s<>]+)/gi;
      const neededIds = new Set<string>();
      let m: RegExpExecArray | null;
      while ((m = mediaRegex.exec(coverHtml)) !== null) {
        neededIds.add(decodeURIComponent(m[1]));
      }

      if (resolvedSrc && neededIds.size > 0) {
        const inlinedById = new Map<string, string>();
        for (const assetId of neededIds) {
          const asset = src.assets[assetId];
          if (!asset || !isCoverInlineableMime(asset.mimeType)) continue;
          const buf = await readZipAssetBuffer(resolvedSrc, asset);
          if (buf && buf.length > 0) {
            inlinedById.set(assetId, `data:${asset.mimeType};base64,${buf.toString('base64')}`);
          }
        }
        if (inlinedById.size > 0) {
          coverHtml = coverHtml.replace(
            /deckstage-media:\/\/([^"'\s<>]+)/gi,
            (full, encodedId: string) => {
              const decoded = decodeURIComponent(encodedId);
              return inlinedById.get(decoded) ?? full;
            }
          );
        }
      }
    }

    const coverScene: SlideScene = {
      ...rawFirst,
      html: coverHtml,
      css: '',
      mediaSlots: [],
      playerSlideData: undefined,
      elementAnchors: [],
      diagnostics: [],
    };

    const coverCachePath = this.getCoverCachePath(id);
    const payload: IndependentCoverCache = {
      version: 1,
      generatedAt: new Date().toISOString(),
      scene: coverScene,
      css: coverCss,
    };
    return { content: JSON.stringify(payload), coverCachePath, coverScene, coverCss };
  }

  private async readIndependentCoverCache(
    coverCachePath: string | undefined
  ): Promise<IndependentCoverCache | null> {
    if (!coverCachePath || !fs.existsSync(coverCachePath)) return null;
    try {
      const raw = JSON.parse(await fsp.readFile(coverCachePath, 'utf8')) as Partial<IndependentCoverCache>;
      if (raw && raw.version === 1 && raw.scene && typeof raw.scene.html === 'string') {
        return {
          version: 1,
          generatedAt: raw.generatedAt ?? '',
          scene: raw.scene,
          css: typeof raw.css === 'string' ? raw.css : '',
        };
      }
    } catch {
      // Ignore corrupt cover cache
    }
    return null;
  }

  async saveProject(
    project: DeckProject,
    existingId?: string | null,
    binding?: ProjectBinding,
    creationKey?: string
  ): Promise<{ entry?: ProjectLibraryEntry; binding?: ProjectBinding; error?: string }> {
    return this.enqueue(async () => {
      const { entries, hash } = await this.loadIndex();
      const token = !existingId && creationKey ? digest(creationKey) : undefined;
      const id = existingId ?? 'proj_' + (token ?? randomUUID());
      const prev = entries.find(e => e.id === id);
      if (existingId && !prev) throw Error('目标库条目已被移除，请另存副本');
      const filePath = path.join(this.getProjectsDir(), id + '.deckstage');
      if (prev && existingId && prev.contentHash) {
        const saved = await readProjectFile(filePath, id);
        await assertBinding(binding, project.projectId, saved.binding.filePath, id);
        const expected = DeckProjectSchema.parse(dehydrateMediaUrls({
          ...project, updatedAt: saved.project.updatedAt,
        }));
        if (prev.name === saved.project.name && saved.binding.identity.endsWith(':' + prev.contentHash) &&
            sameStoredValue(expected, saved.project)) {
          return { entry: prev, binding: saved.binding };
        }
      }
      if (!existingId && prev) {
        // 建项在索引提交后、应答前崩溃：同一次恢复操作只认领字节相符的原成果。
        const saved = await readProjectFile(filePath, id);
        const expected = DeckProjectSchema.parse(dehydrateMediaUrls({
          ...project, updatedAt: saved.project.updatedAt,
        }));
        if (!token || prev.creationToken !== token || !sameStoredValue(expected, saved.project) ||
            !prev.contentHash || !saved.binding.identity.endsWith(':' + prev.contentHash)) {
          throw Error('同一草稿已有不同的库项目，请另存新副本');
        }
        return { entry: prev, binding: saved.binding };
      }
      const verify = async () => {
        if (prev) {
          if (!(await fsp.lstat(filePath)).isFile()) throw Error('库内工程不再是普通文件');
          await assertBinding(binding, project.projectId, await fsp.realpath(filePath), id);
        } else if (binding || await optionalRead(filePath)) {
          throw Error('新副本已有同名目标，已拒绝覆盖');
        }
      };
      const nowIso = new Date().toISOString();
      const portable = dehydrateMediaUrls({ ...project, updatedAt: nowIso });
      DeckProjectSchema.parse(portable);
      const sourceDescriptors = extractSourceDescriptors(portable);
      const { sourceStatus, missingSourceNames } = evaluateLibrarySourceStatus(
        sourceDescriptors,
        filePath
      );
      const { content, coverCachePath, coverScene, coverCss } = await this.buildIndependentCoverCache(
        id,
        portable,
        filePath
      );

      // Store lightweight metadata in index.json (actual cover lives in library/covers/<id>.cover.json)
      const bytes = JSON.stringify(portable);
      const persistedEntry: ProjectLibraryEntry = {
        id,
        creationToken: token ?? prev?.creationToken,
        contentHash: digest(bytes),
        commitId: randomUUID(),
        name: portable.name || '未命名演示',
        filePath,
        createdAt: prev?.createdAt ?? portable.createdAt ?? nowIso,
        updatedAt: nowIso,
        slideCount: Object.keys(portable.scenes).length,
        mainSlideCount: portable.mainOrder.length,
        coverCachePath,
        coverStatus: coverScene ? 'ready' : 'placeholder',
        sourceDescriptors,
      };
      const nextEntries = [persistedEntry, ...entries.filter((e) => e.id !== id)];
      await new LibraryTransaction(this.getLibraryDir()).commit(
        id, bytes, content, JSON.stringify(nextEntries, null, 2), hash, verify
      );
      const saved = await readProjectFile(filePath, id);
      if (!saved.binding.identity.endsWith(':' + digest(bytes))) throw Error('库内工程回读不一致');
      return {
        binding: saved.binding,
        entry: {
          ...persistedEntry,
          firstScene: coverScene,
          firstSceneCss: coverCss,
          sourceStatus,
          missingSourceNames,
        },
      };
    }).catch(error => ({ error: error instanceof Error ? error.message : String(error) }));
  }

  async listProjects(
    hydrateMediaFallback?: (
      sourcePath: string,
      assets: Record<string, AssetEntry>,
      html: string
    ) => string
  ): Promise<ProjectLibraryEntry[]> {
    const entries = await this.readIndex();
    const hydratedEntries: ProjectLibraryEntry[] = [];

    for (const entry of entries) {
      if (!fs.existsSync(entry.filePath)) continue;

      let coverCachePath = entry.coverCachePath ?? this.getCoverCachePath(entry.id);
      let sourceDescriptors = entry.sourceDescriptors;
      let coverCache = await this.readIndependentCoverCache(coverCachePath);

      // 浏览旧项目时只在内存补足预览，禁止借刷新列表重写非目标条目。
      if (!sourceDescriptors || !coverCache) {
        try {
          const raw = await fsp.readFile(entry.filePath, 'utf8');
          const parsed = DeckProjectSchema.parse(JSON.parse(raw));
          if (!sourceDescriptors) {
            sourceDescriptors = extractSourceDescriptors(parsed);
          }
          if (!coverCache) {
            const firstId =
              parsed.homeSceneId ?? parsed.mainOrder[0] ?? Object.keys(parsed.scenes)[0] ?? null;
            const firstScene = firstId ? parsed.scenes[firstId] ?? null : null;
            const needsMedia = Boolean(
              firstScene?.html && /deckstage-media:\/\//i.test(firstScene.html)
            );
            const evalRes = evaluateLibrarySourceStatus(sourceDescriptors, entry.filePath);
            // Only generate cover cache if slide has no external media OR its source PPTX is reachable
            if (firstScene && (!needsMedia || evalRes.resolvedBySourceId[firstScene.sourceId])) {
              const built = await this.buildIndependentCoverCache(
                entry.id,
                parsed,
                entry.filePath
              );
              if (built.coverCachePath && built.coverScene) {
                coverCachePath = built.coverCachePath;
                coverCache = {
                  version: 1,
                  generatedAt: new Date().toISOString(),
                  scene: built.coverScene,
                  css: built.coverCss,
                };
              }
            }
          }
        } catch {
          // Keep entry even if full .deckstage fails to parse; cover will fall back to explicit placeholder
        }
      }

      const effectiveDescriptors =
        sourceDescriptors ??
        (entry.coverSourcePath
          ? [
              {
                sourceId: 'legacy',
                fileName: path.basename(entry.coverSourcePath),
                originalPath: entry.coverSourcePath,
              },
            ]
          : []);
      const { sourceStatus, missingSourceNames } = evaluateLibrarySourceStatus(
        effectiveDescriptors,
        entry.filePath
      );

      let firstScene: SlideScene | null = coverCache?.scene ?? null;
      let firstSceneCss: string | undefined = coverCache?.css;

      // If no independent cover cache exists (e.g., legacy index whose source is already disconnected),
      // check whether inline legacy firstScene has unresolved deckstage-media:// links
      if (!firstScene && entry.firstScene) {
        const hasUnresolvedMedia = /deckstage-media:\/\//i.test(entry.firstScene.html);
        if (!hasUnresolvedMedia) {
          firstScene = entry.firstScene;
          firstSceneCss = entry.firstSceneCss;
        } else if (
          hydrateMediaFallback &&
          entry.coverSourcePath &&
          entry.coverAssets &&
          fs.existsSync(entry.coverSourcePath)
        ) {
          firstScene = {
            ...entry.firstScene,
            html: hydrateMediaFallback(
              entry.coverSourcePath,
              entry.coverAssets,
              entry.firstScene.html
            ),
          };
          firstSceneCss = entry.firstSceneCss;
        }
      }

      const hasUnresolvedInCover = Boolean(
        firstScene?.html && /deckstage-media:\/\//i.test(firstScene.html)
      );
      if (hasUnresolvedInCover && sourceStatus === 'missing') {
        // Explicit placeholder rather than broken image icon when legacy entry lacks cached cover
        firstScene = null;
      }

      const coverStatus: 'ready' | 'placeholder' = firstScene ? 'ready' : 'placeholder';

      const persistedEntry: ProjectLibraryEntry = {
        ...entry,
        coverCachePath: coverCache ? coverCachePath : entry.coverCachePath,
        coverStatus,
        sourceDescriptors: effectiveDescriptors,
        // Drop bloated inline firstScene from index.json once migrated to independent cover file
        firstScene: coverCache ? undefined : entry.firstScene,
        firstSceneCss: coverCache ? undefined : entry.firstSceneCss,
      };

      hydratedEntries.push({
        ...persistedEntry,
        firstScene,
        firstSceneCss,
        sourceStatus,
        missingSourceNames,
      });
    }


    hydratedEntries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return hydratedEntries;
  }

  async duplicateProject(id: string): Promise<{ entry?: ProjectLibraryEntry; error?: string }> {
    try {
      const { project } = await this.openProject(id);
      const now = new Date().toISOString();
      return await this.saveProject({
        ...project, projectId: randomUUID(), createdAt: now, updatedAt: now,
        name: project.name + ' 副本',
      });
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  async deleteProject(id: string): Promise<{ ok: boolean; error?: string }> {
    return this.enqueue(async () => {
      const { entries } = await this.loadIndex();
      const target = entries.find(e => e.id === id);
      if (!target) throw Error('项目不存在');
      await writeAtomicFile(this.getIndexPath(), JSON.stringify(entries.filter(e => e.id !== id), null, 2));
      await fsp.rm(target.filePath, { force: true });
      await fsp.rm(this.getCoverCachePath(id), { force: true });
      return { ok: true };
    }).catch(error => ({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  }
}
