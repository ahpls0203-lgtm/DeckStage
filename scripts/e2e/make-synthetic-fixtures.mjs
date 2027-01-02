#!/usr/bin/env node
/**
 * DeckStage In-Repo Synthetic Fixture Generator (v1.6.1)
 *
 * Generates isolated, deterministic PPTX fixtures (embedded PNG, embedded 8s MP4
 * with audio, dual 24-slide decks, dual 50-slide ZIP64 decks, optional 1080p MP4
 * when ffmpeg is installed, and sparse >4GiB ZIP64 Range fixtures) inside a
 * caller-provided temporary directory so tests NEVER touch user data.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { SAMPLE_MP4_8S_BUFFER } from './sample-mp4-fixture.mjs';

// Minimal valid 1x1 blue PNG (68 bytes)
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export const SAMPLE_PNG_BUFFER = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build a valid ZIP (or ZIP64) archive buffer from { name, data, store? } entries.
 */
export function buildZipBuffer(entries, { forceZip64 = false } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const useStore = Boolean(entry.store);
    const payload = useStore ? raw : zlib.deflateRawSync(raw);
    const method = useStore ? 0 : 8;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(forceZip64 ? 45 : 20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(forceZip64 ? 45 : 20, 4);
    cdHeader.writeUInt16LE(forceZip64 ? 45 : 20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0, 14);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(raw.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    centralParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const parts = [...localParts, cdBuf];

  if (forceZip64) {
    const zip64EocdOffset = offset + cdBuf.length;
    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE(45, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeUInt32LE(0, 16);
    z64.writeUInt32LE(0, 20);
    z64.writeBigUInt64LE(BigInt(entries.length), 24);
    z64.writeBigUInt64LE(BigInt(entries.length), 32);
    z64.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    z64.writeBigUInt64LE(BigInt(offset), 48);

    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeUInt32LE(0, 4);
    loc.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
    loc.writeUInt32LE(1, 16);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    eocd.writeUInt16LE(0, 20);

    parts.push(z64, loc, eocd);
  } else {
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    parts.push(eocd);
  }

  return Buffer.concat(parts);
}

/**
 * Create a minimal valid OOXML PPTX with `slideCount` slides, embedded PNG, and optional STORE-packed MP4 video(s).
 */
export function createSyntheticPptx(
  outPath,
  { prefix = 'Deck', slideCount = 6, forceZip64 = false, withVideo = false, videoBuffer = null, videosPerSlide1 = 1 } = {}
) {
  const entries = [];
  const slideOverrides = [];
  const presRels = [];
  const sldIdLst = [];
  const actualVideoBuf = videoBuffer || SAMPLE_MP4_8S_BUFFER;

  for (let i = 1; i <= slideCount; i++) {
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );
    presRels.push(
      `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
    );
    sldIdLst.push(`<p:sldId id="${255 + i}" r:id="rId${i}"/>`);

    const picXml =
      i === 1
        ? `<p:pic>
            <p:nvPicPr><p:cNvPr id="3" name="CoverImage"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
            <p:blipFill><a:blip r:embed="rIdImg1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
            <p:spPr><a:xfrm><a:off x="914400" y="1371600"/><a:ext cx="3657600" cy="2057400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
          </p:pic>`
        : '';

    let videoXml = '';
    const extraRels = [];
    if (withVideo && i === 1) {
      for (let v = 1; v <= videosPerSlide1; v++) {
        const rid = `rIdVid${v}`;
        const xOff = 914400 + (v - 1) * 3200000;
        videoXml += `<p:pic>
          <p:nvPicPr>
            <p:cNvPr id="${10 + v}" name="Video${v}"/>
            <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
            <p:nvPr><a:videoFile r:link="${rid}"/></p:nvPr>
          </p:nvPicPr>
          <p:blipFill><a:blip r:embed="rIdImg1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="${xOff}" y="2200000"/><a:ext cx="3000000" cy="1800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
        </p:pic>`;
        extraRels.push(
          `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/video${v}.mp4"/>`
        );
      }
    }

    entries.push({
      name: `ppt/slides/slide${i}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="111827"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title ${i}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="365760"/><a:ext cx="8229600" cy="731520"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="2800" b="1"><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></a:rPr><a:t>${prefix} Slide ${i}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      ${picXml}
      ${videoXml}
    </p:spTree>
  </p:cSld>
</p:sld>`,
    });

    if (i === 1) {
      entries.push({
        name: `ppt/slides/_rels/slide1.xml.rels`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  ${extraRels.join('\n  ')}
</Relationships>`,
      });
    }
  }

  entries.push({ name: 'ppt/media/image1.png', data: SAMPLE_PNG_BUFFER });
  if (withVideo) {
    for (let v = 1; v <= videosPerSlide1; v++) {
      entries.push({ name: `ppt/media/video${v}.mp4`, data: actualVideoBuf, store: true });
    }
  }
  entries.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="mp4" ContentType="video/mp4"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides.join('\n  ')}
</Types>`,
  });
  entries.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  });
  entries.push({
    name: 'ppt/presentation.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`,
  });
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join('\n  ')}
</Relationships>`,
  });

  const zipBuf = buildZipBuffer(entries, { forceZip64 });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, zipBuf);
  return outPath;
}

/**
 * Try generating a real 1080p H.264/AAC MP4 (6s) via local ffmpeg if present; returns buffer or null.
 */
export function tryGenerate1080pMp4Buffer(tmpDir) {
  const outMp4 = path.join(tmpDir, 'synthetic-1080p-6s.mp4');
  const candidates = ['ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'];
  for (const bin of candidates) {
    try {
      execFileSync(
        bin,
        [
          '-y',
          '-f', 'lavfi', '-i', 'testsrc=duration=6:size=1920x1080:rate=30',
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
          '-c:v', 'libx264', '-profile:v', 'baseline', '-pix_fmt', 'yuv420p',
          '-preset', 'ultrafast', '-crf', '30',
          '-c:a', 'aac', '-b:a', '64k',
          '-movflags', '+faststart',
          outMp4,
        ],
        { stdio: 'ignore', timeout: 30000 }
      );
      if (fs.existsSync(outMp4)) {
        return fs.readFileSync(outMp4);
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * 创建稀疏 ZIP64 样稿。默认 50 个 STORE 条目各 100 MiB，逻辑总量超过 4 GiB。
 * APFS 和 NTFS 上只写头、尾标及目录，供真实导入和 Range 测试使用。
 */
export function createOver4GiBZip64Pptx(
  outPath,
  { prefix = 'Over4GiB', slideCount = 50, chunkSizeBytes = 100 * 1024 * 1024 } = {}
) {
  // 每项稀疏区读作等长零串。只分块计算一次前缀，再按实际写入的尾标续算。
  const tagSize = 32;
  const zeros = Buffer.alloc(1024 * 1024);
  let prefixCrc = 0;
  for (let left = chunkSizeBytes - tagSize; left > 0; left -= zeros.length) {
    prefixCrc = zlib.crc32(zeros.subarray(0, left), prefixCrc);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fh = fs.openSync(outPath, 'w');
  const centralParts = [];
  let offset = 0n;

  function writeSparseEntry(name, tailTag) {
    const size = chunkSizeBytes;
    const tagBuf = Buffer.from(tailTag.padEnd(tagSize, ' '), 'utf8').subarray(0, tagSize);
    const crc = zlib.crc32(tagBuf, prefixCrc);
    const nameBuf = Buffer.from(name, 'utf8');
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(45, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    fs.writeSync(fh, localHeader, 0, localHeader.length, Number(offset));
    fs.writeSync(fh, nameBuf, 0, nameBuf.length, Number(offset) + localHeader.length);

    const dataStart = Number(offset) + localHeader.length + nameBuf.length;
    fs.writeSync(fh, tagBuf, 0, tagSize, dataStart + size - tagSize);

    const needZip64Offset = offset >= 0xffffffffn;
    const extraBuf = needZip64Offset ? Buffer.alloc(12) : Buffer.alloc(0);
    if (needZip64Offset) {
      extraBuf.writeUInt16LE(0x0001, 0);
      extraBuf.writeUInt16LE(8, 2);
      extraBuf.writeBigUInt64LE(offset, 4);
    }

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(45, 4);
    cdHeader.writeUInt16LE(45, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(0, 10);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(size, 20);
    cdHeader.writeUInt32LE(size, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(extraBuf.length, 30);
    cdHeader.writeUInt32LE(needZip64Offset ? 0xffffffff : Number(offset), 42);

    centralParts.push(cdHeader, nameBuf, extraBuf);
    offset += BigInt(localHeader.length + nameBuf.length + size);
  }

  function writeSmallEntry(name, text) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.from(text, 'utf8');
    const crc = crc32(raw);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(45, 4);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(raw.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    fs.writeSync(fh, localHeader, 0, localHeader.length, Number(offset));
    fs.writeSync(fh, nameBuf, 0, nameBuf.length, Number(offset) + localHeader.length);
    fs.writeSync(fh, raw, 0, raw.length, Number(offset) + localHeader.length + nameBuf.length);

    const needZip64Offset = offset >= 0xffffffffn;
    const extraBuf = needZip64Offset ? Buffer.alloc(12) : Buffer.alloc(0);
    if (needZip64Offset) {
      extraBuf.writeUInt16LE(0x0001, 0);
      extraBuf.writeUInt16LE(8, 2);
      extraBuf.writeBigUInt64LE(offset, 4);
    }

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(45, 4);
    cdHeader.writeUInt16LE(45, 6);
    cdHeader.writeUInt16LE(0, 10);
    cdHeader.writeUInt32LE(crc, 16);
    cdHeader.writeUInt32LE(raw.length, 20);
    cdHeader.writeUInt32LE(raw.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(extraBuf.length, 30);
    cdHeader.writeUInt32LE(needZip64Offset ? 0xffffffff : Number(offset), 42);

    centralParts.push(cdHeader, nameBuf, extraBuf);
    offset += BigInt(localHeader.length + nameBuf.length + raw.length);
  }

  try {
    const slideOverrides = [];
    const presRels = [];
    const sldIdLst = [];
    let totalEntries = 0;

    for (let i = 1; i <= slideCount; i++) {
      const idxStr = String(i).padStart(3, '0');
      writeSparseEntry(`ppt/media/media${idxStr}.mp4`, `${prefix}-MEDIA-${idxStr}`);
      totalEntries++;

      slideOverrides.push(
        `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
      );
      presRels.push(
        `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
      );
      sldIdLst.push(`<p:sldId id="${255 + i}" r:id="rId${i}"/>`);

      writeSmallEntry(
        `ppt/slides/slide${i}.xml`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="T${i}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${prefix} Slide ${i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`
      );
      totalEntries++;
    }

    writeSmallEntry(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="mp4" ContentType="video/mp4"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${slideOverrides.join('\n  ')}
</Types>`
    );
    totalEntries++;

    writeSmallEntry(
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
    );
    totalEntries++;

    writeSmallEntry(
      'ppt/presentation.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`
    );
    totalEntries++;

    writeSmallEntry(
      'ppt/_rels/presentation.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join('\n  ')}
</Relationships>`
    );
    totalEntries++;

    const cdBuf = Buffer.concat(centralParts);
    const cdOffset = offset;
    fs.writeSync(fh, cdBuf, 0, cdBuf.length, Number(cdOffset));
    const zip64EocdOffset = cdOffset + BigInt(cdBuf.length);

    const z64 = Buffer.alloc(56);
    z64.writeUInt32LE(0x06064b50, 0);
    z64.writeBigUInt64LE(44n, 4);
    z64.writeUInt16LE(45, 12);
    z64.writeUInt16LE(45, 14);
    z64.writeBigUInt64LE(BigInt(totalEntries), 24);
    z64.writeBigUInt64LE(BigInt(totalEntries), 32);
    z64.writeBigUInt64LE(BigInt(cdBuf.length), 40);
    z64.writeBigUInt64LE(cdOffset, 48);

    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(zip64EocdOffset, 8);
    loc.writeUInt32LE(1, 16);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);

    const trailer = Buffer.concat([z64, loc, eocd]);
    fs.writeSync(fh, trailer, 0, trailer.length, Number(zip64EocdOffset));
  } finally {
    fs.closeSync(fh);
  }
  return outPath;
}

export function generateAllFixtures(targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const files = {
    primary24: createSyntheticPptx(path.join(targetDir, 'primary-24.pptx'), {
      prefix: 'Primary24',
      slideCount: 24,
    }),
    secondary24: createSyntheticPptx(path.join(targetDir, 'secondary-24.pptx'), {
      prefix: 'Secondary24',
      slideCount: 24,
    }),
    primary50Zip64: createSyntheticPptx(path.join(targetDir, 'primary-50-zip64.pptx'), {
      prefix: 'Primary50Z64',
      slideCount: 50,
      forceZip64: true,
    }),
    secondary50Zip64: createSyntheticPptx(path.join(targetDir, 'secondary-50-zip64.pptx'), {
      prefix: 'Secondary50Z64',
      slideCount: 50,
      forceZip64: true,
    }),
    coverSource: createSyntheticPptx(path.join(targetDir, 'cover-source.pptx'), {
      prefix: 'CoverDeck',
      slideCount: 4,
    }),
    videoDeck: createSyntheticPptx(path.join(targetDir, 'video-deck.pptx'), {
      prefix: 'VideoDeck',
      slideCount: 4,
      withVideo: true,
      videosPerSlide1: 1,
    }),
  };
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = process.argv[2] || path.resolve(process.cwd(), 'test-results/fixtures');
  const created = generateAllFixtures(out);
  console.log(JSON.stringify({ fixtureDir: out, created }, null, 2));
}
