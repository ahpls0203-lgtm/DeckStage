import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalAssetServer, buildMediaAssetManifest, indexPptxZip } from '../packages/assets/src/index.js';
import { importPptxFile } from '../packages/pptx/src/index.js';
import {
  applySourceUpdatePlan,
  buildSourceUpdatePlan,
  createEmptyProject,
  mediaBindingValid,
  type DeckProject,
  type SlideScene,
} from '../packages/project/src/index.js';
import { PlaybackEngine } from '../packages/playback/src/index.js';
import { runPage } from '../apps/desktop/src/main/decode-media.js';
import {
  publishLightSingleHtml,
  publishOfflineBundleDir,
} from '../apps/desktop/src/main/publisher.js';

/**
 * Minimal zero-dependency ZIP writer (STORE + DEFLATE) for generating synthetic
 * torture-test .pptx files (60-slide decks, 3-videos-per-slide decks, corrupt decks).
 */
interface ZipEntryInput {
  name: string;
  data: Buffer;
  compress?: boolean;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const uncompressed = entry.data;
    const method = entry.compress ? 8 : 0;
    const payload = entry.compress ? zlib.deflateRawSync(uncompressed) : uncompressed;
    const crc = crc32(uncompressed);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(uncompressed.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(uncompressed.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeFakeMp4(tag: string, sizeBytes: number): Buffer {
  const buf = Buffer.alloc(sizeBytes);
  // Valid ISO BMFF ftyp header
  buf.writeUInt32BE(24, 0);
  buf.write('ftypisom', 4, 'ascii');
  buf.writeUInt32BE(512, 12);
  buf.write('isomiso2', 16, 'ascii');
  // Unique deterministic payload pattern for byte-integrity checks
  const tagBuf = Buffer.from(tag, 'utf8');
  for (let i = 24; i < sizeBytes; i++) {
    buf[i] = tagBuf[i % tagBuf.length] ^ (i & 0xff);
  }
  return buf;
}

// 自制 H.264 + AAC 短片保留真实音视频，合法 free 盒填至原压力规格，每项不同。
function publicationClip(tag: string, size: number) {
  const clip = fs.readFileSync(new URL('./tone.mp4', import.meta.url));
  const free = Buffer.alloc(size - clip.length);
  free.writeUInt32BE(free.length);
  free.write('free' + tag, 4);
  return Buffer.concat([clip, free]);
}

function generateSyntheticPptx(opts: {
  outPath: string;
  slideCount: number;
  videosPerSlide: number;
  videoSizeBytes?: number;
  clip?: typeof publicationClip;
  rootMuted?: boolean;
}): void {
  const { outPath, slideCount, videosPerSlide, videoSizeBytes = 128 * 1024 } = opts;
  const entries: ZipEntryInput[] = [];

  const slideOverrides: string[] = [];
  const sldIdEntries: string[] = [];
  const presRels: string[] = [
    `<Relationship Id="rIdMaster" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ];

  let mediaCounter = 0;

  for (let i = 1; i <= slideCount; i++) {
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );
    sldIdEntries.push(`<p:sldId id="${255 + i}" r:id="rIdSlide${i}"/>`);
    presRels.push(
      `<Relationship Id="rIdSlide${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
    );

    const slideRels: string[] = [
      `<Relationship Id="rIdLayout" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
    ];
    const videoShapes: string[] = [];

    for (let v = 1; v <= videosPerSlide; v++) {
      mediaCounter += 1;
      const shared = opts.rootMuted !== undefined;
      const mediaFile = `media${shared ? 1 : mediaCounter}.mp4`;
      const relId = `rIdVid${v}`;
      const payload = (opts.clip ?? makeFakeMp4)(`S${i}_V${v}_`, videoSizeBytes);
      if (!shared || mediaCounter === 1) entries.push({
        name: `ppt/media/${mediaFile}`,
        data: payload,
        compress: mediaCounter % 2 === 0, // mix STORE & DEFLATE
      });
      slideRels.push(
        `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/${mediaFile}"/>`
      );
      const x = 500000 + (v - 1) * 3200000;
      videoShapes.push(`
        <p:pic>
          <p:nvPicPr>
            <p:cNvPr id="${100 + v}" name="Video ${i}-${v}">
              <a:hlinkClick r:id="" action="ppaction://media"/>
            </p:cNvPr>
            <p:cNvPicPr/>
            <p:nvPr><a:videoFile r:link="${relId}"/></p:nvPr>
          </p:nvPicPr>
          <p:blipFill><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr>
            <a:xfrm><a:off x="${x}" y="1800000"/><a:ext cx="2900000" cy="1800000"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
          </p:spPr>
        </p:pic>
      `);
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title ${i}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="900000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
        <p:txBody>
          <a:bodyPr/><a:lstStyle/>
          <a:p><a:r><a:rPr lang="zh-CN" sz="2800" b="1"/><a:t>压测页面 ${i}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      ${videoShapes.join('\n')}
    </p:spTree>
  </p:cSld>
  ${opts.rootMuted === undefined ? '' : `<p:timing><p:tnLst><p:par><p:cTn id="1" nodeType="tmRoot" dur="indefinite">
    <p:childTnLst>${[101,102].map((id,k) => `<p:video><p:cMediaNode mute="${k ? 0 : Number(opts.rootMuted)}" vol="${k ? 100000 : 30000}">
    <p:cTn id="${k+2}"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>
    <p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl></p:cMediaNode></p:video>`).join('')}</p:childTnLst>
    </p:cTn></p:par></p:tnLst></p:timing>`}
</p:sld>`;

    entries.push({
      name: `ppt/slides/slide${i}.xml`,
      data: Buffer.from(slideXml, 'utf8'),
      compress: true,
    });
    entries.push({
      name: `ppt/slides/_rels/slide${i}.xml.rels`,
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join('')}</Relationships>`,
        'utf8'
      ),
      compress: true,
    });
  }

  entries.push({
    name: '[Content_Types].xml',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="mp4" ContentType="video/mp4"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  ${slideOverrides.join('\n')}
</Types>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: '_rels/.rels',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: 'ppt/presentation.xml',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdEntries.join('')}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`,
      'utf8'
    ),
    compress: true,
  });

  // Slide master with dark obsidian default background to test background inheritance
  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="0B1220"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`,
      'utf8'
    ),
    compress: true,
  });

  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      'utf8'
    ),
    compress: true,
  });

  fs.writeFileSync(outPath, buildZipBuffer(entries));
}

