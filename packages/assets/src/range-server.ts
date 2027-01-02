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

interface InflateJob {
  work: Promise<string>;
  controller: AbortController;
  readers: number;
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
  private warming?: Promise<void>;
  private activeWarm?: { reg: RegisteredAsset; controller: AbortController };
  private readonly inflightInflate = new Map<string, InflateJob>();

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

  async stop({ appExit = false } = {}): Promise<void> {
    this.prewarmVideos([]);
    const server = this.server;
    if (server) await new Promise<void>(resolve => {
      // 仅应用确认退出后限制残留连接的等待时间。下方的解压、校验和临时件收尾仍须等完。
      const timer = appExit ? setTimeout(() => {
        console.warn('退出时媒体连接仍未关闭，断开本服务的残留连接。');
        server.closeAllConnections();
      }, 2000) : undefined;
      server.close(error => {
        clearTimeout(timer);
        if (appExit && error) console.error('关闭媒体服务时发生异常', error);
        resolve();
      });
    });
    await this.warming;
    const results = await Promise.allSettled([...this.inflightInflate.values()].map(job => job.work));
    if (appExit) for (const result of results) {
      if (result.status === 'rejected' && result.reason?.name !== 'AbortError') {
        console.error('退出时媒体解压收尾异常', result.reason);
      }
    }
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

  private cacheFile(asset: AssetEntry): string {
    const ext = path.extname(asset.partPath) || '.bin';
    return path.join(this.cacheDir, 'media',
      `${asset.sha256 ?? encodeURIComponent(asset.assetId)}-${asset.uncompressedSize}${ext}`);
  }

  // 当前页优先，邻页各取一路。翻页即覆盖旧队列，正在解压的条目由正常 Range 请求共享。
  prewarmVideos(pages: string[][]) {
    if (pages.length && this.server && !this.server.listening) return;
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
    const active = this.activeWarm;
    if (active && !active.controller.signal.aborted) {
      // 同一原流可能被相邻页以不同槽位引用。仅撤掉已失去需求的预热读者。
      const file = this.cacheFile(active.reg.asset);
      if (this.warmQueue.some(reg => reg === active.reg ||
          (reg.asset.sha256 && this.cacheFile(reg.asset) === file))) {
        this.warmQueue = this.warmQueue.filter(reg => reg !== active.reg);
      } else active.controller.abort();
    }
    if (!this.warming && this.warmQueue.length) this.warming = this.drainWarmQueue();
  }

  private async drainWarmQueue() {
    try {
      while (this.warmQueue.length) {
        const reg = this.warmQueue.shift()!;
        if (reg !== this.registry.get(reg.asset.assetId)) continue;
        const controller = new AbortController();
        this.activeWarm = { reg, controller };
        // 预读失败不替换媒体。正式请求仍走同一套校验并反馈具体故障。
        await this.ensurePlayableFile(reg, controller.signal).catch(() => undefined);
      }
    } finally {
      this.activeWarm = undefined;
      this.warming = undefined;
    }
  }

  // 交付抽验先等待压缩音视频完成原流核验，再由浏览器计时。复用 Range 缓存和在途解压。
  async prepareForDecode(assetId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const reg = this.registry.get(assetId);
    if (!reg) throw Error('待检媒体尚未登记');
    const asset = reg.asset;
    if (asset.optimizedFilePath || asset.compressionMethod !== 8 || !/^(video|audio)\//.test(asset.mimeType)) return;
    if (!asset.sha256) throw Error('待检媒体缺少原流摘要');
    const prepared = await this.ensurePlayableFile(reg, signal);
    signal?.throwIfAborted();
    if (prepared.length !== asset.uncompressedSize) throw Error('解压媒体长度与原流不符');
  }

  private async ensurePlayableFile(reg: RegisteredAsset, signal?: AbortSignal): Promise<{
    filePath: string;
    baseOffset: number;
    length: number;
  }> {
    signal?.throwIfAborted();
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
    const cacheFile = this.cacheFile(asset);

    let pending = this.inflightInflate.get(cacheFile);
    if (pending?.controller.signal.aborted) {
      await pending.work.catch(() => undefined);
      return this.ensurePlayableFile(reg, signal);
    }
    if (!pending) {
      const controller = new AbortController();
      const work = (async () => {
        // 跨进程缓存须重新验原流。仅在同一文件实体未变化时复用本次核验。
        const current = registeredFile(cacheFile);
        if (current && this.verifiedFiles.get(cacheFile) === current) return cacheFile;
        if (current && asset.sha256) {
          const check = crypto.createHash('sha256');
          for await (const bytes of fs.createReadStream(cacheFile, { signal: controller.signal })) check.update(bytes);
          if (check.digest('hex') === asset.sha256 && registeredFile(cacheFile) === current) {
            this.verifiedFiles.set(cacheFile, current);
            return cacheFile;
          }
        }
        await extractSingleEntryToFile(sourceFilePath, asset.partPath, cacheFile, asset.sha256, controller.signal);
        this.verifiedFiles.set(cacheFile, fileBinding(await fsp.stat(cacheFile)));
        return cacheFile;
      })().finally(() => this.inflightInflate.delete(cacheFile));
      pending = { work, controller, readers: 0 };
      this.inflightInflate.set(cacheFile, pending);
    }

    const job = pending;
    job.readers++;
    if (!signal) await job.work;
    else {
      // 取消只撤销自己的等待。最后一个读者离开时中断管线，并等待临时文件清理完毕。
      let cancel: () => void;
      const aborted = new Promise<never>((_, reject) => {
        cancel = () => {
          if (--job.readers === 0) job.controller.abort(signal.reason);
          else reject(signal.reason);
        };
        signal.addEventListener('abort', cancel, { once: true });
      });
      try { await Promise.race([job.work, aborted]); }
      finally { signal.removeEventListener('abort', cancel!); }
    }
    asset.cachedFilePath = cacheFile;
    const st = await fsp.stat(cacheFile);
    return { filePath: cacheFile, baseOffset: 0, length: st.size };
  }

  private async prepareResponse(reg: RegisteredAsset, res: http.ServerResponse) {
    const asset = reg.asset;
    if (asset.compressionMethod !== 8 || asset.optimizedFilePath || !asset.mimeType.startsWith('video/')) {
      return this.ensurePlayableFile(reg);
    }
    // 请求体收完时响应可能仍在等待解压。以响应连接关闭为准，不能误撤正在播放的读者。
    const reader = new AbortController();
    const release = () => reader.abort();
    res.once('close', release);
    try { return await this.ensurePlayableFile(reg, reader.signal); }
    finally { res.off('close', release); }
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
      const target = await this.prepareResponse(original
        ? { ...reg, asset: { ...reg.asset, optimizedFilePath: undefined } } : reg, res);
      if (res.destroyed) return;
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
      if (res.destroyed) return;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      res.writeHead(code === 'ENOENT' ? 404 : 500);
      res.end(error instanceof Error ? error.message : 'Media stream error');
    }
  }
}
