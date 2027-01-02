import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';
import { core, directory, log, read, sha } from '../p0/support.mjs';
import { importedProject, importWorker, probe, references } from '../p0/pptx.mjs';
import { withApp, paired, clone, confirm, openEditor, preview, reopen, save, status } from './ui.mjs';

const maker = fileURLToPath(new URL('./variants.py', import.meta.url));
const options = { isPackaged: false, execPath: process.execPath };
const stageRect = { x: 0.13, y: 0.21, width: 0.31, height: 0.37 };
const hash = file => sha(fs.readFileSync(file));

async function setup(name) {
  const dir = directory(name);
  createSyntheticPptx(path.join(dir, 'seed.pptx'), { prefix: 'Seed', slideCount: 4, withVideo: true });
  execFileSync('python3', ['-I', '-B', maker], { cwd: dir });
  const input = name => path.join(dir, name, '同名.pptx');
  const base = importedProject(await importWorker(input('old')));
  const [a,b,c] = base.mainOrder;
  const id = base.scenes[a].sourceId;
  const s = base.scenes[a];
  const anchor = s.elementAnchors.find(a => a.elementId === '2');
  assert.equal(anchor.creationId, '9001');
  assert.equal(s.identity.creationId, '7801');
  assert.equal(s.identity.slideId, '256');
  base.mainOrder = [c, a, b];
  s.transition = 'wipe';
  const rect = { x: anchor.rect.x + anchor.rect.width / 4, y: anchor.rect.y,
    width: anchor.rect.width / 3, height: anchor.rect.height / 2 };
  base.hotspots.follow = { hotspotId: 'follow', label: '标题框', hostSceneId: a, anchorMode: 'element',
    anchorRef: core.bindElement(rect, anchor), rect, action: { type: 'popup-group', groupId: 'g' } };
  base.popupGroups.g = { groupId: 'g', hotspotId: 'follow', items: [{ itemId: 'item', sceneId: c, stageRect }] };
  const p = core.DeckProjectSchema.parse(base);
  const file = path.join(dir, 'original.deckstage');
  fs.writeFileSync(file, JSON.stringify(p), { flag: 'wx' });
  const incoming = key => importWorker(input(key), id);
  return { dir, id, a, b, c, p: read(file), file, input, incoming };
}
function mapped(p, source, choices) {
  const plan = core.buildSourceUpdatePlan(p, source.source.sourceId, source.scenes, choices);
  return { plan, updated: core.applySourceUpdatePlan(p, source.source, source.scenes, plan, source.css) };
}

test('D03.007–008 实包增删与手排，跟随按相对框，删除关系保留拦截，素材不进主流程', async () => {
  const { p, a,b,c, id, incoming } = await setup('routes');
  p.hotspots.go = { hotspotId: 'go', hostSceneId: c, rect: stageRect, anchorMode: 'fixed',
    action: { type: 'nav-goto', targetSceneId: b }, disabled: false, label: '保留导航' };
  p.hotspots.cross = { ...p.hotspots.go, hotspotId: 'cross', action: { type: 'popup-group', groupId: 'other' } };
  p.popupGroups.other = { groupId: 'other', hotspotId: 'cross', items: [{
    ...p.popupGroups.g.items[0], itemId: 'nested', pages: [{ pageId:'p1', sceneId: c }, { pageId:'p2', sceneId: b }],
  }] };
  const next = await incoming('edit');
  const old = structuredClone(p);
  const { plan, updated } = mapped(p, next, { append: false });
  log('增删、编辑和手排', { matches: plan.slideMatches, summary: plan.summary, hotspots: plan.hotspotPreviews });
  assert.deepEqual(plan.slideMatches.map(m => m.newSlideIndex), [1,null,0]);
  assert.deepEqual(plan.addedSlideIndices, [2]);
  assert.equal(plan.summary.modified, 1);
  assert.equal(plan.summary.moved, 2);
  assert.equal(plan.summary.hotspotsNeedConfirm, 2);
  assert.equal(plan.summary.followedElements, 1);
  assert.equal(updated.scenes[a].transition, 'wipe');
  assert.equal(updated.scenes[a].identity.slideId, '256');
  assert.deepEqual(updated.scenes[a].mediaSlots.map(m => m.slotId), p.scenes[a].mediaSlots.map(m => m.slotId));
  assert.deepEqual(updated.mainOrder, [c,a,b]);
  assert.deepEqual(updated.popupGroups.g.items[0].stageRect, stageRect);
  const rect = updated.hotspots.follow.rect;
  assert.ok(Math.abs(rect.x - p.hotspots.follow.rect.x - 96 / p.scenes[a].width) < 1e-5);
  assert.deepEqual(updated.hotspots.go.action, p.hotspots.go.action);
  for (const hotspotId of ['go','cross']) assert.ok(core.runPreflightCheck(updated).diagnostics
    .some(d => d.hotspotId === hotspotId && d.severity === 'error' && d.code === 'HOTSPOT_TOMBSTONE'));
  assert.deepEqual(p, old);
  const append = mapped(p, next, { append: true, anchors: { go: 'keep', cross: 'disable' } }).updated;
  assert.deepEqual(append.mainOrder, [c,a,b,next.scenes[2].sceneId]);
  assert.ok(append.hotspots.cross.disabled && !append.hotspots.go.tombstoneReason);
  p.sources[id].role = 'material';
  assert.deepEqual(mapped(p, next, { append: true }).updated.mainOrder, [c,a,b]);
  const changed = structuredClone(next);
  Object.assign(changed.scenes[1].mediaSlots[0], { muted: true, volume: 0.28 });
  const slot = mapped(p, changed).updated.scenes[a].mediaSlots[0];
  assert.equal(slot.muted, true);
  assert.equal(slot.volume, 0.28);
});

