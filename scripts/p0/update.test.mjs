import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { core, directory, log, read } from './support.mjs';
import { withApp } from './electron.mjs';
import { importedProject, probe, references, sample } from './pptx.mjs';

for (const [name, size] of [['six', 6], ['nineteen', 19]]) {
  test('D03 同稿更新三次并冷开 · ' + size + ' 页', async () => {
    const dir = directory(name);
    const file = path.join(dir, name + '.pptx');
    storage.clone(await sample(name), file);
    const traces = [];
    await withApp(dir, async ui => {
      const original = await ui.page.evaluate(file => window.deckstage.importPptxPath(file), file);
      assert.ok(original.source, original.error);
      let p = importedProject(original);
      const sourceId = original.source.sourceId;
      assert.equal(p.mainOrder.length, size);
      const initial = await probe(p, name + ' 初次');
      assert.equal(initial.refs, size === 6 ? 10 : 3);
      assert.equal(initial.slots, size === 6 ? 2 : 0);
      assert.equal(initial.read, initial.refs);
      await ui.select(file);
      for (let i = 1; i <= 3; ++i) {
        const incoming = await ui.page.evaluate(({ p, sourceId }) =>
          window.deckstage.prepareSourceUpdate(p, sourceId), { p, sourceId });
        assert.ok(incoming.plan, incoming.error);
        const { newSource, newScenes, newCss, plan } = incoming;
        p = core.applySourceUpdatePlan(p, newSource, newScenes, plan);
        p.sourceStyles[sourceId] = newCss;
        const report = core.runPreflightCheck(p);
        const filePath = path.join(dir, 'round-' + i + '.deckstage');
        const saved = await ui.page.evaluate(({ p, filePath }) =>
          window.deckstage.saveProject(p, filePath), { p, filePath });
        assert.equal(saved.filePath, filePath);
        const disk = read(filePath);
        const refs = references(disk);
        assert.ok(refs.every(x => x.url.startsWith('deckstage-media://')));
        const warm = await probe(p, name + ' 热 ' + i);
        const trace = { i, filePath, size, pages: Object.keys(disk.scenes).length, main: disk.mainOrder.length,
          summary: plan.summary, blocking: report.blockingCount, warm, initial };
        log('更新及实盘保存', trace);
        traces.push(trace);
      }
      await ui.stop(true);
    });
    // 每一代独立启动，避免上一代的媒体服务掩盖注册缺口。
    for (const trace of traces) {
      trace.cold = await withApp(dir, async ui => {
        await ui.select(trace.filePath);
        const reopened = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
        assert.ok(reopened.project, reopened.error);
        assert.deepEqual(reopened.missingSources, []);
        return probe(reopened.project, name + ' 冷 ' + trace.i);
      });
    }
    assert.equal(traces.length, 3);
    const failed = traces.filter(({ summary: s, pages, main, warm, cold, initial }) =>
      s.matched !== size || s.added || s.ambiguous || s.deleted || pages !== size || main !== size ||
      [warm, cold].some(v => v.read !== v.refs || v.linked !== v.slots ||
        v.refs !== initial.refs || v.slots !== initial.slots));
    assert.deepEqual(failed.map(t => t.i), [], '同一份稿件重复更新，页数、匹配或资源回读异常');
  });
}
