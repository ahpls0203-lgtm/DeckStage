import storage from '../storage/session.cjs';
storage.guard();
// 独立于原 62 项门禁。固定公开的 64 个编号及附加反例，禁止空跑、漏跑和跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scripts = ['desktop', 'integrity', 'storage'].map(name => 'scripts/save-recovery/' + name + '.test.mjs');
const fixed = [12, 52].flatMap((size, i) => Array.from({ length: size },
  (_, j) => 'D0' + (i + 1) + '.' + String(j + 1).padStart(3, '0')));
const failures = ['space', 'busy', 'short', 'sync', 'before', 'after'];
const extra = [
  ...['cover', 'compact'].flatMap(kind => failures.map(fault => kind + '-' + fault)),
  'wal-silent', 'project-middle', 'cover-middle', 'cover-backup', 'project-backup', 'journal-space', 'create-after',
  '仪器抓到故意错写和复原', '第二进程不可把活跃事务当作中断回滚',
  '空索引不能覆盖现有库，外部同号换件与并发保存分别拦截',
  '压实49至51和过期清理', '原生复制和同号异路径副本各自保持草稿与目标',
  '静默短写', 'D02.044', 'D02.047', 'D02.048', 'D02.049', 'D02.050',
  '新建提交后应答前中断，恢复重试不产生第二个项目', '编辑进程独占且同一资料区仍可独立离线放映',
].map(s => '附加-' + s);
const expected = [...fixed, ...extra].sort();
assert.equal(fixed.length, 64);
assert.equal(new Set(expected).size, 96);
const hash = text => createHash('sha256').update(text).digest('hex');
function sources() {
  const dir = path.join(root, 'scripts/save-recovery');
  const names = fs.readdirSync(dir);
  assert.deepEqual(names.filter(n => n.endsWith('.test.mjs')).sort(), scripts.map(s => path.basename(s)));
  return Object.fromEntries(names.map(n => [n, hash(fs.readFileSync(path.join(dir, n)))]));
}

function check(tap) {
  assert.match(tap, /^TAP version 13\n/);
  assert.match(tap, /# duration_ms [\d.]+\n$/);
  assert.doesNotMatch(tap, /# (?:SKIP|TODO)\b|^Bail out!|^# .*"event":"界面异常"|^not ok /m);
  const cases = [...tap.matchAll(/^ok (\d+) - ([^ \n]+)/gm)];
  cases.forEach((row, i) => assert.equal(Number(row[1]), i + 1));
  const members = cases.map(row => row[2]);
  assert.deepEqual([...members].sort(), expected);
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const count = ['tests', 'pass'].includes(key) ? members.length : 0;
    assert.deepEqual(tap.match(new RegExp('^# ' + key + ' .*$', 'gm')), ['# ' + key + ' ' + count]);
  }
  assert.deepEqual(tap.match(/^1\.\.\d+$/gm), ['1..' + members.length]);
  const evidence = tap.split('\n').filter(s => s.startsWith('# {"event":')).map(s => JSON.parse(s.slice(2)));
  const cold = evidence.filter(e => e.event === '完整载荷冷读');
  const matrix = evidence.filter(e => e.event === '存储观测' && e.mode === 'inject' &&
    /^D02\.\d+$/.test(path.basename(e.dir)));
  assert.equal(matrix.length, 36);
  assert.equal(cold.length, 108);
  for (const [n, label] of fixed.slice(-36).entries()) {
    const kind = ['external', 'project', 'index', 'base', 'wal', 'live'][Math.floor(n / 6)];
    const fault = failures[n % 6];
    const hits = matrix.filter(e => path.basename(e.dir) === label);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].hits.length, 1);
    assert.equal(hits[0].violations, 0);
    const reads = cold.filter(e => e.kind === kind && e.fault === fault);
    assert.equal(new Set(reads.map(e => e.pid)).size, 3);
    assert.deepEqual(reads.map(e => e.phase), ['首次冷读', '重试后第一次', '重试后第二次']);
  }
  const silent = evidence.find(e => e.event === '自动保存故障' && e.hit.reason === 'SHORT');
  assert.ok(silent && silent.hit.size === 66 && silent.hit.requested > silent.hit.size &&
    silent.reply.ok === false && silent.retry.ok === true);
  return { members, matrix: matrix.length, cold: cold.length, silent };
}
const area = fs.realpathSync(process.env.DS_VERIFY_DIR);
const dist = fs.realpathSync(process.env.DS_VERIFY_DIST);
assert.ok(!area.startsWith(root) && !dist.startsWith(root), '需要隔离资料与隔离构建');
const dir = fs.mkdtempSync(path.join(area, 'save-gate-'));
const before = sources();
const args = ['--test', '--test-concurrency=1', '--test-reporter=tap', ...scripts];
const write = (file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2), { flag: 'wx' });
console.log('本次证据', dir);
write('run.json', { args, dist, before, node: process.version, time: new Date().toISOString(),
  main: hash(fs.readFileSync(path.join(dist, 'main/index.cjs'))) });
const out = fs.openSync(path.join(dir, 'tests.tap'), 'wx');
const err = fs.openSync(path.join(dir, 'stderr.log'), 'wx');
const result = spawnSync(process.execPath, args, { cwd: root, stdio: ['ignore', out, err],
  env: { ...process.env, DS_VERIFY_DIR: dir, TMPDIR: dir } });
fs.closeSync(out);
fs.closeSync(err);
const tap = fs.readFileSync(path.join(dir, 'tests.tap'), 'utf8');
assert.ifError(result.error);
assert.equal(result.signal, null);
assert.equal(result.status, 0, '有失败，请回读 tests.tap');
assert.deepEqual(sources(), before, '测试运行中脚本已变化');
const verified = check(tap);
const bad = ['', tap.slice(0, -40), tap.replace('D01.001', '缺项').replace(' - D01.001 ', ' - D01.002 '),
  tap.replace('ok 1 -', 'not ok 1 -'), tap + '# SKIP\n', tap.replace(' - D02.052 ', ' - D02.051 '),
  tap.replace('"event":"完整载荷冷读"', '"event":"漏读"'), tap.replace('"event":"自动保存故障"', '"event":"漏报"')];
for (const invalid of bad) assert.throws(() => check(invalid));
write('result.json', { ...verified, status: result.status, controls: bad.length, tap: hash(tap) });
console.log(JSON.stringify({ members: verified.members.length, controls: bad.length, cold: verified.cold }));