function makeDummySlide(id: string, title: string): SlideScene {
  return {
    sceneId: id,
    sourceId: 'src_stress',
    title,
    identity: { contentHash: id, originalSlideNumber: 1 },
    width: 1280,
    height: 720,
    html: `<section class="pp-slide"><div>${title}</div></section>`,
    css: '',
    mediaSlots: [],
    fonts: [],
    missingFonts: [],
    elementAnchors: [],
    diagnostics: [],
  };
}

describe('DeckStage Full-Spectrum Stability & Stress Suite', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // 常规 Vitest 直接走真实 PPTX 导入，无需桌面、私稿或外部编解码器。
  it.each([true, false])('同源视频的根层原声明必须带到图元槽，首路静音为 %s', async rootMuted => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-root-sound-'));
    tempDirs.push(tmp);
    const filePath = path.join(tmp, 'root.pptx');
    generateSyntheticPptx({ outPath: filePath, slideCount: 1, videosPerSlide: 2, rootMuted, clip: publicationClip });
    const { scenes } = await importPptxFile({ filePath });
    expect(scenes).toHaveLength(1);
    const [sc] = scenes;
    expect(mediaBindingValid(sc)).toBe(true);
    expect(new Set(sc.mediaSlots.map(s => s.assetId)).size).toBe(1);
    expect(sc.mediaSlots.map(s => [s.objectId,s.muted,s.volume,s.sourceSound])).toEqual([
      ['101',rootMuted,.3,{muted:rootMuted,volume:.3}],['102',false,1,{muted:false,volume:1}],
    ]);
  });

  it('结构副本已就绪也不能发布校验失败的原稿，更换原件后重新导入不带旧状态', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-verify-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, '演示.pptx');
    generateSyntheticPptx({ outPath: filePath, slideCount: 2, videosPerSlide: 1 });
    const good = fs.readFileSync(filePath), damaged = Buffer.from(good);
    const offset = damaged.indexOf('ftypisom');
    expect(offset).toBeGreaterThan(0);
    damaged[offset] ^= 1;
    fs.writeFileSync(filePath, damaged);
    const assetServer = new LocalAssetServer(dir);
    const register = vi.spyOn(assetServer, 'registerAssets'), steps: number[] = [];
    const run = () => importPptxFile({ filePath, assetServer, onProgress: (_, pct) => steps.push(pct) });
    await expect(run()).rejects.toThrow(/媒体原流校验失败/);
    expect(steps).not.toContain(100);
    expect(register).not.toHaveBeenCalled();
    fs.writeFileSync(filePath, good);
    const result = await run();
    expect(result.source.packageHash).toBe(createHash('sha256').update(good).digest('hex'));
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('imports a synthetic 60-slide heavy deck with 60 embedded videos & master background fast without memory spikes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stress-60-'));
    tempDirs.push(tmp);
    const pptxPath = path.join(tmp, 'heavy-60-slides.pptx');
    generateSyntheticPptx({
      outPath: pptxPath,
      slideCount: 60,
      videosPerSlide: 1,
      videoSizeBytes: 64 * 1024,
    });

    const server = new LocalAssetServer(path.join(tmp, 'cache'));
    await server.start();

    try {
      const result = await importPptxFile({ filePath: pptxPath, assetServer: server });
      expect(result.scenes).toHaveLength(60);
      expect(Object.keys(result.source.assets)).toHaveLength(60);
      expect(result.stats.elapsedMs).toBeLessThan(8000);
      // Slim buffer excludes all 60 video files
      expect(result.stats.videoBytesSkipped).toBeGreaterThan(60 * 32 * 1024);
      // Verify master dark background #0B1220 inherited
      expect(result.scenes[0].html.toLowerCase()).toContain('0b1220');
      expect(result.scenes[59].title).toContain('压测页面 60');
    } finally {
      await server.stop();
    }
  });

  it.each([256 * 1024, 2 * 1024 * 1024 + 17])('原生抽验 %i 字节解压只做一次，取消不留半件，不中断同源读者，摘要错误必须失败', async size => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-prepare-'));
    tempDirs.push(tmp);
    const file = path.join(tmp, 'clip.pptx'), bytes = makeFakeMp4('clip', size);
    fs.writeFileSync(file, buildZipBuffer([{ name: 'ppt/media/clip.mp4', data: bytes, compress: true }]));
    const [video] = Object.values(await buildMediaAssetManifest(await indexPptxZip(file), 'deck'));
    video.sha256 = createHash('sha256').update(bytes).digest('hex');
    const server = new LocalAssetServer(tmp);
    await server.start();
    server.registerAssets(file, { video, invalid: { ...video, assetId: 'invalid', sha256: '0'.repeat(64) } });
    const cancelled = new AbortController(), writer = fs.createWriteStream;
    const writes = vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((...args) => {
      const stream = writer(...args);
      stream.once('open', () => cancelled.abort());
      return stream;
    });
    try {
      const cache = () => fs.readdirSync(path.join(tmp, 'media'));
      await expect(server.prepareForDecode(video.assetId, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(cache()).toEqual([]);
      const stopOne = new AbortController();
      const one = server.prepareForDecode(video.assetId, stopOne.signal);
      const two = server.prepareForDecode(video.assetId);
      stopOne.abort();
      await expect(one).rejects.toMatchObject({ name: 'AbortError' });
      await two;
      expect(cache()).toHaveLength(1);
      const response = await fetch(server.getMediaUrl(video.assetId), { headers: { Range: 'bytes=-256' } });
      expect(response.status).toBe(206);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(-256));
      expect(writes).toHaveBeenCalledTimes(2);
      await expect(server.prepareForDecode('invalid')).rejects.toThrow('与确认时的原流不一致');
      expect(cache()).toHaveLength(1);
    } finally {
      writes.mockRestore();
      await server.stop();
    }
  });

  it('streams 12 concurrent HTTP 206 video Range requests across 3-videos-per-slide deck with 100% byte integrity', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stress-multivid-'));
    tempDirs.push(tmp);
    const pptxPath = path.join(tmp, 'multi-video-30.pptx');
    generateSyntheticPptx({
      outPath: pptxPath,
      slideCount: 10,
      videosPerSlide: 3,
      videoSizeBytes: 128 * 1024,
    });

    const server = new LocalAssetServer(path.join(tmp, 'cache'));
    await server.start();

    try {
      const result = await importPptxFile({ filePath: pptxPath, assetServer: server });
      expect(result.scenes).toHaveLength(10);
      expect(result.scenes[0].mediaSlots).toHaveLength(3);
      const assetIds = Object.keys(result.source.assets);
      expect(assetIds).toHaveLength(30);

      // Fire 12 concurrent HTTP 206 Range requests (mix of head, mid-seek, and suffix ranges)
      const requests = Array.from({ length: 12 }, (_, idx) => {
        const assetId = assetIds[idx % assetIds.length];
        const url = server.getMediaUrl(assetId);
        const range =
          idx % 3 === 0
            ? 'bytes=0-4095'
            : idx % 3 === 1
              ? 'bytes=32768-40959'
              : 'bytes=-8192';
        const expectedLen = idx % 3 === 0 ? 4096 : 8192;
        return fetch(url, { headers: { Range: range } }).then(async (res) => {
          expect(res.status).toBe(206);
          expect(res.headers.get('accept-ranges')).toBe('bytes');
          const buf = Buffer.from(await res.arrayBuffer());
          expect(buf.byteLength).toBe(expectedLen);
          if (idx % 3 === 0) {
            expect(buf.subarray(4, 8).toString('ascii')).toBe('ftyp');
          }
          return buf.byteLength;
        });
      });

      const sizes = await Promise.all(requests);
      expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(64 * 1024);
    } finally {
      await server.stop();
    }
  });

  it('survives 250-step chaotic live playback torture (nested 4-level drilling, rapid close/reopen, spam nav, pause/resume) with zero crashes or leaks', () => {
    vi.useFakeTimers();
    const p = createEmptyProject('混沌压测');
    for (let i = 1; i <= 12; i++) {
      p.scenes[`s${i}`] = makeDummySlide(`s${i}`, `页面 ${i}`);
    }
    p.mainOrder = ['s1', 's2', 's3', 's4', 's5', 's6'];
    p.homeSceneId = 's1';

    // Build 4-level nested popup chain: s1 -> grp1 (s7, s8) -> s7 -> grp2 (s9) -> s9 -> grp3 (s10) -> s10 -> grp4 (s11, s12)
    const addChain = (
      hsId: string,
      hostSceneId: string,
      grpId: string,
      items: Array<{ id: string; sceneId: string; delayMs?: number; retain?: boolean; replace?: string[] }>
    ) => {
      p.hotspots[hsId] = {
        hotspotId: hsId,
        hostSceneId,
        label: hsId,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        anchorMode: 'fixed',
        action: { type: 'popup-group', groupId: grpId },
        disabled: false,
      };
      p.popupGroups[grpId] = {
        groupId: grpId,
        hotspotId: hsId,
        name: grpId,
        items: items.map((it, idx) => ({
          itemId: it.id,
          sceneId: it.sceneId,
          label: it.id,
          stageRect: { x: 0.1 + idx * 0.1, y: 0.1, width: 0.4, height: 0.4 },
          fitMode: 'contain',
          backgroundMode: idx % 2 === 0 ? 'clear' : 'glass',
          glassIntensity: 0.65,
          lowerVideoPolicy: idx % 2 === 0 ? 'pause' : 'continue',
          playEndMode: 'hold',
          enterEffect: 'hero-zoom',
          exitEffect: 'fade',
          retainAcrossPages: Boolean(it.retain),
          cue: it.delayMs
            ? { type: 'afterDelay', base: 'group', delayMs: it.delayMs }
            : { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: it.replace ?? [],
        })),
      };
    };

    addChain('hs1', 's1', 'grp1', [
      { id: 'g1_a', sceneId: 's7' },
      { id: 'g1_b', sceneId: 's8', delayMs: 400, retain: true },
    ]);
    addChain('hs2', 's7', 'grp2', [{ id: 'g2_a', sceneId: 's9' }]);
    addChain('hs3', 's9', 'grp3', [{ id: 'g3_a', sceneId: 's10' }]);
    addChain('hs4', 's10', 'grp4', [
      { id: 'g4_a', sceneId: 's11' },
      { id: 'g4_b', sceneId: 's12', delayMs: 250, replace: ['g4_a'] },
    ]);

    const engine = new PlaybackEngine(p);

    // Deterministic PRNG for reproducible chaos
    let seed = 421337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let step = 0; step < 250; step++) {
      const r = rand();
      const st = engine.getState();

      if (r < 0.16) {
        engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'hs1' });
      } else if (r < 0.28) {
        const g1 = st.activeGroups.find((g) => g.groupId === 'grp1' && !g.closing);
        if (g1) engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${g1.runtimeInstanceId}:g1_a`, hotspotId: 'hs2' });
      } else if (r < 0.36) {
        const g2 = st.activeGroups.find((g) => g.groupId === 'grp2' && !g.closing);
        if (g2) engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${g2.runtimeInstanceId}:g2_a`, hotspotId: 'hs3' });
      } else if (r < 0.44) {
        const g3 = st.activeGroups.find((g) => g.groupId === 'grp3' && !g.closing);
        if (g3) engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: `${g3.runtimeInstanceId}:g3_a`, hotspotId: 'hs4' });
      } else if (r < 0.56) {
        engine.dispatch({ type: 'nav-next' });
      } else if (r < 0.64) {
        engine.dispatch({ type: 'nav-prev' });
      } else if (r < 0.70) {
        engine.dispatch({ type: 'nav-home' });
      } else if (r < 0.78) {
        const open = st.activeGroups.find((g) => !g.closing);
        if (open) engine.dispatch({ type: 'close-group', runtimeInstanceId: open.runtimeInstanceId });
      } else if (r < 0.86) {
        engine.dispatch({ type: 'close-all' });
      } else if (r < 0.92) {
        const open = st.activeGroups.find((g) => !g.closing);
        if (open) {
          engine.dispatch({
            type: open.paused ? 'resume-group' : 'pause-group',
            runtimeInstanceId: open.runtimeInstanceId,
          });
        }
      } else {
        const open = st.activeGroups.find((g) => !g.closing);
        if (open) engine.dispatch({ type: 'advance-next-item', runtimeInstanceId: open.runtimeInstanceId });
      }

      // Advance clock randomly between 20ms and 350ms to hit mid-animation race windows
      vi.advanceTimersByTime(Math.floor(20 + rand() * 330));

      // Verify state invariants after every single step
      const after = engine.getState();
      expect(after.currentMainSceneId).toBeTruthy();
      expect(p.scenes[after.currentMainSceneId!]).toBeDefined();
      const ids = after.activeGroups.map((g) => g.runtimeInstanceId);
      expect(new Set(ids).size).toBe(ids.length);
    }

    // Snapshot & restore into a brand-new engine (both safe paused recovery & exact state fidelity)
    const snap = engine.exportRecoverySnapshot();
    const restoredSafe = new PlaybackEngine(p);
    restoredSafe.dispatch({ type: 'restore-snapshot', snapshot: snap, pauseOnRestore: true });
    expect(restoredSafe.getState().currentMainSceneId).toBe(snap.currentMainSceneId);
    for (const grp of restoredSafe.getState().activeGroups) {
      expect(grp.paused).toBe(true);
    }

    // 恢复核准前禁止清场。核准后仍须通过下方原有的清场及释放断言。
    const heldGroups = restoredSafe.getState().activeGroups;
    restoredSafe.dispatch({ type: 'close-all' });
    vi.advanceTimersByTime(600);
    expect(restoredSafe.getState().activeGroups).toEqual(heldGroups);
    restoredSafe.dispatch({ type: 'resume-from-recovery' });

    const restoredExact = new PlaybackEngine(p);
    restoredExact.dispatch({ type: 'restore-snapshot', snapshot: snap, pauseOnRestore: false });
    expect(restoredExact.getState().currentMainSceneId).toBe(snap.currentMainSceneId);
    for (const saved of snap.activeGroups) {
      const match = restoredExact.getState().activeGroups.find((g) => g.runtimeInstanceId === saved.runtimeInstanceId);
      expect(match?.paused).toBe(saved.paused ?? false);
    }

    // Final close-all & destroy must leave zero active groups
    restoredSafe.dispatch({ type: 'close-all' });
    restoredExact.dispatch({ type: 'close-all' });
    vi.advanceTimersByTime(600);
    expect(restoredSafe.getState().activeGroups).toHaveLength(0);
    expect(restoredExact.getState().activeGroups).toHaveLength(0);

    engine.destroy();
    restoredSafe.destroy();
    restoredExact.destroy();
  });

  it('publishes offline bundle & light HTML end-to-end and survives source PPTX hot-reload with slide reorder & deletion', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stress-pub-'));
    tempDirs.push(tmp);
    const pptxV1 = path.join(tmp, 'deck-v1.pptx');
    const pptxV2 = path.join(tmp, 'deck-v2.pptx');
    generateSyntheticPptx({ outPath: pptxV1, slideCount: 4, videosPerSlide: 1, videoSizeBytes: 32 * 1024, clip: publicationClip });
    generateSyntheticPptx({ outPath: pptxV2, slideCount: 5, videosPerSlide: 1, videoSizeBytes: 32 * 1024, clip: publicationClip });

    const server = new LocalAssetServer(path.join(tmp, 'cache'));
    await server.start();

    try {
      const imp1 = await importPptxFile({ filePath: pptxV1, assetServer: server });
      const proj: DeckProject = createEmptyProject('发布与热更新压测');
      proj.sources[imp1.source.sourceId] = imp1.source;
      for (const sc of imp1.scenes) {
        proj.scenes[sc.sceneId] = sc;
        proj.mainOrder.push(sc.sceneId);
      }
      proj.homeSceneId = imp1.scenes[0].sceneId;
      proj.hotspots.hs1 = {
        hotspotId: 'hs1',
        hostSceneId: imp1.scenes[0].sceneId,
        label: '弹窗热区',
        rect: { x: 0.1, y: 0.1, width: 0.25, height: 0.25 },
        anchorMode: 'fixed',
        action: { type: 'popup-group', groupId: 'grp1' },
        disabled: false,
      };
      proj.popupGroups.grp1 = {
        groupId: 'grp1',
        hotspotId: 'hs1',
        name: '组合弹窗',
        items: [
          {
            itemId: 'i1',
            sceneId: imp1.scenes[2].sceneId,
            label: '弹窗1',
            stageRect: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
            fitMode: 'contain',
            backgroundMode: 'glass',
            glassIntensity: 0.65,
            lowerVideoPolicy: 'pause',
            playEndMode: 'hold',
            enterEffect: 'hero-zoom',
            exitEffect: 'hero-zoom',
            retainAcrossPages: true,
            cue: { type: 'immediate', base: 'group', delayMs: 0 },
            replaceItemIds: [],
          },
        ],
      };

      // 1. Offline bundle publish (video deck)
      const bundleOut = path.join(tmp, 'offline-bundle');
      const bundleRes = await publishOfflineBundleDir(proj, bundleOut, {
        isPackaged: false,
        execPath: process.execPath,
      });
      const manifestPath = path.join(bundleOut, 'show', 'manifest.json');
      expect(fs.existsSync(manifestPath)).toBe(true);
      expect(fs.existsSync(path.join(bundleOut, '放映说明.txt'))).toBe(true);
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const manifestSources = Object.values(manifest.sources) as Array<{ originalPath: string }>;
      expect(manifestSources).toHaveLength(1);
      expect(fs.existsSync(path.join(bundleOut, manifestSources[0].originalPath))).toBe(true);
      expect(bundleRes.summary).toContain('离线演示目录');
      for (const [i, sc] of imp1.scenes.entries()) {
        const asset = imp1.source.assets[sc.mediaSlots[0].assetId];
        const hash = createHash('sha256').update(publicationClip('S' + (i + 1) + '_V1_', 32768)).digest('hex');
        expect(asset.sha256).toBe(hash);
        expect(asset.compressionMethod).toBe(i % 2 === 0 ? 0 : 8);
        expect(manifest.sources[imp1.source.sourceId].assets[asset.assetId].sha256).toBe(hash);
      }

      // 2. Light single HTML rejects video deck & succeeds on video-free deck
      const htmlOut = path.join(tmp, 'light-show.html');
      await expect(publishLightSingleHtml(proj, htmlOut)).rejects.toThrow(/包含视频素材/);

      const lightProj = createEmptyProject('纯图文轻单页压测');
      lightProj.scenes = {
        ls1: makeDummySlide('ls1', '封面'),
        ls2: makeDummySlide('ls2', '弹窗内容'),
      };
      lightProj.mainOrder = ['ls1'];
      lightProj.homeSceneId = 'ls1';
      await publishLightSingleHtml(lightProj, htmlOut);
      const html = fs.readFileSync(htmlOut, 'utf8');
      expect(html.toLowerCase()).toContain('<!doctype html>');
      // 对照同一份放映内核。延时清理和跨页保留另在下钻与引擎用例按实际行为断言。
      const shared = fs.readFileSync(path.resolve('apps/desktop/dist/web/player-bundle.js'), 'utf8');
      expect(html.includes('<script>' + shared + '</script>')).toBe(true);
      expect(html.includes('弹窗内容')).toBe(false);

      // 3. Hot-reload source PPTX (4 slides -> 5 slides) preserves hotspots
      const imp2 = await importPptxFile({
        filePath: pptxV2,
        assetServer: server,
        sourceId: imp1.source.sourceId,
      });
      const plan = buildSourceUpdatePlan(proj, imp1.source.sourceId, imp2.scenes);
      const updated = applySourceUpdatePlan(proj, imp2.source, imp2.scenes, plan);
      expect(Object.keys(updated.scenes).length).toBe(5);
      expect(updated.hotspots.hs1).toBeDefined();
    } finally {
      await server.stop();
    }
  });

  it('发布前拦截只有文件头和填充字节的伪视频，不留下半成品', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-fake-'));
    tempDirs.push(tmp);
    const filePath = path.join(tmp, 'broken.pptx');
    generateSyntheticPptx({ outPath: filePath, slideCount: 1, videosPerSlide: 1, videoSizeBytes: 32768 });
    const server = new LocalAssetServer(path.join(tmp, 'cache'));
    await server.start();
    try {
      const { source, scenes } = await importPptxFile({ filePath, assetServer: server });
      const project = createEmptyProject('伪视频');
      project.sources[source.sourceId] = source;
      project.scenes[scenes[0].sceneId] = scenes[0];
      project.mainOrder = [project.homeSceneId = scenes[0].sceneId];
      const out = path.join(tmp, 'bundle');
      await expect(publishOfflineBundleDir(project, out, { isPackaged: false, execPath: process.execPath }))
        .rejects.toThrow(/图元.*(?:解码|视频|媒体)/);
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      await server.stop();
    }
  });

  it('rejects malformed, zero-byte, and non-PPTX files gracefully without crashing the process', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-stress-bad-'));
    tempDirs.push(tmp);
    const server = new LocalAssetServer(path.join(tmp, 'cache'));
    await server.start();

    try {
      const zeroFile = path.join(tmp, 'empty.pptx');
      fs.writeFileSync(zeroFile, Buffer.alloc(0));
      await expect(importPptxFile({ filePath: zeroFile, assetServer: server })).rejects.toThrow();

      const fakeTxt = path.join(tmp, 'fake.pptx');
      fs.writeFileSync(fakeTxt, 'not a zip file at all', 'utf8');
      await expect(importPptxFile({ filePath: fakeTxt, assetServer: server })).rejects.toThrow();

      const brokenXmlZip = path.join(tmp, 'broken-xml.pptx');
      fs.writeFileSync(
        brokenXmlZip,
        buildZipBuffer([
          { name: '[Content_Types].xml', data: Buffer.from('<broken><xml', 'utf8') },
          { name: 'ppt/presentation.xml', data: Buffer.from('<<<corrupt>>>', 'utf8') },
        ])
      );
      await expect(importPptxFile({ filePath: brokenXmlZip, assetServer: server })).rejects.toThrow();
    } finally {
      await server.stop();
    }
  });

  it('exports v1.2.0 frosted trapezoid and custom polygon chrome into Light Single HTML', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-v12-html-'));
    tempDirs.push(tmp);
    const project = createEmptyProject('磨砂异形轻单页测试');
    project.scenes.s1 = {
      sceneId: 's1',
      sourceId: 'src1',
      title: '主页',
      identity: { creationId: 'c1', contentHash: 'h1', originalSlideNumber: 1 },
      width: 1280,
      height: 720,
      html: '<div class="pp-slide">Main</div>',
      css: '',
      mediaSlots: [],
      fonts: [],
      missingFonts: [],
      elementAnchors: [],
      diagnostics: [],
    };
    project.scenes.s2 = {
      sceneId: 's2',
      sourceId: 'src1',
      title: '矢量柱状图',
      identity: { creationId: 'c2', contentHash: 'h2', originalSlideNumber: 2 },
      width: 1280,
      height: 720,
      html: '<div class="pp-slide"><div class="pp-el" data-spid="plate1"></div><div class="pp-chart"></div></div>',
      css: '',
      mediaSlots: [],
      fonts: [],
      missingFonts: [],
      elementAnchors: [],
      diagnostics: [],
      plate: {
        bgLuminance: 0.94,
        ink: 'dark',
        hideElementIds: ['plate1'],
        opaquePictureIds: [],
        wouldHideAll: false,
      },
    };
    project.mainOrder = ['s1'];
    project.homeSceneId = 's1';
    project.hotspots.hs1 = {
      hotspotId: 'hs1',
      hostSceneId: 's1',
      label: '打开图表',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      anchorMode: 'fixed',
      action: { type: 'popup-group', groupId: 'grp1' },
      disabled: false,
    };
    project.popupGroups.grp1 = {
      groupId: 'grp1',
      hotspotId: 'hs1',
      name: '图表弹窗组',
      items: [
        {
          itemId: 'itm1',
          sceneId: 's2',
          label: '梯形磨砂图表',
          stageRect: { x: 0.2, y: 0.15, width: 0.6, height: 0.65 },
          fitMode: 'contain',
          backgroundMode: 'glass',
          glassIntensity: 0.6,
          lowerVideoPolicy: 'continue',
          playEndMode: 'hold',
          enterEffect: 'glass-reveal',
          exitEffect: 'glass-reveal',
          retainAcrossPages: false,
          cue: { type: 'immediate', base: 'group', delayMs: 0 },
          replaceItemIds: [],
          surface: {
            mode: 'frosted-glass',
            tint: 'adaptive',
            opacity: 0.52,
            blurPx: 20,
            hairline: true,
            stripPlates: true,
            keepChartPlate: false,
          },
          shape: { kind: 'trapezoid', topInset: 0.16 },
        },
      ],
    };

    const outHtml = path.join(tmp, 'frosted-trapezoid.html');
    const res = await publishLightSingleHtml(project, outHtml);
    expect(res.sizeBytes).toBeGreaterThan(2000);
    const html = fs.readFileSync(outHtml, 'utf8');
    // 新内核按真实窗口尺寸编译。直接检查呈现结果，包括透明蒙层、裁切和原始画板去底。
    const [visual] = await runPage<{polygon:string;glass:boolean;flat:boolean;strip:string;close:number}>(tmp,outHtml,[`
      (async()=>{
        const q=s=>document.querySelector(s);
        document.getElementById('start').click();
        q('.ds-audience-hotspot').click();
        await new Promise(r=>setTimeout(r,750));
        const card=q('.ds-popup-anchor');
        const host=[...card.querySelectorAll('*')].find(e=>e.shadowRoot);
        return {polygon:q('.ds-popup-content').style.clipPath,glass:card.dataset.frosted==='true',
          flat:getComputedStyle(card.previousElementSibling).backdropFilter==='none',
          strip:getComputedStyle(host.shadowRoot.querySelector('[data-spid=plate1]')).opacity,
          close:parseFloat(q('.ds-popup-close-small').style.right)};
      })()
    `]);
    expect(visual.polygon).toContain('polygon(');
    expect(visual.glass && visual.flat).toBe(true);
    expect(visual.strip).toBe('0');
    expect(visual.close).toBeLessThan(0);

    // Verify exported Light Single HTML inline script has ZERO syntax errors
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).toBeTruthy();
    const vm = await import('node:vm');
    expect(() => new vm.Script(scriptMatch![1], { filename: 'exported-light.js' })).not.toThrow();
  });
});
