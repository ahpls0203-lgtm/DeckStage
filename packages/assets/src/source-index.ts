import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw, crc32 } from 'node:zlib';
import type { AssetEntry, SourceRevision } from '@deckstage/project';
import { buildMediaAssetManifest, indexPptxZip, resolveLocalDataOffset } from './zip64-index.js';

// 一次顺序读取既校验整个文件，又核对每个原流。共享视频只读一遍，不将整段视频放入内存。
export async function verifySourceBytes(file: string, manifest: Record<string, AssetEntry>): Promise<string> {
  const entries = Object.values(manifest).sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const fileHash = createHash('sha256');
  const handle = await open(file, 'r');
  let position = 0;
  async function* readUntil(end: number) {
    if (end < position) throw Error('源稿中媒体区间重叠。');
    while (position < end) {
      const buf = Buffer.allocUnsafe(Math.min(1024 * 1024, end - position));
      const { bytesRead } = await handle.read(buf, 0, buf.length, position);
      if (!bytesRead) throw Error('源稿读取不完整。');
      position += bytesRead;
      const block = buf.subarray(0, bytesRead);
      fileHash.update(block);
      yield block;
    }
  }
  try {
    const size = (await handle.stat()).size;
    for (const entry of entries) {
      const offset = entry.dataOffset ?? await resolveLocalDataOffset(file, entry.localHeaderOffset);
      for await (const _ of readUntil(offset)) { /* 同时计入非媒体区间 */ }
      const hash = createHash('sha256');
      let length = 0, crc = 0;
      const check = async (blocks: AsyncIterable<Buffer>) => {
        for await (const block of blocks) {
          length += block.length;
          if (length > entry.uncompressedSize) throw Error('媒体长度异常：' + entry.partPath);
          crc = crc32(block, crc);
          hash.update(block);
        }
      };
      const chunks = readUntil(offset + entry.compressedSize);
      if (entry.compressionMethod === 8) await pipeline(chunks, createInflateRaw(), check);
      else if (entry.compressionMethod === 0) await check(chunks);
      else throw Error('无法核实媒体压缩方式：' + entry.partPath);
      if (length !== entry.uncompressedSize || crc !== entry.crc32) {
        throw Error('媒体原流校验失败：' + entry.partPath);
      }
      entry.sha256 = hash.digest('hex');
    }
    for await (const _ of readUntil(size)) { /* 核对文件尾部和中央目录 */ }
    return fileHash.digest('hex');
  } finally {
    await handle.close();
  }
}

// 文件与部件不符分别报告。即使整个 ZIP 长度变化，也先定位具体失效部件。
export class SourceMismatch extends Error {
  constructor(name: string, readonly parts: string[] = []) {
    super('源稿「' + name + '」已变化或媒体索引不一致，请重新选择并预览。');
  }
}

// 小文件直接用整件 SHA-256，大文件只抽首、中、尾等五处。快签不充当交付时的整件摘要。
export const QUICK_LIMIT = 4 * 1024 * 1024;
export async function quickFileHash(file: string): Promise<string> {
  const reader = await open(file, 'r');
  try {
    const size = (await reader.stat()).size;
    const sha = createHash('sha256');
    const block = Buffer.allocUnsafe(size <= QUICK_LIMIT ? size : 65536);
    const positions = size <= QUICK_LIMIT ? [0] :
      [0, 1, 2, 3, 4].map(n => Math.floor((size - block.length) * n / 4));
    for (const pos of positions) {
      const { bytesRead } = await reader.read(block, 0, block.length, pos);
      if (bytesRead !== block.length) throw Error('供稿读取不完整。');
      sha.update(block);
    }
    return sha.digest('hex');
  } finally { await reader.close(); }
}

export async function rebuildSourceIndex(src: SourceRevision, file = src.originalPath,
  mode: 'full' | 'quick' = 'full'): Promise<SourceRevision> {
  const stale = () => new SourceMismatch(src.fileName);
  const index = await indexPptxZip(file);
  const changed: string[] = [];
  const fresh = await buildMediaAssetManifest(index, src.sourceId, src.revisionId);
  const full = mode === 'full';
  const packageHash = full ? await verifySourceBytes(file, fresh) : src.packageHash;
  const quickHash = await quickFileHash(file);

  const byPath = new Map(Object.values(fresh).map(a => [a.partPath, a]));
  const assets: SourceRevision['assets'] = {};
  for (const [assetId, previous] of Object.entries(src.assets)) {
    const entry = byPath.get(previous.partPath);
    const namespace = src.sourceId.endsWith('_preserved_' + src.revisionId)
      ? src.sourceId.slice(0, -('_preserved_' + src.revisionId).length) : src.sourceId;
    if (!entry || previous.assetId !== assetId || entry.crc32 !== previous.crc32 ||
        entry.uncompressedSize !== previous.uncompressedSize ||
        entry.compressedSize !== previous.compressedSize || entry.compressionMethod !== previous.compressionMethod ||
        (full && previous.sha256 && entry.sha256 !== previous.sha256) ||
        assetId !== namespace + entry.assetId.slice(src.sourceId.length)) {
      changed.push(previous.partPath);
      continue;
    }
    assets[assetId] = { ...entry, assetId, sha256: full ? entry.sha256 : previous.sha256,
      optimizedSize: previous.optimizedSize, optimizedQuickHash: previous.optimizedQuickHash,
      optimizedFilePath: previous.optimizedFilePath, optimizedProof: previous.optimizedProof,
      optimizedSha256: previous.optimizedSha256 };
  }
  if (changed.length) throw new SourceMismatch(src.fileName, changed);
  if (index.fileSize !== src.fileSize || (src.quickHash && quickHash !== src.quickHash) ||
      (src.packageHash && (packageHash !== src.packageHash ||
        (index.fileSize <= QUICK_LIMIT && src.packageHash !== quickHash)))) throw stale();
  const after = await stat(file);
  if (after.size !== index.fileSize || after.mtimeMs !== index.mtimeMs) throw stale();
  return { ...src, originalPath: file, packageHash, quickHash: full ? quickHash : src.quickHash, assets };
}
