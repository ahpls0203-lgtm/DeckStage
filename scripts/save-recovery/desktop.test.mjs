import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { desktop, directory, dist, log, project, read, snapshot, stamp } from '../p0/support.mjs';
import { audienceWindow, withApp } from '../p0/electron.mjs';
import { LibraryStore, readProjectFile, RecoveryStore } from './modules.mjs';

const back = ui => ui.page.getByTitle('返回项目库', { exact: true });
const menu = ui => ui.page.getByTitle('更多文件操作', { exact: true });
const status = (ui, text) => ui.page.locator('.ds-topbar').getByText(text, { exact: true }).first().waitFor();
const info = ui => ui.page.evaluate(() => window.deckstage.checkRecovery());
const resume = async (ui, live = false) => {
  await ui.button(live ? '恢复现场（暂停待继续）' : '恢复继续编辑').click();
  await back(ui).waitFor();
  if (live) {
    const audience = await audienceWindow(ui);
    const snap = await audience.evaluate(() => window.deckstage.getWindowBootstrap());
    assert.equal(snap.project.projectId, 'project-C');
    assert.equal(snap.state.currentMainSceneId, 'Z');
    assert.equal(snap.state.awaitingRecoveryResume, true);
    const receipt = await ui.page.evaluate(() => window.deckstage.stopPresentation());
    assert.ok(receipt.ok, receipt.error);
  }
  await status(ui, '未保存变更');
};
async function rename(ui, name) {
  await menu(ui).click();
  const input = ui.page.getByLabel('项目名称', { exact: true });
  await input.fill(name);
  await input.press('Enter');
  await ui.page.keyboard.press('Escape');
  await status(ui, '未保存变更');
}
async function save(ui) {
  await ui.button('保存').click();
  await status(ui, '已保存');
}
async function copy(ui) {
  await menu(ui).click();
  await ui.page.getByText('另存为新副本…', { exact: true }).click();
}
async function open(ui, file) {
  await ui.select(file);
  await ui.button('打开本地工程').click();
  await back(ui).waitFor();
}
async function home(ui) {
  await back(ui).click();
  await ui.button('打开本地工程').waitFor();
}
function external(dir, label) {
  const file = path.join(dir, label + '.deckstage');
  fs.writeFileSync(file, JSON.stringify(project(label)), { flag: 'wx' });
  return file;
}
async function setup(label, libraryOrigin, bound) {
  const dir = directory(label), profile = path.join(dir, 'profile');
  const library = new LibraryStore(profile), store = new RecoveryStore(profile);
  const files = {}, bindings = {};
  for (const id of ['A', 'B', 'C']) {
    // 交叉库内和外部保存目标，所有无归属项仍有同 ID 同名的真实原件。
    if (id === 'A' ? libraryOrigin : !libraryOrigin) {
      const saved = await library.saveProject(project(id));
      assert.ok(saved.entry, saved.error);
      files[id] = saved.entry.filePath;
      bindings[id] = saved.binding;
    } else {
      files[id] = external(dir, id);
      bindings[id] = (await readProjectFile(files[id])).binding;
    }
  }
  const b = project('B'), c = project('C');
  const edit = await store.saveBase(b, 'M', { key: randomUUID(), binding: bound ? bindings.B : undefined });
  const live = await store.saveLiveSnapshot(c, snapshot(c), { key: randomUUID(), binding: bound ? bindings.C : undefined });
  assert.ok(edit.ok && live.ok);
  const before = Object.fromEntries(Object.entries(files).map(([k, file]) => [k, stamp(file)]));
  const index = await library.readIndex();
  return { dir, profile, files, before, index, bindings, library, edit, live };
}

