import storage from '../storage/session.cjs';
storage.guard();
// 固定成员和实际进程证据同时核对。原 62、保存 96 另行运行，互不抵扣。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(here,'../..');
const members = JSON.parse(fs.readFileSync(path.join(here,'members.json'),'utf8'));
assert.equal(new Set(members).size,20);
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const area = fs.realpathSync(process.env.DS_VERIFY_DIR);
const dist = fs.realpathSync(process.env.DS_VERIFY_DIST);
const history = fs.realpathSync(process.env.DS_VERIFY_HISTORY);
assert.ok(!area.startsWith(root) && !dist.startsWith(root));
const dir = fs.mkdtempSync(path.join(area,'update-gate-'));
const stamp = () => Object.fromEntries([
  ...fs.readdirSync(here).map(n => path.join(here,n)), history,
  ...['main/index.cjs','main/import-worker.cjs'].map(n => path.join(dist,n)),
].map(file => [file,sha(file)]));
const before = stamp();
const write = (file, data) => fs.writeFileSync(path.join(dir,file),JSON.stringify(data,null,2),{flag:'wx'});
const tests = ['identity','edits','cold'].map(n => 'scripts/source-update/' + n + '.test.mjs');
const args = ['--test','--test-reporter=tap','--test-concurrency=1',...tests];
write('run.json',{ args, before, dist, node:process.version, start:new Date().toISOString() });
console.log('本次证据',dir);

function verify(tap) {
  assert.match(tap,/^TAP version 13\n/);
  assert.match(tap,/\n1\.\.20\n# tests 20\n# suites 0\n# pass 20\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms [\d.]+\n$/);
  assert.doesNotMatch(tap,/^not ok|# (?:TODO|SKIP)\b|^Bail out!|^# .*"event":"界面异常"/m);
  const titles = [...tap.matchAll(/^ok (\d+) - (.*)$/gm)].map(([_, i, name],n) => {
    assert.equal(Number(i),n+1);
    return name;
  });
  assert.deepEqual([...titles].sort(),[...members].sort());
  const logs = tap.split('\n').filter(s => s.startsWith('# {"event":')).map(s => JSON.parse(s.slice(2)));
  const get = name => logs.filter(e => e.event === name);
  const pids = get('隔离启动').map(e => e.pid);
  assert.equal(new Set(pids).size,21);
  assert.equal(pids.length,21);
  assert.deepEqual(get('进程退出').map(e => e.pid),pids);
  assert.equal(get('进程退出').filter(e => e.signal === 'SIGKILL').length,9);
  // 沿用原来逐进程的完整顺序断言。此时只允许报登记，强停绝不伪报已退出。
  assert.deepEqual(get('本轮纯临时解压流清单已登记').map(e => e.pid),pids);
  assert.deepEqual(get('本轮纯临时解压流已回收'),[]);
  const inventories=get('本轮纯临时解压流清单已登记').map(({pid,count,sha256},i)=>{
    const file=path.join(path.dirname(get('隔离启动')[i].real),'临时缓存回收.json');
    assert.equal(sha(file),sha256);
    const data=JSON.parse(fs.readFileSync(file));
    assert.equal(data.pid,pid);
    assert.equal(data.files.length,count);
    return {pid,count,sha256};
  });
  for (const e of get('隔离启动')) assert.equal(e.entry,before[path.join(dist,'main/index.cjs')]);
  assert.deepEqual(get('换名故障命中').map(e => e.point),['before','after']);
  assert.equal(get('同路径同长度中央目录未改但原流已改').length,1);
  const cold = get('脱源重建索引与原流逐对象校验');
  const row = e => [e.pages,e.refs,e.streams,e.historical,e.slots];
  assert.deepEqual(cold.map(row),[...Array(3).fill([6,10,8,20,2]), ...Array(3).fill([19,3,1,0,0]), [13,23,8,20,5]]);
  const proofs = cold.map(e => sha(path.join(e.dir,'核验.json')));
  const motion = get('视频实例起播');
  assert.equal(motion.length,7);
  for (const offset of [0,2,4]) assert.notEqual(motion[offset].sceneId,motion[offset+1].sceneId);
  for (const e of motion) {
    const a=e.videos[0], b=e.after[0];
    assert.ok(a.slot === 'incoming' && b.slot === 'incoming' && a.index === e.target.index && b.index === e.target.index);
    assert.ok(a.asset === e.target.asset && b.asset === e.target.asset);
    assert.ok(a.frames >= 2 && b.frames > a.frames && b.t > a.t && b.width === 3840 && b.height === 2160);
  }
  const missing = get('无热点断供');
  assert.equal(missing.length,1);
  assert.equal(new Set(missing[0].hits.map(h => h.sceneId)).size,2);
  const stopped=get('进程退出').filter(e=>e.signal==='SIGKILL').map(e=>e.pid);
  return { titles, pids, cold, motion, proofs, inventories, stopped };
}

const out = fs.openSync(path.join(dir,'tests.tap'),'wx');
const err = fs.openSync(path.join(dir,'stderr.log'),'wx');
const result = spawnSync(process.execPath,args,{ cwd:root,stdio:['ignore',out,err],
  env:{...process.env,TMPDIR:dir,DS_VERIFY_DIR:dir,DS_VERIFY_SOURCE:root} });
fs.closeSync(out);
fs.closeSync(err);
assert.ifError(result.error);
assert.equal(result.signal,null);
assert.equal(result.status,0,'有失败，回读 tests.tap');
assert.deepEqual(stamp(),before);
const tap = fs.readFileSync(path.join(dir,'tests.tap'),'utf8');
const summary = verify(tap);
const controls = [
  '',tap.slice(0,-60),tap.replace(/^ok 1 .*$/m,''),tap.replace(/^ok 2 /m,'not ok 2 '),
  tap.replace('# skipped 0','# skipped 1'),tap.replace('视频实例起播','无视频证据'),
  tap.replace('本轮纯临时解压流清单已登记','本轮纯临时解压流已回收'),
  tap.replace('换名故障命中','未命中'),tap.replace('脱源重建索引与原流逐对象校验','分母不足'),
];
for (const altered of controls) assert.throws(() => verify(altered));
// 内层结果只证明场景和清单，最终通过还须由外层监护核完全部实物。
write('result.json',{...summary,controls:controls.length,storage:process.platform==='darwin'?'pending':'unverified',finish:new Date().toISOString()});
if (process.platform!=='darwin') {
  console.error('本平台未取得逐进程储存终态，原件留存，整套未证。');
  process.exitCode=2;
}
console.log('更新专项',summary.titles.length,'隔离进程',summary.pids.length,'逐对象冷开',summary.cold.length,
  '起播',summary.motion.length,'负控',controls.length);
