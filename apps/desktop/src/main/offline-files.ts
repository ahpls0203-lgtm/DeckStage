import fs from 'node:fs';
import { createRequire } from 'node:module';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileDigest } from './delivery.js';

// 固定与当前 Electron 和 electron-builder 配置一起交付的成员。升级时须用发行 ZIP 逐项对照。
export const runtimeFiles = [
  'DeckStage.exe', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'chrome_100_percent.pak',
  'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'ffmpeg.dll', 'icudtl.dat', 'libEGL.dll', 'libGLESv2.dll',
  'resources.pak', 'resources/app.asar', 'resources/worker/import-worker.cjs', 'snapshot_blob.bin',
  'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll',
  ...('af am ar bg bn ca cs da de el en-GB en-US es-419 es et fa fi fil fr gu he hi hr hu id it ja kn ko lt lv ' +
    'ml mr ms nb nl pl pt-BR pt-PT ro ru sk sl sr sv sw ta te th tr uk ur vi zh-CN zh-TW')
    .split(' ').map(locale => 'locales/' + locale + '.pak'),
];

export async function copyMember(src: string, dst: string) {
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  await fsp.copyFile(src, dst, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
}

export async function copyWindowsRuntime(execPath: string, target: string) {
  // Electron 的普通 fs 会将 app.asar 展开为虚拟目录。此处复制发行文件自身。
  const io: typeof fs = process.versions.electron ? createRequire(__filename)('original-fs') : fs;
  const raw = io.promises;
  const root = await raw.realpath(path.dirname(execPath));
  for (const name of runtimeFiles) {
    const src = path.join(root, name);
    const dst = path.join(target, name === 'DeckStage.exe' ? '开始放映.exe' : name);
    if (await raw.realpath(src) !== src || !(await raw.lstat(src)).isFile()) {
      throw Error('运行文件缺失或指向包外：' + name);
    }
    await raw.mkdir(path.dirname(dst), { recursive: true });
    await raw.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
    if (await fileDigest(src, io) !== await fileDigest(dst, io)) throw Error('运行文件校验失败：' + name);
  }
}

export async function ensureNewTarget(target: string, directory: boolean) {
  try {
    const st = await fsp.lstat(target);
    if (directory && st.isDirectory() && !(await fsp.readdir(target)).length) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw Error('目标已有内容，请选择新名称或空目录。原文件已保留。');
}

// 暂存只在用户选定位置的同卷新目录中进行，前一版和用户目录不参与清理。
export async function stageDelivery<T>(target: string, directory: boolean, build: (work: string) => Promise<T>,
  member: 'light.html' | 'web.zip' = 'light.html') {
  await ensureNewTarget(target, directory);
  const parent = path.dirname(target);
  await fsp.mkdir(parent, { recursive: true });
  const work = await fsp.mkdtemp(path.join(parent, '.deckstage-'));
  let moved = false;
  try {
    const result = await build(work);
    await ensureNewTarget(target, directory);
    if (directory) {
      await fsp.rename(work, target);
      moved = true;
    } else {
      // 独占创建，不能覆盖在选择后出现的文件或同名的源稿。
      await fsp.copyFile(path.join(work, member), target, fs.constants.COPYFILE_EXCL);
    }
    return result;
  } finally {
    if (!moved) await fsp.rm(work, { recursive: true, force: true });
  }
}
