import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalAssetServer,
  buildMediaAssetManifest,
  indexPptxZip,
  parseSingleByteRange,
} from '../packages/assets/src/index.js';
import { importPptxFile } from '../packages/pptx/src/index.js';
import { evaluate } from '../packages/pptx/src/runtime.js';
import { createEmptyProject, mediaBindingValid, sourceSound, upgradeLegacyMedia, MediaSlotRefSchema } from '../packages/project/src/index.js';
import { parseXml } from '../packages/pptx/vendor/pptx2html/src/util/xml.js';
import { parseTiming } from '../packages/pptx/vendor/pptx2html/src/pptx/timing.js';
import { publishOfflineBundleDir } from '../apps/desktop/src/main/publisher.js';

// 支持只读样本的隔离副本。显式指定后，路径异常必须阻断测试。
const REAL_PPTX_PATH = process.env.DS_SIX_PPTX ?? '';
if (process.env.DS_SIX_PPTX !== undefined && !fs.statSync(REAL_PPTX_PATH).isFile()) {
  throw Error('真实六页样本不可读');
}
const ANIMATION_FIXTURE_PATH = path.resolve(
  __dirname,
  '../packages/pptx/vendor/pptx2html/samples/features/animation.pptx'
);

describe('@deckstage/assets & @deckstage/pptx', () => {
  it('直接读取根层原声声明，既不合成播放步骤，也不把同源两路合成一条', () => {
    const target = (id: string, attrs: string) =>
      `<p:video><p:cMediaNode ${attrs}><p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl></p:cMediaNode></p:video>`;
    const xml = parseXml(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:timing><p:tnLst><p:par><p:cTn nodeType="tmRoot"><p:childTnLst>
      ${target('12', 'mute="0" vol="19000"')}${target('11', 'mute="true" vol="37000"')}
      </p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>`);
    const data = {};
    expect(parseTiming(xml, {}, data)).toBeNull();
    const html = ['11','12'].map(id => `<div data-layer="slide" data-spid="${id}" data-media="video"><video src="deckstage-media://same"></video></div>`).join('');
    const scene = { html, sceneId: 'test', playerSlideData: data, mediaSlots: [MediaSlotRefSchema.parse({
      slotId: 'slot_1_1', partPath: 'ppt/media/clip.mp4', assetId: 'same', kind: 'video', mimeType: 'video/mp4',
    })] };
    const mediaSlots = upgradeLegacyMedia(scene);
    expect(mediaSlots.map(s => [s.objectId,s.muted,s.volume])).toEqual([['11',true,.37],['12',false,.19]]);
    expect(mediaBindingValid({ ...scene, mediaSlots })).toBe(true);
    const stale = mediaSlots.map(s => ({ ...s, sourceSound: { muted: false, volume: 1 } }));
    expect(mediaBindingValid({ ...scene, mediaSlots: stale })).toBe(false);
    expect(mediaBindingValid({ ...scene, mediaSlots: [mediaSlots[0],mediaSlots[0]] })).toBe(false);
  });

  it('音频零值和旧动画声音按图元保留，错种类、越界、冲突和跨层不得串用', () => {
    const ref = { objectId: '11', layer: 'slide', kind: 'audio' } as const;
    const row = { spid: '11', media: 'audio', mute: false, vol: 0 };
    const data = { mediaSounds: [row] };
    expect(sourceSound(data, ref)).toEqual({ muted: false, volume: 0 });
    expect(sourceSound(data, { ...ref, kind: 'video' })).toBeUndefined();
    expect(sourceSound(data, { ...ref, layer: 'layout' })).toEqual({ muted: false, volume: 1 });
    expect(sourceSound({mediaSounds:[{...row, vol:1.1}]}, ref)).toBeUndefined();
    expect(sourceSound({mediaSounds:[row,{...row,mute:true}]}, ref)).toBeUndefined();
    const step = { behaviours: [{...row, type:'media', mute:true, vol:.7}] };
    for (const timing of [{main:[step]}, {triggers:[{steps:[step]}]}]) {
      expect(sourceSound({timing}, ref)).toEqual({muted:true,volume:.7});
      expect(sourceSound({...data,timing}, ref)).toBeUndefined();
    }
  });

  it('根层有原声且同一图元有播放步骤时仅保留原来的步骤和声音', () => {
    const node = (attrs: string) => `<p:video><p:cMediaNode ${attrs}><p:cTn dur="500"/>
      <p:tgtEl><p:spTgt spid="11"/></p:tgtEl></p:cMediaNode></p:video>`;
    for (const [attrs, good] of [['', true], ['vol="0"', false]] as const) {
      const xml = parseXml(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:timing><p:tnLst><p:par><p:cTn nodeType="tmRoot"><p:childTnLst>
        ${node('mute="true" vol="37%"')}
        <p:seq><p:cTn nodeType="mainSeq"><p:childTnLst><p:par><p:cTn><p:childTnLst>${node(attrs)}
        </p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq>
        </p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>`);
      const data = {};
      const timing = parseTiming(xml, {}, data);
      expect(timing).toMatchObject({ main: [{ auto: false, behaviours: [{ type: 'media', spid: '11' }] }], triggers: [] });
      expect(sourceSound({ ...data, timing }, {objectId:'11', layer:'slide', kind:'video'}))
        .toEqual(good ? {muted:true,volume:.37} : undefined);
    }
  });

  it('parses RFC 9110 standard, open-ended, and suffix byte ranges', () => {
    expect(parseSingleByteRange('bytes=0-1023', 10000)).toEqual({ start: 0, end: 1023 });
    expect(parseSingleByteRange('bytes=9000-', 10000)).toEqual({ start: 9000, end: 9999 });
    expect(parseSingleByteRange('bytes=-65536', 100000)).toEqual({ start: 34464, end: 99999 });
    expect(parseSingleByteRange('bytes=20000-25000', 10000)).toBe('invalid');
  });

  it('evaluates original PPTX slide-internal animations with frame-0 hiding and delayed reveal', async () => {
    if (!fs.existsSync(ANIMATION_FIXTURE_PATH)) return;

    const cacheDir = path.join(os.tmpdir(), `deckstage-anim-test-${Date.now()}`);
    const server = new LocalAssetServer(cacheDir);
    await server.start();

    try {
      const result = await importPptxFile({
        filePath: ANIMATION_FIXTURE_PATH,
        assetServer: server,
      });

      const animatedSlides = result.scenes.filter((s) => {
        const timing = s.playerSlideData?.timing as { hidden?: string[]; main?: unknown[] } | undefined;
        return Boolean(timing && Array.isArray(timing.hidden) && timing.hidden.length > 0);
      });
      expect(animatedSlides.length).toBeGreaterThan(0);

      const target = animatedSlides[0];
      const timing = target.playerSlideData!.timing as { hidden: string[]; main?: unknown[] };
      const frame0 = evaluate(
        timing,
        { step: 0, t: 0 },
        () => ({ x: 0.5, y: 0.5, w: 0.2, h: 0.2, rot: 0 }),
        () => null,
        () => 0,
        { aspect: 16 / 9 }
      );

      const hiddenAtZero = timing.hidden.filter((id) => frame0.states.get(id)?.visible === false);
      expect(hiddenAtZero.length).toBeGreaterThan(0);
    } finally {
      await server.stop();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('isolates media assetIds across source revisions and fails fast when source PPTX is missing on publish', async () => {
    if (fs.existsSync(REAL_PPTX_PATH)) {
      const zipIndex = await indexPptxZip(REAL_PPTX_PATH);
      const revA = await buildMediaAssetManifest(zipIndex, 'src_same', 'rev_a');
      const revB = await buildMediaAssetManifest(zipIndex, 'src_same', 'rev_b');
      const keysA = Object.keys(revA);
      const keysB = Object.keys(revB);
      expect(keysA.length).toBeGreaterThan(0);
      expect(keysA[0]).not.toBe(keysB[0]);
    }

    const p = createEmptyProject('缺失源文稿校验');
    p.sources.src_missing = {
      sourceId: 'src_missing',
      revisionId: 'rev_1',
      fileName: 'gone.pptx',
      originalPath: '/tmp/deckstage-definitely-missing-file.pptx',
      fileSize: 1024,
      mtimeMs: Date.now(),
      importedAt: new Date().toISOString(),
      slideCount: 1,
      assets: {},
      diagnostics: [],
    };
    const outDir = path.join(os.tmpdir(), `deckstage-pub-fail-${Date.now()}`);
    await expect(
      publishOfflineBundleDir(p, outDir, { isPackaged: false, execPath: process.execPath })
    ).rejects.toThrow(/源 PPTX 文件缺失/);
  });

  it('imports real 617.5 MB PPTX cleanly and streams video over HTTP 206 Range', async () => {
    if (!fs.existsSync(REAL_PPTX_PATH)) {
      return;
    }

    const cacheDir = path.join(os.tmpdir(), `deckstage-test-cache-${Date.now()}`);
    const server = new LocalAssetServer(cacheDir);
    await server.start();

    try {
      const result = await importPptxFile({
        filePath: REAL_PPTX_PATH,
        assetServer: server,
      });

      expect(result.scenes.length).toBe(6);
      expect(result.stats.originalSize).toBeGreaterThan(580 * 1024 * 1024);
      expect(result.stats.slimSize).toBeLessThan(15 * 1024 * 1024);
      expect(result.scenes.flatMap(sc => sc.mediaSlots.map(s => [s.muted, s.volume]))).toEqual([[false, 1], [false, 1]]);
      expect(result.stats.videoBytesSkipped).toBeGreaterThan(500 * 1024 * 1024);
      expect(result.stats.elapsedMs).toBeLessThan(5000);

      const allAssets = Object.values(result.source.assets);
      expect(allAssets.length).toBeGreaterThanOrEqual(1);
      const videoAsset = allAssets.find((a) => a.mimeType.startsWith('video/'));
      expect(videoAsset).toBeDefined();
      const videoUrl = server.getMediaUrl(videoAsset!.assetId);

      const resHead = await fetch(videoUrl, { headers: { Range: 'bytes=0-1023' } });
      expect(resHead.status).toBe(206);
      expect(resHead.headers.get('accept-ranges')).toBe('bytes');
      const bufHead = Buffer.from(await resHead.arrayBuffer());
      expect(bufHead.byteLength).toBe(1024);
      expect(bufHead.subarray(4, 8).toString('ascii')).toBe('ftyp');

      const resTail = await fetch(videoUrl, { headers: { Range: 'bytes=-4096' } });
      expect(resTail.status).toBe(206);
      const bufTail = Buffer.from(await resTail.arrayBuffer());
      expect(bufTail.byteLength).toBe(4096);

      // Verify externalized images are served losslessly with immutable cache headers
      const imgAsset = allAssets.find((a) => a.mimeType.startsWith('image/'));
      if (imgAsset) {
        const resImg = await fetch(server.getMediaUrl(imgAsset.assetId));
        expect(resImg.status).toBe(200);
        expect(resImg.headers.get('cache-control')).toContain('immutable');
        const imgBuf = Buffer.from(await resImg.arrayBuffer());
        expect(imgBuf.byteLength).toBe(imgAsset.uncompressedSize);
      }

      // Verify full-bleed embedded videos (kind: 'pic' with el.media) are NEVER added to plate.hideElementIds
      const videoScenes = result.scenes.filter((s) => s.mediaSlots.some((m) => m.kind === 'video'));
      expect(videoScenes.length).toBeGreaterThanOrEqual(2);
      for (const vs of videoScenes) {
        const videoSpids = [...vs.html.matchAll(/data-spid="([^"]+)"[^>]*>[\s\S]*?<video/gi)].map(
          (m) => m[1]
        );
        for (const spid of videoSpids) {
          expect(vs.plate?.hideElementIds ?? []).not.toContain(spid);
        }
      }
    } finally {
      await server.stop();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});
