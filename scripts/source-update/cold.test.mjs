import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { core, directory, log, read, sha } from '../p0/support.mjs';
import { importedProject, importWorker, sample } from '../p0/pptx.mjs';
import { audienceWindow } from '../p0/electron.mjs';
import { paired, clone, confirm, openEditor, preview, reopen, save } from './ui.mjs';

const original = fileURLToPath(new URL('./original.py', import.meta.url));
const truth = file => JSON.parse(execFileSync('python3', ['-I', '-B', original, file], { encoding: 'utf8' }));
const history = fs.readFileSync(process.env.DS_VERIFY_HISTORY, 'utf8').trim().split(/\r?\n/).slice(1).map(s => {
  const row = s.split('\t');
  return { generation: Number(row[3]), page: Number(row[4]), sourcePage: Number(row[5]), slideId: row[6],
    objectId: row[7], part: 'ppt/media/' + row[9], bytes: Number(row[10]), digest: row[11] };
});
assert.equal(history.length, 20);
assert.deepEqual(history.map(h => h.generation), [...Array(10).fill(0), ...Array(10).fill(1)]);

async function fetchStream(url) {
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\//.test(url));
  const res = await fetch(url, { headers: { Range: 'bytes=0-' } });
  assert.equal(res.status, 206);
  let bytes = 0;
  const h = createHash('sha256');
  for await (const data of res.body) {
    bytes += data.length;
    h.update(data);
  }
  return { bytes, digest: h.digest('hex') };
}

async function audit(p, pages, expected, dir, label) {
  const checked = [];
  const fetched = new Map();
  assert.equal(Object.keys(p.scenes).length, pages.length);
  assert.equal(p.mainOrder.length, pages.length);
  for (const [position, sceneId] of p.mainOrder.entries()) {
    const sc = p.scenes[sceneId], src = p.sources[sc.sourceId];
    const { slideId, refs } = pages[position];
    const actual = [];
    if (!sc.clonedFromSceneId) assert.equal(sc.identity.slideId, slideId);
    let objectId;
    for (const token of sc.html.matchAll(/data-spid="([^"]+)"|(http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/[^"'\s<>]+)/gi)) {
      if (token[1]) { objectId = token[1]; continue; }
      const url = token[2], assetId = decodeURIComponent(url.split('/').at(-1));
      const entry = src.assets[assetId];
      assert.ok(entry && objectId, '引用须有图元及媒体实体');
      if (!fetched.has(url)) fetched.set(url, await fetchStream(url));
      const result = fetched.get(url);
      assert.equal(entry.sha256, result.digest);
      actual.push({ objectId, part: entry.partPath, ...result });
      checked.push({ position: position + 1, slideId, sceneId, objectId, assetId, part: entry.partPath, ...result });
    }
    const byPart = (a, b) => (a.part + a.objectId).localeCompare(b.part + b.objectId);
    assert.deepEqual(actual.sort(byPart), [...refs].sort(byPart));
    assert.equal(sc.mediaSlots.length, refs.filter(r => r.part.endsWith('.mp4')).length);
    for (const slot of sc.mediaSlots) assert.ok(checked.some(r => r.sceneId === sceneId && r.assetId === slot.assetId));
  }
  assert.equal(checked.length, expected);
  const historical = [];
  if (expected !== 3) for (const old of history) {
    const position = expected === 10 ? old.sourcePage : old.page;
    const match = checked.filter(r => r.position === position && r.objectId === old.objectId &&
      r.slideId === old.slideId && r.part === old.part && r.bytes === old.bytes && r.digest === old.digest);
    assert.equal(match.length, 1);
    historical.push({ old, current: match[0] });
  }
  fs.writeFileSync(path.join(dir, '核验.json'), JSON.stringify({ checked, historical }, null, 2), { flag: 'wx' });
  log('脱源重建索引与原流逐对象校验', { label, dir, pages: pages.length, refs: checked.length,
    streams: fetched.size, historical: historical.length, slots: Object.values(p.scenes).flatMap(sc => sc.mediaSlots).length });
}

async function motion(page, sceneId, navigate) {
  if (navigate) await page.evaluate(sceneId => window.deckstage.sendPlaybackCommand({ type: 'nav-goto', sceneId }), sceneId);
  await page.waitForFunction(async id => (await window.deckstage.getWindowBootstrap()).state.currentMainSceneId === id, sceneId);
  const target = await page.evaluate(async sceneId => {
    const { project } = await window.deckstage.getWindowBootstrap();
    const scene = project.scenes[sceneId];
    return { index: String(scene.identity.originalSlideNumber - 1), asset: scene.mediaSlots[0].assetId };
  },sceneId);
  const start = Date.now();
  const sample = () => page.locator('video').evaluateAll(nodes => nodes.map(v => ({
    slot: v.getRootNode().host.closest('[data-slide-slot]')?.dataset.slideSlot,
    index: v.closest('.pp-slide')?.dataset.index, asset: decodeURIComponent(v.currentSrc.split('/').at(-1)),
    t: v.currentTime, frames: v.getVideoPlaybackQuality().totalVideoFrames, audio: v.webkitAudioDecodedByteCount,
    width: v.videoWidth, height: v.videoHeight, error: v.error?.code, paused: v.paused,
  })));
  const incoming = v => v.slot === 'incoming' && v.asset === target.asset && v.index === target.index;
  let videos;
  const transition = [];
  do {
    await page.waitForTimeout(80);
    videos = await sample();
    assert.ok(videos.filter(v => !v.paused).length <= 1, '转场出现多个同时播放的实例');
    assert.ok(!videos.some(v => v.error), '转场媒体解码错误');
    if (videos.length === 1 && incoming(videos[0]) && videos[0].frames >= 2 && !videos[0].paused) break;
    if (videos.length > 1) transition.push(videos);
  } while (Date.now() - start < 16000);
  await page.waitForTimeout(620);
  const after = await sample();
  log('视频实例起播', { sceneId, target, transition, videos, after });
  assert.equal(videos.length, 1);
  assert.equal(after.length, 1);
  const [a] = videos, [b] = after;
  assert.ok(incoming(a) && incoming(b));
  assert.ok(!a.error && !b.error && !a.paused && !b.paused && b.t > a.t && a.frames >= 2 && b.frames > a.frames);
  assert.ok(b.width > 0 && b.height > 0);
}

