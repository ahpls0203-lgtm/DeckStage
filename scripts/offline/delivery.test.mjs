// 与 scripts/p0 相同的隔离输出、真实 Worker 和同版发布器。所有损伤仅作用于本次生成的小稿。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { core, directory, read, run, sha } from '../p0/support.mjs';
import { fixture, importedProject, importWorker, references } from '../p0/pptx.mjs';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';

const options = { execPath: process.execPath, isPackaged: false };
const publish = (p, dir) => core.publishOfflineBundleDir(p, dir, options);
const root = directory('source');
const { file } = fixture(root, 'shared');
const model = importedProject(await importWorker(file));
const first = p => p.scenes[p.homeSceneId];
const source = p => p.sources[first(p).sourceId];
const bytes = p => fs.readFileSync(source(p).originalPath);
assert.equal(first(model).mediaSlots.length, 2);
assert.equal(references(model).length, 5);
const denied = async (p, dir, reason) => {
  const result = await core.inspectDelivery(p);
  assert.ok(result.blockingCount > 0);
  assert.ok(result.diagnostics.some(d => d.sceneId && d.severity === 'error' && reason.test(d.message)));
  await assert.rejects(publish(p, dir + '/showcase'), reason);
  await assert.rejects(core.publishLightSingleHtml(p, dir + '/light.html'), reason);
  assert.ok(!fs.existsSync(dir + '/showcase') && !fs.existsSync(dir + '/light.html'));
};

test('原稿与可达图元完整，忽略未选素材库、作者备注及旧缓存地址', async () => {
  const p = structuredClone(model);
  const unused = importedProject(await importWorker(file));
  Object.assign(p.sources, unused.sources);
  Object.assign(p.scenes, unused.scenes);
  Object.assign(p.sourceStyles, unused.sourceStyles);
  first(p).playerSlideData.notes = 'author:' + root;
  for (const asset of Object.values(source(p).assets)) asset.cachedFilePath = root;
  const dest = path.join(run, 'good');
  const receipt = await publish(p, dest);
  const manifest = read(dest + '/show/manifest.json');
  assert.match(receipt.summary, /包含原 PPT.*未选/);
  assert.equal(Object.keys(manifest.sources).length, 1);
  assert.deepEqual(Object.keys(manifest.scenes), p.mainOrder);
  assert.ok(!JSON.stringify(manifest).includes(root));
  assert.deepEqual(fs.readFileSync(path.join(dest, source(manifest).originalPath)), bytes(p));
  assert.equal(references(manifest).length, 5);
  assert.equal((await core.inspectDelivery(manifest, { offline: true, baseDir: dest })).blockingCount, 0);
});

