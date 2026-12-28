import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { core, directory, log, project, read, sha } from '../p0/support.mjs';
import { importWorker, importedProject, references, sample } from '../p0/pptx.mjs';

const sourceId = 'src-A';
function pair() {
  const p = project('A');
  p.sources[sourceId] = { sourceId, revisionId: 'v1', fileName: '同名.pptx', originalPath: '/a/同名.pptx',
    fileSize: 100, mtimeMs: 1, importedAt: new Date().toISOString(), slideCount: 2, assets: {}, diagnostics: [] };
  Object.values(p.scenes).forEach((sc, i) => {
    sc.identity.slideId = String(256 + i);
    sc.identity.creationId = String(330000 + i);
    sc.title = '相同标题';
  });
  const incoming = structuredClone(Object.values(p.scenes));
  incoming.forEach(sc => { sc.sceneId += '2'; });
  return { p, incoming, next: { ...p.sources[sourceId], revisionId: 'v2', originalPath: '/b/同名.pptx' } };
}
const planFor = (p, incoming) => core.buildSourceUpdatePlan(p, sourceId, incoming);

test('D03.010 同名异稿碰撞全部页 ID、创建 ID 与标题，不能据 ID 自动覆盖', () => {
  const { p, incoming, next } = pair();
  for (const sc of incoming) {
    sc.identity.contentHash += 'changed';
    sc.html = '<img alt="异稿" />';
  }
  const plan = planFor(p, incoming);
  log('同名冲突', plan.summary);
  assert.equal(plan.summary.matched, 0);
  assert.equal(plan.summary.ambiguous, 2);
  assert.equal(plan.summary.added, 0);
  assert.throws(() => core.applySourceUpdatePlan(p, next, incoming, plan));
});

for (const side of ['old', 'new']) test('D03.009 双向排他，重复候选不抢占或兼算新增 ' + side, () => {
  const { p, incoming } = pair();
  const copies = side === 'old' ? Object.values(p.scenes) : incoming;
  copies[1].identity = { ...copies[0].identity, originalSlideNumber: 2 };
  copies[1].html = copies[0].html;
  const plan = planFor(p, incoming);
  log('重复', { side, ...plan.summary });
  assert.equal(plan.summary.matched, 0);
  assert.equal(plan.summary.ambiguous, side === 'old' ? 2 : 1);
  const candidates = new Set(plan.slideMatches.flatMap(m => m.candidateIndices));
  assert.ok(candidates.size && plan.addedSlideIndices.every(i => !candidates.has(i)));
});

const dir = directory('legacy');
const file = path.join(dir, 'six.pptx');
storage.clone(await sample('six'), file);
const legacyFile = path.join(process.env.DS_VERIFY_INPUTS, 'broken.deckstage');
assert.equal(sha(fs.readFileSync(legacyFile)), '63e7effbaaef934304d6547678dd2f4e02174a9b8f992bb9b3afdfe2fd832a90');
const legacy = read(legacyFile);
const id = Object.keys(legacy.sources)[0];
legacy.sources[id].originalPath = file;
const fresh = await importWorker(file, id);

test('D03.001 真实旧版无 ID 工程遇到重排，必须逐对象识别', () => {
  const p = structuredClone(legacy);
  p.mainOrder.splice(0, 6).forEach(key => delete p.scenes[key]);
  p.homeSceneId = p.mainOrder[0];
  const input = [...fresh.scenes].reverse();
  const plan = core.buildSourceUpdatePlan(p, id, input);
  assert.deepEqual(plan.slideMatches.map(m => m.newSlideIndex), [5,4,3,2,1,0]);
  assert.equal(input.filter(sc => sc.identity.slideId).length, 6);
});

test('D03.009 旧错误存稿不得再扩页或删页，保留旧代二十处与用户克隆', () => {
  const { project: p, clonedSceneId } = core.cloneSceneToMainFlow(legacy, legacy.mainOrder[0]);
  const plan = core.buildSourceUpdatePlan(p, id, fresh.scenes);
  const after = core.applySourceUpdatePlan(p, fresh.source, fresh.scenes, plan);
  const refs = references(after);
  const indexed = refs.filter(r => after.sources[id].assets[r.id]);
  log('旧代核对', { ...plan.summary, scenes: Object.keys(after.scenes).length, refs: refs.length, indexed: indexed.length });
  assert.deepEqual(after.mainOrder, p.mainOrder);
  assert.deepEqual(Object.keys(after.scenes), Object.keys(p.scenes));
  assert.equal(after.scenes[clonedSceneId].clonedFromSceneId, p.mainOrder[0]);
  assert.equal(plan.summary.matched, 6);
  assert.deepEqual([refs.length, indexed.length], [23,23]);
});

test('D03.012 无热区移除共享视频索引，逐页逐对象拦截', () => {
  const p = importedProject(fresh);
  assert.equal(Object.keys(p.hotspots).length, 0);
  const assetId = fresh.scenes[0].mediaSlots[0].assetId;
  delete p.sources[id].assets[assetId];
  const hits = core.runPreflightCheck(p).diagnostics.filter(d => d.severity === 'error' && d.assetId === assetId);
  log('无热点断供', { hits });
  assert.deepEqual(hits.map(d => d.sceneId).sort(), [p.mainOrder[0],p.mainOrder[4]].sort());
  assert.ok(hits.every(d => d.objectId && d.message.includes(d.objectId)));
});
