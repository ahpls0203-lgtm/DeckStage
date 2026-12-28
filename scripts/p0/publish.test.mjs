import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { core, directory, log, read } from './support.mjs';
import { withApp } from './electron.mjs';
import { fixture, importedProject, importWorker, probe, references } from './pptx.mjs';

const options = { execPath: process.execPath, isPackaged: false };
const diagnostic = d => ({ code: d.code, level: d.severity, page: d.sceneId, source: d.sourceId });
async function moveAndOpen(p, label, expectedVideos) {
  // 仅为本次区别原目录与冷启动目录而生成一次性内容，绝不复制运行时或调用发行脚本。
  const draft = directory(label + '-content');
  const destination = directory(label + '-offline');
  const report = core.runPreflightCheck(p);
  const check = { label, blocks: report.blockingCount, diagnostics: report.diagnostics.map(diagnostic) };
  log('内容预检', check);
  await core.publishOfflineBundleDir(p, draft, options);
  fs.renameSync(path.join(draft, 'show'), path.join(destination, 'show'));
  const manifest = read(path.join(destination, 'show/manifest.json'));
  for (const src of Object.values(manifest.sources)) {
    assert.ok(!path.isAbsolute(src.originalPath) && fs.existsSync(path.join(destination, src.originalPath)));
  }
  // 断开测试输入。冷启只可依赖移位后的 show 目录。
  for (const src of Object.values(p.sources)) {
    assert.equal(path.dirname(path.dirname(src.originalPath)), path.dirname(destination));
    fs.renameSync(src.originalPath, src.originalPath + '.disconnected');
  }
  return withApp(destination, async ui => {
    const { project, isOfflineShowMode, role } = await ui.page.evaluate(() => window.deckstage.getWindowBootstrap());
    assert.equal(isOfflineShowMode, true);
    assert.equal(role, 'show-offline');
    for (const src of Object.values(project.sources)) {
      assert.ok(fs.realpathSync(src.originalPath).startsWith(destination + path.sep));
    }
    const cold = await probe(project, label + ' 移位冷开');
    if (expectedVideos) {
      await ui.page.locator('video').nth(expectedVideos - 1).waitFor({ state: 'attached' });
    }
    await ui.page.waitForTimeout(550);
    const decoded = await ui.page.locator('video').evaluateAll(nodes => nodes.map(el => ({
      ready: el.readyState, width: el.videoWidth, height: el.videoHeight, error: el.error?.code,
    })));
    log('离线内容冷开', { label, destination, role, cold, decoded });
    return { cold, decoded };
  }, 'show-offline');
}

for (const refresh of [false, true]) {
  const label = refresh ? 'clone-update' : 'clone-control';
  test('D07 真实克隆路径 · ' + (refresh ? '同稿更新后副本仍须可读' : '对照 · 不更新'), async () => {
    const dir = directory(label);
    const { file } = fixture(dir, 'default');
    let p = importedProject(await importWorker(file));
    const original = p.homeSceneId;
    const { project, clonedSceneId } = core.cloneSceneToMainFlow(p, original);
    p = project;
    p.homeSceneId = clonedSceneId;
    const initial = references(p);
    assert.ok(initial.length > 0);
    if (refresh) {
      const sourceId = p.scenes[original].sourceId;
      const incoming = await importWorker(file, sourceId);
      const plan = core.buildSourceUpdatePlan(p, sourceId, incoming.scenes);
      log('副本热更新', { label, initial: initial.length, summary: plan.summary });
      assert.equal(plan.summary.matched, 2);
      assert.equal(plan.summary.added, 0);
      p = core.applySourceUpdatePlan(p, incoming.source, incoming.scenes, plan);
      p.sourceStyles[sourceId] = incoming.css;
    }
    const { cold, decoded } = await moveAndOpen(p, label, 2);
    assert.deepEqual({ refs: cold.refs, read: cold.read, linked: cold.linked,
      decoded: decoded.filter(v => v.width && v.height && !v.error && v.ready >= 2).length },
    { refs: initial.length, read: initial.length, linked: 4, decoded: 2 }, '克隆页媒体引用或冷开解码异常');
  });
}

test('D07 原稿明示的缺失字体，预检须定位到受影响页', async () => {
  const dir = directory('missing-font');
  const { file, truth } = fixture(dir, 'font');
  assert.deepEqual(truth.fonts, ['DS-Missing-Face-8817']);
  const p = importedProject(await importWorker(file));
  const sc = p.scenes[p.homeSceneId];
  const report = core.runPreflightCheck(p);
  log('字体', { fonts: sc.fonts, missing: sc.missingFonts, page: p.homeSceneId,
    cssOrHtml: (sc.html + p.sourceStyles[sc.sourceId]).includes(truth.fonts[0]),
    diagnostics: report.diagnostics.map(diagnostic) });
  assert.ok(report.diagnostics.some(d => d.sceneId === sc.sceneId && d.message.includes(truth.fonts[0])),
    '缺失字体没有定位到受影响页');
});

test('D07 故意断供 · PPTX 内视频缺失须定位到页或明确拒绝', async () => {
  const dir = directory('missing-video');
  const { file, truth } = fixture(dir, 'missing');
  assert.deepEqual(truth.available, [false]);
  const p = importedProject(await importWorker(file));
  const sc = p.scenes[p.homeSceneId];
  const report = core.runPreflightCheck(p);
  const local = report.diagnostics.filter(d => d.sceneId === sc.sceneId && d.severity !== 'info');
  log('断供视频', { page: sc.sceneId, slots: sc.mediaSlots.length,
    empty: /<video\b[^>]*\bsrc=""/i.test(sc.html),
    diagnostics: report.diagnostics.map(diagnostic),
    sourceDiagnostics: Object.values(p.sources).flatMap(src => src.diagnostics.map(diagnostic)) });
  if (local.some(d => /媒体|视频|video|media/i.test(d.message))) return;
  const { decoded } = await moveAndOpen(p, 'absent', 0);
  assert.fail('断供后没有逐页预警仍生成可打开的内容目录，解码失败数 ' + decoded.filter(v => v.error).length);
});

test('D07 对照 · 整个来源已断开时发布应拒绝且不生成清单', async () => {
  const dir = directory('source-control');
  const { file } = fixture(dir, 'default');
  const p = importedProject(await importWorker(file));
  fs.renameSync(file, file + '.disconnected');
  const target = path.join(dir, 'out');
  await assert.rejects(core.publishOfflineBundleDir(p, target, options), /源 PPTX 文件缺失/);
  assert.equal(fs.existsSync(path.join(target, 'show/manifest.json')), false);
});