test('D03.008 重画同名同编号元素须显式处理，重绑、固定、禁用相互独立', async () => {
  const { p,a,incoming } = await setup('rebinding');
  const next = await incoming('redraw');
  const trial = mapped(p, next);
  assert.equal(trial.plan.summary.hotspotsNeedConfirm, 1);
  assert.ok(trial.updated.hotspots.follow.tombstoneReason);
  const i = next.scenes[1].elementAnchors.findIndex(anchor => anchor.creationId === '9011');
  assert.ok(i >= 0);
  const bind = mapped(p,next,{ anchors: { follow:i } }).updated;
  assert.equal(bind.hotspots.follow.anchorRef.creationId, '9011');
  assert.equal(bind.hotspots.follow.hostSceneId,a);
  const fixed = mapped(p,next,{ anchors: { follow:'fixed' } }).updated;
  assert.equal(fixed.hotspots.follow.anchorMode,'fixed');
  assert.deepEqual(fixed.hotspots.follow.rect,p.hotspots.follow.rect);
  assert.equal(mapped(p,next,{ anchors:{ follow:'disable' } }).updated.hotspots.follow.disabled,true);
});

test('D03.009 / D07.004 克隆原流变动保留旧来源，旧件缺失拒发，不能套新版偏移', async () => {
  const { dir, p,a,id,input,incoming } = await setup('different');
  const { project, clonedSceneId } = core.cloneSceneToMainFlow(p, a);
  const next = await incoming('changed');
  const { updated } = mapped(project, next);
  const oldId = updated.scenes[clonedSceneId].sourceId;
  assert.notEqual(oldId, id);
  const slot = updated.scenes[clonedSceneId].mediaSlots[0];
  const latest = updated.scenes[a].mediaSlots[0];
  const previous = updated.sources[oldId].assets[slot.assetId];
  assert.equal(previous.sha256, p.sources[id].assets[slot.assetId].sha256);
  assert.notEqual(previous.sha256, updated.sources[id].assets[latest.assetId].sha256);
  assert.equal(updated.sources[oldId].originalPath, input('old'));
  await core.publishOfflineBundleDir(updated, path.join(dir, 'both'), options);
  const published = read(path.join(dir,'both/show/manifest.json'));
  assert.equal(Object.keys(published.sources).length, 2);
  for (const src of Object.values(published.sources)) assert.equal(src.packageHash, hash(path.join(dir,'both',src.originalPath)));
  fs.renameSync(input('old'), input('old')+'.missing');
  await assert.rejects(core.publishOfflineBundleDir(updated, path.join(dir, 'missing'), options), /源 PPTX 文件缺失/);
  assert.equal(fs.existsSync(path.join(dir, 'missing/show/manifest.json')), false);
});

