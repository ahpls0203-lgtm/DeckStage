import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { core, directory } from '../p0/support.mjs';
import { fixture, importedProject, importWorker } from '../p0/pptx.mjs';

test('放映快检保留探测异常、取消与同内容换件拦截', async () => {
  const { file } = fixture(directory('launch'), 'font');
  const project = importedProject(await importWorker(file));
  const check = (fontProbe, signal) => core.inspectDelivery(project, { mode: 'quick', fontProbe, signal });
  const failure = Error('字形探测失败');
  await assert.rejects(check(async () => { throw failure; }), error => error === failure);
  const controller = new AbortController();
  await assert.rejects(check(async () => { controller.abort(); return []; }, controller.signal), { name: 'AbortError' });
  const copy = file + '.copy';
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  for (const path of [file, copy]) fs.utimesSync(path, 1, 1);
  const report = await check(async () => { fs.renameSync(copy, file); return []; });
  assert.ok(report.diagnostics.some(d => d.severity === 'error' && /核对期间供稿发生变化/.test(d.message)));
});
