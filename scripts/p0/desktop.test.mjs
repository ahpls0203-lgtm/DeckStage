import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { core, directory, log, project, read, snapshot, stamp } from './support.mjs';
import { audienceWindow, withApp } from './electron.mjs';
import { createSyntheticPptx } from '../e2e/make-synthetic-fixtures.mjs';

const back = ui => ui.page.getByTitle('返回项目库', { exact: true });
const status = ui => ui.page.locator('.ds-topbar').getByText(/^(未保存变更|已保存|保存失败|保存中…)$/).first();
const local = async (ui, file) => {
  await ui.select(file);
  await ui.button('打开本地工程').click();
  await back(ui).waitFor();
};
const write = (dir, id) => {
  const file = path.join(dir, id + '.deckstage');
  fs.writeFileSync(file, JSON.stringify(project(id)));
  return file;
};
const save = async ui => {
  await ui.button('保存').click();
  await ui.page.locator('.ds-topbar').getByText('已保存', { exact: true }).first().waitFor();
};
const recover = ui => ui.page.evaluate(() => window.deckstage.checkRecovery());
const edit = '恢复继续编辑', live = '恢复现场（暂停待继续）';
const toggle = ui => ui.page.locator('.ds-topbar button[title^="切换"][title$="主题"]').click();

async function seed(dir) {
  const store = new core.RecoveryStore(path.join(dir, 'profile'));
  assert.equal((await store.saveBase(project('B'), 'M')).ok, true);
  const c = project('C');
  assert.equal((await store.saveLiveSnapshot(c, snapshot(c))).ok, true);
}

async function coldOpen(dir, paths) {
  return withApp(dir, async ui => {
    const opened = {};
    for (const [label, file] of Object.entries(paths)) {
      await ui.select(file);
      const result = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
      assert.ok(result.project, result.error || label);
      const { projectId, name, activeRevision, theme } = result.project;
      opened[label] = { projectId, name, activeRevision, theme, ...stamp(file) };
    }
    const entries = await ui.page.evaluate(async () => {
      const rows = await window.deckstage.listLibraryProjects();
      return Promise.all(rows.map(async row => {
        const { project } = await window.deckstage.openLibraryProject(row.id);
        return { name: row.name, id: row.id, path: row.filePath, projectId: project.projectId,
          first: project.scenes[project.homeSceneId]?.title };
      }));
    });
    const rec = await recover(ui);
    const after = {
      opened, entries, edit: rec.editDraft?.projectId, live: rec.liveShow?.projectId,
      draftRevision: rec.editDraft?.projectRevision, draftTheme: rec.editDraft?.project?.theme,
    };
    log('冷开回读', { pid: ui.pid, ...after });
    return after;
  });
}

for (const [name, origin, target] of [
  ['本地 A → 编辑草稿 B', 'local', 'B'],
  ['本地 A → 放映现场 C', 'local', 'C'],
  ['库内 A → 编辑草稿 B', 'library', 'B'],
  ['库内 A → 放映现场 C', 'library', 'C'],
  ['对照 · 本地 A → 正常打开 B', 'local', 'open'],
  ['对照 · 启动直接恢复 B', 'direct', 'B'],
  ['对照 · 启动直接恢复 C', 'direct', 'C'],
]) {
  test('D01 ' + name, async () => {
    const dir = directory(origin + '-' + target);
    const paths = Object.fromEntries(['A', 'B', 'C'].map(id => [id, write(dir, id)]));
    await seed(dir);
    if (origin === 'library') {
      const stored = await new core.LibraryStore(path.join(dir, 'profile')).saveProject(project('A'));
      assert.ok(stored.entry, stored.error);
      paths.A = stored.entry.filePath;
    }
    const before = Object.fromEntries(Object.entries(paths).map(([id, file]) => [id, stamp(file)]));
    log('保存前', { name, paths, before });
    await withApp(dir, async ui => {
      await ui.button(edit).waitFor();
      await ui.button(live).waitFor();
      if (origin !== 'direct') {
        if (origin === 'library') await ui.button('进入编辑').click();
        else await local(ui, paths.A);
        await back(ui).click();
        await ui.button('打开本地工程').waitFor();
      }
      const pending = await recover(ui);
      assert.equal(pending.editDraft?.projectId, 'project-B');
      assert.equal(pending.liveShow?.projectId, 'project-C');
      if (target === 'open') {
        await local(ui, paths.B);
        await toggle(ui);
      } else {
        await ui.button(target === 'B' ? edit : live).click();
        await back(ui).waitFor();
        if (target === 'C') {
          const audience = await audienceWindow(ui);
          const state = await audience.evaluate(async () => {
            const info = await window.deckstage.getWindowBootstrap();
            return [info.role, info.project.projectId, info.state.currentMainSceneId, info.state.awaitingRecoveryResume];
          });
          log('现场恢复核对', { state });
          assert.deepEqual(state, ['audience', 'project-C', 'Z', true]);
          await ui.page.evaluate(() => window.deckstage.stopPresentation());
        }
      }
      assert.equal(await status(ui).innerText(), '未保存变更');
      await save(ui);
      await ui.stop(true);
    });
    const copy = path.join(dir, 'copy.deckstage');
    if (fs.existsSync(copy)) paths.copy = copy;
    const { opened, entries } = await coldOpen(dir, paths);
    for (const id of ['A', 'B', 'C']) {
      assert.equal(opened[id].projectId, 'project-' + id, id + ' 文件归属改变');
      if (!(target === 'open' && id === 'B')) {
        assert.deepEqual(stamp(paths[id]), before[id], id + ' 发生无关写入');
      }
    }
    if (origin === 'library') {
      assert.equal(entries.find(row => row.path === paths.A)?.projectId, 'project-A');
    }
    if (target === 'open') assert.equal(opened.B.theme, 'dark');
    else {
      const owner = 'project-' + target;
      const saved = entries.some(row => row.projectId === owner && row.name === '工程-' + target) ||
        opened.copy?.projectId === owner;
      assert.ok(saved, '恢复给出已保存，但没有独立归属的磁盘成果');
    }
  });
}

