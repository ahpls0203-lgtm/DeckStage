import { PassThrough } from 'node:stream';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { isVideoOrAudioPart, isWebImagePart } from './zip64-index.js';

/**
 * Minimal valid MP4 ftyp stub (~32 bytes) so PPTX2HTML preserves media relationships,
 * MIME detection, and PresentationML animation clocks without reading gigabytes of video.
 */
const MINIMAL_MP4_STUB = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // size=24, 'ftyp'
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, // 'isom', minor
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, // 'isom', 'mp41'
]);

const MINIMAL_AUDIO_STUB = Buffer.from([
  0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

export interface SlimPptxResult {
  buffer: Uint8Array;
  strippedParts: string[];
  originalVideoBytesSkipped: number;
}

/**
 * Stream-build a lightweight ZIP32 PPTX in memory by copying XML/rels/themes/fonts/images
 * and replacing all video/audio payloads with tiny valid stubs.
 * Keeps memory under ~100MB even for 5GB+ source PPTX files.
 */
export async function buildSlimPptxBuffer(pptxPath: string): Promise<SlimPptxResult> {
  const outZip = new yazl.ZipFile();
  const strippedParts: string[] = [];
  let originalVideoBytesSkipped = 0;

  const chunks: Buffer[] = [];
  const collectPromise = new Promise<Buffer>((resolve, reject) => {
    const pass = new PassThrough();
    outZip.outputStream.pipe(pass);
    pass.on('data', (chunk: Buffer) => chunks.push(chunk));
    pass.on('end', () => resolve(Buffer.concat(chunks)));
    pass.on('error', reject);
  });

  await new Promise<void>((resolve, reject) => {
    yauzl.open(pptxPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err ?? new Error('无法打开 PPTX 构建瘦包'));
        return;
      }

      zipfile.on('error', reject);
      zipfile.on('end', () => {
        outZip.end();
        resolve();
      });

      zipfile.on('entry', (entry: yauzl.Entry) => {
        // Skip directory entries
        if (entry.fileName.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        // Security: reject zip-slip paths
        if (entry.fileName.includes('..') || entry.fileName.startsWith('/')) {
          zipfile.readEntry();
          return;
        }

        if (isVideoOrAudioPart(entry.fileName)) {
          strippedParts.push(entry.fileName);
          originalVideoBytesSkipped += entry.uncompressedSize;
          const lower = entry.fileName.toLowerCase();
          const isAudio =
            lower.endsWith('.mp3') ||
            lower.endsWith('.wav') ||
            lower.endsWith('.m4a') ||
            lower.endsWith('.ogg') ||
            lower.endsWith('.wma');
          outZip.addBuffer(isAudio ? MINIMAL_AUDIO_STUB : MINIMAL_MP4_STUB, entry.fileName, {
            compress: false,
          });
          zipfile.readEntry();
          return;
        }

        // Stream non-media entry directly into slim zip
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) {
            reject(streamErr ?? new Error(`读取条目失败: ${entry.fileName}`));
            return;
          }
          const partChunks: Buffer[] = [];
          readStream.on('data', (c: Buffer) => partChunks.push(c));
          readStream.on('error', reject);
          readStream.on('end', () => {
            const data = Buffer.concat(partChunks);
            // Skip zlib re-compression on already-compressed raster images for 5-10x faster slim-zip build
            const shouldCompress = entry.compressionMethod !== 0 && !isWebImagePart(entry.fileName);
            outZip.addBuffer(data, entry.fileName, {
              compress: shouldCompress,
            });
            zipfile.readEntry();
          });
        });
      });

      zipfile.readEntry();
    });
  });

  const finalBuf = await collectPromise;
  return {
    buffer: new Uint8Array(finalBuf.buffer, finalBuf.byteOffset, finalBuf.byteLength),
    strippedParts,
    originalVideoBytesSkipped,
  };
}
