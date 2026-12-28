import storage from '../storage/session.cjs';
storage.guard();
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from './check.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const here = path.join(root, 'scripts/p0');
const ref = '08dba46633cf51181b47e4213db3b8bad0c7346d';
const sha = data => createHash('sha256').update(data).digest('hex');
const files = (dir, filter) => fs.readdirSync(dir, { recursive: true })
  .filter(p => fs.statSync(path.join(dir, p)).isFile() && filter(p))
  .map(p => sha(fs.readFileSync(path.join(dir, p))) + '  ' + p.replaceAll(path.sep, '/')).sort();
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
const mode = process.argv[2];
const soundScript = 'scripts/media-instances/root-sound.test.mjs';

// 首批当前版单列实导、实播回归，原始基线仍按固定清单判定。
function rootSound(dir, source) {
  const args = ['--test', '--test-reporter=tap', soundScript];
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8',
    env: { ...process.env, TMPDIR: dir, DS_VERIFY_DIR: dir, DS_VERIFY_SOURCE: source,
      NODE_OPTIONS: '--require=' + path.join(root, 'scripts/fidelity/hidden.cjs'), DS_CAPTURE_GRID: '1920x1080' } });
  const tap = result.stdout || '';
  fs.writeFileSync(path.join(dir, 'root-sound.tap'), tap, { flag: 'wx' });
  fs.writeFileSync(path.join(dir, 'root-sound.log'), result.stderr || '', { flag: 'wx' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, '根层原声实播失败，见 root-sound.tap');
  assert.doesNotMatch(tap, /# (SKIP|TODO)\b|^Bail out!|^# .*"event":"界面异常"/m);
  const modes = ['muted','gain','control','shared','distinct','audio','override'];
  const passed = [...tap.matchAll(/^ok \d+ - D05 根层 (\S+) /gm)].map(m => m[1]);
  assert.deepEqual(passed, modes);
  assert.match(tap, /^1\.\.7\n# tests 7\n# suites 0\n# pass 7\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0$/m);
  const signals = [...tap.matchAll(/^# (\{"event":"观众端原声".*\})$/gm)].map(m => JSON.parse(m[1]));
  for (const name of modes) {
    const lanes = signals.filter(s => s.mode === name).map(s => s.lane);
    assert.deepEqual(lanes, name === 'muted' || name === 'gain'
      ? ['preview','show','show','show','offline','offline','offline'] : ['show','offline'], name);
  }
  return { pass: passed.length, signals: signals.length, tap: sha(tap) };
}

function main() {
  assert.ok(process.argv.length === 3 && ['--baseline', '--current'].includes(mode),
    '使用 node scripts/p0/gate.mjs --baseline 或 --current');
  const baseline = mode === '--baseline';
  const output = fs.realpathSync(process.env.DS_VERIFY_DIR);
  const dist = fs.realpathSync(process.env.DS_VERIFY_DIST);
  const inputs = fs.realpathSync(process.env.DS_VERIFY_INPUTS);
  assert.ok(!output.startsWith(root), '核验目录必须独立于主仓');
  const dir = fs.mkdtempSync(path.join(output, 'gate-'));
  console.log('本次原证', dir);
  const scripts = fs.readdirSync(here).filter(s => s.endsWith('.test.mjs')).sort();
  assert.deepEqual(scripts, ['audio', 'desktop', 'playback', 'publish', 'quality', 'recovery', 'update']
    .map(name => name + '.test.mjs'));
  const payload = files(path.dirname(dist), p => p.startsWith('dist' + path.sep)).join('\n') + '\n';
  assert.equal(path.basename(dist), 'dist');
  const source = baseline ? path.join(dir, 'source') : root;
  if (baseline) {
    assert.equal(sha(payload), '71a7ee7fac96bcc218ed0bbc726534f66f7b604d3e479cd675a5ac0fd3d73559',
      '1.6.6 原始载荷不匹配');
    // 只取基线必要源码作编译输入。修后复演无需切分支、另建工作树或覆盖构建件。
    const archive = git('archive', ref, 'apps/desktop/src/main', 'packages/project/src',
      'packages/playback/src', 'packages/assets/src');
    fs.mkdirSync(source);
    execFileSync('tar', ['-xf', '-', '-C', source], { input: archive });
  }
  const args = ['--test', '--test-concurrency=1', '--test-reporter=tap', ...scripts.map(s => 'scripts/p0/' + s)];
  const metadata = { mode, source: baseline ? ref : '工作目录', head: git('rev-parse', 'HEAD').toString().trim(),
    dist, inputs, dir, payload: sha(payload), node: process.version, args,
    rootSound: baseline ? undefined : sha(fs.readFileSync(path.join(root, soundScript))),
    scripts: files(here, () => true), start: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(metadata, null, 2));
  const log = path.join(dir, 'p0.tap');
  const out = fs.openSync(log, 'wx');
  const err = fs.openSync(path.join(dir, 'stderr.log'), 'wx');
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: ['ignore', out, err],
    env: { ...process.env, TMPDIR: dir, DS_VERIFY_DIR: dir, DS_VERIFY_SOURCE: source } });
  fs.closeSync(out);
  fs.closeSync(err);
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const tap = fs.readFileSync(log, 'utf8');
  const summary = check(tap, result.status, baseline);
  if (!baseline) {
    summary.rootSound = rootSound(dir, source);
    assert.equal(sha(fs.readFileSync(path.join(root, soundScript))), metadata.rootSound, '原声回归脚本被改变');
  }
  assert.deepEqual(files(here, () => true), metadata.scripts, '运行中验证脚本被改变');
  const report = { ...summary, status: result.status, end: new Date().toISOString(), tap: sha(tap) };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...summary, failures: undefined }));
  // 即使预期反例全部重现也保持原始红灯。
  process.exitCode = result.status;
}
try { main(); }
catch (error) {
  console.error('核验无效', error);
  process.exitCode = 2;
}
