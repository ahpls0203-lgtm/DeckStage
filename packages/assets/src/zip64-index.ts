import fs from 'node:fs';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import type { AssetEntry } from '@deckstage/project';

export interface IndexedZipEntry {
  partPath: string;
  compressionMethod: number;
  crc32: number;
  uncompressedSize: number;
  compressedSize: number;
  localHeaderOffset: number;
}

export interface ZipIndexResult {
  filePath: string;
  fileSize: number;
  mtimeMs: number;
  entries: Map<string, IndexedZipEntry>;
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wmv': 'video/x-ms-wmv',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.emf': 'image/x-emf',
  '.wmf': 'image/x-wmf',
};

export function guessMimeType(partPath: string): string {
  const ext = path.extname(partPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function isVideoOrAudioPart(partPath: string): boolean {
  const lower = partPath.toLowerCase();
  if (!lower.startsWith('ppt/media/')) return false;
  const ext = path.extname(lower);
  return [
    '.mp4',
    '.m4v',
    '.mov',
    '.webm',
    '.wmv',
    '.avi',
    '.mkv',
    '.mp3',
    '.m4a',
    '.wav',
    '.ogg',
    '.wma',
  ].includes(ext);
}

export function isWebImagePart(partPath: string): boolean {
  const lower = partPath.toLowerCase();
  if (!lower.startsWith('ppt/media/')) return false;
  const ext = path.extname(lower);
  return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'].includes(ext);
}

/**
 * Index a PPTX (ZIP32 or ZIP64, including 5GB+ files) by reading ONLY the Central Directory.
 */
export async function indexPptxZip(filePath: string): Promise<ZipIndexResult> {
  const stat = await fsp.stat(filePath);
  const entries = new Map<string, IndexedZipEntry>();

  await new Promise<void>((resolve, reject) => {
    yauzl.open(
      filePath,
      { lazyEntries: true, autoClose: true, decodeStrings: true },
      (err, zipfile) => {
        if (err || !zipfile) {
          reject(err ?? new Error('无法打开 PPTX 文件'));
          return;
        }
        zipfile.on('error', reject);
        zipfile.on('end', () => resolve());
        zipfile.on('entry', (entry: yauzl.Entry) => {
          entries.set(entry.fileName, {
            partPath: entry.fileName,
            compressionMethod: entry.compressionMethod,
            crc32: entry.crc32,
            uncompressedSize: entry.uncompressedSize,
            compressedSize: entry.compressedSize,
            localHeaderOffset: entry.relativeOffsetOfLocalHeader,
          });
          zipfile.readEntry();
        });
        zipfile.readEntry();
      }
    );
  });

  return {
    filePath,
    fileSize: stat.size,
    mtimeMs: stat.mtimeMs,
    entries,
  };
}

/**
 * Compute exact byte offset of entry payload by reading the 30-byte Local File Header.
 * Always reads local header nameLen + extraLen (never central directory lengths) to be ZIP64-safe.
 */
export async function resolveLocalDataOffset(
  filePath: string,
  localHeaderOffset: number
): Promise<number> {
  const fh = await fsp.open(filePath, 'r');
  try {
    const header = Buffer.alloc(30);
    const { bytesRead } = await fh.read(header, 0, 30, localHeaderOffset);
    if (bytesRead < 30 || header.readUInt32LE(0) !== 0x04034b50) {
      throw new Error(`无效的 ZIP 本地文件头，偏移 ${localHeaderOffset}`);
    }
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    return localHeaderOffset + 30 + nameLen + extraLen;
  } finally {
    await fh.close();
  }
}

/**
 * Build AssetEntry metadata map for all media (video/audio + web images) in a PPTX.
 * Resolves exact dataOffset for STORE entries (method 0) in milliseconds.
 */
export async function buildMediaAssetManifest(
  index: ZipIndexResult,
  sourceId: string,
  revisionId?: string
): Promise<Record<string, AssetEntry>> {
  const manifest: Record<string, AssetEntry> = {};
  const prefix = revisionId ? `${sourceId}__${revisionId}` : sourceId;

  for (const entry of index.entries.values()) {
    if (!isVideoOrAudioPart(entry.partPath) && !isWebImagePart(entry.partPath)) continue;
    const assetId = `${prefix}__${entry.crc32.toString(16)}_${entry.uncompressedSize}_${path.basename(entry.partPath)}`;
    if (manifest[assetId]) throw Error('源稿中有无法区分的同名媒体：' + entry.partPath);
    let dataOffset: number | undefined;
    if (entry.compressionMethod === 0) {
      dataOffset = await resolveLocalDataOffset(index.filePath, entry.localHeaderOffset);
    }
    manifest[assetId] = {
      assetId,
      partPath: entry.partPath,
      mimeType: guessMimeType(entry.partPath),
      compressionMethod: entry.compressionMethod,
      crc32: entry.crc32,
      uncompressedSize: entry.uncompressedSize,
      compressedSize: entry.compressedSize,
      localHeaderOffset: entry.localHeaderOffset,
      dataOffset,
    };
  }

  return manifest;
}

/**
 * Stream-extract a single entry (used for lazy DEFLATE media caching) to disk atomically.
 */
export async function extractSingleEntryToFile(
  pptxPath: string,
  partPath: string,
  destPath: string,
  expectedHash?: string
): Promise<void> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;

  const hash = expectedHash ? createHash('sha256') : null;
  await new Promise<void>((resolve, reject) => {
    yauzl.open(pptxPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err ?? new Error('无法打开 PPTX 解压媒体'));
        return;
      }
      let found = false;
      zipfile.on('error', reject);
      zipfile.on('end', () => {
        if (!found) reject(new Error(`在 PPTX 中未找到条目: ${partPath}`));
      });
      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== partPath) {
          zipfile.readEntry();
          return;
        }
        found = true;
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            reject(streamErr ?? new Error('无法创建解压流'));
            return;
          }
          const writeStream = fs.createWriteStream(tmpPath);
          readStream.on('error', reject);
          writeStream.on('error', reject);
          writeStream.on('finish', () => {
            zipfile.close();
            resolve();
          });
          if (hash) readStream.on('data', block => hash.update(block));
          readStream.pipe(writeStream);
        });
      });
      zipfile.readEntry();
    });
  });

  if (hash && hash.digest('hex') !== expectedHash) {
    await fsp.unlink(tmpPath);
    throw Error('解压媒体与确认时的原流不一致：' + partPath);
  }
  await fsp.rename(tmpPath, destPath);
}
