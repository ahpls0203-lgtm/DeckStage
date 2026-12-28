import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { directory, log, project, read, sha, snapshot, stamp } from '../p0/support.mjs';

import { withApp } from '../p0/electron.mjs';
import { entry, LibraryStore, RecoveryStore, readProjectFile } from './modules.mjs';
const child = fileURLToPath(new URL('./fault-child.cjs', import.meta.url));
const code = { silent: 'SHORT', space: 'ENOSPC', busy: 'EBUSY', short: 'EIO', sync: 'EIO',
  before: 'SIGKILL', after: 'SIGKILL', middle: 'SIGKILL', backup: 'ENOSPC' };
const faults = ['space', 'busy', 'short', 'sync', 'before', 'after'];
const kinds = ['external', 'project', 'index', 'base', 'wal', 'live', 'cover', 'compact'];
const patch = ({ scenes, sources, sourceStyles, ...data }) => data;
const put = (file, input) => fs.writeFileSync(file, JSON.stringify(input, null, 2), { flag: 'wx' });

async function prepare(label, kind, fault) {
  const dir = directory(label);
  const profile = path.join(dir, 'profile');
  const library = new LibraryStore(profile), store = new RecoveryStore(profile);
  const other = await library.saveProject(project('other'));
  assert.ok(other.entry, other.error);
  const original = read(library.getIndexPath())[0];
  const protectedFiles = [original.filePath, original.coverCachePath, path.join(dir, 'other.deckstage')];
  put(protectedFiles[2], project('other'));
  const old = project('target');
  const next = { ...old, name: label + '-新版本', theme: 'dark' };
  if (!['wal', 'compact'].includes(kind)) {
    next.scenes = { ...old.scenes, M: { ...old.scenes.M, title: label, html: '<div>' + label + '</div>' } };
  }
  const snap = snapshot(old);
  const key = '新建-' + label;
  let id, target, binding;
  if (kind === 'external') {
    target = path.join(dir, 'target.deckstage');
    put(target, old);
    binding = (await readProjectFile(target)).binding;
  } else if (kind === 'live') {
    target = store.getLiveSnapshotPath();
    assert.ok((await store.saveLiveSnapshot(old, snap)).ok);
    assert.ok((await store.saveBase(project('other'), 'M')).ok);
    protectedFiles.push(store.getBasePath());
  } else if (['wal', 'compact', 'base'].includes(kind)) {
    const prev = { ...old, name: '前一基线' };
    assert.ok((await store.saveBase(prev, 'M')).ok);
    for (let i = 1; i <= (kind === 'compact' ? 49 : 1); ++i) {
      const p = kind === 'compact' && i < 49 ? { ...old, name: '日志-' + i } : old;
      const receipt = await store.saveDelta(patch(p), 'M');
      assert.ok(receipt.ok);
      assert.equal(receipt.cursor.seq, i);
    }
    target = kind === 'wal' ? store.getWalPath() : store.getBasePath();
    const other = project('other');
    assert.ok((await store.saveLiveSnapshot(other, snapshot(other))).ok);
    protectedFiles.push(store.getLiveSnapshotPath());
  } else if (kind === 'create') {
    id = 'proj_' + sha(key);
    target = library.getIndexPath();
  } else {
    const saved = await library.saveProject(old);
    assert.ok(saved.entry, saved.error);
    binding = saved.binding;
    id = saved.entry.id;
    target = { project: saved.entry.filePath, index: library.getIndexPath(),
      cover: saved.entry.coverCachePath, journal: path.join(library.getLibraryDir(), '.pending.json') }[kind];
  }
  const config = { profile, kind, fault, target, old, next, snapshot: snap, id, binding, original, key, protectedFiles };
  put(path.join(dir, 'input.json'), config);
  return { dir, ...config };
}

function files(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter(name =>
    name.startsWith('profile/library/') || name.startsWith('profile/deckstage-recovery.') ||
    name.startsWith('profile/deckstage-live-snapshot.') || name.includes('.deckstage') || name === 'input.json')
    .map(name => path.join(dir, name)).filter(f => fs.statSync(f).isFile()).map(f => [path.relative(dir, f), stamp(f)]));
}
function events(dir, mode) {
  return fs.readFileSync(path.join(dir, mode + '.ndjson'), 'utf8').trim().split('\n').map(row => JSON.parse(row));
}
function violations(dir, mode, protectedFiles) {
  return events(dir, mode).filter(event => [event.file, event.dest].some(f => f &&
    protectedFiles.some(p => f === p || f.startsWith(p + '.'))));
}

function call(c, mode, wrong = false) {
  const { dir, protectedFiles, fault } = c;
  const result = spawnSync(process.execPath, [child, entry, mode], { cwd: dir, encoding: 'utf8', timeout: 15000 });
  const trace = events(dir, mode);
  const killed = mode === 'inject' && code[fault] === 'SIGKILL';
  if (killed) assert.equal(result.signal, 'SIGKILL', result.stderr);
  else assert.equal(result.status, 0, result.stderr);
  const hits = trace.filter(line => line.action === '命中');
  if (mode === 'inject') {
    assert.equal(hits.length, 1, '注入命中数异常');
    assert.equal(hits[0].reason, code[fault]);
    if (fault === 'silent') {
      assert.equal(hits[0].bytesWritten, 66);
      assert.ok(hits[0].requested > hits[0].bytesWritten);
    }
    assert.ok(trace.some(e => e.action === 'write' && e.file.startsWith(c.target)) || fault === 'backup');
  } else assert.equal(hits.length, 0);
  const forbidden = violations(dir, mode, protectedFiles);
  if (wrong) assert.equal(forbidden.length, 2);
  else assert.deepEqual(forbidden, []);
  const reply = killed ? null : JSON.parse(result.stdout).reply;
  put(path.join(dir, 'proof-' + mode + '.json'), { pid: result.pid, signal: result.signal, hits, forbidden, reply,
    files: files(dir) });
  log('存储观测', { dir, mode, pid: result.pid, signal: result.signal, hits, error: reply?.error,
    name: reply?.project?.name, ok: reply?.ok, violations: forbidden.length });
  return reply;
}