// 在真实主进程中记录发生过的文件动作，写后改回也会留在记录里。
async function monitor(ui, files, fault) {
  const report = path.join(path.dirname(ui.profile), 'events-' + ui.pid + '.ndjson');
  await ui.app.evaluate(({ ipcMain }, { report, files, fault }) => {
    const fs = process.getBuiltinModule('fs');
    const fsp = fs.promises;
    let seq = 0;
    const record = (action, file, extra = {}) =>
      fs.appendFileSync(report, JSON.stringify({ seq: ++seq, action, file, ...extra }) + '\n');
    record('开始', report, { files, pid: process.pid });
    const matches = file => fault && String(file).includes(fault.part) && !fs.existsSync(report + '.release');
    for (const method of ['open', 'writeFile', 'truncate', 'rename', 'link', 'unlink', 'rm', 'appendFile', 'copyFile']) {
      const original = fsp[method];
      fsp[method] = async (file, ...args) => {
        if (method === 'open' && args[0] === 'r') return original(file, ...args);
        const dest = ['link', 'rename', 'copyFile'].includes(method) ? args[0] : file;
        record(method, file, { dest });
        if (method === 'rename' && matches(dest) && fault.mode === 'busy') {
          record('命中', dest, { reason: 'EBUSY' });
          throw Object.assign(Error('EBUSY'), { code: 'EBUSY' });
        }
        const result = await original(file, ...args);
        if (method === 'open') {
          const sync = result.datasync.bind(result);
          const write = result.writeFile.bind(result);
          result.writeFile = async content => {
            if (matches(file) && ['silent', 'space', 'short'].includes(fault.mode)) {
              const { bytesWritten } = await result.write(Buffer.from(content).subarray(0, 66));
              const reason = { silent: 'SHORT', space: 'ENOSPC', short: 'EIO' }[fault.mode];
              record('命中', file, { reason, requested: Buffer.byteLength(content), bytesWritten,
                size: (await result.stat()).size });
              if (fault.mode === 'silent') return;
              throw Object.assign(Error(reason), { code: reason });
            }
            return write(content);
          };
          result.datasync = async () => {
            if (matches(file) && fault.mode === 'sync') {
              record('命中', file, { reason: 'EIO' });
              throw Object.assign(Error('EIO'), { code: 'EIO' });
            }
            await sync();
            record('同步', file);
          };
        }
        if (method === 'rename') record('换名完成', dest);
        return result;
      };
    }
    for (const api of ['save-project', 'save-project-to-library', 'save-recovery', 'save-recovery-delta', 'stop-presentation']) {
      const channel = 'deckstage:' + api;
      const handler = ipcMain._invokeHandlers.get(channel);
      if (typeof handler !== 'function') throw Error('缺少实际 IPC ' + channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (...args) => {
        const reply = await handler(...args);
        record('IPC', api, { ok: reply.ok, error: reply.error, binding: reply.binding, cursor: reply.cursor });
        if (fault?.mode === 'late' && api === fault.part && !fs.existsSync(report + '.release')) {
          for (let i = 0; i < 1000 && !fs.existsSync(report + '.release'); i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          if (!fs.existsSync(report + '.release')) throw Error('阻塞回执超时');
          record('放回应答', api);
        }
        return reply;
      });
    }
  }, { report, files, fault });
  return {
    report, release: () => fs.writeFileSync(report + '.release', '', { flag: 'wx' }),
    trace: () => fs.readFileSync(report, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
  };
}
async function waitEvent(tracker, predicate) {
  for (let i = 0; i < 400; i++) {
    const event = tracker.trace().find(predicate);
    if (event) return event;
    await pause(25);
  }
  assert.fail('未命中观察点 ' + tracker.report);
}

async function verifyCold(c, target, bound, name) {
  const pids = new Set();
  for (let i = 0; i < 2; i++) {
    await withApp(c.dir, async ui => {
      pids.add(ui.pid);
      const rows = await ui.page.evaluate(() => window.deckstage.listLibraryProjects());
      const row = rows.find(r => r.name === name);
      const file = bound ? c.files[target] : row?.filePath;
      assert.ok(file);
      if (bound && c.bindings[target].libraryId) assert.equal(row?.id, c.bindings[target].libraryId);
      if (!bound) {
        assert.ok(!Object.values(c.files).includes(file));
        assert.equal(rows.length, c.index.length + 1);
      }
      await ui.select(file);
      const result = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
      assert.equal(result.project?.projectId, 'project-' + target);
      assert.equal(result.project?.name, name);
      assert.deepEqual(result.project?.mainOrder, ['M', 'Z']);
      const rec = await info(ui);
      if (target !== 'B') assert.equal(rec.editDraft?.projectId, 'project-B');
      if (target !== 'C') assert.equal(rec.liveShow?.projectId, 'project-C');
      log('双冷开', { pid: ui.pid, target, bound, name, file, identity: result.binding.identity,
        drafts: rec.candidates.map(x => [x.source, x.projectId, x.cursor]) });
      for (const [id, file] of Object.entries(c.files)) {
        if (id === target && bound) continue;
        assert.deepEqual(stamp(file), c.before[id]);
      }
      const raw = await c.library.readIndex();
      for (const entry of c.index) {
        if (entry.filePath !== file) assert.deepEqual(raw.find(e => e.id === entry.id), entry);
      }
    });
  }
  assert.equal(pids.size, 2);
}

for (let n = 1; n <= 9; ++n) {
  const label = 'D01.00' + n;
  test(label + ' 真实改名确认、强杀及两次冷开', async () => {
    const libraryOrigin = n <= 4;
    const bound = n % 2 === 1;
    const target = n === 9 ? 'A' : (n - 1) % 4 < 2 ? 'B' : 'C';
    const c = await setup(label, libraryOrigin, bound);
    const name = label + '-确认';
    await withApp(c.dir, async ui => {
      const unrelated = Object.entries(c.files).filter(([id]) => !bound || id !== target).map(([, f]) => f);
      for (const row of c.index) if (unrelated.includes(row.filePath)) unrelated.push(row.coverCachePath);
      const watch = await monitor(ui, unrelated);
      if (libraryOrigin) {
        await ui.button('进入编辑').click();
        await back(ui).waitFor();
      } else await open(ui, c.files.A);
      if (n !== 9) {
        await home(ui);
        await resume(ui, target === 'C');
        assert.equal(await ui.page.locator('button[title^="撤销 ("]').isEnabled(), false);
      }
      await rename(ui, name);
      await save(ui);
      await ui.stop(true);
      const trace = watch.trace();
      const writes = trace.filter(e => e.action === '换名完成' && e.file.endsWith('.deckstage'));
      assert.equal(writes.length, 1);
      assert.deepEqual(trace.filter(e => [e.file, e.dest].some(f => f && unrelated.some(
        p => f === p || f.startsWith(p + '.')))), []);
      log('非目标零写', { target, unrelated, report: watch.report, writes });
    });
    await verifyCold(c, target, bound, name);
  });
}

test('D01.010 取消另存仍保留恢复项', async () => {
  const c = await setup('D01.010', true, false);
  await withApp(c.dir, async ui => {
    await resume(ui);
    await ui.app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true });
    });
    const watch = await monitor(ui, Object.values(c.files));
    await copy(ui);
    const reply = await waitEvent(watch, e => e.action === 'IPC' && e.file === 'save-project');
    assert.ok(!reply.binding && !reply.error);
    await status(ui, '未保存变更');
    await ui.stop(true);
  });
  await withApp(c.dir, async ui => {
    assert.deepEqual((await info(ui)).editDraft.cursor, c.edit.cursor);
    for (const [id, file] of Object.entries(c.files)) assert.deepEqual(stamp(file), c.before[id]);
  });
});