test('D02 仅打开已保存的 A 等待自动保存，不得抹去 B 草稿及 C 现场', async () => {
  const dir = directory('switch');
  await seed(dir);
  const file = write(dir, 'A');
  const before = stamp(file);
  await withApp(dir, async ui => {
    assert.equal((await recover(ui)).editDraft?.projectId, 'project-B');
    await local(ui, file);
    const started = Date.now();
    await pause(2900);
    await back(ui).click();
    await ui.button('打开本地工程').waitFor();
    log('切项目等待', { ms: Date.now() - started, edit: (await recover(ui)).editDraft?.projectId });
    await ui.stop(true);
  });
  const after = await coldOpen(dir, { A: file });
  assert.deepEqual(stamp(file), before);
  assert.equal(after.live, 'project-C');
  assert.equal(after.edit, 'project-B', '仅打开 A 后 B 草稿消失');
});

test('D02 对照 · 恢复草稿中断两次，原草稿和现场仍可打开', async () => {
  const dir = directory('interrupted');
  await seed(dir);
  for (let attempt = 1; attempt <= 2; ++attempt) {
    await withApp(dir, async ui => {
      const current = await recover(ui);
      assert.equal(current.editDraft?.projectId, 'project-B');
      assert.equal(current.liveShow?.projectId, 'project-C');
      await ui.button(edit).click();
      await back(ui).waitFor();
      await ui.stop(true);
    });
  }
  const after = await coldOpen(dir, {});
  assert.equal(after.edit, 'project-B');
  assert.equal(after.live, 'project-C');
});

for (const op of ['撤销', '重做']) {
  for (const moment of ['立即中断', '等待自动保存', '返回项目库']) {
    test('D02 ' + op + '后' + moment + '，界面标记应与落盘版本一致', async () => {
      const dir = directory(op + '-' + moment);
      const file = write(dir, 'A');
      let observed, confirmed;
      await withApp(dir, async ui => {
        await local(ui, file);
        await toggle(ui);
        await save(ui);
        assert.equal(read(file).theme, 'dark');
        confirmed = { ...stamp(file), ...read(file) };
        const undo = ui.page.locator('button[title^="撤销 ("]');
        await undo.click();
        await ui.page.getByTitle('切换黑曜石深色主题').waitFor();
        if (op === '重做') {
          await save(ui);
          assert.equal(read(file).theme, 'light');
          confirmed = { ...stamp(file), ...read(file) };
          await ui.page.locator('button[title^="重做 ("]').click();
          await ui.page.getByTitle('切换浅色瓷白主题').waitFor();
        }
        const start = Date.now();
        if (moment === '等待自动保存') await pause(2900);
        const theme = await ui.page.locator('.ds-topbar button[title^="切换"][title$="主题"]').getAttribute('title');
        observed = {
          op, moment, current: theme.includes('浅色') ? 'dark' : 'light',
          disk: read(file).theme, status: await status(ui).innerText(),
        };
        if (moment === '返回项目库') {
          await back(ui).click();
          await ui.button('打开本地工程').waitFor();
        }
        await ui.stop(true);
        observed.ms = Date.now() - start;
      });
      const after = await coldOpen(dir, { A: file });
      const fileAfter = after.opened.A;
      const preserved = fileAfter.hash === confirmed.hash && fileAfter.theme === confirmed.theme &&
        fileAfter.activeRevision === confirmed.activeRevision && fileAfter.projectId === confirmed.projectId;
      const deltaRecovered = after.edit === confirmed.projectId && after.draftTheme === observed.current;
      log('历史操作', { ...observed, savedHash: confirmed.hash, savedRevision: confirmed.activeRevision,
        preserved, deltaRecovered, draftPresent: !!after.edit });
      assert.equal(observed.disk, confirmed.theme);
      assert.notEqual(observed.current, observed.disk, '未有效构造保存后历史差异');
      assert.ok(preserved, '最后一次已确认保存内容改变');
      if (moment === '立即中断') assert.ok(observed.ms < 2500, '中断未赶在自动保存之前');
      else assert.ok(deltaRecovered, '自动保存或回库后未能恢复历史操作');
      assert.equal(observed.status, '未保存变更', '未保存历史操作被误报已保存');
    });
  }
}

