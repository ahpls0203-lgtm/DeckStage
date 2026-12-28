import { textRuns } from './fonts.js';
import { sceneMediaErrors, soundErrors } from './scene-assets.js';
import { cueProblem, resolveVideoCue } from './media-cues.js';
import { getPopupItemPages, type DeckProject, type Diagnostic } from './schema.js';

// 兼容历史空表。只计实际存在文字的首选字体，忽略排版用零宽空行和渲染器自带的后备链。
export function requiredFonts(scene: Pick<DeckProject['scenes'][string], 'html' | 'fonts'>) {
  return [...new Set(textRuns(scene.html).map(run => run.family))];
}

export interface PreflightReport {
  checkedAt: string;
  blockingCount: number;
  warningCount: number;
  infoCount: number;
  diagnostics: Diagnostic[];
  estimatedLightHtmlBytes: number;
  eligibleForSingleHtml: boolean;
  totalMediaVideos: number;
}

const LIGHT_HTML_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * Run pre-publish diagnostics across all scenes, hotspots, popup groups, fonts, and media.
 */
export function runPreflightCheck(project: DeckProject): PreflightReport {
  const diagnostics: Diagnostic[] = [];
  let totalMediaVideos = 0;
  let estimatedHtmlBytes = 180 * 1024; // player runtime baseline

  if (project.mainOrder.length === 0) {
    diagnostics.push({
      id: 'pf_no_main',
      severity: 'error',
      code: 'NO_MAIN_SLIDES',
      message: '主流程为空，请至少导入并保留 1 页主页面。',
    });
  }

  for (const id of new Set([...project.mainOrder, ...(project.homeSceneId ? [project.homeSceneId] : [])])) {
    if (!project.scenes[id]) diagnostics.push({
      id: 'pf_missing_' + id, severity: 'error', code: 'MISSING_SCENE', sceneId: id,
      message: '主流程或首页引用的页面 ' + id + ' 已丢失，请重新绑定。',
    });
  }

  // 早期空海报会在导入时消失，只剩解析器的来源提示。不能让空标签集掩盖断供。
  for (const source of Object.values(project.sources)) {
    const pages = Object.values(project.scenes).filter(sc => sc.sourceId === source.sourceId);
    const known = new Set<string>();
    for (const page of pages) {
      for (const r of page.mediaReferences ?? []) {
        if (r.assetId) continue;
        if (r.role === 'picture' || r.role === 'poster') {
          known.add('image relationship ' + r.relationshipId + ' not found');
          if (r.partPath) known.add('image part /' + r.partPath + ' not found');
        } else known.add(r.role + ' source');
      }
      for (const d of page.diagnostics) if (d.code === 'MEDIA_UNAVAILABLE') {
        for (const note of source.diagnostics) if (d.message.includes(note.message)) known.add(note.message);
      }
    }
    const lost = source.diagnostics.filter(d => d.code === 'missing' &&
      /^(image (part|relationship) |video source|audio source)/.test(d.message) && !known.has(d.message));
    if (lost.length) diagnostics.push({
      id: 'pf_old_media_' + source.sourceId, severity: 'error', code: 'MEDIA_UNAVAILABLE', sourceId: source.sourceId,
      sceneId: pages[0]?.sceneId,
      message: source.fileName + ' 缺少图片或音视频，旧工程未记录准确位置。请重新导入核对。' + lost.map(d => d.message).join('、'),
    });
  }

  // Check scenes
  for (const scene of Object.values(project.scenes)) {
    diagnostics.push(...sceneMediaErrors(scene, project.sources[scene.sourceId], project.sourceStyles?.[scene.sourceId]),
      ...soundErrors(project, scene));
    const fonts = requiredFonts(scene);
    if (fonts.length) diagnostics.push({
      id: 'pf_fonts_' + scene.sceneId, severity: 'info', code: 'FONT_REQUIREMENTS',
      sceneId: scene.sceneId, sourceId: scene.sourceId,
      message: '第 ' + scene.identity.originalSlideNumber + ' 页「' + scene.title + '」正文首选字体为 ' + fonts.join('、') + '，本机能加载字体也需在放映设备上核对混排、字形和换行。',
    });
    estimatedHtmlBytes += scene.html.length * 1.2 + scene.css.length;
    if (scene.missingFonts.length > 0) {
      diagnostics.push({
        id: `pf_font_${scene.sceneId}`,
        severity: 'warning',
        code: 'MISSING_FONTS',
        sceneId: scene.sceneId,
        sourceId: scene.sourceId,
        message: `第 ${scene.identity.originalSlideNumber} 页「${scene.title}」记录缺少字体 ${scene.missingFonts.join('、')}，请确认回退效果。`,
      });
    }
    for (const slot of scene.mediaSlots) {
      if (slot.trimInMs < 0 || (slot.trimOutMs !== undefined && slot.trimOutMs <= slot.trimInMs)) {
        diagnostics.push({
          id: 'pf_trim_' + scene.sceneId + '_' + slot.slotId, severity: 'error', code: 'INVALID_MEDIA_TRIM',
          sceneId: scene.sceneId, sourceId: scene.sourceId, objectId: slot.objectId, assetId: slot.assetId,
          message: '第 ' + scene.identity.originalSlideNumber + ' 页图元 ' + (slot.objectId ?? slot.slotId) +
            ' 的裁剪时间无效，请确认入点非负且出点晚于入点。',
        });
      }
      if (slot.kind === 'video') totalMediaVideos++;
      if (slot.codecWarning) {
        diagnostics.push({
          id: `pf_codec_${scene.sceneId}_${slot.slotId}`,
          severity: 'warning',
          code: 'UNSUPPORTED_CODEC',
          sceneId: scene.sceneId,
          sourceId: scene.sourceId,
          message: `页面「${scene.title}」媒体 ${slot.partPath}：${slot.codecWarning}`,
        });
      }
    }
    for (const d of scene.diagnostics) {
      diagnostics.push(d);
    }
  }

  // Check hotspots
  for (const hs of Object.values(project.hotspots)) {
    if (hs.disabled) continue;
    if (hs.tombstoneReason) {
      diagnostics.push({
        id: `pf_tomb_${hs.hotspotId}`,
        severity: 'error',
        code: 'HOTSPOT_TOMBSTONE',
        sceneId: hs.hostSceneId,
        hotspotId: hs.hotspotId,
        message: `热区「${hs.label || hs.hotspotId}」需要处理：${hs.tombstoneReason}`,
      });
    }
    if (hs.action.type === 'popup-group' && !project.popupGroups[hs.action.groupId]) {
      diagnostics.push({
        id: 'pf_group_' + hs.hotspotId, severity: 'error', code: 'BROKEN_POPUP_GROUP',
        sceneId: hs.hostSceneId, hotspotId: hs.hotspotId,
        message: '热区「' + (hs.label || hs.hotspotId) + '」的弹窗组 ' + hs.action.groupId + ' 已丢失。',
      });
    }
    if (hs.action.type === 'nav-goto' && !project.scenes[hs.action.targetSceneId]) {
      diagnostics.push({
        id: `pf_nav_${hs.hotspotId}`,
        severity: 'error',
        code: 'BROKEN_NAV_TARGET',
        sceneId: hs.hostSceneId,
        hotspotId: hs.hotspotId,
        message: `导航热区「${hs.label || '跳到指定页'}」指向的页面已不存在。`,
      });
    }
  }

  // Check popup groups & timelines
  for (const group of Object.values(project.popupGroups)) {
    const hs = project.hotspots[group.hotspotId];
    if (!hs || hs.disabled) continue;

    if (group.items.length === 0) {
      diagnostics.push({
        id: `pf_empty_group_${group.groupId}`,
        severity: 'error',
        code: 'EMPTY_POPUP_GROUP',
        sceneId: hs.hostSceneId,
        hotspotId: hs.hotspotId,
        message: `弹窗组「${group.name}」没有任何弹窗项。`,
      });
    }

    let concurrentVideos = 0;
    let frostedCards = 0;
    const hostScene = project.scenes[hs.hostSceneId];
    if (hostScene) {
      concurrentVideos += hostScene.mediaSlots.filter((m) => m.kind === 'video').length;
    }

    for (let i = 0; i < group.items.length; i++) {
      const item = group.items[i];
      if (item.cue.type === 'afterMediaEnd') {
        const video = resolveVideoCue(project, group, item);
        const where = { sceneId: hs.hostSceneId, hotspotId: hs.hotspotId, itemId: item.itemId };
        const label = `弹窗组「${group.name}」的第 ${i + 1} 窗`;
        if (!video) {
          diagnostics.push({
            ...where, id: `pf_cue_missing_${item.itemId}`, severity: 'error', code: 'BROKEN_MEDIA_CUE',
            message: label + cueProblem(item),
          });
        } else {
          if (video.looping) diagnostics.push({
            ...where, id: `pf_cue_loop_${item.itemId}`, severity: 'warning', code: 'LOOPING_MEDIA_CUE',
            message: `${label}等待的${video.label}不会自然结束，讲者可手动放行。`,
          });
          const replacement = group.items.find(other => other !== item && other.replaceItemIds.includes(video.source.itemId));
          if (replacement) diagnostics.push({
            ...where, id: `pf_cue_replaced_${item.itemId}`, severity: 'warning', code: 'REPLACED_MEDIA_CUE',
            message: `${label}等待的${video.label}若提前被第 ${group.items.indexOf(replacement) + 1} 窗替换，需由讲者手动放行。`,
          });
        }
      }
      const itemPages = getPopupItemPages(item);
      const primarySceneId = itemPages[0]?.sceneId ?? item.sceneId;
      if (!primarySceneId || !project.scenes[primarySceneId]) {
        diagnostics.push({
          id: `pf_empty_item_${item.itemId}`,
          severity: 'error',
          code: 'UNBOUND_POPUP_ITEM',
          sceneId: hs.hostSceneId,
          hotspotId: hs.hotspotId,
          itemId: item.itemId,
          message: `弹窗组「${group.name}」的第 ${i + 1} 项尚未绑定 PPT 素材页，请补齐或删除。`,
        });
        continue;
      }

      for (const page of itemPages.slice(1)) {
        if (!project.scenes[page.sceneId]) diagnostics.push({
          id: 'pf_page_' + item.itemId + '_' + page.pageId, severity: 'error', code: 'UNBOUND_POPUP_ITEM',
          sceneId: hs.hostSceneId, hotspotId: hs.hotspotId, itemId: item.itemId,
          message: '弹窗组「' + group.name + '」的窗口 ' + item.itemId + ' 缺少内页 ' + page.pageId + ' 的来源，请重新绑定。',
        });
      }
      const itemScene = project.scenes[primarySceneId];
      if (item.lowerVideoPolicy === 'continue') {
        for (const p of itemPages) {
          const pSc = project.scenes[p.sceneId];
          if (pSc) concurrentVideos += pSc.mediaSlots.filter((m) => m.kind === 'video').length;
        }
      }

      // Frosted-glass surface preflight checks (contrast, opaque raster images, strip-all safety)
      if (item.surface?.mode === 'frosted-glass') {
        frostedCards++;
        const plate = itemScene.plate;
        if (plate) {
          if (plate.ink === 'light' && item.surface.tint === 'light') {
            diagnostics.push({
              id: `pf_frost_contrast_${item.itemId}`,
              severity: 'warning',
              code: 'FROST_TEXT_CONTRAST',
              sceneId: itemScene.sceneId,
              hotspotId: hs.hotspotId,
              itemId: item.itemId,
              message: `弹窗项「${item.label || itemScene.title}」主体为浅色文字但选用了亮色磨砂底，建议改为「自适应」或「暗色」玻璃以保证对比度。`,
            });
          } else if (plate.ink === 'dark' && item.surface.tint === 'dark' && item.surface.opacity > 0.65) {
            diagnostics.push({
              id: `pf_frost_contrast_${item.itemId}`,
              severity: 'warning',
              code: 'FROST_TEXT_CONTRAST',
              sceneId: itemScene.sceneId,
              hotspotId: hs.hotspotId,
              itemId: item.itemId,
              message: `弹窗项「${item.label || itemScene.title}」主体为深色文字且暗色磨砂不透明度偏高，建议改为「自适应」或「亮色」玻璃。`,
            });
          }
          if (plate.opaquePictureIds.length > 0) {
            diagnostics.push({
              id: `pf_frost_opaque_${item.itemId}`,
              severity: 'warning',
              code: 'OPAQUE_PICTURE_ON_FROST',
              sceneId: itemScene.sceneId,
              hotspotId: hs.hotspotId,
              itemId: item.itemId,
              message: `弹窗项「${item.label || itemScene.title}」包含大面积不透明位图（JPG 或无透明通道 PNG），磨砂剥离仅移除背景底板，建议在 PPT 中改用矢量图形或透明 PNG。`,
            });
          }
          if (item.surface.stripPlates && plate.wouldHideAll) {
            diagnostics.push({
              id: `pf_frost_hideall_${item.itemId}`,
              severity: 'warning',
              code: 'FROST_WOULD_HIDE_ALL',
              sceneId: itemScene.sceneId,
              hotspotId: hs.hotspotId,
              itemId: item.itemId,
              message: `弹窗项「${item.label || itemScene.title}」铺满画布的唯一元素已被保护未自动隐藏；如需强制保留原底，可在右侧关闭「自动去底板」。`,
            });
          }
        }
      }

    }

    if (concurrentVideos >= 3 && frostedCards >= 2) {
      diagnostics.push({
        id: `pf_frost_gpu_${group.groupId}`,
        severity: 'info',
        code: 'FROST_GPU_BUDGET',
        sceneId: hs.hostSceneId,
        hotspotId: hs.hotspotId,
        message: `弹窗组「${group.name}」在 ${concurrentVideos} 路视频上叠加了 ${frostedCards} 张磨砂卡片，放映端将自动启用 GPU 预算保护（最多 2 张实时模糊且半径 ≤ 8px），确保零掉帧。`,
      });
    }

    if (concurrentVideos >= 6) {
      diagnostics.push({
        id: `pf_conc_vid_${group.groupId}`,
        severity: 'info',
        code: 'HIGH_CONCURRENT_VIDEOS',
        sceneId: hs.hostSceneId,
        hotspotId: hs.hotspotId,
        message: `弹窗组「${group.name}」与底页同时开启时可能涉及 ${concurrentVideos} 路视频同播，建议在目标 Windows 11 笔记本实测或按需优化视频。`,
      });
    }
  }

  const blockingCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const infoCount = diagnostics.filter((d) => d.severity === 'info').length;
  const eligibleForSingleHtml =
    totalMediaVideos === 0 && !Object.values(project.scenes).some(s => /<video\b/i.test(s.html)) && estimatedHtmlBytes <= LIGHT_HTML_LIMIT_BYTES;

  return {
    checkedAt: new Date().toISOString(),
    blockingCount,
    warningCount,
    infoCount,
    diagnostics,
    estimatedLightHtmlBytes: Math.round(estimatedHtmlBytes),
    eligibleForSingleHtml,
    totalMediaVideos,
  };
}