test('D03.011 取消、确认、撤销、重做与保存回读不混代', async () => {
  const { dir, file, input, p, a, id } = await setup('undo');
  const initial = hash(file);
  await withApp(dir, async ui => {
    await openEditor(ui, file);
    assert.deepEqual(await preview(ui,input('edit')), [2,1,2,1,1,0]);
    await ui.page.getByRole('dialog').getByText('取消', { exact:true }).click();
    await status(ui,'已保存');
    assert.equal(hash(file),initial);
    await preview(ui,input('edit'));
    await ui.page.getByRole('checkbox', { name:/将主稿新增/ }).check();
    await confirm(ui);
    assert.equal(hash(file),initial);
    const next = await save(ui,file);
    assert.equal(next.mainOrder.length,4);
    assert.equal(next.sources[id].packageHash,hash(input('edit')));
    assert.notDeepEqual(next.hotspots.follow.rect,p.hotspots.follow.rect);
    assert.deepEqual(next.popupGroups.g.items[0].stageRect,stageRect);
    await ui.page.locator('button[title^="撤销 ("]').click();
    await status(ui,'未保存变更');
    const back = await save(ui,file);
    for (const key of ['mainOrder','hotspots','popupGroups','sourceStyles']) assert.deepEqual(back[key], p[key]);
    assert.equal(back.sources[id].revisionId,p.sources[id].revisionId);
    assert.equal(back.scenes[a].html,p.scenes[a].html);
    await ui.page.locator('button[title^="重做 ("]').click();
    await status(ui,'未保存变更');
    const again = await save(ui,file);
    for (const key of ['sources','scenes','hotspots','mainOrder','popupGroups','sourceStyles']) assert.deepEqual(again[key],next[key]);
    const opened = await reopen(ui,file);
    const cold = await probe(opened,'重做后读盘');
    assert.ok(cold.refs > 0 && cold.refs === cold.read && cold.slots === cold.linked);
  });
});

for (const point of ['before','after']) test('D03.011 实窗落盘换名前后中断 ' + point, async () => {
  const {withApp,finish} = paired();
  const { dir,file,input,p,a,id } = await setup(point);
  const initial = hash(file);
  const marker = path.join(dir,'hit');
  await withApp(dir, async ui => {
    await openEditor(ui, file);
    await preview(ui, input('edit'));
    await confirm(ui);
    await ui.app.evaluate((_, { file, marker, point }) => {
      const fs = process.getBuiltinModule('fs');
      const rename = fs.promises.rename;
      fs.promises.rename = async (from, dest) => {
        if (dest !== file) return rename(from,dest);
        if (point === 'after') await rename(from,dest);
        fs.writeFileSync(marker, JSON.stringify({ pid:process.pid, point, dest, from, temporary:fs.existsSync(from) }), {flag:'wx'});
        await new Promise(() => {});
      };
    }, { file, marker, point });
    await ui.button('保存').click();
    for (let i=0; i<200 && !fs.existsSync(marker); i++) await ui.page.waitForTimeout(20);
    const hit = read(marker);
    assert.equal(hit.pid,ui.pid);
    assert.equal(hit.temporary,point === 'before');
    log('换名故障命中',hit);
    await ui.stop(true);
  });
  assert.equal(hash(file) === initial, point === 'before');
  const disk = read(file);
  const src = disk.sources[id];
  const expected = input(point === 'before' ? 'old' : 'edit');
  assert.equal(src.packageHash, hash(expected));
  assert.equal(src.originalPath, expected);
  assert.equal(disk.scenes[a].identity.originalSlideNumber, point === 'before' ? 1 : 2);
  assert.deepEqual(disk.popupGroups.g.items[0].stageRect, stageRect);
  assert.equal(disk.hotspots.follow.rect.x === p.hotspots.follow.rect.x, point === 'before');
  assert.ok(references(disk).length > 0 && references(disk).every(r => src.assets[r.id]));
  const cold = directory(point + '-cold');
  const copy = path.join(cold,'copy.deckstage');
  clone(file, copy);
  await withApp(cold, async ui => {
    const opened = await reopen(ui,copy);
    const info = await probe(opened, point + ' 中断后新进程');
    assert.ok(info.refs === info.read && info.linked === info.slots && info.slots > 0);
  });
  await finish();
});

