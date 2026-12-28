import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { desktop, dist, log, run, sha } from './support.mjs';

export async function launch(dir, role = 'studio', srgb = false) {
  assert.equal(path.dirname(fs.realpathSync(dir)), run);
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(dir, '.ds-p0-test'), '');
  const entry = path.join(dist, 'main/index.cjs');
  const env = { ...process.env, DS_CASE: dir, DS_ENTRY: entry, HOME: dir, TMPDIR: dir };
  delete env.VITE_DEV_SERVER_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  const ticket = storage.begin(profile);
  const app = await electron.launch({
    executablePath: desktop('electron'), env, cwd: dir, timeout: 15000,
    args: [fileURLToPath(new URL('./isolated.cjs', import.meta.url)),
      '--user-data-dir=' + profile, '--disable-background-networking', '--mute-audio',
      ...(srgb ? ['--force-color-profile=srgb'] : [])],
  });
  const proc = app.process();
  storage.started(ticket,proc);
  async function stop(crash = false) {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const end = once(proc, 'exit');
    if (crash) assert.ok(storage.interrupt(ticket,proc), '主动中断未送达');
    else await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    const [code, signal] = await end;
    log('进程退出', { pid: proc.pid, code, signal });
    if (crash) assert.equal(signal, 'SIGKILL');
    else assert.equal(code, 0);
    storage.ended(ticket,code,signal,crash);
  }
  try {
    const real = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(fs.realpathSync(real), profile);
    log('隔离启动', { pid: proc.pid, real, entry: sha(fs.readFileSync(entry)) });
    let page = await app.firstWindow({ timeout: 10000 });
    // 预检用的无界面 WebContentsView 也会被 Playwright 枚举；仅向对应放映角色发操作。
    if (role !== 'studio') {
      const first = page;
      const deadline = Date.now() + 5500;
      while (Date.now() < deadline) {
        const found = app.windows().find(w => !w.isClosed() && w.url().endsWith('?role=' + role));
        if (found) { page = found; break; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      log('启动角色', { role, firstClosed: first.isClosed(), same: first === page });
      assert.ok(!page.isClosed() && page.url().endsWith('?role=' + role), '未在时限内出现目标工作窗');
    }
    page.setDefaultTimeout(5500);
    page.on('pageerror', err => log('界面异常', { error: err.message }));
    const button = name => page.getByRole('button', { name, exact: true });
    if (role === 'studio') await button('打开本地工程').waitFor();
    else await page.waitForURL('**?role=' + role);
    const select = async file => {
      assert.ok(fs.realpathSync(file).startsWith(dir + path.sep));
      await app.evaluate(({ dialog }, file) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      }, file);
    };
    return { page, app, select, button, stop, profile, pid: proc.pid };
  } catch (e) {
    await stop(true);
    throw e;
  }
}

export async function withApp(dir, fn, role = 'studio', srgb = false) {
  const ui = await launch(dir, role, srgb);
  try { return await fn(ui); }
  finally { await ui.stop(); }
}

export async function present(ui, file) {
  await ui.select(file);
  const started = await ui.page.evaluate(async () => {
    const p = await window.deckstage.openProjectDialog();
    if (p.error || !p.project) throw Error(p.error || '放映工程未打开');
    return window.deckstage.startPresentation(p.project, p.project.homeSceneId);
  });
  assert.ok(started.ok);
  return audienceWindow(ui);
}

export async function audienceWindow(ui) {
  for (let i = 0; i < 100; i++) {
    const audience = ui.app.windows().find(w => w.url().includes('role=audience'));
    if (audience) {
      audience.setDefaultTimeout(5000);
      await audience.locator('.pp-slide').first().waitFor({ state: 'attached' });
      return audience;
    }
    await ui.page.waitForTimeout(50);
  }
  throw Error('没有观众窗');
}
