import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { directory, log, project, read, snapshot, stamp } from '../p0/support.mjs';
import { LibraryStore, RecoveryStore, readProjectFile, saveProjectFile } from './modules.mjs';

const patch = ({ scenes, sources, sourceStyles, ...rest }) => rest;

async function seed(label) {
  const dir = directory(label);
  const store = new RecoveryStore(dir);
  const p = project('A');
  const context = { key: randomUUID() };
  const base = await store.saveBase(p, 'M', context);
  assert.ok(base.ok);
  context.cursor = base.cursor;
  const wal = store.getWalPath(context.key);
  const add = async name => {
    const delta = { ...patch(p), name };
    const reply = await store.saveDelta(delta, 'M', context);
    assert.ok(reply.ok, reply.error);
    context.cursor = reply.cursor;
    return reply.cursor;
  };
  return { dir, store, p, context, wal, add };
}

async function cold(c, name, seq, warn = false) {
  for (let n = 0; n < 2; n++) {
    const result = await new RecoveryStore(c.dir).checkRecovery();
    assert.equal(result.editDraft.projectName, name);
    assert.equal(result.editDraft.cursor.seq, seq);
    assert.equal(result.warnings.length > 0, warn);
    log('重新加载', { dir: c.dir, name, warnings: result.warnings, cursor: result.editDraft.cursor });
  }
}

test('D02.012 断尾归档并继续写完整前缀', async () => {
  const c = await seed('D02.012');
  await c.add('一');
  fs.appendFileSync(c.wal, '{"seq":2,"patch":');
  const damaged = stamp(c.wal);
  await cold(c, '一', 1, true);
  await c.add('二');
  const quarantined = fs.readdirSync(path.dirname(c.wal)).filter(name => name.includes('.isolated.'));
  assert.equal(quarantined.length, 1);
  assert.equal(stamp(path.join(path.dirname(c.wal), quarantined[0])).hash, damaged.hash);
  await cold(c, '二', 2);
});

test('D02.013 同号同修订不同代的旧增量和迟到清理均被拒绝', async () => {
  const c = await seed('D02.013');
  const stale = await c.add('旧态');
  const bytes = fs.readFileSync(c.wal);
  const replacement = await c.store.saveBase({ ...c.p, name: '新态' }, 'M', c.context);
  assert.ok(replacement.ok);
  assert.notEqual(stale.generation, replacement.cursor.generation);
  fs.writeFileSync(c.wal, bytes, { flag: 'wx' });
  await cold(c, '新态', 0, true);
  const reply = await c.store.saveDelta({ ...patch(c.p), name: '迟到' }, 'M', c.context);
  assert.equal(reply.ok, false);
  await assert.rejects(c.store.clearScope('edit', stale));
  await cold(c, '新态', 0, true);
});

test('D02.014 重复、逆序、缺口与异项目日志分别独立判别', async () => {
  const other = await seed('foreign');
  await other.add('外来状态');
  for (const fault of ['duplicate', 'reverse', 'gap', 'foreign', 'tampered']) {
    const c = await seed('D02.014-' + fault);
    for (const n of ['一', '二', '三']) await c.add(n);
    const [a, b, d] = fs.readFileSync(c.wal, 'utf8').trim().split('\n');
    const lines = {
      duplicate: [a, b, b, d, a], reverse: [d, b, a], gap: [a, d],
      foreign: [a, fs.readFileSync(other.wal, 'utf8').trim(), b, d],
      tampered: [a, b.replace('二', '伪改'), d],
    }[fault];
    fs.writeFileSync(c.wal, lines.join('\n') + '\n');
    const gap = ['gap', 'tampered'].includes(fault);
    await cold(c, gap ? '一' : '三', gap ? 1 : 3, gap || fault === 'foreign');
  }
});

test('D02.015 旧单文件编辑和现场可回退，版本失配有告警且不删除', async () => {
  for (const format of ['edit', 'live', 'mismatch', 'corrupt']) {
    const dir = directory('D02.015-' + format);
    const store = new RecoveryStore(dir), p = project('P'), live = snapshot(p);
    const file = store.getLegacyPath();
    if (format === 'mismatch') live.projectRevision++;
    fs.writeFileSync(file, format === 'corrupt' ? '{"project":' : JSON.stringify({
      savedAt: live.savedAt, project: p, playbackSnapshot: format === 'edit' ? null : live,
    }));
    const prior = stamp(file);
    const expected = format === 'live' ? read(file).playbackSnapshot : null;
    const reply = await store.saveBase(project('N'), 'M');
    const result = await new RecoveryStore(dir).checkRecovery();
    log('迁移', { dir, prior, reply, format, warnings: result.warnings });
    if (['corrupt', 'mismatch'].includes(format)) {
      assert.equal(reply.ok, false);
      assert.equal(result.liveShow, null);
      assert.ok(result.warnings.length > 0);
      assert.deepEqual(stamp(file), prior);
      continue;
    }
    assert.ok(reply.ok, reply.error);
    const candidate = result.candidates.find(item => item.projectId === p.projectId);
    assert.equal(candidate.source, format);
    assert.deepEqual(candidate.playbackSnapshot, expected);
    assert.ok(result.candidates.some(item => item.projectId === 'project-N'));
    const backups = fs.readdirSync(dir).filter(name => name.includes('.backup.'));
    assert.equal(backups.length, 1);
    assert.deepEqual(stamp(path.join(dir, backups[0])), prior);
  }
});

