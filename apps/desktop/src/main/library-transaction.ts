import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { digest, optionalRead, syncDirectory, writeAtomicFile } from './project-file.js';

interface Member {
  previous: string | null;
  next: string;
}

interface PendingSave {
  id: string;
  token: string;
  pid: number;
  previousIndex: string | null;
  nextIndex: string;
  project: Member;
  cover?: Member;
}

async function checksum(file: string) {
  const bytes = await optionalRead(file);
  return bytes ? digest(bytes) : null;
}

/** 以索引换名为提交点。意外退出后先回滚未提交的工程与封面，才能读库。 */
export class LibraryTransaction {
  private static active = new Set<string>();
  private readonly journal: string;
  private readonly index: string;

  constructor(private readonly dir: string) {
    this.journal = path.join(dir, '.pending.json');
    this.index = path.join(dir, 'index.json');
  }

  private paths(id: string, token: string) {
    if (!/^[\w-]+$/.test(id) || !/^[a-f0-9-]{36}$/.test(token)) throw Error('项目库事务标识无效');
    return {
      project: path.join(this.dir, 'projects', id + '.deckstage'),
      cover: path.join(this.dir, 'covers', id + '.cover.json'),
      backup: path.join(this.dir, '.' + token),
    };
  }

  async recover(owner?: string): Promise<void> {
    const raw = await optionalRead(this.journal);
    if (!raw) return;
    const txn: PendingSave = JSON.parse(raw.toString('utf8'));
    const paths = this.paths(txn.id, txn.token);
    if (txn.token !== owner && (txn.pid !== process.pid || LibraryTransaction.active.has(txn.token))) {
      if (!Number.isSafeInteger(txn.pid) || txn.pid <= 0) throw Error('事务进程标识无效');
      // 离线放映不占用编辑锁。独立读者也不能把另一个进程的在途写入当成崩溃。
      try {
        process.kill(txn.pid, 0);
        throw Error('项目库正在保存，请稍后再试');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    const index = await checksum(this.index);
    const committed = index === txn.nextIndex;
    if (!committed && index !== txn.previousIndex) throw Error('项目库索引已变更，保留恢复记录');
    for (const key of ['project', 'cover'] as const) {
      const item = txn[key];
      if (!item) continue;
      const file = paths[key];
      const actual = await checksum(file);
      if (actual === (committed ? item.next : item.previous)) continue;
      if (committed || actual !== item.next) throw Error('项目库成员已变更，保留恢复记录');
      if (item.previous === null) {
        await fsp.unlink(file);
      } else {
        const backup = paths.backup + '.' + key;
        if (await checksum(backup) !== item.previous) throw Error('项目库回退文件校验失败');
        await fsp.rename(backup, file);
      }
      await syncDirectory(path.dirname(file));
    }
    for (const key of ['project', 'cover'] as const) {
      if (txn[key]?.previous) await fsp.rm(paths.backup + '.' + key, { force: true });
    }
    await fsp.unlink(this.journal);
    await syncDirectory(this.dir);
  }

  async commit(
    id: string, project: string, cover: string | undefined, index: string,
    previousIndex: string | null, verify: () => Promise<void>
  ): Promise<void> {
    const token = randomUUID();
    const paths = this.paths(id, token);
    const preserve = async (key: 'project' | 'cover', next: string): Promise<Member> => ({
      previous: await checksum(paths[key]), next: digest(next),
    });
    await verify();
    const txn: PendingSave = {
      id, token, pid: process.pid, previousIndex, nextIndex: digest(index),
      project: await preserve('project', project),
      cover: cover ? await preserve('cover', cover) : undefined,
    };
    const checkIndex = async () => {
      if (await checksum(this.index) !== previousIndex) throw Error('项目库索引已被修改，保存已停止');
    };
    LibraryTransaction.active.add(token);
    try {
      await writeAtomicFile(this.journal, JSON.stringify(txn), checkIndex, true);
      // 先登记再备份，硬链接保留原文件身份，错误回退后仍可按原凭据重试。
      for (const key of ['project', 'cover'] as const) {
        if (txn[key]?.previous) await fsp.link(paths[key], paths.backup + '.' + key);
      }
      await syncDirectory(this.dir);
      await writeAtomicFile(paths.project, project, verify);
      if (cover) await writeAtomicFile(paths.cover, cover);
      await writeAtomicFile(this.index, index, checkIndex);
    } finally {
      try {
        const raw = await optionalRead(this.journal);
        if (raw && JSON.parse(raw.toString('utf8')).token === token) await this.recover(token);
      } finally {
        LibraryTransaction.active.delete(token);
      }
    }
  }
}
