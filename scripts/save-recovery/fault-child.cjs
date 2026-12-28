// 每次调用都在独立临时目录、独立 Node 进程中加载产品存储模块。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const [entry, mode] = process.argv.slice(2);
const dir = process.cwd();
assert.equal(path.dirname(entry), path.dirname(dir));
const config = JSON.parse(fs.readFileSync('input.json'));
const { LibraryStore, RecoveryStore, saveProjectFile, readProjectFile } = require(entry);
const profile = path.join(dir, 'profile');
const library = new LibraryStore(profile);
const store = new RecoveryStore(profile);
const { kind, fault, target, old, next, snapshot, id, binding, original, key, protectedFiles } = config;
const isLibrary = ['project', 'cover', 'index', 'create', 'journal'].includes(kind);
const index = library.getIndexPath();
const events = mode + '.ndjson';
let count = 0;
function record(action, file, extra) {
  fs.appendFileSync(events, JSON.stringify({
    pid: process.pid, seq: ++count, action, file, ...extra,
  }) + '\n');
}
function hit(file, reason) {
  record('命中', file, { reason });
  if (reason === 'SIGKILL') process.kill(process.pid, 'SIGKILL');
  throw Object.assign(Error('注入 ' + reason), { code: reason });
}
const inject = mode === 'inject';
const where = file => file === target || file === target + '.tmp';
for (const name of ['open', 'writeFile', 'appendFile', 'truncate', 'unlink', 'rm', 'rename', 'link', 'copyFile']) {
  const fn = fsp[name];
  fsp[name] = async (file, ...args) => {
    if (name === 'open' && args[0] === 'r') return fn(file, ...args);
    const dest = ['link', 'rename', 'copyFile'].includes(name) ? args[0] : file;
    record(name, file, { dest });
    if (inject && fault === 'backup' && name === 'link' && file === target) hit(file, 'ENOSPC');
    if (inject && name === 'rename' && dest === target) {
      if (fault === 'busy') hit(dest, 'EBUSY');
      if (fault === 'before') hit(dest, 'SIGKILL');
    }
    const result = await fn(file, ...args);
    if (name === 'open') {
      const write = result.writeFile.bind(result);
      const sync = result.datasync.bind(result);
      result.writeFile = async content => {
        record('write', file, { length: Buffer.byteLength(content) });
        if (inject && where(file) && fault === 'silent') {
          const requested = Buffer.byteLength(content);
          const { bytesWritten } = await result.write(Buffer.from(content).subarray(0, 66));
          record('命中', file, { reason: 'SHORT', requested, bytesWritten });
          return;
        }
        if (inject && where(file) && ['space', 'short'].includes(fault)) {
          await write(Buffer.from(content).subarray(0, 31));
          hit(file, fault === 'space' ? 'ENOSPC' : 'EIO');
        }
        return write(content);
      };
      result.datasync = async () => {
        if (inject && where(file) && fault === 'sync') hit(file, 'EIO');
        await sync();
        record('datasync', file);
      };
    }
    if (name === 'rename') {
      record('换名完成', dest);
      if (inject && fault === 'middle' && dest === target) hit(dest, 'SIGKILL');
      if (inject && fault === 'after' && dest === (isLibrary ? index : target)) hit(dest, 'SIGKILL');
      if (inject && fault === 'wait' && dest === target) {
        fs.writeFileSync('writing', String(process.pid));
        for (let i = 0; i < 1000 && !fs.existsSync('resume'); i++) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.ok(fs.existsSync('resume'));
      }
    }
    return result;
  };
}
async function inspect() {
  if (isLibrary) {
    const rows = await library.readIndex();
    const same = rows.filter(e => e.id === id);
    if (!same.length && kind === 'create') return null;
    assert.equal(same.length, 1);
    const row = same[0];
    const opened = await library.openProject(id);
    const cover = JSON.parse(fs.readFileSync(row.coverCachePath));
    assert.equal(row.name, opened.project.name);
    assert.equal(cover.scene.title, opened.project.scenes.M.title);
    assert.equal(cover.scene.html, opened.project.scenes.M.html);
    assert.deepEqual(rows.find(e => e.id === original.id), original);
    return opened.project;
  }
  if (kind === 'external') return (await readProjectFile(target)).project;
  const result = await store.checkRecovery();
  if (result.warnings?.length) record('冷读告警', target, { warnings: result.warnings });
  const c = kind === 'live' ? result.liveShow : result.editDraft;
  assert.ok(c);
  record('恢复位置', target, { cursor: c.cursor, source: c.source });
  if (kind === 'live') assert.deepEqual(c.playbackSnapshot, snapshot);
  return c.project;
}
async function perform() {
  if (mode.startsWith('read')) return { project: await inspect() };
  if (mode === 'control') {
    const bytes = fs.readFileSync(protectedFiles[0]);
    await fsp.writeFile(protectedFiles[0], '错写');
    await fsp.writeFile(protectedFiles[0], bytes);
    return { ok: true };
  }
  if (kind === 'external') {
    const verified = !inject && fault === 'after' ? (await readProjectFile(target)).binding : binding;
    await saveProjectFile(next, target, verified);
    return { ok: true };
  }
  if (isLibrary) {
    const verified = !inject && fault === 'after' && kind !== 'create'
      ? (await library.openProject(id)).binding : binding;
    const answer = kind === 'create' ? await library.saveProject(next, null, undefined, key)
      : await library.saveProject(next, id, verified);
    return { ok: Boolean(answer.entry), error: answer.error, id: answer.entry?.id };
  }
  if (kind === 'base') return store.saveBase(next, 'M');
  if (kind === 'live') return store.saveLiveSnapshot(next, snapshot);
  const { sources, scenes, sourceStyles, ...patch } = next;
  return store.saveDelta(patch, 'M');
}
perform().then(reply => {
  record('返回', target, { ok: reply.ok, error: reply.error });
  console.log(JSON.stringify({ pid: process.pid, reply }));
}).catch(error => {
  record('异常', target, { error: error.message });
  console.log(JSON.stringify({ pid: process.pid, reply: { ok: false, error: error.message } }));
})