test('D01.011 恢复现场后替换目标，拒绝错写且可另存', async () => {
  const c = await setup('D01.011', true, true);
  await withApp(c.dir, async ui => {
    await resume(ui, true);
    await rename(ui, '留下现场修改');
    const replacement = external(c.dir, 'Z');
    fs.renameSync(replacement, c.files.C);
    const before = stamp(c.files.C);
    await ui.button('保存').click();
    await status(ui, '保存失败');
    await copy(ui);
    await status(ui, '已保存');
    assert.deepEqual(stamp(c.files.C), before);
    assert.equal(read(path.join(c.dir, 'copy.deckstage')).name, '留下现场修改');
    assert.deepEqual((await info(ui)).editDraft.cursor, c.edit.cursor);
    log('换件拒写后另存', { before, after: stamp(c.files.C), copy: stamp(path.join(c.dir, 'copy.deckstage')) });
  });
});

test('D01.012 库 A 提交已成功，应答阻塞时切换恢复 B', async () => {
  const c = await setup('D01.012', true, true);
  await withApp(c.dir, async ui => {
    const tracker = await monitor(ui, [], { mode: 'late', part: 'save-project-to-library' });
    await ui.button('进入编辑').click();
    await rename(ui, '库 A 正式');
    await ui.button('保存').click();
    await waitEvent(tracker, e => e.action === 'IPC' && e.file === 'save-project-to-library');
    await status(ui, '保存中…');
    const confirmed = stamp(c.files.A);
    await home(ui);
    const card = ui.page.locator('.ds-surface').filter({ has: ui.page.getByText('工程-B', { exact: true }) });
    await card.getByRole('button', { name: '恢复继续编辑' }).click();
    await rename(ui, '迟到后仍是 B');
    tracker.release();
    await waitEvent(tracker, e => e.action === '放回应答');
    await pause(100);
    await status(ui, '未保存变更');
    await save(ui);
    assert.equal(read(c.files.B).name, '迟到后仍是 B');
    assert.deepEqual(stamp(c.files.A), confirmed);
    assert.equal(read(c.files.A).name, '库 A 正式');
    log('应答次序', { events: tracker.report, confirmed, b: stamp(c.files.B) });
  });
});

