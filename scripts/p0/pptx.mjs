import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { core, dist, log, sha } from './support.mjs';

export async function digest(stream) {
  const hash = createHash('sha256');
  for await (const data of stream) hash.update(data);
  return hash.digest('hex');
}

const samples = {
  six: '96995a4d35ddc0fc719e8e19b71458542e2561735b32b724dac1834d040a3cd6',
  nineteen: 'bdd471e6071118e8798d178d35863ccd1cb65eec464fa9359b4e45b1ed406bda',
};
export async function sample(name) {
  assert.ok(process.env.DS_VERIFY_INPUTS, '需指定隔离的六页和十九页样稿目录');
  const file = path.resolve(process.env.DS_VERIFY_INPUTS, name + '.pptx');
  assert.equal(await digest(fs.createReadStream(file)), samples[name], '样稿内容与固定版本不符');
  return file;
}

export async function importWorker(filePath, sourceId) {
  const entry = path.join(dist, 'main/import-worker.cjs');
  const worker = new Worker(entry, { workerData: { filePath, sourceId } });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('导入超时')), 90000);
      worker.on('message', msg => {
        if (msg.type === 'done') resolve(msg.result);
        if (msg.type === 'error') reject(Error(msg.error));
      });
      worker.once('error', reject);
      worker.once('exit', code => {
        clearTimeout(timer);
        reject(Error('导入进程未返回结果 ' + code));
      });
    });
  } finally {
    await worker.terminate();
  }
}

export function importedProject({ source, scenes, css }) {
  assert.ok(source && scenes?.length);
  const p = core.createEmptyProject('核验');
  p.sources[source.sourceId] = { ...source, role: 'primary' };
  p.scenes = Object.fromEntries(scenes.map(sc => [sc.sceneId, sc]));
  p.mainOrder = scenes.map(sc => sc.sceneId);
  p.homeSceneId = p.mainOrder[0];
  p.sourceStyles = { [source.sourceId]: css };
  return p;
}

export function references(p) {
  const refs = [];
  for (const [i, scene] of Object.values(p.scenes).entries()) {
    const urls = scene.html.match(/(?:deckstage-media:\/\/|http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/)[^"'\s<>]+/gi) || [];
    for (const url of urls) {
      const id = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
      refs.push({ page: i + 1, id, url });
    }
  }
  return refs;
}

export async function probe(p, step) {
  const refs = references(p);
  const statuses = new Map();
  for (const { url } of refs) {
    if (statuses.has(url)) continue;
    assert.ok(url.startsWith('http://127.0.0.1:'), '存在未重建的媒体引用');
    const response = await fetch(url, { headers: { Range: 'bytes=0-0' },
      signal: AbortSignal.timeout(15000), redirect: 'error' });
    const bytes = await response.arrayBuffer();
    statuses.set(url, response.status === 206 && bytes.byteLength === 1 ? 'ok' : response.status);
  }
  const missing = refs.filter(x => statuses.get(x.url) !== 'ok');
  const slots = Object.values(p.scenes).flatMap(sc => sc.mediaSlots);
  const linked = slots.filter(slot => refs.some(x => x.id === slot.assetId && statuses.get(x.url) === 'ok'));
  const result = { refs: refs.length, read: refs.length - missing.length, slots: slots.length, linked: linked.length };
  log('范围回读', { step, ...result, missing: missing.map(x => [x.page, sha(x.id).slice(0, 12), statuses.get(x.url)]) });
  return result;
}

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';

export function fixture(dir, mode) {
  createSyntheticPptx(path.join(dir, 'seed.pptx'), {
    slideCount: 2, prefix: 'DeckStage', withVideo: mode !== 'font',
    videosPerSlide1: ['shared', 'distinct', 'default'].includes(mode) ? 2 : 1,
  });
  const script = fileURLToPath(new URL('./fixture.py', import.meta.url));
  const truth = JSON.parse(execFileSync('python3', ['-I', '-B', script, mode], { cwd: dir, encoding: 'utf8' }));
  log('样稿回读', { mode, ...truth });
  return { file: path.join(dir, 'input.pptx'), truth };
}