for (const [name, size, count] of [['six',6,10], ['nineteen',19,3]]) {
  test('D03 ' + name + ' 三轮实窗更新、断进程、移位并空配置冷开', async () => {
    const input = await sample(name);
    let saved, originalIds, pages;
    for (let i = 1; i <= 3; ++i) {
      const {withApp,finish} = paired();
      const label = name + '-' + i;
      const dir = directory(label);
      const source = path.join(dir, name + '.pptx'), target = path.join(dir, 'work.deckstage');
      clone(input, source);
      if (!saved) {
        pages = truth(source);
        assert.equal(pages.length, size);
        saved = importedProject(await importWorker(source));
        originalIds = saved.mainOrder;
      }
      // 上一轮脱源重开后的工程原样承接，新目录按同名兄弟文件解析。
      fs.writeFileSync(target, JSON.stringify(saved), { flag: 'wx' });
      await withApp(dir, async ui => {
        await openEditor(ui, target);
        assert.deepEqual(await preview(ui, source), [size, 0, 0, 0, 0, 0]);
        await confirm(ui);
        const disk = await save(ui, target);
        assert.deepEqual(disk.mainOrder, originalIds);
        assert.notEqual(Object.values(disk.sources)[0].revisionId, Object.values(saved.sources)[0].revisionId);
        await ui.stop(true);
        saved = read(target);
        assert.deepEqual(saved, disk);
      });
      const cold = directory(label + '-reset');
      const project = path.join(cold, 'work.deckstage');
      clone(target, project);
      fs.renameSync(source, path.join(cold, name + '.pptx'));
      assert.ok(!fs.existsSync(Object.values(saved.sources)[0].originalPath));
      await withApp(cold, async ui => {
        const p = await reopen(ui, project);
        const src = Object.values(p.sources)[0];
        assert.equal(path.dirname(src.originalPath), cold);
        assert.equal(core.runPreflightCheck(p).blockingCount, 0);
        await audit(p, pages, count, cold, label);
        if (size === 6) {
          const launched = await ui.page.evaluate(p => window.deckstage.startPresentation(p, p.mainOrder[0]), p);
          assert.ok(launched.ok);
          const audience = await audienceWindow(ui);
          await motion(audience, p.mainOrder[0], false);
          await motion(audience, p.mainOrder[4], true);
        }
      });
      await finish();
    }
  });
}

test('D03.009 / D07.004 历史 12 页另加作者克隆，更新、发布移位并断源放映', async () => {
  const {withApp,finish} = paired();
  const dir = directory('legacy13');
  const source = path.join(dir, 'six.pptx'), file = path.join(dir, 'work.deckstage');
  clone(await sample('six'), source);
  const originalPages = truth(source);
  const legacy = path.join(process.env.DS_VERIFY_INPUTS, 'broken.deckstage');
  assert.equal(sha(fs.readFileSync(legacy)), '63e7effbaaef934304d6547678dd2f4e02174a9b8f992bb9b3afdfe2fd832a90');
  const damaged = read(legacy);
  Object.values(damaged.sources)[0].originalPath = source;
  const { project, clonedSceneId } = core.cloneSceneToMainFlow(damaged, damaged.mainOrder[0]);
  project.homeSceneId = clonedSceneId;
  fs.writeFileSync(file, JSON.stringify(project), { flag: 'wx' });
  const originalProject = sha(fs.readFileSync(file));
  await withApp(dir, async ui => {
    await openEditor(ui, file);
    assert.deepEqual(await preview(ui, source), [6,0,0,0,0,0]);
    assert.equal(sha(fs.readFileSync(file)), originalProject, '核实旧格式及预览更新不得覆盖原工程');
    await confirm(ui);
    const saved = await save(ui, file);
    assert.deepEqual(saved.mainOrder, project.mainOrder);
    assert.equal(saved.scenes[clonedSceneId].clonedFromSceneId, damaged.mainOrder[0]);
    await ui.stop(true);
  });
  const p = read(file);
  const offline = directory('legacy13-offline');
  const draft = directory('legacy13-draft');
  assert.equal(core.runPreflightCheck(p).blockingCount, 0);
  await core.publishOfflineBundleDir(p, draft, { execPath: process.execPath, isPackaged: false });
  fs.renameSync(path.join(draft, 'show'), path.join(offline, 'show'));
  fs.renameSync(source, source + '.unavailable');
  await withApp(offline, async ui => {
    const snap = await ui.page.evaluate(() => window.deckstage.getWindowBootstrap());
    assert.ok(snap.isOfflineShowMode);
    for (const src of Object.values(snap.project.sources)) assert.ok(fs.realpathSync(src.originalPath).startsWith(offline + path.sep));
    await audit(snap.project, [...originalPages, ...originalPages, originalPages[0]], 23, offline, '历史两代及作者克隆');
    await motion(ui.page, clonedSceneId, false);
  }, 'show-offline');
  await finish();
});