for (let n = 1; n <= 7; n++) {
  const label = 'D02.00' + n;
  test(label + ' 历史操作与正式版本的差异', async () => {
    const dir = directory(label);
    const a = external(dir, 'A'), b = external(dir, 'B');
    const redo = n > 3 && n < 7;
    const expected = redo ? '状态一' : '状态二';
    const draft = redo ? '状态二' : '状态一';
    await withApp(dir, async ui => {
      await open(ui, a);
      await rename(ui, '状态一');
      await rename(ui, '状态二');
      const undo = () => ui.page.locator('button[title^="撤销 ("]').click();
      const forward = () => ui.page.locator('button[title^="重做 ("]').click();
      if (redo) await undo();
      await save(ui);
      assert.equal(read(a).name, expected);
      const before = stamp(a);
      const started = Date.now();
      if (redo) await forward();
      else await undo();
      await status(ui, '未保存变更');
      if (n === 7) {
        await forward();
        await status(ui, '已保存');
      } else if (n % 3 === 0) {
        await ui.select(b);
        await ui.button('打开').click();
        await status(ui, '已保存');
        await rename(ui, 'B 正式');
        await save(ui);
        assert.equal(read(b).name, 'B 正式');
      } else {
        if (n % 3 === 2) await pause(2800);
        await ui.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
        await ui.page.getByText(/有未保存的编辑/).waitFor();
        if (n % 3 === 1) assert.ok(Date.now() - started < 2500);
        await ui.button('取消').click();
      }
      await ui.stop(true);
      assert.deepEqual(stamp(a), before);
      log('正式内容', { label, before, name: read(a).name, ms: Date.now() - started });
    });
    await withApp(dir, async ui => {
      const restored = (await info(ui)).editDraft;
      log('历史冷读', { label, name: restored?.projectName, disk: read(a).name });
      if (n < 7 && n % 3 !== 1) {
        assert.equal(restored?.projectName, draft);
        assert.equal(restored?.binding.filePath, a);
      }
      if (n === 7) assert.equal(restored, null);
      assert.equal(read(a).name, expected);
    });
  });
}

test('D02.008 首页拖入和显式新建同一十九页样稿', async () => {
  const results = [];
  for (const drag of [false, true]) {
    const dir = directory('D02.008-' + drag);
    const a = external(dir, 'A'), before = stamp(a), file = path.join(dir, '十九页.pptx');
    storage.clone(path.join(process.env.DS_VERIFY_INPUTS, 'nineteen.pptx'), file);
    await withApp(dir, async ui => {
      await open(ui, a);
      await home(ui);
      if (drag) {
        const cdp = await ui.page.context().newCDPSession(ui.page);
        try {
          for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 270,
              data: { items: [], files: [file], dragOperationsMask: 1 } });
          }
        } finally { await cdp.detach(); }
      } else {
        await ui.select(file);
        await ui.button('导入 PPTX 新建项目').click();
      }
      await back(ui).waitFor();
      await save(ui);
      const [row] = await ui.page.evaluate(() => window.deckstage.listLibraryProjects());
      const p = read(row.filePath);
      assert.equal(p.name, '十九页');
      assert.equal(p.mainOrder.length, 19);
      assert.equal(Object.keys(p.scenes).length, 19);
      assert.equal(Object.values(p.sources).length, 1);
      assert.equal(Object.values(p.sources)[0].role, 'primary');
      assert.deepEqual(stamp(a), before);
      results.push(p.mainOrder.map(id => p.scenes[id].identity.contentHash));
    });
  }
  assert.deepEqual(results[1], results[0]);
});

