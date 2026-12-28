import { createHash, randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { DeckProjectSchema, type DeckProject } from '@deckstage/project';
import type { ProjectBinding } from '../shared/ipc.js';
import { dehydrateMediaUrls } from './publisher.js';

export function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** IPC 保留值为 undefined 的可选键，JSON 不保留。重试应比较实际可持久化的数据。 */
export function sameStoredValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return isDeepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
}

export function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

export async function optionalRead(file: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(file);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

export async function syncDirectory(dir: string): Promise<void> {
  // 在支持目录同步的平台上，确认换名本身也已提交。
  if (process.platform === 'win32') return;
  const handle = await fsp.open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeAtomicFile(
  target: string,
  content: string | Buffer,
  beforeCommit?: () => Promise<void>,
  exclusive = false
): Promise<void> {
  const dir = path.dirname(target);
  await fsp.mkdir(dir, { recursive: true });
  let tmp = target + '.tmp';
  const handle = await fsp.open(tmp, 'wx', 0o600).catch(async error => {
    // 崩溃遗留的普通文件保留以备核查，目录、链接或其他错误仍须报错。
    if (error.code !== 'EEXIST' || !(await fsp.lstat(tmp)).isFile()) throw error;
    tmp += '.' + randomUUID();
    return fsp.open(tmp, 'wx', 0o600);
  });
  let moved = false;
  try {
    try {
      await handle.writeFile(content);
      if ((await handle.stat()).size !== Buffer.byteLength(content)) throw Error('临时文件写入不完整');
      await handle.datasync();
    } finally {
      await handle.close();
    }
    await beforeCommit?.();
    if (exclusive) {
      // 新建绝不覆盖对话框打开后才出现的同名文件。
      await fsp.link(tmp, target);
      await fsp.unlink(tmp);
    } else {
      await fsp.rename(tmp, target);
    }
    moved = true;
    await syncDirectory(dir);
  } finally {
    if (!moved) await fsp.rm(tmp, { force: true });
  }
}

export async function readProjectFile(filePath: string, libraryId?: string) {
  const canonical = await fsp.realpath(filePath);
  const handle = await fsp.open(canonical, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    const raw = await handle.readFile();
    const project = DeckProjectSchema.parse(JSON.parse(raw.toString('utf8')));
    const binding: ProjectBinding = {
      projectId: project.projectId,
      filePath: canonical,
      libraryId,
      identity: [stat.dev, stat.ino, stat.mtimeNs, stat.size, digest(raw)].join(':'),
    };
    return { project, binding };
  } finally {
    await handle.close();
  }
}

export async function assertBinding(
  binding: ProjectBinding | undefined,
  projectId: string,
  file: string,
  libraryId?: string
): Promise<void> {
  if (binding && binding.projectId === projectId && binding.libraryId === libraryId &&
      binding.filePath === file) {
    const current = (await readProjectFile(file, libraryId)).binding;
    if (current.filePath === file && current.projectId === projectId &&
        current.identity === binding.identity) return;
  }
  throw Error('原工程已被移动、替换或修改，请另存为新副本');
}

// 同一进程的连续 IPC 也必须在上次换名之后重新验证原文件身份。
const writes = new Map<string, Promise<void>>();

export async function saveProjectFile(
  project: DeckProject, target: string, binding?: ProjectBinding
): Promise<ProjectBinding> {
  const previous = writes.get(target) ?? Promise.resolve();
  const run = previous.then(() => persistProject(project, target, binding));
  const next = run.then(() => undefined, () => undefined);
  writes.set(target, next);
  try {
    return await run;
  } finally {
    if (writes.get(target) === next) writes.delete(target);
  }
}

async function persistProject(
  project: DeckProject, target: string, binding?: ProjectBinding
): Promise<ProjectBinding> {
  const portable = dehydrateMediaUrls({ ...project, updatedAt: new Date().toISOString() });
  DeckProjectSchema.parse(portable);
  const bytes = JSON.stringify(portable, null, 2);
  const verify = binding ? () => assertBinding(binding, project.projectId, target) : undefined;
  await verify?.();
  if (binding) {
    const current = await readProjectFile(target);
    if (current.binding.identity !== binding.identity) throw Error('保存目标发生变化');
    const expected = DeckProjectSchema.parse({ ...portable, updatedAt: current.project.updatedAt });
    if (sameStoredValue(current.project, expected)) return current.binding;
  }
  await writeAtomicFile(target, bytes, verify, !binding);
  const written = (await readProjectFile(target)).binding;
  if (!written.identity.endsWith(':' + digest(bytes))) throw Error('工程保存后校验不一致，请另存副本');
  return written;
}