test('附加-压实49至51和过期清理', async () => {
  const c = await seed('compact');
  for (let k = 1; k <= 49; k++) await c.add('第' + k + '笔');
  const before = c.context.cursor;
  assert.equal(fs.readFileSync(c.wal, 'utf8').trim().split('\n').length, 49);
  await cold(c, '第49笔', 49);
  const merged = await c.add('第50笔');
  assert.notEqual(merged.generation, before.generation);
  assert.equal(fs.existsSync(c.wal), false);
  await cold(c, '第50笔', 50);
  const next = await c.add('第51笔');
  assert.equal(next.generation, merged.generation);
  assert.equal(read(c.wal).seq, 51);
  await assert.rejects(c.store.clearScope('edit', merged));
  await cold(c, '第51笔', 51);
});

test('附加-原生复制和同号异路径副本各自保持草稿与目标', async () => {
  const dir = directory('twins');
  const library = new LibraryStore(dir), store = new RecoveryStore(dir);
  const original = await library.saveProject(project('A'));
  const duplicate = await library.duplicateProject(original.entry.id);
  const twin = await library.openProject(duplicate.entry.id);
  assert.notEqual(original.binding.projectId, twin.binding.projectId);
  assert.notEqual(original.binding.libraryId, twin.binding.libraryId);
  const file = path.join(dir, '手工副本.deckstage');
  fs.copyFileSync(original.binding.filePath, file);
  const cloned = await readProjectFile(file);
  const before = stamp(original.binding.filePath);
  const held = await store.saveBase({ ...cloned.project, name: '手工' }, 'M',
    { key: randomUUID(), binding: cloned.binding });
  assert.ok(held.ok);
  assert.ok((await store.saveBase({ ...cloned.project, name: '库内' }, 'M',
    { key: randomUUID(), binding: original.binding })).ok);
  const result = await new RecoveryStore(dir).checkRecovery();
  assert.equal(result.candidates.length, 2);
  assert.deepEqual(result.candidates.map(c => c.binding.filePath).sort(), [file, original.binding.filePath].sort());
  await assert.rejects(saveProjectFile(cloned.project, file, original.binding));
  assert.deepEqual(stamp(original.binding.filePath), before);
  assert.equal((await library.saveProject(cloned.project, original.entry.id, cloned.binding)).entry, undefined);
  assert.deepEqual(stamp(original.binding.filePath), before);
  await store.clearScope('edit', held.cursor);
  assert.equal((await store.checkRecovery()).editDraft.projectName, '库内');
});

test('附加-空索引不能覆盖现有库，外部同号换件与并发保存分别拦截', async () => {
  const dir = directory('refuse-unsafe');
  const library = new LibraryStore(dir);
  const p = project('A');
  const saved = await library.saveProject(p);
  const before = stamp(saved.entry.filePath);
  fs.writeFileSync(library.getIndexPath(), '[]');
  const damaged = stamp(library.getIndexPath());
  const blocked = await library.saveProject(project('B'));
  assert.ok(!blocked.entry && blocked.error);
  assert.deepEqual(stamp(library.getIndexPath()), damaged);
  assert.deepEqual(stamp(saved.entry.filePath), before);

  const file = path.join(dir, 'A.deckstage');
  const binding = await saveProjectFile(p, file);
  const twin = path.join(dir, 'twin.deckstage');
  fs.copyFileSync(file, twin);
  fs.renameSync(twin, file);
  const replaced = stamp(file);
  await assert.rejects(saveProjectFile({ ...p, name: '不可写' }, file, binding));
  assert.deepEqual(stamp(file), replaced);
  const current = await readProjectFile(file);
  const writes = await Promise.allSettled(['先到', '后到'].map(name =>
    saveProjectFile({ ...p, name }, file, current.binding)));
  assert.deepEqual(writes.map(item => item.status), ['fulfilled', 'rejected']);
  assert.equal(read(file).name, '先到');
  log('拒绝覆盖', { before, damaged, error: blocked.error, replaced, final: stamp(file) });
});