test('D02.009 三个候选齐全，时间先后不影响入口', async () => {
  const c = await setup('D02.009', true, true);
  const store = new RecoveryStore(c.profile);
  const older = { ...snapshot(project('C')), savedAt: '2020-01-01T00:00:00Z' };
  assert.ok((await store.saveLiveSnapshot(project('C'), older, { key: c.live.cursor.key,
    cursor: c.live.cursor, binding: c.bindings.C })).ok);
  assert.ok((await store.saveBase(project('A'), 'M', { key: randomUUID(), binding: c.bindings.A })).ok);
  await withApp(c.dir, async ui => {
    assert.equal(await ui.button('恢复继续编辑').count(), 2);
    assert.equal(await ui.button('恢复现场（暂停待继续）').count(), 1);
    const candidates = (await info(ui)).candidates;
    assert.deepEqual(candidates.map(e => e.projectId).sort(), ['project-A', 'project-B', 'project-C']);
    assert.equal(candidates.at(-1).savedAt, older.savedAt);
    await ui.button('恢复继续编辑').first().click();
    await home(ui);
    assert.equal(await ui.button('恢复继续编辑').count(), 2);
  });
});

test('D02.010 逐个丢弃只影响指定编辑和现场', async () => {
  const c = await setup('D02.010', true, true);
  const store = new RecoveryStore(c.profile);
  const a = await store.saveBase(project('A'), 'M', { key: randomUUID() });
  assert.ok(a.ok);
  await withApp(c.dir, async ui => {
    await ui.page.locator('.ds-surface').filter({ has: ui.page.getByText('工程-B', { exact: true }) })
      .getByRole('button', { name: '忽略草稿' }).click();
    await ui.button('忽略草稿').nth(1).waitFor({ state: 'detached' });
    assert.deepEqual((await info(ui)).editDraft.cursor, a.cursor);
    assert.deepEqual((await info(ui)).liveShow.cursor, c.live.cursor);
    await ui.button('忽略现场').click();
    await ui.button('忽略现场').waitFor({ state: 'detached' });
    const remaining = (await info(ui)).candidates;
    assert.equal(remaining.length, 1);
    assert.deepEqual(remaining[0].cursor, a.cursor);
  });
});

test('D02.011 已有增量恢复过程中两次中断再双冷开', async () => {
  const c = await setup('D02.011', true, true);
  const store = new RecoveryStore(c.profile);
  const { sources, scenes, sourceStyles, ...patch } = project('B');
  const receipt = await store.saveDelta({ ...patch, name: '中断前确认' }, 'M',
    { key: c.edit.cursor.key, cursor: c.edit.cursor, binding: c.bindings.B });
  assert.ok(receipt.ok);
  for (let i = 0; i < 4; i++) {
    await withApp(c.dir, async ui => {
      const recovery = await info(ui);
      assert.equal(recovery.editDraft.projectName, '中断前确认');
      assert.deepEqual(recovery.editDraft.cursor, receipt.cursor);
      assert.deepEqual(recovery.liveShow.cursor, c.live.cursor);
      if (i < 2) {
        await resume(ui);
        await ui.stop(true);
      }
    });
  }
});

