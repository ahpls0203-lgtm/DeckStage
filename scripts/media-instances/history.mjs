// 同一份历史 JSON 分别走直接调用与正常反序列化，原稿和门禁输入全程只读。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

import storage from '../storage/session.cjs';

// 由发起侧建立批次。隔离构建中的 support 只核验继承凭据，不跨源码根重启。
storage.guard();
const root = fs.realpathSync(process.env.DS_VERIFY_SOURCE);
for (const name of ['DS_VERIFY_INPUTS','DS_VERIFY_DIR','DS_VERIFY_DIST']) {
  const folder = fs.realpathSync(process.env[name]);
  assert.ok(!folder.startsWith(process.cwd()+path.sep) && folder!==process.cwd(), '只允许仓外隔离路径');
}
assert.equal(fs.realpathSync(process.env.DS_VERIFY_DIST),path.join(root,'apps/desktop/dist'));
const file = name => path.join(root, 'scripts', name);
const load = name => import(pathToFileURL(file(name)));
const { core, directory, read, log, sha } = await load('p0/support.mjs');
const { sample, importWorker, references } = await load('p0/pptx.mjs');
const room = directory('history');
const clone = (src, name) => {
  const out = path.join(room, name);
  execFileSync('python3', ['-I', '-B', file('fidelity/clone.py'), src, out]);
  return out;
};
const legacy = clone(path.join(process.env.DS_VERIFY_INPUTS, 'broken.deckstage'), 'history.deckstage');
const checksum = () => sha(fs.readFileSync(legacy));
assert.equal(checksum(), '63e7effbaaef934304d6547678dd2f4e02174a9b8f992bb9b3afdfe2fd832a90');
const source = clone(await sample('six'), 'six.pptx');
const truth = JSON.parse(execFileSync('python3',['-I','-B',file('source-update/original.py'),source]));
assert.equal(truth.length,6);
const raw = read(legacy);
const [id] = Object.keys(raw.sources);
raw.sources[id].originalPath = source;
const incoming = await importWorker(source, id);
const entries = p => p.mainOrder.flatMap((k, i) => p.scenes[k].mediaSlots.map(s => ({
  page:i + 1, key:s.slotId, kind:s.kind, object:s.objectId, layer:s.layer,
  authored:s.soundOverrides, muted:s.muted, volume:s.volume, start:s.trimInMs,
  end:s.trimOutMs, loop:s.loop, auto:s.autoPlay, poster:s.posterUrl,
})));
const facts = p => {
  const refs = references(p);
  return { refs:refs.length, indexed:refs.filter(r => p.sources[id].assets[r.id]).length,
    pages:p.mainOrder.length, slots:entries(p), unverified:Object.values(p.scenes).filter(s =>
      s.diagnostics.some(d => d.code === 'COPY_UNVERIFIED')).length };
};
log('原始槽', facts(raw));
assert.equal(facts(raw).refs, 20);
assert.equal(entries(raw).length, 4);
assert.ok(entries(raw).every(s => !s.object && !s.layer && !s.muted && s.volume === 1));
const cold = core.DeckProjectSchema.parse(structuredClone(raw));
const target = raw.mainOrder[0];
const outcomes = [];
function run(name, input, addClone, shouldBlock) {
  const before = JSON.stringify(input);
  const { project:p, clonedSceneId } = addClone ? core.cloneSceneToMainFlow(input, target) : {project:input};
  assert.equal(JSON.stringify(input),before);
  const prior = JSON.stringify(p);
  const plan = core.buildSourceUpdatePlan(p, id, incoming.scenes);
  assert.equal(plan.summary.matched,6);
  let result, error;
  try { result = core.applySourceUpdatePlan(p, incoming.source, incoming.scenes, plan); }
  catch (e) { error = e.message; }
  assert.equal(JSON.stringify(input),before);
  assert.equal(JSON.stringify(p),prior);
  const record = {name, shouldBlock:shouldBlock?.source, clonedSceneId, before:facts(p), after:result && facts(result), error};
  log('旧稿入口核验', record);
  if (shouldBlock) {
    const ok = !result && shouldBlock.test(error);
    outcomes.push({name,ok});
    return;
  }
  if (!result) { outcomes.push({name,ok:false}); return; }
  const expected = addClone ? 23 : 20;
  const report = facts(result);
  assert.deepEqual(result.mainOrder,p.mainOrder);
  assert.deepEqual(Object.keys(result.scenes),Object.keys(p.scenes));
  assert.deepEqual([report.refs,report.indexed],[expected,expected]);
  if (addClone) assert.equal(result.scenes[clonedSceneId].clonedFromSceneId,target);
  assert.ok(Object.values(result.scenes).every(s => core.mediaBindingValid(s)));
  if (name !== 'author-proven') assert.ok(report.unverified > 0, '未取得文件证据不能放行旧代原流');
  const normalized = core.DeckProjectSchema.parse(JSON.parse(JSON.stringify(p)));
  for (const [n,k] of result.mainOrder.entries()) {
    const sc = result.scenes[k];
    const assets = result.sources[sc.sourceId].assets;
    const bytes = core.sceneReferences(sc).map(r => assets[r.assetId]);
    const expectedPage = truth[n%6].refs;
    assert.equal(bytes.length,expectedPage.length);
    const actual = bytes.map(a=>[a.partPath,a.uncompressedSize,a.sha256]).sort();
    const wanted = expectedPage.map(r=>[r.part,r.bytes,r.digest]).sort();
    assert.deepEqual(actual,wanted,'每页逐个核对图片、海报、视频和原始流');
  }
  assert.deepEqual(entries(result),entries(normalized),'热更改变图元、旧键或作者参数');
  assert.deepEqual(entries(core.DeckProjectSchema.parse(JSON.parse(JSON.stringify(result)))),entries(result));
  fs.writeFileSync(path.join(room,name+'.deckstage'), JSON.stringify(result), {flag:'wx'});
  outcomes.push({name,ok:true});
}
run('raw',raw,false);
run('raw-clone',raw,true);
run('cold-clone',cold,true);
const author = structuredClone(raw);
Object.assign(author.scenes[target].mediaSlots[0],{muted:true,volume:.3,loop:true,autoPlay:false,trimInMs:114,trimOutMs:2045});
run('author-copy',author,true);
const broken = structuredClone(raw);
const match = core.buildSourceUpdatePlan(broken,id,incoming.scenes).slideMatches.find(m => m.newSlideIndex === 0);
assert.ok(match);
const scene = broken.scenes[match.oldSceneId];
scene.mediaSlots.push({...scene.mediaSlots[0],slotId:'other'});
run('ambiguous',broken,true,/唯一/);
const edited = structuredClone(raw);
Object.assign(edited.scenes[match.oldSceneId].mediaSlots[0],{muted:true,volume:0});
run('unproven',edited,true,/无法确认.*媒体/);
// 仅在单独的正控副本中填入从已知原包独立读取的原流摘要。历史 JSON 保持无证明状态。
const held = structuredClone(raw);
Object.assign(held.scenes[match.oldSceneId].mediaSlots[0],{muted:true,volume:0});
for (const asset of Object.values(held.sources[id].assets)) {
  const proof = Object.values(incoming.source.assets).filter(a => a.partPath===asset.partPath &&
    a.uncompressedSize===asset.uncompressedSize && a.crc32===asset.crc32);
  const original=truth.flatMap(p=>p.refs).find(r=>r.part===asset.partPath);
  if (proof.length===1 && original && original.digest===proof[0].sha256) asset.sha256=original.digest;
}
const slot = held.scenes[match.oldSceneId].mediaSlots[0];
assert.ok(held.sources[id].assets[slot.assetId].sha256);
run('author-proven',held,true);
const keyed=structuredClone(cold);
const k=keyed.scenes[target].mediaSlots[0].slotId;
keyed.scenes[target].mediaSound={ [k]: {muted:true,volume:0} };
const {project:cloneProject,clonedSceneId:copyId}=core.cloneSceneToMainFlow(keyed,target);
const copied=cloneProject.scenes[copyId];
const prior=cloneProject.scenes[target];
assert.deepEqual(copied.mediaSound,prior.mediaSound);
assert.equal(copied.mediaSlots[0].slotId,k);
outcomes.push({name:'independent-clone',ok:copied.mediaSound[k]!==prior.mediaSound[k] &&
  copied.mediaSlots[0].sourceSound!==prior.mediaSlots[0].sourceSound});
assert.equal(checksum(),'63e7effbaaef934304d6547678dd2f4e02174a9b8f992bb9b3afdfe2fd832a90');
log('原始与冷开汇总',{outcomes});
assert.deepEqual(outcomes.filter(r=>!r.ok),[]);
