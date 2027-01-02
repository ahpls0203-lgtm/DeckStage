import { createHash, type Hash } from 'node:crypto';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw, crc32 } from 'node:zlib';
import type { AssetEntry, SourceRevision } from '@deckstage/project';
import { buildMediaAssetManifest, indexPptxZip, resolveLocalDataOffset } from './zip64-index.js';

// 大稿采用有上限的分块，减少文件读取与解压线程来回交接；短区间只分配实际所需的长度。
const verificationBlock = 8 * 1024 * 1024;

// RFC 1951 §3.2.4 的未压缩块按字节对齐。一次保留的残段不超过 16 位长度加 5 字节头。
// 混合流、尾部填充或头错误均丢弃临时摘要，从条目起点走原生 zlib。
async function verifyStoredBlocks(
  handle: FileHandle, start: number, entry: AssetEntry, packageHash: Hash, data: Buffer
) {
  const archive = packageHash.copy(), raw = createHash('sha256');
  const end = start + entry.compressedSize;
  let position = start, carry = 0, length = 0, crc = 0, final = false;
  while (position < end) {
    const request = Math.min(data.length - carry, end - position);
    const { bytesRead } = await handle.read(data, carry, request, position);
    if (!bytesRead) throw Error('源稿读取不完整。');
    position += bytesRead;
    const size = carry + bytesRead;
    archive.update(data.subarray(carry, size));
    let cursor = 0;
    while (cursor + 5 <= size) {
      // BFINAL 之后不得还有块，只有 BTYPE=00 才能直接核对原字节。
      if (final || (data[cursor] & 6) !== 0) return;
      const count = data.readUInt16LE(cursor + 1);
      if (count + data.readUInt16LE(cursor + 3) !== 0xffff) return;
      const next = cursor + 5 + count;
      if (next > size) break;
      final = (data[cursor] & 1) !== 0;
      const block = data.subarray(cursor + 5, next);
      length += count;
      if (length > entry.uncompressedSize) return;
      crc = crc32(block, crc);
      raw.update(block);
      cursor = next;
    }
    carry = size - cursor;
    if (carry) data.copyWithin(0, cursor, size);
  }
  if (!final || carry) return;
  if (length !== entry.uncompressedSize || crc !== entry.crc32) {
    throw Error('媒体原流校验失败：' + entry.partPath);
  }
  return { archive, sha256: raw.digest('hex') };
}

// 顺序读取时同时核对整包和逐条原流。只有存储块探测中途未命中才回到该条目的起点。
export async function verifySourceBytes(file: string, manifest: Record<string, AssetEntry>): Promise<string> {
  const entries = Object.values(manifest).sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const digests: string[] = [];
  let scratch: Buffer | undefined;
  let fileHash = createHash('sha256');
  const handle = await open(file, 'r');
  let position = 0;
  async function* readUntil(end: number) {
    if (end < position) throw Error('源稿中媒体区间重叠。');
    while (position < end) {
      const buf = Buffer.allocUnsafe(Math.min(verificationBlock, end - position));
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
      if (entry.compressionMethod === 8 && entry.compressedSize > verificationBlock &&
          entry.compressedSize > entry.uncompressedSize && offset + entry.compressedSize <= size) {
        scratch ??= Buffer.allocUnsafe(verificationBlock);
        const stored = await verifyStoredBlocks(handle, offset, entry, fileHash, scratch);
        if (stored) {
          digests.push(stored.sha256);
          fileHash = stored.archive;
          position = offset + entry.compressedSize;
          continue;
        }
      }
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
      if (entry.compressionMethod === 8) {
        // 大视频按读入块大小分批校验，避免每 16 KiB 就调度一次流回调。
        // 小图片按自身大小分配。仍逐字节核对原稿、解压长度、CRC 和原流摘要。
        const chunkSize = Math.max(16 * 1024, Math.min(verificationBlock, entry.uncompressedSize));
        // 长视频解压时允许下一块顺序读取，背压将预读限制在一块以内。
        const input = entry.compressedSize > verificationBlock
          ? Readable.from(chunks, { objectMode: false, highWaterMark: chunkSize })
          : chunks;
        await pipeline(input, createInflateRaw({ chunkSize }), check);
      } else if (entry.compressionMethod === 0) await check(chunks);
      else throw Error('无法核实媒体压缩方式：' + entry.partPath);
      if (length !== entry.uncompressedSize || crc !== entry.crc32) {
        throw Error('媒体原流校验失败：' + entry.partPath);
      }
      digests.push(hash.digest('hex'));
    }
    for await (const _ of readUntil(size)) { /* 核对文件尾部和中央目录 */ }
  } finally {
    await handle.close();
  }
  // 整包和所有条目都核毕才交付摘要。坏稿或中断不会把前几条的结果带回调用者。
  const packageHash = fileHash.digest('hex');
  for (const [i, entry] of entries.entries()) entry.sha256 = digests[i];
  return packageHash;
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