test('D02.016 自动保存应答排队时手存、取消退出再切项目', async () => {
  const dir = directory('D02.016');
  const a = external(dir, 'A'), b = external(dir, 'B');
  await withApp(dir, async ui => {
    await open(ui, a);
    const tracker = await monitor(ui, [], { mode: 'late', part: 'save-recovery' });
    await rename(ui, '排队的 A');
    await waitEvent(tracker, e => e.action === 'IPC' && e.file === 'save-recovery');
    await rename(ui, '确认的 A');
    await ui.button('保存').click();
    await status(ui, '保存中…');
    await ui.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await ui.page.getByText(/有未保存的编辑/).waitFor();
    await ui.button('取消').click();
    tracker.release();
    await status(ui, '已保存');
    assert.equal(read(a).name, '确认的 A');
    await ui.select(b);
    await ui.button('打开').click();
    await ui.page.getByTitle('切换黑曜石深色主题').waitFor();
    await pause(100);
    await rename(ui, 'B 的草稿');
    await home(ui);
    assert.equal((await info(ui)).editDraft.projectName, 'B 的草稿');
    assert.equal(read(a).name, '确认的 A');
    assert.equal(read(b).name, '工程-B');
    log('排队应答', { report: tracker.report });
  });
});

for (const mode of ['silent', 'sync']) {
  const label = mode === 'silent' ? '附加-静默短写' : '附加-D02.044';
  test(label + ' 自动保存失败有 IPC 回执和提示，重试后冷开', async () => {
    const dir = directory(label);
    const file = external(dir, 'A'), before = stamp(file);
    await withApp(dir, async ui => {
      const tracker = await monitor(ui, [file], { mode, part: 'wal.ndjson' });
      await open(ui, file);
      await rename(ui, '确认草稿');
      const base = await waitEvent(tracker, e => e.file === 'save-recovery' && e.action === 'IPC');
      assert.ok(base.ok);
      await rename(ui, '最新修改');
      const hit = await waitEvent(tracker, e => e.action === '命中');
      const reply = await waitEvent(tracker, e => e.action === 'IPC' && e.file === 'save-recovery-delta');
      assert.equal(reply.ok, false);
      if (mode === 'silent') {
        assert.equal(hit.bytesWritten, 66);
        assert.equal(hit.size, 66);
        assert.ok(hit.requested > 66);
        assert.match(reply.error, /写入不完整/);
      } else assert.match(reply.error, /EIO/);
      await ui.page.getByText(/自动保存失败/).waitFor();
      await status(ui, '未保存变更');
      assert.deepEqual(stamp(file), before);
      assert.equal((await info(ui)).editDraft.projectName, '确认草稿');
      assert.equal((await new RecoveryStore(ui.profile).checkRecovery()).editDraft.projectName, '确认草稿');
      tracker.release();
      await home(ui);
      assert.equal((await info(ui)).editDraft.projectName, '最新修改');
      assert.equal(tracker.trace().filter(e => e.action === '命中').length, 1);
      const retry = tracker.trace().filter(e => e.file === 'save-recovery-delta' && e.action === 'IPC').at(-1);
      assert.ok(retry.ok);
      log('自动保存故障', { report: tracker.report, hit, reply, retry, before });
      await ui.stop(true);
    });
    for (let i = 0; i < 2; i++) await withApp(dir, async ui => {
      assert.equal((await info(ui)).editDraft.projectName, '最新修改');
      assert.deepEqual(stamp(file), before);
    });
  });
}

for (const [i, mode] of ['space', 'busy', 'short', 'sync'].entries()) {
  const label = '附加-D02.0' + (47 + i);
  test(label + ' 现场写入失败可见并能重试', async () => {
    const dir = directory(label);
    const file = external(dir, 'C');
    const before = stamp(file);
    const profile = path.join(dir, 'profile');
    const store = new RecoveryStore(profile);
    const p = project('C'), context = { key: randomUUID() };
    const saved = await store.saveLiveSnapshot(p, snapshot(p), context);
    assert.ok(saved.ok);
    context.cursor = saved.cursor;
    await withApp(dir, async ui => {
      const tracker = await monitor(ui, [file], { mode, part: 'deckstage-live-snapshot.json' });
      const play = async () => ui.page.evaluate(async ({ project, context }) => {
        const bridge = window.deckstage;
        await bridge.startPresentation(project, 'M', null, false, context);
        return bridge.stopPresentation();
      }, { project: { ...p, name: '新现场' }, context });
      const result = await play();
      assert.equal(result.ok, false);
      await ui.page.getByText(/现场保存失败/).waitFor();
      const hits = tracker.trace().filter(e => e.action === '命中');
      assert.equal(hits.length, 1);
      assert.match(result.error, new RegExp(hits[0].reason));
      const old = (await info(ui)).liveShow;
      assert.equal(old.projectName, '工程-C');
      assert.equal(old.playbackSnapshot.currentMainSceneId, 'Z');
      tracker.release();
      const retried = await play();
      assert.ok(retried.ok, retried.error);
      assert.equal((await info(ui)).liveShow.projectName, '新现场');
      log('现场写入应答', { report: tracker.report, hits, result, retried });
      assert.deepEqual(stamp(file), before);
      await ui.stop(true);
    });
    for (let j = 0; j < 2; j++) await withApp(dir, async ui => {
      const rec = (await info(ui)).liveShow;
      assert.equal(rec.projectName, '新现场');
      assert.equal(rec.playbackSnapshot.currentMainSceneId, 'M');
    });
  });
}