const faults = [
  ['空源', s => { s.html = s.html.replace(/(<video\b[^>]*?)src="[^"]*"/g, '$1src=""'); }, /图元 11/],
  ['丢失整组图元', s => { s.html = s.html.replace(/<div class="pp-el pp-media[\s\S]*?<\/div>/g, ''); s.mediaSlots = []; }, /图元 12/],
  ['失效声音', s => { s.mediaSound = { lost: { volume: 0.3 } }; }, /声音设置 lost/],
  ['歧义槽', s => { s.mediaSlots.push({ ...s.mediaSlots[0] }); }, /唯一匹配/],
  ['空海报', s => { s.html = s.html.replace(/poster="[^"]*"/, 'poster=""'); }, /图元 11.*海报/],
  ['未绑定样式', s => { s.css = '.a{background:url("deckstage-media://absent")}'; }, /样式.*absent/],
  ['外部海报', s => { s.mediaSlots[0].posterUrl = 'file:///missing.png'; }, /图元 11.*海报/],
  ['缺失原流摘要', (_s, src) => { delete src.packageHash; }, /原流摘要/],
  ['丢失优化副本', (s, src) => { src.assets[s.mediaSlots[0].assetId].optimizedFilePath = file + '.absent'; }, /优化副本/],
];
for (const [name, change, reason] of faults) test(name + '须在磁盘预检与两种直调发布中拦截', async () => {
  const p = structuredClone(model);
  change(first(p), source(p));
  if (name === '失效声音') assert.throws(() => core.checkSourceMedia(p), reason);
  await denied(p, directory(name), reason);
});

test('深层复用的声音项与弹窗失页分别按内页定位', async () => {
  const p = structuredClone(model);
  const [id, second] = p.mainOrder;
  p.hotspots.h = { hotspotId: 'h', hostSceneId: second, action: { type: 'popup-group', groupId: 'g' },
    rect: { x: 0, y: 0, width: .1, height: .1 } };
  p.popupGroups.g = { groupId: 'g', hotspotId: 'h', name: '演示', items: [{
    itemId: 'popup', label: '资料', cue: { type: 'immediate' }, stageRect: p.hotspots.h.rect,
    pages: [{ pageId: 'one', sceneId: id }, { pageId: 'two', sceneId: id, mediaSound: { lost: { muted: true } } }],
  }] };
  await denied(p, directory('orphan'), /popup\/two.*lost/);
  p.popupGroups.g.items[0].pages[1].sceneId = 'gone';
  await denied(p, directory('deep'), /popup.*内页 two/);
});

test('供稿自导入起已无图片和共享海报，按关系拒绝，不能只检查生成后的标签', async () => {
  const dir = directory('missing-poster');
  const absent = dir + '/absent.pptx';
  execFileSync('python3', ['-IB', '-c', [
    'import zipfile,sys',
    'with zipfile.ZipFile(sys.argv[1]) as z,zipfile.ZipFile(sys.argv[2],"x") as out:',
    ' for name in z.namelist():',
    '  if name!="ppt/media/image1.png": out.writestr(name,z.read(name))',
  ].join('\n'), file, absent]);
  const p = importedProject(await importWorker(absent));
  const errors = core.runPreflightCheck(p).diagnostics.filter(d => d.code === 'MEDIA_UNAVAILABLE');
  assert.deepEqual(new Set(errors.map(d => d.objectId)), new Set(['3','11','12']));
  await denied(p, dir, /图元 11.*海报/);
});

test('轻稿缺图、错源或同名不得改写原件，正常输出解包后为完整原图', async () => {
  const dir = directory('light');
  const input = dir + '/draft.pptx';
  createSyntheticPptx(input, { slideCount: 2, withVideo: false });
  const p = importedProject(await importWorker(input));
  const target = dir + '/first.html';
  await core.publishLightSingleHtml(p, target);
  const html = fs.readFileSync(target, 'utf8');
  assert.doesNotMatch(html, /deckstage-media:|127\.0\.0\.1:|file:\/\//);
  const data = html.match(/data:image\/png;base64,([a-zA-Z0-9=+/]+)/g);
  assert.equal(data.length, 1);
  assert.equal(sha(Buffer.from(data[0].split(',')[1], 'base64')), Object.values(source(p).assets)[0].sha256);
  await assert.rejects(core.publishLightSingleHtml(p, target), /目标已有内容/);
  assert.equal(fs.readFileSync(target, 'utf8'), html);
  fs.renameSync(input, input + '.removed');
  await denied(p, dir, /源 PPTX 文件缺失/);
});

test('清单写完后故障中断不产生可启动残包，重复发布保留上次内容', async () => {
  const dir = directory('failure');
  await publish(model, dir + '/old');
  const old = dir + '/old/show/manifest.json';
  const digest = sha(fs.readFileSync(old));
  await assert.rejects(publish(model, dir + '/old'), /目标已有内容/);
  const write = fsp.writeFile;
  let count = 0;
  try {
    fsp.writeFile = async (dest, ...rest) => {
      if (path.basename(dest) === '放映说明.txt') { count++; throw Error('注入写入故障'); }
      return write(dest, ...rest);
    };
    await assert.rejects(publish(model, dir + '/new'), /注入写入故障/);
  } finally { fsp.writeFile = write; }
  assert.equal(count, 1);
  assert.deepEqual(fs.readdirSync(dir), ['old']);
  assert.equal(sha(fs.readFileSync(old)), digest);
});

test('缺字须显式确认，等待期间更换供稿时禁止沿用上次检查', async () => {
  const dir = directory('font-consent');
  const { file } = fixture(dir, 'font');
  const p = importedProject(await importWorker(file));
  const report = await core.inspectDelivery(p);
  assert.equal(report.blockingCount, 0);
  assert.ok(report.diagnostics.some(d => d.code === 'FONT_SUBSTITUTION' && d.severity === 'warning'));
  await assert.rejects(publish(p, dir + '/rejected'), /尚未确认字体回退/);
  await assert.rejects(core.publishLightSingleHtml(p, dir + '/rejected.html'), /尚未确认字体回退/);
  const before = sha(fs.readFileSync(file));
  const accept = async warnings => {
    assert.ok(warnings.some(d => d.message.includes('DS-Missing-Face-8817')));
    return true;
  };
  await core.publishLightSingleHtml(p, dir + '/confirmed.html', undefined, accept);
  assert.ok(fs.statSync(dir + '/confirmed.html').size > 0);
  await assert.rejects(core.publishOfflineBundleDir(p, dir + '/changed', {
    ...options,
    confirmFonts: async warnings => {
      await accept(warnings);
      fs.renameSync(file, file + '.detached');
      fs.copyFileSync(file + '.detached', file, fs.constants.COPYFILE_EXCL);
      return true;
    },
  }), /确认字体期间供稿发生变化/);
  for (const item of ['rejected', 'rejected.html', 'changed']) assert.ok(!fs.existsSync(dir + '/' + item));
  assert.equal(sha(fs.readFileSync(file)), before);
});
