import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { AssetEntry } from '@deckstage/project';
import { extractSingleEntryToFile } from './zip64-index.js';

export interface RegisteredAsset {
  asset: AssetEntry;
  sourceFilePath: string;
  binding?: string;
  optimizedBinding?: string;
}

function fileBinding(st: fs.Stats): string {
  return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join('/');
}

function registeredFile(file: string): string | undefined {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st ? fileBinding(st) : undefined;
}

/**
 * Parse RFC 9110 single byte-range header including suffix ranges (bytes=-65536)
 * and open-ended ranges (bytes=1024-).
 */
export function parseSingleByteRange(
  rangeHeader: string,
  totalLength: number
): { start: number; end: number } | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return 'invalid';

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return 'invalid';

  if (startStr === '') {
    // Suffix range: last N bytes (critical for MP4 trailing moov atom)
    const suffixLen = Number(endStr);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return 'invalid';
    const start = Math.max(0, totalLength - suffixLen);
    return { start, end: Math.max(0, totalLength - 1) };
  }

  const start = Number(startStr);
  const end = endStr === '' ? totalLength - 1 : Math.min(totalLength - 1, Number(endStr));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalLength) {
    return 'invalid';
  }
  return { start, end };
}

/**
 * Local 127.0.0.1 HTTP 206 streaming media server with token auth,
 * zero-copy STORE byte-range reads, and lazy DEFLATE disk-cache inflation.
 */
