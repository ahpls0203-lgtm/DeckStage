import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { core, directory, log, project, read } from './support.mjs';
import { importWorker, importedProject } from './pptx.mjs';
import { withApp } from './electron.mjs';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';

function group(p, [a, b], cue) {
  p.hotspots.h = {
    hotspotId: 'h', hostSceneId: p.homeSceneId, label: '双窗',
    rect: { x: .1, y: .1, width: .2, height: .2 }, action: { type: 'popup-group', groupId: 'g' },
  };
  p.popupGroups.g = {
    groupId: 'g', hotspotId: 'h', name: '双窗',
    items: [a, b].map((sceneId, index) => ({
      sceneId, itemId: index ? 'B' : 'A', label: index ? '第二窗' : '第一窗',
      stageRect: { x: index ? .5 : .05, y: .1, width: .4, height: .4 },
      retainAcrossPages: index === 0,
      cue: index ? cue : { type: 'immediate' },
    })),
  };
  return core.DeckProjectSchema.parse(p);
}
const trigger = engine => engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: 'h' });
const visible = engine => engine.getState().activeGroups.flatMap(g =>
  g.items.filter(i => i.status === 'visible' || i.status === 'entering').map(i => i.itemId));

async function videoDeck(dir, count) {
  const file = createSyntheticPptx(path.join(dir, 'cues.pptx'), {
    slideCount: 3, withVideo: true, videosPerSlide1: count,
  });
  const p = importedProject(await importWorker(file));
  const [a, main, b] = p.mainOrder;
  assert.equal(p.scenes[a].mediaSlots.length, count);
  p.mainOrder = [main];
  p.homeSceneId = main;
  return group(p, [a, b], { type: 'immediate' });
}

const slotsOf = p => p.scenes[p.popupGroups.g.items[0].sceneId].mediaSlots;
const preflight = p => core.runPreflightCheck(p).diagnostics.map(x => x.code);
test('D04 原版时间线选择单路视频播完后出场并保存，预检必须可用', async () => {
  const dir = directory('timeline');
  const p = await videoDeck(dir, 1);
  assert.ok(!preflight(p).includes('BROKEN_MEDIA_CUE'));
  const file = path.join(dir, 'cue.deckstage');
  fs.writeFileSync(file, JSON.stringify(p));
  await withApp(dir, async ui => {
    await ui.select(file);
    await ui.button('打开本地工程').click();
    await ui.page.locator('.ds-stage-trigger-box[data-hotspot-id="h"]').click();
    const timeline = ui.page.getByTestId('studio-bottom-timeline');
    await timeline.waitFor();
    const choice = timeline.locator('select:has(option[value="afterMediaEnd"])');
    if (!(await choice.count())) await timeline.getByText(/出场顺序/).click();
    await choice.selectOption('afterMediaEnd');
    await ui.page.getByText('未保存变更', { exact: true }).first().waitFor();
    await ui.button('保存').click();
    await ui.page.getByText('已保存', { exact: true }).first().waitFor();
  });
  const saved = core.DeckProjectSchema.parse(read(file));
  const cue = saved.popupGroups.g.items[1].cue;
  const codes = preflight(saved);
  const slot = slotsOf(saved)[0].slotId;
  log('时间线保存回读', { cue, slot, codes, file });
  assert.equal(cue.type, 'afterMediaEnd');
  assert.equal(cue.sourceItemId, 'A');
  assert.equal(codes.includes('BROKEN_MEDIA_CUE'), false, '单路播完触发报告 BROKEN_MEDIA_CUE');
  assert.equal(cue.mediaSlotId, slot);
});

for (const mode of ['明确指定第二路', '无效来源', '循环无结束']) {
  test('D04 对照 · ' + mode, async () => {
    const p = await videoDeck(directory(mode), 2);
    const [a, b] = slotsOf(p);
    const cue = p.popupGroups.g.items[1].cue;
    Object.assign(cue, { type: 'afterMediaEnd', sourceItemId: 'A',
      mediaSlotId: mode === '无效来源' ? 'missing' : b.slotId });
    if (mode === '循环无结束') b.loop = true;
    const codes = preflight(p);
    log('媒体触发对照', { mode, cue, codes });
    if (mode === '无效来源') return assert.ok(codes.includes('BROKEN_MEDIA_CUE'));
    if (mode === '循环无结束') return assert.ok(codes.includes('LOOPING_MEDIA_CUE'));
    assert.equal(core.runPreflightCheck(p).blockingCount, 0);
    const engine = new core.PlaybackEngine(p);
    try {
      trigger(engine);
      const instance = () => engine.getState().activeGroups[0].runtimeInstanceId;
      const original = instance();
      const end = (slot, id = original) => engine.dispatch({
        type: 'media-ended', runtimeInstanceId: id, itemId: 'A', mediaSlotId: slot.slotId,
      });
      end(a);
      const unrelated = visible(engine);
      end(b);
      const correct = visible(engine);
      end(b);
      const duplicate = visible(engine);
      trigger(engine);
      await pause(380);
      trigger(engine);
      assert.notEqual(instance(), original);
      end(b);
      const stale = visible(engine);
      end(b, instance());
      const fresh = visible(engine);
      log('播放状态', { unrelated, correct, duplicate, stale, fresh });
      assert.deepEqual([unrelated, correct, duplicate, stale, fresh],
        [['A'], ['A', 'B'], ['A', 'B'], ['A'], ['A', 'B']]);
    } finally { engine.destroy(); }
  });
}

for (const times of [0, 1, 2]) {
  test('D06 翻页取消 B 的延迟出场 · ' + (times ? '恢复 ' + times + ' 次' : '对照 · 不恢复'), async () => {
    const p = project('mix', ['M', 'Z', 'one', 'two']);
    p.mainOrder = ['M', 'Z'];
    const deck = group(p, ['one', 'two'], { type: 'afterDelay', delayMs: 350 });
    let engine = new core.PlaybackEngine(deck);
    const events = [];
    const collect = () => {
      const state = engine.getState();
      return { page: state.currentMainSceneId, hold: state.awaitingRecoveryResume,
        windows: visible(engine), paused: state.pausedVideoLayers, glass: state.topmostGlassGroupId };
    };
    try {
      trigger(engine);
      assert.equal(engine.getState().activeGroups[0].items[1].status, 'waiting');
      engine.dispatch({ type: 'nav-next' });
      await pause(420);
      events.push(collect());
      assert.equal(events[0].page, 'Z');
      assert.deepEqual(events[0].windows, ['A']);
      for (let n = 0; n < times; n++) {
        const snap = JSON.parse(JSON.stringify(engine.exportRecoverySnapshot()));
        engine.destroy();
        engine = new core.PlaybackEngine(deck);
        engine.dispatch({ type: 'restore-snapshot', snapshot: snap, pauseOnRestore: true });
        await pause(420);
        events.push(collect());
        assert.equal(engine.getState().awaitingRecoveryResume, true);
        engine.dispatch({ type: 'resume-from-recovery' });
      }
      const start = Date.now();
      await pause(500);
      events.push(collect());
      await pause(4600);
      events.push(collect());
      log('翻页后窗口', { times, wait: Date.now() - start, events });
      assert.ok(events.every(x => x.page === 'Z' && x.windows.join(',') === 'A' &&
        x.glass === null), '翻页已取消的窗口或遮罩复活');
      // 恢复处于安全暂停期时应冻结底页，只有继续之后才检查暂停残留。
      assert.ok(events.every(x => x.hold ? x.paused.includes('main') : x.paused.length === 0));
      assert.equal(events.at(-1).hold, false);
    } finally { engine.destroy(); }
  });
}