test('D03.011 预览取消撤销暂存地址，文件原位等长替换、伪旧目录与无旧件均拦截', async () => {
  const { dir, file, p, id, input } = await setup('stale');
  await withApp(dir, async ui => {
    const original = await reopen(ui,file);
    await ui.select(input('edit'));
    const prepare = () => ui.page.evaluate(({original,id}) => window.deckstage.prepareSourceUpdate(original,id), { original,id });
    const finish = (rev, ok) => ui.page.evaluate(({ rev, ok }) => window.deckstage.finishSourceUpdate(rev,ok),{ rev,ok });
    const first = await prepare();
    const url = references({scenes:first.newScenes}).find(r => r.id.endsWith('.mp4')).url;
    const request = async u => {
      const r = await fetch(u,{headers:{ Range:'bytes=0-7' }});
      await r.arrayBuffer();
      return r.status;
    };
    assert.equal(await request(url),206);
    assert.ok((await finish(first.newSource.revisionId, false)).ok);
    assert.equal(await request(url),404);
    const again = await prepare();
    assert.ok(!(await finish(first.newSource.revisionId, true)).ok);
    const asset = Object.values(again.newSource.assets).find(a => a.partPath.endsWith('.mp4'));
    const corrupt = input('edit');
    const oldStat = fs.statSync(corrupt);
    const bytes = fs.readFileSync(corrupt);
    bytes[asset.dataOffset + 80] ^= 1;
    fs.writeFileSync(corrupt,bytes);
    fs.utimesSync(corrupt, oldStat.atime,oldStat.mtime);
    const index = await core.indexPptxZip(corrupt);
    assert.equal(index.entries.get(asset.partPath).crc32,asset.crc32);
    assert.equal(index.fileSize,oldStat.size);
    assert.notEqual(hash(corrupt),again.newSource.packageHash);
    const reply = await finish(again.newSource.revisionId, true);
    log('同路径同长度中央目录未改但原流已改', { reply, crc32:asset.crc32, size:oldStat.size, offset:asset.dataOffset + 80 });
    assert.equal(reply.ok,false);
    assert.match(reply.error,/媒体原流校验失败/);
    assert.equal(await request(references({scenes:again.newScenes}).find(r => r.id.endsWith('.mp4')).url),404);
    assert.equal(await request(references(original).find(r => r.id.endsWith('.mp4')).url),206);
    await assert.rejects(importWorker(corrupt,id), /媒体原流校验失败/);
    const unverified = structuredClone(p);
    delete unverified.sources[id].packageHash;
    for (const a of Object.values(unverified.sources[id].assets)) delete a.sha256;
    await ui.select(input('changed'));
    const result = await ui.page.evaluate(({unverified,id}) =>
      window.deckstage.prepareSourceUpdate(unverified,id),{ unverified,id });
    assert.match(result.error, /旧源稿/);
    // 写回磁盘再打开也不能把新工程删掉的凭据当作历史格式补齐。
    const stripped = path.join(dir, '缺少原流凭据.deckstage');
    fs.writeFileSync(stripped, JSON.stringify(unverified), { flag: 'wx' });
    await ui.select(stripped);
    const reopened = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
    assert.deepEqual(reopened.missingSources.map(s => s.sourceId), [id]);
    assert.ok(Object.values(reopened.project.sources[id].assets).every(a => !a.sha256));
  });
});

test('D03.012 无热区媒体引用缺失，禁止写出内容目录和错误清单', async () => {
  const { dir,p,a,id } = await setup('blocked');
  p.hotspots = {}; p.popupGroups = {};
  const assetId = p.scenes[a].mediaSlots[0].assetId;
  delete p.sources[id].assets[assetId];
  const report = core.runPreflightCheck(p);
  assert.ok(report.diagnostics.some(d => d.sceneId === a && d.assetId === assetId && d.objectId === '11' && d.severity === 'error'));
  const target = path.join(dir,'denied');
  await assert.rejects(core.publishOfflineBundleDir(p,target,options),/图元 11/);
  assert.equal(fs.existsSync(path.join(target,'show/manifest.json')),false);
});

