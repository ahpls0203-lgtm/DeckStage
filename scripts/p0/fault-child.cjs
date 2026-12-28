// 仅在一次性子进程中注入错误，保留文件及命中位置供父进程在冷启动后核对。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const [modulePath, fault] = process.argv.slice(2);
const dir = process.cwd();
assert.equal(path.dirname(modulePath), path.dirname(dir));
const input = JSON.parse(fs.readFileSync('fixture.json', 'utf8'));
const { RecoveryStore } = require(modulePath);
const store = new RecoveryStore(dir);

async function main() {
  if (fault === 'read') {
    const { editDraft } = await store.checkRecovery();
    const p = editDraft?.project;
    console.log(JSON.stringify({ pid: process.pid, id: p?.projectId, revision: p?.activeRevision,
      name: p?.name, scene: p?.scenes.M.title }));
    return;
  }
  const { first, delta, next } = input;
  assert.equal((await store.saveBase(first, 'M')).ok, true);
  assert.equal((await store.saveDelta(delta, 'M')).ok, true);
  const base = store.getBasePath();
  const wal = store.getWalPath();
  const marker = extra => fs.writeFileSync('fault.json', JSON.stringify({
    fault, pid: process.pid, base: path.basename(base), wal: path.basename(wal), ...extra,
  }), { flag: 'wx' });
  const cut = () => {
    marker({ cut: true });
    process.kill(process.pid, 'SIGKILL');
  };
  const error = code => {
    marker({ code });
    throw Object.assign(new Error('隔离注入 ' + code), { code });
  };
  const rename = fsp.rename;
  const open = fsp.open;
  const rm = fsp.rm;
  fsp.rename = async (from, to) => {
    if (to === base && fault === 'before') cut();
    if (to === base && fault === 'lock') error('EBUSY');
    const result = await rename(from, to);
    if (to === base && (fault === 'after' || fault === 'undo-branch')) cut();
    return result;
  };
  fsp.open = async (file, ...args) => {
    const fh = await open(file, ...args);
    if (file === base + '.tmp' && fault === 'disk') {
      const writeFile = fh.writeFile.bind(fh);
      fh.writeFile = async text => {
        await writeFile(text.slice(0, 31), 'utf8');
        error('ENOSPC');
      };
    }
    return fh;
  };
  fsp.rm = async (file, ...args) => {
    if (file === wal && fault === 'unlink') error('EACCES');
    return rm(file, ...args);
  };
  let reply;
  if (fault === 'tail' || fault === 'repair') {
    fs.appendFileSync(wal, '{"seq":2,"patch":{"projectId":"unfinished');
    marker({ tail: true });
    if (fault === 'repair') {
      reply = await store.saveDelta({ ...delta, name: '再次确认', activeRevision: 4 }, 'M');
    }
  } else if (fault === 'same-id') {
    const line = fs.readFileSync(wal, 'utf8');
    reply = await store.saveBase(next, 'M');
    assert.equal(reply.ok, true);
    fs.appendFileSync(wal, line);
    marker({ oldWal: true });
  } else {
    reply = await store.saveBase(next, 'M');
    if (fault === 'clean') marker({ complete: true });
  }
  console.log(JSON.stringify({ reply }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
