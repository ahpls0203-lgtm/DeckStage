import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildMediaAssetManifest, indexPptxZip, LocalAssetServer, writeWebZip } from '../packages/assets/src/index.js';

it.each(['清空', '停服', '同源换页', '正式读取', '断开重连'])('预热回收，%s', async kind => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-warm-'));
  const server = new LocalAssetServer(tmp), file = path.join(tmp, 'clip.pptx');
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 17, 83), part = 'ppt/media/clip.mp4';
  try {
    fs.mkdirSync(path.join(tmp, 'ppt/media'), { recursive: true });
    fs.writeFileSync(path.join(tmp, part), bytes);
    await writeWebZip(tmp, [part], file);
    const [video] = Object.values(await buildMediaAssetManifest(await indexPptxZip(file), 'deck'));
    video.sha256 = createHash('sha256').update(bytes).digest('hex');
    const alias = { ...video, assetId: 'alias' }, id = video.assetId;
    await server.start();
    server.registerAssets(file, { video, alias });
    const cache = () => fs.readdirSync(path.join(tmp, 'media'));
    const writer = fs.createWriteStream;
    let opened!: () => void;
    const ready = new Promise<void>(resolve => { opened = resolve; });
    const writes = vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((...args) => {
      const stream = writer(...args);
      // 首块塞满后暂停写盘，让断线事件与解压的先后顺序不依赖机器速度。
      if (kind === '断开重连') stream.cork();
      stream.once('open', opened);
      return stream;
    });
    const client = new AbortController();
    const range = () => fetch(server.getMediaUrl(id), { headers: { Range: 'bytes=-256' }, signal: client.signal });
    let request = kind === '正式读取' || kind === '断开重连' ? range() : undefined;
    if (!request) server.prewarmVideos([[id]]);
    await ready;
    if (request) server.prewarmVideos([[id]]);
    if (kind === '停服') await server.stop();
    else server.prewarmVideos(kind === '同源换页' ? [[alias.assetId]] : []);
    if (kind === '清空') await vi.waitFor(() => expect(cache()).toEqual([]));
    if (kind === '停服' || kind === '清空') return expect(cache()).toEqual([]);
    if (kind === '同源换页') await vi.waitFor(() => expect(alias.cachedFilePath).toBeTruthy());
    if (kind === '断开重连') {
      client.abort();
      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(cache()).toEqual([]));
      request = undefined;
    }
    const response = await (request ?? fetch(server.getMediaUrl(id), { headers: { Range: 'bytes=-256' } }));
    expect(response.status).toBe(206);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(-256));
    expect(writes).toHaveBeenCalledTimes(kind === '断开重连' ? 2 : 1);
    expect(cache()).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await server.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