export class LocalAssetServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly token: string;
  private readonly cacheDir: string;
  private readonly preview = new Map<string, RegisteredAsset>();
  private readonly registry = new Map<string, RegisteredAsset>();
  private readonly verifiedFiles = new Map<string, string>();
  private warmQueue: RegisteredAsset[] = [];
  private warming = false;
  private readonly inflightInflate = new Map<string, Promise<string>>();

  constructor(cacheDir: string, private readonly onFullRead?: (id: string, sha256: string) => void) {
    this.cacheDir = cacheDir;
    this.token = crypto.randomBytes(24).toString('hex');
  }

  async start(): Promise<{ port: number; token: string; baseUrl: string }> {
    if (this.server && this.port > 0) {
      return { port: this.port, token: this.token, baseUrl: this.getBaseUrl() };
    }
    await fsp.mkdir(path.join(this.cacheDir, 'media'), { recursive: true });
    await fsp.mkdir(path.join(this.cacheDir, 'posters'), { recursive: true });

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    return { port: this.port, token: this.token, baseUrl: this.getBaseUrl() };
  }

  async stop(): Promise<void> {
    this.warmQueue = [];
    if (!this.server) return;
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    if (this.onFullRead) await Promise.allSettled(this.inflightInflate.values());
    this.server = null;
    this.port = 0;
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  // 预览只允许读取，不得进入正式索引或供原稿优化任务使用。
  setPreview(sourceFilePath?: string, assets?: Record<string, AssetEntry>): void {
    this.preview.clear();
    if (sourceFilePath && assets) {
      const binding = registeredFile(sourceFilePath);
      for (const asset of Object.values(assets)) this.preview.set(asset.assetId, { asset, sourceFilePath, binding });
    }
  }

  registerAssets(sourceFilePath: string, assets: Record<string, AssetEntry>): void {
    const binding = registeredFile(sourceFilePath);
    for (const asset of Object.values(assets)) {
      this.registry.set(asset.assetId, { asset, sourceFilePath, binding,
        optimizedBinding: asset.optimizedFilePath ? registeredFile(asset.optimizedFilePath) : undefined });
    }
  }

  getMediaUrl(assetId: string): string {
    return `${this.getBaseUrl()}/v/${this.token}/${encodeURIComponent(assetId)}`;
  }

  getOriginalMediaUrl(assetId: string): string {
    return this.getMediaUrl(assetId) + '?original=1';
  }

  getPosterUrl(assetId: string): string {
    return `${this.getBaseUrl()}/poster/${this.token}/${encodeURIComponent(assetId)}`;
  }

  getRegisteredAsset(assetId: string): RegisteredAsset | undefined {
    return this.registry.get(assetId);
  }

  // 当前页优先，邻页各取一路。翻页即覆盖旧队列，正在解压的条目由正常 Range 请求共享。
  prewarmVideos(pages: string[][]) {
    const queue = new Set<RegisteredAsset>();
    for (const [index, ids] of pages.entries()) {
      let left = index === 0 ? 2 : 1;
      for (const id of ids) {
        const reg = this.registry.get(id);
        if (!reg || queue.has(reg) || reg.asset.optimizedFilePath || reg.asset.compressionMethod !== 8 ||
            !reg.asset.mimeType.startsWith('video/')) continue;
        queue.add(reg);
        if (--left === 0) break;
      }
    }
    this.warmQueue = [...queue].slice(0,4);
    if (!this.warming && this.warmQueue.length) void this.drainWarmQueue();
  }

  private async drainWarmQueue() {
    this.warming = true;
    try {
      while (this.warmQueue.length) {
        const reg = this.warmQueue.shift()!;
        if (reg !== this.registry.get(reg.asset.assetId)) continue;
        // 预读失败不替换媒体。正式请求仍走同一套校验并反馈具体故障。
        await this.ensurePlayableFile(reg).catch(() => undefined);
      }
    } finally { this.warming = false; }
  }

  private async ensurePlayableFile(reg: RegisteredAsset): Promise<{
    filePath: string;
    baseOffset: number;
    length: number;
  }> {
    const { asset, sourceFilePath } = reg;

    if (reg.binding && reg.binding !== registeredFile(sourceFilePath)) {
      throw Error('源稿自注册以来已变化，不能继续使用旧的媒体偏移。');
    }
    // 1. Prefer user-confirmed optimized copy if present
    if (asset.optimizedFilePath) {
      if (!reg.optimizedBinding || reg.optimizedBinding !== registeredFile(asset.optimizedFilePath)) {
        throw Error('优化副本缺失或发生变化，等待核实后重试。');
      }
      const st = await fsp.stat(asset.optimizedFilePath);
      return { filePath: asset.optimizedFilePath, baseOffset: 0, length: st.size };
    }

    if (!fs.existsSync(sourceFilePath)) {
      const err = new Error(`源 PPT 文件不存在：${sourceFilePath}`) as NodeJS.ErrnoException;
      err.code = 'ENOENT';
      throw err;
    }

    // 2. STORE entry: zero-copy byte-range directly inside original PPTX
    if (asset.compressionMethod === 0 && typeof asset.dataOffset === 'number') {
      return {
        filePath: sourceFilePath,
        baseOffset: asset.dataOffset,
        length: asset.uncompressedSize,
      };
    }

    // 3. DEFLATE entry: lazy stream-inflate once into disk cache (deduplicated)
    const ext = path.extname(asset.partPath) || '.bin';
    const cacheFile = path.join(
      this.cacheDir,
      'media',
      `${asset.sha256 ?? encodeURIComponent(asset.assetId)}-${asset.uncompressedSize}${ext}`
    );

    let pending = this.inflightInflate.get(cacheFile);
    if (!pending) {
      pending = (async () => {
        // 跨进程缓存须重新验原流。仅在同一文件实体未变化时复用本次核验。
        const current = registeredFile(cacheFile);
        if (current && this.verifiedFiles.get(cacheFile) === current) return cacheFile;
        if (current && asset.sha256) {
          const check = crypto.createHash('sha256');
          for await (const bytes of fs.createReadStream(cacheFile)) check.update(bytes);
          if (check.digest('hex') === asset.sha256 && registeredFile(cacheFile) === current) {
            this.verifiedFiles.set(cacheFile, current);
            return cacheFile;
          }
        }
        await extractSingleEntryToFile(sourceFilePath, asset.partPath, cacheFile, asset.sha256);
        this.verifiedFiles.set(cacheFile, fileBinding(await fsp.stat(cacheFile)));
        return cacheFile;
      })().finally(() => this.inflightInflate.delete(cacheFile));
      this.inflightInflate.set(cacheFile, pending);
    }

    await pending;
    asset.cachedFilePath = cacheFile;
    const st = await fsp.stat(cacheFile);
    return { filePath: cacheFile, baseOffset: 0, length: st.size };
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Allow CORS strictly for local Electron renderer / dev server
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? '/', this.getBaseUrl());
    const parts = reqUrl.pathname.split('/').filter(Boolean);
    if (parts.length !== 3 || parts[1] !== this.token) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const kind = parts[0];
    const assetId = decodeURIComponent(parts[2]);
    const reg = this.registry.get(assetId) ?? this.preview.get(assetId);
    if (!reg) {
      res.writeHead(404);
      res.end('Asset not found');
      return;
    }

    if (kind === 'poster') {
      const posterPath = reg.asset.posterFilePath;
      if (!posterPath || !fs.existsSync(posterPath)) {
        res.writeHead(404);
        res.end('Poster not found');
        return;
      }
      const st = await fsp.stat(posterPath);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': st.size,
        'Cache-Control': 'public, max-age=3600',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(posterPath).pipe(res);
      return;
    }

    if (kind !== 'v') {
      res.writeHead(404);
      res.end();
      return;
    }

    try {
      const original = reqUrl.searchParams.get('original') === '1';
      const target = await this.ensurePlayableFile(original
        ? { ...reg, asset: { ...reg.asset, optimizedFilePath: undefined } } : reg);
      const contentType = !original && reg.asset.optimizedFilePath ? 'video/mp4' : reg.asset.mimeType;
      const total = target.length;
      const rangeHeader = req.headers.range;

      const isImage = reg.asset.mimeType.startsWith('image/');
      const cacheHeader = isImage && !this.preview.has(assetId) ? 'public, max-age=86400, immutable' : 'no-store';

      if (!rangeHeader) {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': total,
          'Accept-Ranges': 'bytes',
          'Cache-Control': cacheHeader,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(target.filePath, {
          start: target.baseOffset,
          end: target.baseOffset + total - 1,
        });
        // 仅检查服务订阅完整响应。摘要覆盖实际交给解码页的字节，正常播放的 Range 路径不增加工作。
        if (this.onFullRead) {
          const hash = crypto.createHash('sha256');
          stream.on('data', bytes => hash.update(bytes));
          stream.on('end', () => this.onFullRead?.(assetId, hash.digest('hex')));
        }
        stream.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(404);
            res.end('Media file not found');
          } else {
            res.destroy();
          }
        });
        req.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }

      const parsed = parseSingleByteRange(rangeHeader, total);
      if (parsed === 'invalid') {
        res.writeHead(416, {
          'Content-Range': `bytes */${total}`,
        });
        res.end();
        return;
      }

      const chunkSize = parsed.end - parsed.start + 1;
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Length': chunkSize,
        'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });

      if (req.method === 'HEAD') {
        res.end();
        return;
      }

      const stream = fs.createReadStream(target.filePath, {
        start: target.baseOffset + parsed.start,
        end: target.baseOffset + parsed.end,
      });
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(404);
          res.end('Media file not found');
        } else {
          res.destroy();
        }
      });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      res.writeHead(code === 'ENOENT' ? 404 : 500);
      res.end(error instanceof Error ? error.message : 'Media stream error');
    }
  }
}