for (const drag of [true, false]) {
  test('D02 项目库' + (drag ? '拖入 B ' : '对照 · 显式导入 B 新建') + '不能改写 A', async () => {
    const dir = directory(drag ? 'drag' : 'new');
    const file = write(dir, 'A');
    const before = stamp(file);
    const ppt = path.join(dir, 'B.pptx');
    createSyntheticPptx(ppt, { prefix: 'B', slideCount: 3 });
    await withApp(dir, async ui => {
      await local(ui, file);
      await back(ui).click();
      await ui.button('打开本地工程').waitFor();
      if (drag) {
        const cdp = await ui.page.context().newCDPSession(ui.page);
        try {
          const data = { items: [], files: [ppt], dragOperationsMask: 1 };
          for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 270, data });
          }
        } finally { await cdp.detach(); }
      } else {
        await ui.select(ppt);
        await ui.button('导入 PPTX 新建项目').click();
      }
      await back(ui).waitFor();
      await ui.page.locator('.ds-ppt-tab').first().waitFor();
      await save(ui);
      await ui.stop(true);
    });
    const after = await coldOpen(dir, { A: file });
    log('导入后', { drag, original: before, sourceCount: Object.keys(read(file).sources).length,
      sceneCount: Object.keys(read(file).scenes).length });
    assert.deepEqual(stamp(file), before, '首页导入改写了 A');
    assert.ok(after.entries.some(row => row.name === 'B' && row.projectId !== 'project-A'));
  });
}

test('D02 对照 · 写入前目标临时路径被占，报告保存失败，保留最后确认内容', async () => {
  const dir = directory('busy');
  const file = write(dir, 'A');
  const before = stamp(file);
  await withApp(dir, async ui => {
    await local(ui, file);
    await toggle(ui);
    fs.mkdirSync(file + '.tmp');
    await ui.button('保存').click();
    await ui.page.locator('.ds-topbar').getByText('保存失败', { exact: true }).first().waitFor();
    log('临时目标为目录', { status: await status(ui).innerText(), before });
    await ui.stop(true);
  });
  const after = await coldOpen(dir, { A: file });
  assert.equal(after.opened.A.theme, 'light');
  assert.deepEqual(stamp(file), before);
});

for (const source of ['库内复制', '同编号异路径']) {
  test('D01 ' + source + '后恢复无路径的旧草稿不能借用前一个目标', async () => {
    const dir = directory(source);
    const profile = path.join(dir, 'profile');
    const library = new core.LibraryStore(profile);
    let paths, original, twin;
    if (source === '库内复制') {
      const first = await library.saveProject(project('A'));
      assert.ok(first.entry, first.error);
      const second = await library.duplicateProject(first.entry.id);
      assert.ok(second.entry, second.error);
      assert.notEqual(first.entry.id, second.entry.id);
      paths = { A: first.entry.filePath, twin: second.entry.filePath };
      original = read(paths.A);
      twin = read(paths.twin);
    } else {
      original = project('A');
      twin = { ...project('B'), projectId: original.projectId, activeRevision: original.activeRevision };
      paths = { A: write(dir, 'A'), twin: path.join(dir, 'external.deckstage') };
      fs.writeFileSync(paths.twin, JSON.stringify(twin));
      assert.equal(read(paths.A).projectId, read(paths.twin).projectId);
    }
    assert.notEqual(paths.A, paths.twin);
    const before = { A: stamp(paths.A), twin: stamp(paths.twin) };
    const title = '草稿独有页';
    const draft = { ...twin, name: '副本待恢复', scenes: {
      ...twin.scenes, M: { ...twin.scenes.M, title },
    } };
    // 原版格式没有可靠文件归属，不能用项目编号或修订号猜保存路径。
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'deckstage-recovery.base.json'),
      JSON.stringify({ savedAt: new Date().toISOString(), project: draft, lastMainSceneId: 'M' }));
    await withApp(dir, async ui => {
      await ui.button(edit).waitFor();
      if (source === '库内复制') {
        const first = ui.page.locator('.ds-surface').filter({ has: ui.page.getByText(original.name, { exact: true }) });
        await first.getByRole('button', { name: '进入编辑' }).click();
      } else await local(ui, paths.A);
      await back(ui).click();
      const rec = await recover(ui);
      assert.equal(rec.editDraft?.project?.scenes.M.title, title);
      await ui.button(edit).click();
      await back(ui).waitFor();
      await save(ui);
      await ui.stop(true);
    });
    const copy = path.join(dir, 'copy.deckstage');
    if (fs.existsSync(copy)) paths.copy = copy;
    const { entries } = await coldOpen(dir, paths);
    const after = { A: stamp(paths.A), twin: stamp(paths.twin) };
    const separate = entries.some(row => row.first === title && ![paths.A, paths.twin].includes(row.path)) ||
      (fs.existsSync(copy) && read(copy).scenes.M.title === title);
    log('同号分离', { source, before, after, paths, separate, ids: [original.projectId, twin.projectId],
      revisions: [original.activeRevision, twin.activeRevision], restoredTitle: read(paths.A).scenes.M.title });
    assert.deepEqual(after, before, '旧草稿改写同号异路径工程');
    assert.ok(separate, '缺少独立保存的恢复稿');
  });
}

