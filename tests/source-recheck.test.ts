import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32, createInflateRaw, deflateRawSync, inflateRawSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { verifySourceBytes } from '../packages/assets/src/source-index.js';
import type { AssetEntry } from '../packages/project/src/index.js';

vi.mock('node:zlib', async original => {
  const zlib = await original<typeof import('node:zlib')>();
  return { ...zlib, createInflateRaw: vi.fn(zlib.createInflateRaw) };
});

it('大稿跨块核验与原生解压等价，混合流或多余字节回退，坏尾段不交付部分摘要', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-recheck-'));
  const file = path.join(root, 'source.bin');
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  // 零长块的头横跨 8 MiB 边界，前缀含多枚最大长度的存储块。
  const prefix = Buffer.alloc(8 * 1024 * 1024 - 2, 31);
  for (let i = 0; i < prefix.length;) {
    const n = Math.min(65535, prefix.length - i - 5);
    prefix[i] = 0;
    prefix.writeUInt16LE(n, i + 1);
    prefix.writeUInt16LE(65535 - n, i + 3);
    i += n + 5;
  }
  const empty = Buffer.from([0, 0, 0, 255, 255]), head = Buffer.from('start');
  const tail = Buffer.alloc(71, 29), stored = deflateRawSync(tail, { level: 0 });
  try {
    for (const [last, fallback] of [
      [stored, false], [deflateRawSync(tail), true], [Buffer.concat([stored, Buffer.from([9])]), true],
      [Buffer.from([1, 0, 0, 255, 255]), false],
    ] as const) {
      const body = Buffer.concat([prefix, empty, last]), raw = inflateRawSync(body);
      const archive = Buffer.concat([head, body, Buffer.from('end')]);
      const clip: AssetEntry = { assetId: 'clip', partPath: 'ppt/media/clip.mp4', mimeType: 'video/mp4',
        localHeaderOffset: head.length, dataOffset: head.length, compressionMethod: 8,
        compressedSize: body.length, uncompressedSize: raw.length, crc32: crc32(raw) };
      const intro: AssetEntry = { ...clip, assetId: 'intro', partPath: 'ppt/media/intro.mp4', localHeaderOffset: 0,
        dataOffset: 0, compressionMethod: 0, compressedSize: head.length, uncompressedSize: head.length, crc32: crc32(head) };
      const run = () => verifySourceBytes(file, { clip, intro });
      fs.writeFileSync(file, archive);
      vi.mocked(createInflateRaw).mockClear();
      expect(await run()).toBe(sha(archive));
      expect(createInflateRaw).toHaveBeenCalledTimes(fallback ? 1 : 0);
      expect([intro.sha256, clip.sha256]).toEqual([sha(head), sha(raw)]);
      if (last !== stored) continue;
      delete intro.sha256;
      delete clip.sha256;
      for (const pos of [body.length - 1, prefix.length + 3, 0]) {
        const damaged = Buffer.from(archive);
        damaged[head.length + pos] ^= 1;
        fs.writeFileSync(file, damaged);
        await expect(run()).rejects.toThrow();
        expect([intro.sha256, clip.sha256]).toEqual([undefined, undefined]);
      }
    }
  } finally { fs.rmSync(root, { recursive: true }); }
});