test('附加-新建提交后应答前中断，恢复重试不产生第二个项目', async () => {
  const dir = directory('create-late');
  const profile = path.join(dir, 'profile');
  const library = new LibraryStore(profile);
  const store = new RecoveryStore(profile);
  const saved = await store.saveBase(project('B'), 'M', { key: randomUUID() });
  assert.ok(saved.ok);
  await withApp(dir, async ui => {
    const watch = await monitor(ui, [], { mode: 'late', part: 'save-project-to-library' });
    await resume(ui);
    await rename(ui, '建项只提交一次');
    await ui.button('保存').click();
    const result = await waitEvent(watch, e => e.action === 'IPC' && e.file === 'save-project-to-library');
    assert.ok(result.binding);
    await status(ui, '保存中…');
    await ui.stop(true);
  });
  const before = await library.readIndex();
  assert.equal(before.length, 1);
  const stamps = () => [before[0].filePath, before[0].coverCachePath, library.getIndexPath()].map(stamp);
  const original = stamps();
  await withApp(dir, async ui => {
    await resume(ui);
    await save(ui);
    await ui.stop(true);
  });
  assert.deepEqual(await library.readIndex(), before);
  assert.deepEqual(stamps(), original);
  await withApp(dir, async ui => {
    assert.equal((await info(ui)).editDraft, null);
    const rows = await ui.page.evaluate(() => window.deckstage.listLibraryProjects());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, '建项只提交一次');
    log('建项重试', { dir, original, stamps: stamps(), count: rows.length });
  });
});

test('附加-编辑进程独占且同一资料区仍可独立离线放映', async () => {
  const dir = directory('editor-lock');
  await withApp(dir, async ui => {
    const env = { ...process.env, HOME: dir, TMPDIR: dir, DS_CASE: dir, DS_ENTRY: path.join(dist, 'main/index.cjs') };
    delete env.VITE_DEV_SERVER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    // 直接启动的第二进程和 Playwright 一样，等 Electron 主模块就绪后才安装隐藏窗口外壳。
    delete env.NODE_OPTIONS;
    const result = spawnSync(desktop('electron'), [
      fileURLToPath(new URL('../fidelity/hidden.cjs', import.meta.url)),
      '--user-data-dir=' + ui.profile, '--disable-background-networking', '--mute-audio',
    ], { cwd: dir, env, timeout: 12000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await ui.app.evaluate(({ app }) => app.hasSingleInstanceLock()), true);
    fs.mkdirSync(path.join(dir, 'show'));
    fs.writeFileSync(path.join(dir, 'show/manifest.json'), JSON.stringify(project('离线')), { flag: 'wx' });
    await withApp(dir, async show => {
      const boot = await show.page.evaluate(() => window.deckstage.getWindowBootstrap());
      assert.equal(boot.isOfflineShowMode, true);
      assert.equal(boot.project.projectId, 'project-离线');
      assert.notEqual(show.pid, ui.pid);
      log('进程互斥', { editor: ui.pid, rejected: result.pid, status: result.status, show: show.pid, role: boot.role });
    }, 'show-offline');
    await ui.button('打开本地工程').waitFor();
    assert.equal((await ui.page.evaluate(() => window.deckstage.getWindowBootstrap())).role, 'studio');
  });
});
