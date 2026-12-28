// 只改变上一帧，当前图、尺寸、顺序、色彩均显式记录。参照波动单独阻断，不能用来替换产品对照。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { directPage, isolated } from '../fidelity/surface.mjs';
import { directory, log } from '../p0/support.mjs';

const source = path.join(process.env.DS_RESIZE_FIXTURE, 'source/source.png');
const bitmap = path.join(process.env.DS_VERIFY_DIR, '..', 'bitmap');
const modes = ['img-plain', 'img-grid', 'svg-plain', 'svg-grid'];

async function sample(ui, dir, mode) {
  const file = path.join(dir, mode + '.html');
  const background = mode.endsWith('plain') ? '#fff' : 'linear-gradient(#fff,#fafafa)';
  fs.writeFileSync(file, '<!doctype html><style>*{margin:0}main,html,body{width:100%;height:100%}' +
    'img,svg{display:block;width:100%;height:100%}</style><main><div style="position:absolute;inset:0;background:' +
    background + '"></div></main>', { flag: 'wx' });
  const page = await directPage(ui, file, 2560, 1440, true);
  const win = await ui.app.browserWindow(page);
  try {
    const read = () => win.evaluate(async (w, pool) => {
      const fs = process.getBuiltinModule('fs');
      const zlib = process.getBuiltinModule('zlib');
      const crypto = process.getBuiltinModule('crypto');
      const frames = [];
      for (let i = 0; i < 2; i++) {
        const image = await w.webContents.capturePage();
        const raw = image.toBitmap();
        const sha = crypto.createHash('sha256').update(raw).digest('hex');
        const file = pool + '/' + sha + '.raw';
        const observation=process.dsEvidence.raw(file,raw);
        frames.push({ sha, bytes: raw.length, grid: image.getSize(), observation });
      }
      process.dsEvidence.flush();
      return { frames, size: w.getContentSize(), zoom: w.webContents.getZoomFactor(),
        visible: w.isVisible(), focused: w.isFocused() };
    }, bitmap);
    await page.waitForTimeout(120);
    const previous = await read();
    await page.evaluate(async mode => {
      const img = new Image();
      img.src = 'source.png';
      await img.decode();
      const main = document.querySelector('main');
      main.innerHTML = mode.startsWith('img') ? '<img src="source.png">' :
        '<svg width="1280" height="720" viewBox="0 0 1280 720" overflow="visible"><g>' +
        '<image href="source.png" width="1280" height="720" preserveAspectRatio="none"/></g></svg>';
      await main.querySelector('img,image').decode();
    }, mode);
    const steps = [];
    for (const width of [2560, 1920, 2560, 1920]) {
      if (steps.length) await win.evaluate((w, x) => w.setContentSize(x, x * 9 / 16), width);
      await page.waitForFunction(w => innerWidth === w && innerHeight === w * 9 / 16, width);
      await page.waitForTimeout(215);
      const geom = await page.evaluate(() => {
        const image = document.querySelector('img,image');
        return { image: image.getBoundingClientRect().toJSON(), viewport: [innerWidth, innerHeight, devicePixelRatio],
          tag: image.localName, href: image.getAttribute('href') ?? image.getAttribute('src') };
      });
      steps.push({ geom, ...await read() });
    }
    return { previous, steps };
  } finally {
    await win.dispose();
    await page.close();
  }
}

for (const color of ['native', 'srgb']) for (let round = 1; round <= 3; round++) {
  const label = color + '-' + round;
  const dir = directory(label);
  execFileSync('python3', ['-I', '-B', 'scripts/fidelity/clone.py', source, path.join(dir, 'source.png')]);
  await isolated(dir, color === 'srgb', async ui => {
    for (const mode of round === 2 ? [...modes].reverse() : modes) {
      const { previous, steps } = await sample(ui, dir, mode);
      assert.equal(steps.length, 4);
      log('独立直显', { label, mode, previous, steps });
    }
  });
}