test('D03.008 组合旋转 90 度后子图元和局部热区均按舞台坐标变换', async () => {
  const { input } = await setup('rotation');
  const p = importedProject(await importWorker(input('group')));
  const old = p.scenes[p.homeSceneId];
  const anchor = old.elementAnchors.find(a => a.elementId === '2');
  assert.ok(anchor && old.elementAnchors.some(a => a.elementId === '86'));
  const px = r => [r.x * old.width, r.y * old.height, r.width * old.width, r.height * old.height].map(Math.round);
  assert.deepEqual(px(anchor.rect), [180,120,96,48]);
  const rect = { ...anchor.rect, width: anchor.rect.width / 2, height: anchor.rect.height / 2 };
  p.hotspots.group = { hotspotId:'group', hostSceneId:old.sceneId, action:{type:'nav-next'}, label:'组合跟随',
    anchorMode:'element', anchorRef:core.bindElement(rect,anchor), rect, disabled:false };
  const next = await importWorker(input('rotated'),old.sourceId);
  const { plan,updated } = mapped(p,next);
  const target = next.scenes[0].elementAnchors.find(a => a.elementId === '2');
  log('旋转坐标', { before:px(rect), element:px(target.rect), after:px(updated.hotspots.group.rect) });
  assert.deepEqual(px(target.rect), [372,72,48,96]);
  assert.equal(plan.summary.followedElements,1);
  assert.deepEqual(px(updated.hotspots.group.rect), [396,72,24,48]);
});

test('D03.009 真实重复页保持单列歧义，明确选择后释放另一个候选仅进素材池', async () => {
  const { dir,file,input,p,b } = await setup('choose');
  await withApp(dir, async ui => {
    await openEditor(ui,file);
    assert.deepEqual(await preview(ui,input('duplicates')), [2,0,0,0,0,1]);
    const dialog = ui.page.getByRole('dialog');
    assert.ok(await ui.button('确认应用更新').isDisabled());
    await dialog.getByRole('combobox').selectOption('3');
    assert.equal(await dialog.locator('.ds-update-stats strong').nth(1).textContent(),'1');
    await confirm(ui);
    const disk = await save(ui,file);
    assert.deepEqual(disk.mainOrder,p.mainOrder);
    assert.equal(Object.keys(disk.scenes).length,4);
    assert.equal(disk.scenes[b].identity.originalSlideNumber,4);
  });
});

test('D03.011 同源原地替换与等长度坏缓存不能冒充原流', async () => {
  const { dir,input } = await setup('cache');
  const src = input('old');
  const p = importedProject(await importWorker(src));
  const source = Object.values(p.sources)[0];
  const video = Object.values(source.assets).find(a => a.partPath.endsWith('.mp4'));
  const api = new core.LocalAssetServer(path.join(dir,'asset-cache'));
  await api.start();
  try {
    api.registerAssets(src,source.assets);
    const url = api.getMediaUrl(video.assetId);
    const before = await fetch(url);
    assert.equal(sha(Buffer.from(await before.arrayBuffer())),video.sha256);
    const bytes = fs.readFileSync(src);
    bytes[video.dataOffset + 10] ^= 1;
    fs.writeFileSync(src,bytes);
    const response = await fetch(url,{headers:{Range:'bytes=0-50'}});
    assert.ok(response.status >= 400);
    await response.arrayBuffer();
    log('原位替换后拒绝使用旧偏移', { status:response.status });
    const deflated = path.join(dir,'deflate.pptx');
    execFileSync('python3',['-I','-B','-c',
      'import sys,zipfile as z\nwith z.ZipFile(sys.argv[1]) as a,z.ZipFile(sys.argv[2],"x",compression=z.ZIP_DEFLATED) as b:\n for n in a.namelist():b.writestr(n,a.read(n))',
      input('edit'),deflated]);
    const packed = await importWorker(deflated);
    const media = Object.values(packed.source.assets).find(a => a.partPath.endsWith('.mp4'));
    assert.equal(media.compressionMethod,8);
    const cache = path.join(dir,'asset-cache','media',media.sha256 + '-' + media.uncompressedSize + '.mp4');
    fs.writeFileSync(cache,Buffer.alloc(media.uncompressedSize),{flag:'wx'});
    assert.notEqual(hash(cache),media.sha256);
    api.registerAssets(deflated,packed.source.assets);
    const restored = await fetch(api.getMediaUrl(media.assetId));
    assert.equal(sha(Buffer.from(await restored.arrayBuffer())),media.sha256);
    assert.equal(hash(cache),media.sha256);
    log('等长坏缓存按原流重建', { bytes:media.uncompressedSize, sha:media.sha256 });
  } finally { await api.stop(); }
});
