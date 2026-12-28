import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { directory, log, sha } from './support.mjs';
import { digest, fixture, importedProject, importWorker, references, sample } from './pptx.mjs';
import { present, withApp } from './electron.mjs';
import { SAMPLE_MP4_8S_BUFFER } from '../e2e/sample-mp4-fixture.mjs';

for (const [name, mediaCount, refsCount, videos] of [['six', 8, 10, 2], ['nineteen', 1, 3, 0]]) {
  test('D08 ' + name + ' · 逐项比对源包解压字节与冷开完整媒体流', async () => {
    const dir = directory(name);
    const file = path.join(dir, name + '.pptx');
    const src = await sample(name);
    storage.clone(src, file);
    const input = await digest(fs.createReadStream(file));
    const oracle = JSON.parse(execFileSync('python3', ['-I', '-B',
      fileURLToPath(new URL('./source.py', import.meta.url)), file], { encoding: 'utf8' }));
    assert.equal(Object.keys(oracle).length, mediaCount);
    const p = importedProject(await importWorker(file));
    const target = path.join(dir, 'saved.deckstage');
    await withApp(dir, async ui => {
      const reply = await ui.page.evaluate(({ p, target }) =>
        window.deckstage.saveProject(p, target), { p, target });
      assert.equal(reply.filePath, target);
      await ui.stop(true);
    });
    const hashes = [];
    await withApp(dir, async ui => {
      await ui.select(target);
      const reopened = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
      assert.ok(reopened.project, reopened.error);
      assert.deepEqual(reopened.missingSources, []);
      const refs = references(reopened.project);
      const slots = Object.values(reopened.project.scenes).flatMap(sc => sc.mediaSlots);
      assert.equal(refs.length, refsCount);
      assert.equal(slots.length, videos);
      const assets = Object.values(reopened.project.sources).flatMap(s => Object.values(s.assets));
      assert.deepEqual(assets.map(a => a.partPath).sort(), Object.keys(oracle).sort());
      assert.ok(refs.every(r => assets.some(a => a.assetId === r.id)));
      assert.ok(slots.every(s => refs.some(r => r.id === s.assetId)));
      for (const asset of assets) {
        const ref = refs.find(r => r.id === asset.assetId);
        assert.ok(ref, '源素材缺少显示引用');
        assert.match(ref.url, /^http:\/\/127\.0\.0\.1:\d+\/v\//);
        const response = await fetch(ref.url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
        assert.equal(response.status, 200);
        const actual = [Number(response.headers.get('content-length')), await digest(response.body)];
        const expected = oracle[asset.partPath];
        const result = { type: asset.mimeType, page: ref.page, expected, actual };
        hashes.push(result);
        log('解压与完整冷读', result);
      }
      log('完整性分母', { name, items: hashes.length, references: refs.length, videos: slots.length });
    });
    assert.equal(await digest(fs.createReadStream(file)), input);
    assert.equal(hashes.length, mediaCount);
    assert.ok(hashes.every(({ expected, actual }) => expected[0] === actual[0] && expected[1] === actual[1]),
      '源包媒体与冷开实际字节不一致');
  });
}

const ffmpeg = (args, input) => execFileSync('ffmpeg',
  ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args],
  { input, timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
const rawRGB = png => ffmpeg(['-i', 'pipe:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], png);

function comparePixels(a, b) {
  assert.equal(a.length, 384 * 216 * 3);
  assert.equal(b.length, a.length, '采样尺寸改变');
  let different = 0, maxDelta = 0;
  for (let i = 0; i < a.length; i += 3) {
    const delta = Math.max(...[0, 1, 2].map(j => Math.abs(a[i + j] - b[i + j])));
    if (delta) different++;
    maxDelta = Math.max(delta, maxDelta);
  }
  // 每通道按 8×8 原网格计算结构相似度，再对块和通道取平均。峰值与 SSIM 必须同时通过。
  let total = 0, blocks = 0;
  for (let y = 0; y < 216; y += 8) for (let x = 0; x < 384; x += 8) for (let c = 0; c < 3; c++) {
    let u = 0, v = 0, uu = 0, vv = 0, uv = 0;
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
      const k = ((y + row) * 384 + x + col) * 3 + c;
      u += a[k]; v += b[k]; uu += a[k] ** 2; vv += b[k] ** 2; uv += a[k] * b[k];
    }
    u /= 64; v /= 64;
    const c1 = (255 * .01) ** 2, c2 = (255 * .03) ** 2;
    total += (2*u*v + c1) * (2*(uv/64-u*v) + c2) /
      ((u*u + v*v + c1) * (uu/64 + vv/64 - u*u - v*v + c2));
    blocks++;
  }
  return { different, maxDelta, ssim: total / blocks };
}

async function collectFrames(video) {
  return video.evaluate(async v => {
    const frames = [];
    const timer = new Promise((_, reject) => setTimeout(() => reject(Error('连续呈现帧不足')), 6000));
    const sample = new Promise(resolve => {
      const next = (now, meta) => {
        frames.push({ now, expected: meta.expectedDisplayTime, time: meta.mediaTime,
          n: meta.presentedFrames, width: meta.width, height: meta.height });
        if (frames.length === 12) resolve(frames);
        else v.requestVideoFrameCallback(next);
      };
      v.requestVideoFrameCallback(next);
    });
    return Promise.race([sample, timer]);
  });
}

const metrics = { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false };
// 独立空白窗口直接显示同一张原图，分辨系统采集色彩转换和产品绘制差异。
async function directImage(ui, pattern, rect, dir) {
  const pending = ui.app.waitForEvent('window', { timeout: 5000 });
  await ui.app.evaluate(async ({ BrowserWindow }, base64) => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 720 });
    const html = '<img style="position:absolute;left:96px;top:144px" src="data:image/png;base64,' + base64 + '">';
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  }, fs.readFileSync(pattern).toString('base64'));
  const ref = await pending;
  const session = await ref.context().newCDPSession(ref);
  await session.send('Emulation.setDeviceMetricsOverride', metrics);
  const image = ref.locator('img');
  await image.evaluate(img => img.decode());
  assert.deepEqual(await image.boundingBox(), rect);
  const pixels = [];
  for (let n = 1; n <= 3; n++) {
    const bytes = await ref.screenshot({ clip: rect, type: 'png' });
    storage.sample(path.join(dir, 'direct-' + n + '.png'),bytes);
    pixels.push(rawRGB(bytes));
  }
  await session.detach();
  return pixels;
}

async function checkDisplay(srgb) {
  const dir = directory(srgb ? 'display-srgb' : 'display-native');
  const pattern = path.join(dir, 'pattern.png');
  ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=384x216:rate=1', '-frames:v', '1', pattern]);
  const expected = rawRGB(fs.readFileSync(pattern));
  const { file, truth } = fixture(dir, 'chart');
  assert.deepEqual(truth.available, [true]);
  const p = importedProject(await importWorker(file));
  const target = path.join(dir, 'display.deckstage');
  fs.writeFileSync(target, JSON.stringify(p));
  const sampled = await withApp(dir, async ui => {
    const page = await present(ui, target);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', metrics);
    const pic = page.locator('.pp-pic[data-spid="3"]');
    await pic.waitFor();
    await page.waitForTimeout(600);
    const rect = await pic.boundingBox();
    const scale = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpi: devicePixelRatio }));
    const video = page.locator('video').first();
    const videoBox = await video.boundingBox();
    log('采集条件', { dir, srgb, scale, rect, videoBox });
    assert.deepEqual(scale, { width: 1280, height: 720, dpi: 1 });
    const frames = await collectFrames(video);
    fs.writeFileSync(path.join(dir, 'frames.json'), JSON.stringify(frames, null, 2));
    log('呈现帧', { count: frames.length, first: frames[0], last: frames.at(-1) });
    assert.deepEqual(rect, { x: 96, y: 144, width: 384, height: 216 });
    assert.deepEqual(videoBox, { x: 800, y: 144, width: 320, height: 180 });
    const rgb = [];
    for (let i = 1; i <= 3; i++) {
      const bytes = await page.screenshot({ clip: rect, type: 'png' });
      storage.sample(path.join(dir, 'crop-' + i + '.png'),bytes);
      rgb.push(rawRGB(bytes));
    }
    await cdp.detach();
    return { rgb, frames, direct: await directImage(ui, pattern, rect, dir) };
  }, 'studio', srgb);
  const differences = sampled.rgb.map(frame => comparePixels(expected, frame));
  const sameDevice = sampled.rgb.map((frame, i) => comparePixels(sampled.direct[i], frame));
  log('图卡像素', { dir, srgb, expected: sha(expected), direct: sampled.direct.map(sha),
    read: sampled.rgb.map(sha), differences, sameDevice });
  assert.equal(sampled.frames.length, 12);
  assert.ok(sampled.frames.every((f, i, list) => f.width === 320 && f.height === 180 &&
    (!i || (f.n > list[i - 1].n && f.time > list[i - 1].time))), '尺寸或连续帧进度异常');
  assert.equal(new Set(sampled.direct.map(sha)).size, 1, '采集不稳定');
  assert.ok(sameDevice.every(d => d.maxDelta <= 1 && d.ssim >= .999), '同设备同色彩配置的原图与放映画面不同');
  if (srgb) assert.ok(differences.every(d => d.maxDelta <= 1 && d.ssim >= .999), '观众图卡与原始像素不同，须定位');
}
test('D08 原生色彩 · 观众窗和直接显示原图三次逐像素对照', () => checkDisplay(false));
test('D08 sRGB · 原尺寸图卡三次无损采集及视频连续呈现', () => checkDisplay(true));

