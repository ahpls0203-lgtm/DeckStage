import storage from '../storage/session.cjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { log, read, run, sha } from '../p0/support.mjs';
import { withApp as isolatedApp } from '../p0/electron.mjs';
import { digest } from '../p0/pptx.mjs';

// 只管理本次新建且为空的解压目录。独立进程完整退出后记录原流校验，工程、日志和原包始终留证。
export function paired() {
  // 主动注入和后续实盘、冷开是同一场景。任一断言失败均不确认清单。
  const pending=[];
  return { withApp:(dir,action,role)=>withApp(dir,action,role,pending),
    async finish(){ for (const close of pending) await close(); } };
}

export async function withApp(dir, action, role, pending) {
  assert.equal(path.dirname(fs.realpathSync(dir)), run);
  const root = path.join(dir, 'profile', 'asset-cache');
  const cache = path.join(root, 'media');
  assert.equal(fs.existsSync(path.join(dir, 'profile')), false);
  fs.mkdirSync(root, { recursive:true });
  fs.mkdirSync(cache);
  const identity = fs.statSync(cache).ino;
  let pid;
  const result = await isolatedApp(dir, async ui => {
    pid = ui.pid;
    return action(ui);
  },role);
  assert.throws(() => process.kill(pid, 0), { code:'ESRCH' });
  assert.equal(fs.realpathSync(cache),cache);
  assert.equal(fs.statSync(cache).ino,identity);
  const files = [];
  for (const name of fs.readdirSync(cache)) {
    if (!/^[a-f0-9]{64}-\d+\.[a-z0-9]+(?:\.\d+\.\d+\.tmp)?$/i.test(name)) continue;
    const file = path.join(cache,name);
    const meta = fs.lstatSync(file);
    assert.ok(meta.isFile() && meta.nlink === 1);
    const hash = await digest(fs.createReadStream(file));
    const partial = name.endsWith('.tmp');
    if (!partial) assert.equal(hash,name.slice(0,64));
    files.push({file,hash,partial,size:meta.size,ino:meta.ino});
  }
  const entry=await storage.inventory(path.join(dir,'profile'),pid,files);
  async function close() {
    for (const { file,ino } of files) {
      assert.equal(fs.lstatSync(file).ino,ino);
    }
    log('本轮纯临时解压流清单已登记',entry);
  }
  if (pending) pending.push(close);
  else await close();
  return result;
}

export function clone(source, dest) {
  storage.clone(source, dest);
}
export const status = (ui, text) => ui.page.locator('.ds-topbar').getByText(text, { exact: true }).first().waitFor();
export async function openEditor(ui, project) {
  await ui.select(project);
  await ui.button('打开本地工程').click();
  await ui.button('更新源PPT').waitFor();
  await status(ui, '已保存');
}
export async function preview(ui, file) {
  await ui.select(file);
  await ui.button('更新源PPT').click();
  const dialog = ui.page.getByRole('dialog');
  await dialog.getByText('确认应用更新', { exact: true }).waitFor();
  const counts = (await dialog.locator('.ds-update-stats strong').allInnerTexts()).map(Number);
  log('编辑窗口预览', { counts, text: (await dialog.innerText()).slice(0, 500) });
  return counts;
}
export async function confirm(ui) {
  const dialog = ui.page.getByRole('dialog');
  await dialog.getByText('确认应用更新', { exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await status(ui, '未保存变更');
}
export async function save(ui, file) {
  await ui.button('保存').click();
  await status(ui, '已保存');
  const p = read(file);
  log('保存实盘', { file, sha: sha(fs.readFileSync(file)), pages: p.mainOrder.length, rev: Object.values(p.sources).map(s => s.revisionId) });
  return p;
}
export async function reopen(ui, file) {
  await ui.select(file);
  const opened = await ui.page.evaluate(() => window.deckstage.openProjectDialog());
  assert.ok(opened.project, opened.error);
  assert.deepEqual(opened.missingSources, []);
  return opened.project;
}
