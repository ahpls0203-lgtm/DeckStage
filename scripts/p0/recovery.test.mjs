import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { core, corePath, directory, log, project, read, snapshot, stamp } from './support.mjs';

const child = fileURLToPath(new URL('./fault-child.cjs', import.meta.url));
const last = { id: 'project-A', revision: 2, name: '已确认增量', scene: 'A-M' };
const next = { id: 'project-A', revision: 3, name: '换代工程', scene: '换代新页' };
const cases = [
  ['clean', '对照 · 正常完成换代', next],
  ['before', '临时文件同步完、换名前中断', last],
  ['after', '基线换名后、删除旧日志前中断', next],
  ['disk', '临时文件部分写入后 ENOSPC', last],
  ['lock', '目标换名遭遇 EBUSY', last],
  ['unlink', '换名后清理日志遭遇 EACCES', next],
  ['tail', '断尾的日志仍可读出已确认行', last],
  ['repair', '断尾后追加并冷开', { ...last, revision: 4, name: '再次确认' }],
  ['same-id', '显式注入 · 同编号旧日志重现', next],
  ['undo-branch', '撤销再改同修订号，换名后中断', { ...next, revision: 2 }],
];
for (const [fault, name, expected] of cases) {
  test('D02 ' + name, () => {
    const dir = directory(fault);
    const first = project('A');
    const old = core.commitHistory(core.createHistory(first), { ...first, name: last.name }, '旧增量');
    const { scenes, sources, sourceStyles, ...delta } = old.present;
    const editFrom = fault === 'undo-branch' ? core.undoHistory(old) : old;
    const newer = core.commitHistory(editFrom, { ...editFrom.present, name: next.name,
      scenes: { ...scenes, M: { ...scenes.M, title: next.scene } } }, '另一次编辑').present;
    if (fault === 'undo-branch') {
      assert.equal(newer.activeRevision, delta.activeRevision);
      assert.equal(newer.projectId, delta.projectId);
      assert.notEqual(newer.name, delta.name);
      log('同编号同修订', { id: newer.projectId, revision: newer.activeRevision,
        old: [delta.name, scenes.M.title], newer: [newer.name, newer.scenes.M.title] });
    }
    fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify({ first, delta, next: newer }));
    const runChild = mode => spawnSync(process.execPath, [child, corePath, mode],
      { cwd: dir, timeout: 10000, encoding: 'utf8' });
    const writer = runChild(fault);
    const killed = ['before', 'after', 'undo-branch'].includes(fault);
    if (killed) assert.equal(writer.signal, 'SIGKILL', writer.stderr);
    else assert.equal(writer.status, 0, writer.stderr);
    const marker = read(path.join(dir, 'fault.json'));
    assert.equal(marker.fault, fault);
    const reader = runChild('read');
    assert.equal(reader.status, 0, reader.stderr);
    const { pid, ...result } = JSON.parse(reader.stdout);
    const reply = killed ? undefined : JSON.parse(writer.stdout).reply;
    log('故障与冷开', { dir, marker, writer: writer.signal, reply, reader: pid, result, expected });
    assert.notEqual(pid, marker.pid);
    if (marker.code) assert.equal(reply.ok, false);
    if (marker.complete || fault === 'repair') assert.equal(reply.ok, true);
    assert.deepEqual(result, expected, '恢复内容必须属于同一代，不能把旧增量拼到新基线上');
  });
}

for (const block of [false, true]) {
  test('D02 迁移旧现场 · ' + (block ? '落盘受阻不得删除旧记录' : '对照 · 正常迁移'), async () => {
    const dir = directory(block ? 'legacy-busy' : 'legacy');
    const store = new core.RecoveryStore(dir);
    const p = project('C');
    const live = snapshot(p);
    const legacy = store.getLegacyPath();
    fs.writeFileSync(legacy, JSON.stringify({
      project: p, savedAt: live.savedAt, playbackSnapshot: live, lastMainSceneId: 'Z',
    }));
    const expected = read(legacy).playbackSnapshot;
    assert.equal(expected.currentMainSceneId, 'Z');
    const old = stamp(legacy);
    assert.equal((await store.checkRecovery()).liveShow?.projectId, p.projectId);
    // 在真实目录制造无法按文件打开的临时目标，仅阻断迁移的现场写入。
    if (block) fs.mkdirSync(store.getLiveSnapshotPath() + '.tmp');
    const reply = await store.saveBase(project('A'), 'M');
    const reread = await new core.RecoveryStore(dir).checkRecovery();
    const remaining = fs.existsSync(legacy) ? stamp(legacy) : null;
    const migrated = fs.existsSync(store.getLiveSnapshotPath());
    log('迁移回读', { dir, block, reply, old, remaining, migrated,
      edit: reread.editDraft?.projectId, live: reread.liveShow?.projectId });
    if (block && !migrated) assert.deepEqual(remaining, old, '迁移落盘失败后旧记录被删除');
    else {
      assert.equal(reply.ok, true);
      assert.equal(reread.editDraft?.projectId, 'project-A');
      assert.equal(migrated, true);
    }
    assert.equal(reread.liveShow?.projectId, 'project-C');
    assert.deepEqual(reread.liveShow.playbackSnapshot, expected);
  });
}

for (const fault of ['clean', 'truncated', 'wrong-type', 'EIO']) {
  const label = { clean: '对照 · 正常新增', truncated: '断尾', 'wrong-type': '非数组', EIO: '读取 EIO' }[fault];
  test('D02 项目库索引 · ' + label, async () => {
    const dir = directory('index-' + fault);
    const lib = new core.LibraryStore(dir);
    const a = await lib.saveProject(project('A'));
    assert.ok(a.entry, a.error);
    const index = lib.getIndexPath();
    const prior = fs.readFileSync(index);
    assert.equal(read(index)[0].id, a.entry.id);
    fs.writeFileSync(path.join(dir, 'initial.json'), prior);
    if (fault === 'truncated') fs.writeFileSync(index, prior.subarray(0, -1));
    if (fault === 'wrong-type') fs.writeFileSync(index, '{"entries":' + prior.toString() + '}');
    const contents = () => Object.fromEntries(fs.readdirSync(lib.getLibraryDir(), { recursive: true })
      .map(f => path.join(lib.getLibraryDir(), f)).filter(f => fs.statSync(f).isFile())
      .map(f => [path.relative(dir, f), stamp(f)]));
    const before = contents();
    const realRead = fs.promises.readFile;
    let injections = 0;
    if (fault === 'EIO') {
      fs.promises.readFile = async (file, ...args) => {
        if (file !== index) return realRead(file, ...args);
        injections++;
        throw Object.assign(Error('隔离注入 EIO'), { code: 'EIO' });
      };
    }
    let reply;
    try { reply = await lib.saveProject(project('B')); }
    catch (e) { reply = { error: e.message }; }
    finally { fs.promises.readFile = realRead; }
    const after = contents();
    let rows;
    try { rows = (await new core.LibraryStore(dir).readIndex()).map(row => row.id); }
    catch { rows = null; }
    log('索引回读', { dir, fault, injections, old: a.entry.id, saved: reply.entry?.id,
      error: reply.error, rows, before, after });
    if (fault === 'EIO') assert.ok(injections > 0, '索引错误未命中');
    if (fault === 'clean') {
      assert.ok(reply.entry, reply.error);
      assert.deepEqual(rows.sort(), [a.entry.id, reply.entry.id].sort());
    } else {
      assert.deepEqual(after, before, '读错后按空库写入，原索引或库文件改变');
      assert.ok(reply.error && !reply.entry, '未明确报错');
    }
  });
}