test('D08 故意劣化 · 逐像素检查识别缩放回填和细线消失', () => {
  const pattern = ffmpeg(['-f', 'lavfi', '-i', 'testsrc=size=384x216:rate=1', '-frames:v', '1',
    '-vcodec', 'png', '-f', 'image2pipe', 'pipe:1']);
  const expected = rawRGB(pattern);
  const controls = ['scale=96:54,scale=384:216', 'drawbox=x=0:y=0:w=384:h=1:color=black:t=fill'];
  assert.equal(comparePixels(expected, rawRGB(pattern)).different, 0);
  const checks = controls.map(vf => comparePixels(expected, ffmpeg([
    '-i', 'pipe:0', '-vf', vf, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], pattern)));
  log('注入像素差', { controls, checks });
  assert.equal(checks.filter(x => x.different > 0 && (x.maxDelta > 1 || x.ssim < .999)).length, 2);
});

test('D08 故意劣化 · 同尺寸视频去音轨仍必须检出', () => {
  const dir = directory('tracks');
  const source = path.join(dir, 'original.mp4');
  const muted = path.join(dir, 'track-removed.mp4');
  fs.writeFileSync(source, SAMPLE_MP4_8S_BUFFER);
  ffmpeg(['-i', source, '-c:v', 'copy', '-an', muted]);
  const probe = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height,codec_name,avg_frame_rate,nb_frames,duration', '-of', 'json', file])).streams;
  const original = probe(source);
  const changed = probe(muted);
  log('注入去轨', { dir, original, changed });
  assert.deepEqual(original.map(s => s.codec_type).sort(), ['audio', 'video']);
  assert.deepEqual(changed.map(s => s.codec_type), ['video']);
  assert.deepEqual(original.filter(s => s.codec_type === 'video'), changed);
  assert.notEqual(sha(fs.readFileSync(source)), sha(fs.readFileSync(muted)));
});
