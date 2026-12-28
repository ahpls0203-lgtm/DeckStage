import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { directory, log } from './support.mjs';
import { fixture, importWorker, importedProject } from './pptx.mjs';
import { present, withApp } from './electron.mjs';

for (const mode of ['distinct', 'shared', 'default']) {
  const label = { distinct: '独立两路', shared: '同源两实例', default: '对照 · 标准音量' }[mode];
  test('D05 ' + label + '的原始属性、时间树、控制记录和观众端', async () => {
    const dir = directory(mode);
    const { file, truth } = fixture(dir, mode);
    assert.equal(truth.timing.length, 2);
    assert.equal(new Set(truth.videos).size, mode === 'shared' ? 1 : 2);
    assert.deepEqual(truth.available, [true, true]);
    const p = importedProject(await importWorker(file));
    const first = p.scenes[p.homeSceneId];
    const timing = first.playerSlideData?.timing?.main?.flatMap(step => step.behaviours)
      .filter(b => b.type === 'media').map(b => ({ spid: b.spid, muted: b.mute, volume: b.vol }));
    const slots = first.mediaSlots.map(({ slotId, muted, volume }) => ({ slotId, muted, volume }));
    const project = path.join(dir, 'media.deckstage');
    fs.writeFileSync(project, JSON.stringify(p));
    log('声音控制记录', { mode, timing, slots, elements: first.html.match(/<video\b/g)?.length });
    const actual = await withApp(dir, async ui => {
      const page = await present(ui, project);
      await page.locator('video').nth(1).waitFor({ state: 'attached' });
      await page.waitForTimeout(600);
      return page.locator('video').evaluateAll(nodes => nodes.map(v => ({
        spid: v.closest('[data-spid]')?.dataset.spid, muted: v.muted, volume: v.volume,
        ready: v.readyState, time: v.currentTime, error: v.error?.code,
      })));
    });
    log('观众端媒体元素', { mode, actual });
    assert.deepEqual(timing, truth.timing, '原稿和导入时间树不符');
    assert.equal(actual.length, 2);
    assert.ok(actual.every(m => m.ready >= 2 && !m.error), '两路均须完成解码');
    const attrs = ({ muted, volume }) => ({ muted, volume });
    assert.deepEqual({ controls: new Set(slots.map(x => x.slotId)).size,
      slots: slots.map(attrs), live: actual.map(({ spid, muted, volume }) => ({ spid, muted, volume })) },
    { controls: 2, slots: truth.timing.map(attrs), live: truth.timing }, '控制记录或观众端的声音属性与原稿不符');
  });
}
