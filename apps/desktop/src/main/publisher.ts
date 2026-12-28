import fsp from 'node:fs/promises';
import path from 'node:path';
import { publishWeb } from './web-publisher.js';
import { requireDelivery, type ConfirmFonts, type FontProbe } from './delivery.js';
import { copyMember, copyWindowsRuntime, stageDelivery } from './offline-files.js';
export { inspectDelivery } from './delivery.js';
import type { DeckProject } from '@deckstage/project';
import {
  bindVideoCues,
  DeckProjectSchema,
  deliveryReferences,
  getPopupItemPages,
} from '@deckstage/project';

const portableUrl = /deckstage-media:\/\/([^"'\s<>)]+)/gi;
const localUrl = /http:\/\/127\.0\.0\.1:\d+\/v\/[a-f0-9]+\/([^"'\s<>)]+)/gi;

function mapMedia(project: DeckProject, replace: (value: string) => string): DeckProject {
  const scenes: DeckProject['scenes'] = {};
  for (const [id, scene] of Object.entries(project.scenes)) {
    scenes[id] = {
      ...scene, html: replace(scene.html), css: replace(scene.css),
      mediaSlots: scene.mediaSlots.map(slot => slot.posterUrl ? { ...slot, posterUrl: replace(slot.posterUrl) } : slot),
    };
  }
  const sourceStyles = project.sourceStyles && Object.fromEntries(
    Object.entries(project.sourceStyles).map(([id, css]) => [id, replace(css)]));
  return { ...project, scenes, sourceStyles };
}

export function dehydrateMediaUrls(project: DeckProject): DeckProject {
  return bindVideoCues(mapMedia(project, value => value.replace(localUrl, 'deckstage-media://$1')));
}

export function rehydrateMediaUrls(project: DeckProject, resolveUrl: (assetId: string) => string): DeckProject {
  return mapMedia(project, value => value.replace(portableUrl, (_, id) => resolveUrl(decodeURIComponent(id))));
}

// 主流程、首页、跳转目标和可达弹窗内页共同决定交付范围。原稿容器内的隐藏内容仍完整保留并提示。
function deliverySnapshot(input: DeckProject): DeckProject {
  const project = dehydrateMediaUrls(input);
  const scenes: DeckProject['scenes'] = {}, sources: DeckProject['sources'] = {};
  const hotspots: DeckProject['hotspots'] = {}, popupGroups: DeckProject['popupGroups'] = {};
  const sourceStyles: Record<string, string> = {};
  const queue = new Set(project.mainOrder);
  if (project.homeSceneId) queue.add(project.homeSceneId);
  for (const id of queue) {
    const scene = project.scenes[id];
    if (!scene) continue;
    const data = scene.playerSlideData;
    const playerSlideData = data && typeof data === 'object' ? { ...data, notes: undefined } : data;
    scenes[id] = { ...scene, playerSlideData, diagnostics: [], thumbnailDataUrl: undefined };
    const source = project.sources[scene.sourceId];
    if (source) sources[scene.sourceId] = { ...source, diagnostics: [] };
    const style = project.sourceStyles?.[scene.sourceId];
    if (style !== undefined) sourceStyles[scene.sourceId] = style;
    for (const hotspot of Object.values(project.hotspots)) {
      if (hotspot.hostSceneId !== id || hotspot.disabled) continue;
      hotspots[hotspot.hotspotId] = hotspot;
      const action = hotspot.action;
      if (action.type === 'nav-goto') queue.add(action.targetSceneId);
      if (action.type !== 'popup-group') continue;
      const group = project.popupGroups[action.groupId];
      if (!group) throw Error('热区「' + hotspot.label + '」的弹窗组不存在。');
      popupGroups[group.groupId] = group;
      for (const item of group.items) for (const page of getPopupItemPages(item)) queue.add(page.sceneId);
    }
  }
  return { ...project, sources, sourceStyles, scenes, hotspots, popupGroups, recoverySnapshot: undefined };
}

function safeName(value: string) {
  return path.win32.basename(value).replace(/[\\/:*?"<>|]/g, '_');
}

const originalNotice = '完整版包含原 PPT，可能含隐藏页、备注、未选素材和个人信息。分享前请核对。';

export async function publishOfflineBundleDir(
  project: DeckProject,
  targetDir: string,
  options: { execPath: string; isPackaged: boolean; fontProbe?: FontProbe; confirmFonts?: ConfirmFonts }
): Promise<{ outputDir: string; summary: string }> {
  const verified = await requireDelivery(project, options);
  const portable = deliverySnapshot(DeckProjectSchema.parse(verified));
  return stageDelivery(targetDir, true, async work => {
    const show = path.join(work, 'show');
    await fsp.mkdir(path.join(show, 'sources'), { recursive: true });
    await fsp.mkdir(path.join(show, 'media'));
    const used = new Set(Object.values(portable.scenes).flatMap(scene =>
      deliveryReferences(scene, portable.sourceStyles?.[scene.sourceId]).map(r => r.assetId)));
    const sources: DeckProject['sources'] = {};
    let copiedMedia = 0;
    for (const [id, src] of Object.entries(portable.sources)) {
      const fileName = safeName(src.fileName);
      const originalPath = `show/sources/${safeName(id)}_${fileName}`;
      await copyMember(src.originalPath, path.join(work, originalPath));
      const assets: typeof src.assets = {};
      for (const [key, asset] of Object.entries(src.assets)) {
        if (!used.has(key)) continue;
        let optimizedFilePath: string | undefined;
        if (asset.optimizedFilePath) {
          optimizedFilePath = `show/media/${safeName(key)}.mp4`;
          await copyMember(asset.optimizedFilePath, path.join(work, optimizedFilePath));
          copiedMedia++;
        }
        assets[key] = { ...asset, cachedFilePath: undefined, posterFilePath: undefined, optimizedFilePath };
      }
      sources[id] = { ...src, fileName, originalPath, assets };
    }
    const manifest = path.join(show, 'manifest.json');
    const snapshot = { ...portable, sources, updatedAt: new Date().toISOString() };
    const json = JSON.stringify(snapshot, null, 2);
    for (const src of Object.values(verified.sources)) {
      const folder = path.dirname(src.originalPath);
      if (folder !== path.parse(folder).root && folder !== '.' && json.includes(JSON.stringify(folder).slice(1, -1))) {
        throw Error('交付清单仍含作者目录，请核对原稿内容。');
      }
    }
    if (/http:\/\/127\.0\.0\.1:|file:\/\//i.test(json)) throw Error('交付清单仍含本机临时地址，请检查素材。');
    await fsp.writeFile(manifest, json, { flag: 'wx' });
    const copiedSources = Object.keys(sources).length;
    const launcherCreated = options.isPackaged && process.platform === 'win32';
    if (launcherCreated) await copyWindowsRuntime(options.execPath, work);
    // 按真实冷开入口反序列化和重建索引。校验的是拷出后的文件，绝不复用作者目录。
    const disk = DeckProjectSchema.parse(JSON.parse(await fsp.readFile(manifest, 'utf8')));
    await requireDelivery(disk, { ...options, baseDir: work, offline: true });
    const readme = [
      `DeckStage 离线演示包：${project.name}`,
      `导出时间：${new Date().toLocaleString('zh-CN')}`,
      '',
      originalNotice,
      '【使用方式】',
      launcherCreated
        ? '1. 双击本目录内的「开始放映.exe」即可零安装、全离线直接进入放映模式。请务必整包拷贝本目录，切勿只单独拷贝 exe 文件（否则会提示找不到 ffmpeg.dll）。'
        : '1. 当前在 macOS 上导出，已生成完整内容目录 show/manifest.json（未自动封装 Windows 运行时）。请将本目录内的 show/ 文件夹整份拷贝至 Windows 11 的 DeckStage 完整程序目录（与 DeckStage.exe、ffmpeg.dll、resources 等所有文件同级），切勿只单独拷贝 DeckStage.exe（缺少 ffmpeg.dll 会直接报错）。',
      '2. 接入扩展显示器时自动开启「主屏讲者控制台 + 副屏纯净观众大屏」；单屏时直接全屏放映。',
      '3. 快捷键：↑ / ↓（或翻页笔 PageUp / PageDown）切换主页面；Esc 优先收回顶层弹窗组，弹窗清空后再退出全屏；H 显隐热区提示点。',
      '',
      `包含源 PPTX：${copiedSources} 份 · 优化视频副本：${copiedMedia} 个`,
    ].join('\r\n');
    await fsp.writeFile(path.join(work, '放映说明.txt'), readme, 'utf8');

    return {
      outputDir: targetDir,
      summary: originalNotice + (launcherCreated
        ? `已生成含「开始放映.exe」的完整离线演示目录（${copiedSources} 份 PPTX，${copiedMedia} 个优化视频）`
        : `已生成离线演示目录 show/manifest.json（${copiedSources} 份 PPTX，${copiedMedia} 个优化视频；macOS 端不含 Windows 运行时，请将 show/ 拷入 Windows 整包程序目录使用）`),
    };
  });
}

// 桌面原稿包与两种网页共享媒体核验，网页按可见性和实际引用另行裁出分享内容。
export function publishLightSingleHtml(project: DeckProject, target: string, fontProbe?: FontProbe, confirmFonts?: ConfirmFonts) {
  return publishWeb(dehydrateMediaUrls(project), target, 'html', {fontProbe,confirmFonts});
}

export function publishWebBundle(project: DeckProject, target: string, format: 'directory'|'zip',
  fontProbe?: FontProbe, confirmFonts?: ConfirmFonts) {
  return publishWeb(dehydrateMediaUrls(project), target, format, {fontProbe,confirmFonts});
}