function compare(reply, expected) {
  assert.ok(Object.hasOwn(reply, 'project'), reply.error);
  if (!expected) return assert.equal(reply.project, null);
  const normalized = p => JSON.parse(JSON.stringify({ ...p, updatedAt: undefined }));
  assert.deepEqual(normalized(reply.project), normalized(expected));
}

async function productRead(c, expected, phase) {
  await withApp(c.dir, async ui => {
    let result;
    if (c.kind === 'external') {
      await ui.select(c.target);
      result = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
    } else if (c.id) {
      result = await ui.page.evaluate(id => window.deckstage.openLibraryProject(id), c.id);
      const row = (await ui.page.evaluate(() => window.deckstage.listLibraryProjects())).find(row => row.id === c.id);
      assert.equal(row.name, expected.name);
      assert.equal(row.firstScene.title, expected.scenes.M.title);
    } else {
      const rec = await ui.page.evaluate(() => window.deckstage.checkRecovery());
      result = c.kind === 'live' ? rec.liveShow : rec.editDraft;
      if (c.kind === 'live') assert.deepEqual(result.playbackSnapshot, JSON.parse(JSON.stringify(c.snapshot)));
    }
    compare(result, expected);
    log('完整载荷冷读', { phase, kind: c.kind, fault: c.fault, pid: ui.pid, name: result.project.name });
  });
}

async function exercise(label, kind, fault) {
  const c = await prepare(label, kind, fault);
  const protectedBefore = c.protectedFiles.map(stamp);
  compare(call(c, 'read-0'), kind === 'create' ? null : c.old);
  const failed = call(c, 'inject');
  if (failed) {
    assert.equal(failed.ok, false);
    assert.match(failed.error, fault === 'silent' ? /写入不完整/ : new RegExp(code[fault]));
  }
  const committed = fault === 'after';
  compare(call(c, 'read-first'), committed ? c.next : c.old);
  const product = label.startsWith('D02.');
  if (product) await productRead(c, committed ? c.next : c.old, '首次冷读');
  const confirmed = committed ? stamp(c.target) : null;
  const reply = call(c, 'retry');
  assert.equal(reply.ok, true, reply.error);
  if (kind === 'create') assert.equal(reply.id, c.id);
  if (committed) {
    assert.deepEqual(stamp(c.target), confirmed, '已提交的重试发生了重复写入');
    assert.deepEqual(events(c.dir, 'retry').filter(e => e.action === 'write'), []);
  }
  if (product) {
    await productRead(c, c.next, '重试后第一次');
    await productRead(c, c.next, '重试后第二次');
  }
  compare(call(c, 'read-cold-1'), c.next);
  compare(call(c, 'read-cold-2'), c.next);
  assert.deepEqual(c.protectedFiles.map(stamp), protectedBefore);
  assert.deepEqual(fs.readdirSync(path.join(c.profile, 'library')).filter(n => n.startsWith('.') && !n.includes('.tmp')), []);
  if (c.id) assert.equal(read(path.join(c.profile, 'library/index.json')).length, 2);
}

for (const [group, kind] of kinds.entries()) {
  for (const [offset, fault] of faults.entries()) {
    const label = group < 6 ? 'D02.' + String(17 + 6 * group + offset).padStart(3, '0') : '附加-' + kind + '-' + fault;
    test(label + ' ' + kind + ' ' + fault, async () => exercise(label, kind, fault));
  }
}
for (const [kind, fault] of [['wal', 'silent'], ['project', 'middle'], ['cover', 'middle'], ['cover', 'backup'],
  ['project', 'backup'], ['journal', 'space'], ['create', 'after']]) {
  const label = '附加-' + kind + '-' + fault;
  test(label, async () => exercise(label, kind, fault));
}
test('附加-仪器抓到故意错写和复原', async () => {
  const c = await prepare('wrong', 'external', 'control');
  const before = stamp(c.protectedFiles[0]);
  assert.ok(call(c, 'control', true).ok);
  assert.equal(stamp(c.protectedFiles[0]).hash, before.hash);
});
test('附加-第二进程不可把活跃事务当作中断回滚', async () => {
  const c = await prepare('concurrent', 'project', 'wait');
  const writer = spawn(process.execPath, [child, entry, 'inject'], { cwd: c.dir });
  const end = once(writer, 'exit');
  try {
    for (let i = 0; i < 300 && !fs.existsSync(path.join(c.dir, 'writing')); i++) await pause(10);
    assert.equal(Number(fs.readFileSync(path.join(c.dir, 'writing'))), writer.pid);
    const midway = files(c.dir);
    const reply = call(c, 'read-busy');
    assert.match(reply.error, /正在保存/);
    assert.deepEqual(files(c.dir), midway);
  } finally {
    put(path.join(c.dir, 'resume'), true);
    assert.deepEqual(await end, [0, null]);
  }
  compare(call(c, 'read-end'), c.next);
});