test('D02 保存 A 不应全局清除 B 的草稿', async () => {
  const dir = directory('clear-scope');
  await seed(dir);
  const file = write(dir, 'A');
  await withApp(dir, async ui => {
    await ui.button(edit).waitFor();
    assert.equal((await recover(ui)).editDraft?.projectId, 'project-B');
    await local(ui, file);
    await toggle(ui);
    await save(ui);
    const current = await recover(ui);
    log('保存 A 后的候选', { edit: current.editDraft?.projectId, live: current.liveShow?.projectId });
    await ui.stop(true);
  });
  const after = await coldOpen(dir, { A: file });
  assert.equal(after.opened.A.theme, 'dark');
  assert.equal(after.live, 'project-C');
  assert.equal(after.edit, 'project-B', '保存 A 清除了不相关的草稿');
});

for (const overlap of [false, true]) {
  test('D01 保存回执 · ' + (overlap ? '切到同编号 B 后才收到 A 回执' : '对照 · A 回执后再切 B'), async () => {
    const dir = directory(overlap ? 'pending-switch' : 'ordered-switch');
    const paths = { A: write(dir, 'A'), B: write(dir, 'B') };
    const twin = read(paths.B);
    twin.projectId = read(paths.A).projectId;
    fs.writeFileSync(paths.B, JSON.stringify(twin));
    fs.writeFileSync(path.join(dir, 'defer-ack'), '');
    const waitMarker = async name => {
      for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, name)); ++i) await pause(10);
      assert.ok(fs.existsSync(path.join(dir, name)), '异步回执未命中 ' + name);
    };
    const release = async () => {
      fs.writeFileSync(path.join(dir, 'release-ack'), '', { flag: 'wx' });
      await waitMarker('ack-returned');
    };
    let observed;
    await withApp(dir, async ui => {
      await local(ui, paths.A);
      await toggle(ui);
      await ui.button('保存').click();
      await waitMarker('pending');
      assert.equal(read(paths.A).theme, 'dark');
      assert.equal(await status(ui).innerText(), '保存中…');
      const canSwitch = await ui.button('打开').isEnabled();
      if (!overlap || !canSwitch) {
        await release();
        await ui.page.locator('.ds-topbar').getByText('已保存', { exact: true }).first().waitFor();
      }
      await ui.select(paths.B);
      await ui.button('打开').click();
      await ui.page.getByTitle('切换黑曜石深色主题').waitFor();
      await toggle(ui);
      assert.equal(await status(ui).innerText(), '未保存变更');
      if (overlap && canSwitch) await release();
      await pause(250);
      observed = { canSwitch, overlap, status: await status(ui).innerText(), before: stamp(paths.A) };
      await ui.button('保存').click();
      await ui.page.locator('.ds-topbar').getByText('已保存', { exact: true }).first().waitFor();
      await recover(ui);
      await ui.stop(true);
    });
    const { opened } = await coldOpen(dir, paths);
    log('异步回执', { ...observed, after: stamp(paths.A), diskA: opened.A.name, diskB: opened.B.name });
    assert.deepEqual({ stable: opened.A.hash === observed.before.hash, status: observed.status,
      name: opened.A.name, savedB: opened.B.theme },
    { stable: true, status: '未保存变更', name: '工程-A', savedB: 'dark' }, '过期回执污染当前工程');
  });
}
