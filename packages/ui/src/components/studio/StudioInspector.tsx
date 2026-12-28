import React from 'react';
import * as Switch from '@radix-ui/react-switch';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Home,
  Paintbrush,
  PenTool,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_POPUP_SURFACE,
  MAX_POPUP_ITEMS_PER_GROUP,
  applyNavHotspotToAllMain,
  clampNormalizedRect,
  getPopupItemPages,
  mediaBindingValid,
  pageSound,
  soundForPage,
  shapeToPolygonPoints,
  snapStageRectToNativeRatio,
  type DeckProject,
  type EnterEffect,
  type ExitEffect,
  type FitMode,
  type MainTransition,
  type MediaSlotRef,
  type NormalizedRect,
  type PopupItem,
  type PopupPageSwitchMode,
  type PopupShape,
  type PopupSurface,
  type SlideScene,
  type SlideTransitionOverride,
} from '@deckstage/project';
import { SERIES_COLORS } from './types.js';
import { shallowEqualSlice, useWorkbenchSelector, type WorkbenchStore } from './workbench-store.js';

export interface StudioInspectorProps {
  project: DeckProject;
  store: WorkbenchStore;
  stageSize: { width: number; height: number };
  onCommitProject: (next: DeckProject, label: string) => void;
  onUpdatePopupItem: (groupId: string, itemId: string, patch: Partial<PopupItem>, label: string) => void;
  onDeletePopupItem: (groupId: string, itemId: string) => void;
  onDuplicatePopupItem: (groupId: string, itemId: string) => void;
  onDeleteHotspot: (hotspotId: string) => void;
  onMovePageInPopupItem: (groupId: string, itemId: string, pageIndex: number, delta: -1 | 1) => void;
  onRemovePageFromPopupItem: (groupId: string, itemId: string, pageIndex: number) => void;
  onAlignGroupItems: (
    groupId: string,
    mode: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'same-w' | 'same-h'
  ) => void;
  onApplyStyleToSiblings: (groupId: string, sourceItem: PopupItem) => void;
  enforceCircleAspect: (rect: NormalizedRect, anchorAxis: 'width' | 'height' | 'max') => NormalizedRect;
  onRenderDiagnostic?: () => void;
}

export const StudioInspector: React.FC<StudioInspectorProps> = React.memo(
  ({
    project,
    store,
    stageSize,
    onCommitProject,
    onUpdatePopupItem,
    onDeletePopupItem,
    onDuplicatePopupItem,
    onDeleteHotspot,
    onMovePageInPopupItem,
    onRemovePageFromPopupItem,
    onAlignGroupItems,
    onApplyStyleToSiblings,
    enforceCircleAspect,
    onRenderDiagnostic,
  }) => {
    onRenderDiagnostic?.();

    const slice = useWorkbenchSelector(
      store,
      (s) => ({
        activeSceneId: s.activeSceneId,
        pickingAnchor: s.tool.kind === 'pick-anchor',
        selectedHotspotId: s.selectedHotspotId,
        selectedItemId: s.selectedItemId,
        editingVerticesItemId: s.editingVerticesItemId,
        previewPageIndexByItem: s.previewPageIndexByItem,
        batchNavFeedback: s.batchNavFeedback,
        breadcrumbStack: s.breadcrumbStack,
      }),
      shallowEqualSlice
    );

    const activeScene: SlideScene | null = slice.activeSceneId
      ? project.scenes[slice.activeSceneId] ?? null
      : null;
    const selectedHotspot = slice.selectedHotspotId
      ? project.hotspots[slice.selectedHotspotId] ?? null
      : null;
    const selectedGroup =
      selectedHotspot?.action.type === 'popup-group'
        ? project.popupGroups[selectedHotspot.action.groupId] ?? null
        : null;
    const selectedItem =
      selectedGroup && slice.selectedItemId
        ? selectedGroup.items.find((i) => i.itemId === slice.selectedItemId) ?? selectedGroup.items[0] ?? null
        : selectedGroup?.items[0] ?? null;
    const popupPages = selectedItem ? getPopupItemPages(selectedItem) : [];
    const pageIndex = selectedItem ? slice.previewPageIndexByItem[selectedItem.itemId] ?? 0 : 0;
    const popupPage = popupPages[Math.min(pageIndex, popupPages.length - 1)];
    const original = selectedItem ? project.scenes[popupPage?.sceneId ?? ''] : activeScene;
    const sound = selectedItem ? popupPage?.mediaSound : activeScene?.mediaSound;
    const mediaScene = original && soundForPage(original, sound);
    const setSound = (slot: MediaSlotRef, patch: Partial<Pick<MediaSlotRef, 'muted' | 'volume'>> | null) => {
      if (!original) return;
      const mediaSound = pageSound(sound, slot.slotId, patch);
      const label = patch ? '调整图元声音' : '恢复原稿声音';
      if (selectedItem && selectedGroup) {
        const pages = popupPages.map(pg => pg === popupPage ? { ...pg, mediaSound } : pg);
        onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { pages }, label);
        return;
      }
      onCommitProject({ ...project, scenes: {
        ...project.scenes, [original.sceneId]: { ...original, mediaSound },
      } }, label);
    };

    return (
      <aside className="ds-right-inspector" data-testid="studio-right-inspector">
        {selectedGroup && selectedItem ? (
          <>
            <div className="ds-inspector-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="ds-inspector-title">弹窗项设置</span>
                <button
                  type="button"
                  className="ds-btn ds-btn-ghost ds-btn-danger"
                  style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                  onClick={() => onDeletePopupItem(selectedGroup.groupId, selectedItem.itemId)}
                >
                  <Trash2 size={12} /> 删除此项
                </button>
              </div>

              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                {selectedGroup.items.map((it, idx) => (
                  <button
                    key={it.itemId}
                    type="button"
                    className="ds-item-pill"
                    title={`独立弹窗窗口 ${idx + 1}`}
                    style={{
                      background: SERIES_COLORS[idx % SERIES_COLORS.length],
                      borderRadius: 5,
                      opacity: selectedItem.itemId === it.itemId ? 1 : 0.45,
                    }}
                    onClick={() => store.setState({ selectedItemId: it.itemId })}
                  >
                    {idx + 1}
                  </button>
                ))}
                {selectedGroup.items.length < MAX_POPUP_ITEMS_PER_GROUP && (
                  <button
                    type="button"
                    className="ds-btn ds-btn-icon"
                    title="添加独立弹窗（额外绘制新弹窗区域）"
                    style={{ width: 24, height: 24, borderRadius: 5 }}
                    onClick={() =>
                      store.setState({
                        tool: {
                          kind: 'draw-display',
                          hotspotId: selectedGroup.hotspotId,
                          groupId: selectedGroup.groupId,
                        },
                      })
                    }
                  >
                    <Plus size={13} />
                  </button>
                )}
              </div>

              {selectedItem.sceneId && project.scenes[selectedItem.sceneId] && (
                <button
                  type="button"
                  className="ds-btn"
                  onClick={() => {
                    if (!activeScene) return;
                    const pages = getPopupItemPages(selectedItem);
                    const pIdx = Math.min(
                      slice.previewPageIndexByItem[selectedItem.itemId] ?? 0,
                      Math.max(0, pages.length - 1)
                    );
                    const targetSceneId = pages[pIdx]?.sceneId ?? selectedItem.sceneId;
                    if (!targetSceneId || !project.scenes[targetSceneId]) return;
                    store.setState({
                      breadcrumbStack: [
                        ...slice.breadcrumbStack,
                        { sceneId: activeScene.sceneId, label: activeScene.title },
                      ],
                      activeSceneId: targetSceneId,
                      selectedHotspotId: null,
                      selectedItemId: null,
                    });
                  }}
                >
                  <Sparkles size={13} /> 进入此弹窗页继续画下钻热区
                </button>
              )}
            </div>

            {(() => {
              const pages = getPopupItemPages(selectedItem);
              const activePreviewIdx = Math.min(
                slice.previewPageIndexByItem[selectedItem.itemId] ?? 0,
                Math.max(0, pages.length - 1)
              );
              const switchMode: PopupPageSwitchMode = selectedItem.pageSwitchMode ?? 'manual';
              const intervalSec = Number(((selectedItem.pageIntervalMs ?? 4000) / 1000).toFixed(1));
              return (
                <div className="ds-inspector-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="ds-inspector-title">弹窗内页面（添加页面）</span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background: 'var(--accent-primary-soft)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      {pages.length > 0 ? `共 ${pages.length} 页 · 第 ${activePreviewIdx + 1} 页` : '未添加页面'}
                    </span>
                  </div>

                  <button
                    type="button"
                    className="ds-btn ds-btn-primary"
                    style={{ width: '100%', justifyContent: 'center' }}
                    onClick={() =>
                      store.setState({
                        pickingSlideForItem: {
                          groupId: selectedGroup.groupId,
                          itemId: selectedItem.itemId,
                          keepInMainFlow: false,
                          mode: 'add-page',
                        },
                      })
                    }
                  >
                    <Plus size={13} /> 添加页面（同位置切换）
                  </button>

                  {pages.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {pages.map((pg, pIdx) => {
                        const pgScene = project.scenes[pg.sceneId];
                        const isCur = pIdx === activePreviewIdx;
                        return (
                          <div
                            key={pg.pageId}
                            className="ds-elevated"
                            onClick={() =>
                              store.setState((prev) => ({
                                previewPageIndexByItem: {
                                  ...prev.previewPageIndexByItem,
                                  [selectedItem.itemId]: pIdx,
                                },
                              }))
                            }
                            style={{
                              padding: '5px 7px',
                              borderRadius: 7,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              cursor: 'pointer',
                              borderColor: isCur ? 'var(--accent-primary)' : undefined,
                              background: isCur ? 'var(--accent-primary-soft)' : undefined,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                              <span
                                style={{
                                  width: 17,
                                  height: 17,
                                  minWidth: 17,
                                  borderRadius: 999,
                                  border: '1.5px solid var(--accent-primary)',
                                  background: isCur ? 'var(--accent-primary)' : 'transparent',
                                  color: isCur ? '#fff' : 'var(--accent-primary)',
                                  fontSize: 10,
                                  fontWeight: 700,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                {pIdx + 1}
                              </span>
                              <span
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: isCur ? 600 : 500,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                                title={pgScene?.title || pg.label || `第 ${pIdx + 1} 页`}
                              >
                                {pgScene?.title || pg.label || `第 ${pIdx + 1} 页`}
                              </span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon"
                                style={{ width: 20, height: 20 }}
                                disabled={pIdx === 0}
                                title="上移顺序"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onMovePageInPopupItem(selectedGroup.groupId, selectedItem.itemId, pIdx, -1);
                                }}
                              >
                                <ArrowUp size={11} />
                              </button>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon"
                                style={{ width: 20, height: 20 }}
                                disabled={pIdx === pages.length - 1}
                                title="下移顺序"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onMovePageInPopupItem(selectedGroup.groupId, selectedItem.itemId, pIdx, 1);
                                }}
                              >
                                <ArrowDown size={11} />
                              </button>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon"
                                style={{ width: 20, height: 20 }}
                                title="替换此页素材"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  store.setState({
                                    pickingSlideForItem: {
                                      groupId: selectedGroup.groupId,
                                      itemId: selectedItem.itemId,
                                      keepInMainFlow: pgScene ? project.mainOrder.includes(pgScene.sceneId) : false,
                                      mode: 'replace-page',
                                      pageId: pg.pageId,
                                    },
                                  });
                                }}
                              >
                                <RefreshCw size={10} />
                              </button>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon ds-btn-danger"
                                style={{ width: 20, height: 20 }}
                                title="删除此页"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRemovePageFromPopupItem(selectedGroup.groupId, selectedItem.itemId, pIdx);
                                }}
                              >
                                <Trash2 size={11} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="ds-field-row">
                    <span>切换特效</span>
                    <select
                      className="ds-select"
                      style={{ width: 152 }}
                      value={selectedItem.pageTransition ?? 'fade'}
                      onChange={(e) =>
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          selectedItem.itemId,
                          { pageTransition: e.target.value as MainTransition },
                          '修改弹窗内页面切换特效'
                        )
                      }
                    >
                      <option value="none">无（瞬切）</option>
                      <option value="fade">平滑淡入淡出</option>
                      <option value="push">平滑推进</option>
                      <option value="cover">卡片覆盖</option>
                      <option value="wipe">定向擦除</option>
                      <option value="depth-zoom">景深缩放</option>
                      <option value="blur-dissolve">柔焦溶解</option>
                    </select>
                  </div>

                  <div className="ds-segmented">
                    <button
                      type="button"
                      className="ds-segmented-btn"
                      data-active={switchMode === 'manual' ? 'true' : 'false'}
                      onClick={() =>
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          selectedItem.itemId,
                          { pageSwitchMode: 'manual' },
                          '切换为手动翻页'
                        )
                      }
                    >
                      手动切换
                    </button>
                    <button
                      type="button"
                      className="ds-segmented-btn"
                      data-active={switchMode === 'auto' ? 'true' : 'false'}
                      onClick={() =>
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          selectedItem.itemId,
                          { pageSwitchMode: 'auto', pageIntervalMs: selectedItem.pageIntervalMs ?? 4000 },
                          '切换为定时长自动跳转'
                        )
                      }
                    >
                      定时自动跳转
                    </button>
                  </div>

                  {switchMode === 'auto' && (
                    <div className="ds-field-row">
                      <span>每页停留</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <input
                          type="number"
                          className="ds-input"
                          min={0.5}
                          max={120}
                          step={0.5}
                          style={{ width: 72, textAlign: 'right' }}
                          value={intervalSec}
                          onChange={(e) => {
                            const sec = Math.max(0.5, Math.min(120, Number(e.target.value) || 4));
                            onUpdatePopupItem(
                              selectedGroup.groupId,
                              selectedItem.itemId,
                              { pageIntervalMs: Math.round(sec * 1000) },
                              '修改弹窗内自动翻页时长'
                            );
                          }}
                        />
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>秒</span>
                      </div>
                    </div>
                  )}

                  <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                    {pages.length >= 2
                      ? '已自动启用左下角/右下角循环翻页热区与右上角圆圈进度；播至末页自动暂停，点圆圈可锁定或重置计时。'
                      : '添加第 2 页后将自动生成左下角/右下角循环翻页热区；单页时同样显示右上角旋转圆圈。'}
                  </div>
                </div>
              );
            })()}

            <div className="ds-inspector-section">
              <div className="ds-inspector-title">显示区与画面适配</div>
              <div className="ds-segmented">
                {(
                  [
                    ['contain', '等比适应'],
                    ['stretch', '自由拉伸'],
                    ['native', '贴合原比例'],
                  ] as Array<[FitMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.fitMode === mode ? 'true' : 'false'}
                    onClick={() => {
                      let nextRect = selectedItem.stageRect;
                      if (mode === 'native' && selectedItem.sceneId && project.scenes[selectedItem.sceneId]) {
                        const targetSc = project.scenes[selectedItem.sceneId];
                        nextRect = snapStageRectToNativeRatio(
                          selectedItem.stageRect,
                          stageSize.width,
                          stageSize.height,
                          targetSc.width,
                          targetSc.height
                        );
                      }
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { fitMode: mode, stageRect: nextRect },
                        `切换画面适配：${label}`
                      );
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                {(
                  [
                    ['x', 'X %'],
                    ['y', 'Y %'],
                    ['width', '宽 %'],
                    ['height', '高 %'],
                  ] as const
                ).map(([field, lbl]) => (
                  <label
                    key={field}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      fontSize: 11,
                      color: 'var(--text-tertiary)',
                      minWidth: 0,
                    }}
                  >
                    {lbl}
                    <input
                      type="number"
                      step="1"
                      className="ds-input tabular-nums"
                      style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                      value={Math.round(selectedItem.stageRect[field] * 100)}
                      onChange={(e) => {
                        const v = Number(e.target.value) / 100;
                        if (!Number.isFinite(v)) return;
                        let nextRect = clampNormalizedRect({
                          ...selectedItem.stageRect,
                          [field]: v,
                        });
                        if (
                          selectedItem.shape?.kind === 'ellipse' &&
                          selectedItem.shape.lockAspect &&
                          (field === 'width' || field === 'height')
                        ) {
                          nextRect = enforceCircleAspect(nextRect, field);
                        }
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          selectedItem.itemId,
                          { stageRect: nextRect },
                          '微调弹窗几何'
                        );
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="ds-inspector-section">
              <div className="ds-inspector-title">卡片磨砂材质</div>
              <div className="ds-segmented">
                <button
                  type="button"
                  className="ds-segmented-btn"
                  data-active={(selectedItem.surface?.mode ?? 'solid') === 'solid' ? 'true' : 'false'}
                  onClick={() =>
                    onUpdatePopupItem(
                      selectedGroup.groupId,
                      selectedItem.itemId,
                      { surface: { ...DEFAULT_POPUP_SURFACE, ...selectedItem.surface, mode: 'solid' } },
                      '设为实底原稿卡片'
                    )
                  }
                >
                  实底原稿
                </button>
                <button
                  type="button"
                  className="ds-segmented-btn"
                  data-active={selectedItem.surface?.mode === 'frosted-glass' ? 'true' : 'false'}
                  onClick={() =>
                    onUpdatePopupItem(
                      selectedGroup.groupId,
                      selectedItem.itemId,
                      { surface: { ...DEFAULT_POPUP_SURFACE, ...selectedItem.surface, mode: 'frosted-glass' } },
                      '开启卡片磨砂玻璃'
                    )
                  }
                >
                  磨砂玻璃
                </button>
              </div>

              {selectedItem.surface?.mode === 'frosted-glass' &&
                (() => {
                  const surf: PopupSurface = { ...DEFAULT_POPUP_SURFACE, ...selectedItem.surface };
                  const patchSurface = (p: Partial<PopupSurface>, lbl: string) =>
                    onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { surface: { ...surf, ...p } }, lbl);
                  const sceneVideoCount = activeScene?.mediaSlots.filter((m) => m.kind === 'video').length ?? 0;
                  const groupFrostedCount = selectedGroup.items.filter(
                    (it) => it.surface?.mode === 'frosted-glass'
                  ).length;
                  return (
                    <>
                      {sceneVideoCount >= 3 && groupFrostedCount >= 2 && (
                        <div
                          style={{
                            padding: '6px 8px',
                            borderRadius: 6,
                            fontSize: 10.5,
                            lineHeight: 1.45,
                            background: 'rgba(245, 158, 11, 0.12)',
                            border: '1px solid rgba(245, 158, 11, 0.35)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          当前页含 {sceneVideoCount} 路视频且叠 {groupFrostedCount}{' '}
                          个磨砂窗，放映时已自动启用 GPU 合成保护（模糊半径限幅 8px），确保高帧率流畅播放。
                        </div>
                      )}
                      <div className="ds-field-row">
                        <span>玻璃底色</span>
                        <div className="ds-segmented" style={{ width: 174 }}>
                          {(
                            [
                              ['adaptive', '自适应'],
                              ['dark', '暗色'],
                              ['light', '亮色'],
                            ] as const
                          ).map(([t, lbl]) => (
                            <button
                              key={t}
                              type="button"
                              className="ds-segmented-btn"
                              data-active={surf.tint === t ? 'true' : 'false'}
                              onClick={() => patchSurface({ tint: t }, `切换玻璃底色：${lbl}`)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="ds-field-row">
                        <span>
                          不透明度 <strong className="tabular-nums">{Math.round(surf.opacity * 100)}%</strong>
                        </span>
                        <input
                          type="range"
                          min="0"
                          max="0.9"
                          step="0.05"
                          value={surf.opacity}
                          onChange={(e) => patchSurface({ opacity: Number(e.target.value) }, '调整磨砂透明度')}
                        />
                      </div>

                      <div className="ds-field-row">
                        <span>
                          模糊半径 <strong className="tabular-nums">{surf.blurPx}px</strong>
                        </span>
                        <input
                          type="range"
                          min="0"
                          max="28"
                          step="1"
                          value={surf.blurPx}
                          onChange={(e) => patchSurface({ blurPx: Number(e.target.value) }, '调整磨砂模糊度')}
                        />
                      </div>

                      <div className="ds-field-row">
                        <span>1px 玻璃高光描边</span>
                        <input
                          type="checkbox"
                          checked={surf.hairline}
                          onChange={(e) => patchSurface({ hairline: e.target.checked }, '切换高光描边')}
                        />
                      </div>
                      <div className="ds-field-row">
                        <span>自动剥离 PPT 实底板</span>
                        <input
                          type="checkbox"
                          checked={surf.stripPlates}
                          onChange={(e) => patchSurface({ stripPlates: e.target.checked }, '切换自动去底板')}
                        />
                      </div>
                      <div className="ds-field-row">
                        <span>保留图表白底板</span>
                        <input
                          type="checkbox"
                          checked={surf.keepChartPlate}
                          onChange={(e) => patchSurface({ keepChartPlate: e.target.checked }, '切换保留图表底板')}
                        />
                      </div>
                      <div
                        className="ds-field-row"
                        title="默认沿用 8px 磨砂保护；开启后在三路视频叠双磨砂等重负载下自动降档为高对比纯色底板，内容与点击语义不变"
                      >
                        <span>重负载纯色降档（性能档）</span>
                        <input
                          type="checkbox"
                          checked={Boolean(surf.solidFallbackOnHeavyLoad)}
                          onChange={(e) =>
                            patchSurface(
                              { solidFallbackOnHeavyLoad: e.target.checked },
                              '切换重负载纯色降档性能档'
                            )
                          }
                        />
                      </div>
                    </>
                  );
                })()}
            </div>

            <div className="ds-inspector-section">
              <div className="ds-inspector-title">弹窗形状与钢笔顶点</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                {(
                  [
                    ['sharp', '直角', { kind: 'rect', radius: 0 }],
                    ['round', '圆角', { kind: 'rect', radius: 0.08 }],
                    ['ellipse', '圆/椭圆', { kind: 'ellipse', lockAspect: false }],
                    ['capsule', '胶囊', { kind: 'capsule' }],
                    ['trapezoid', '梯形', { kind: 'trapezoid', topInset: 0.14 }],
                    ['parallelogram', '斜切', { kind: 'parallelogram', skew: 0.16 }],
                    ['chamfer', '切角', { kind: 'chamfer', cut: 0.12 }],
                  ] as Array<[string, string, PopupShape]>
                ).map(([key, lbl, preset]) => {
                  const active =
                    (key === 'sharp' && selectedItem.shape?.kind === 'rect' && selectedItem.shape.radius === 0) ||
                    (key === 'round' &&
                      (!selectedItem.shape || (selectedItem.shape.kind === 'rect' && selectedItem.shape.radius > 0))) ||
                    (key !== 'sharp' && key !== 'round' && selectedItem.shape?.kind === preset.kind);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`ds-btn ${active ? 'ds-btn-active' : ''}`}
                      style={{ height: 26, padding: '0 4px', fontSize: 11, justifyContent: 'center' }}
                      onClick={() => {
                        store.setState({ editingVerticesItemId: null });
                        onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { shape: preset }, `切换弹窗形状：${lbl}`);
                      }}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>

              {selectedItem.shape?.kind === 'rect' && (
                <div className="ds-field-row">
                  <span>
                    圆角半径 <strong className="tabular-nums">{Math.round(selectedItem.shape.radius * 100)}%</strong>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="0.5"
                    step="0.01"
                    value={selectedItem.shape.radius}
                    onChange={(e) =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { shape: { kind: 'rect', radius: Number(e.target.value) } },
                        '调整圆角半径'
                      )
                    }
                  />
                </div>
              )}

              {selectedItem.shape?.kind === 'ellipse' && (
                <div className="ds-field-row">
                  <span>锁定 1:1 正圆比例</span>
                  <input
                    type="checkbox"
                    checked={selectedItem.shape.lockAspect}
                    onChange={(e) => {
                      const lock = e.target.checked;
                      let nextRect = selectedItem.stageRect;
                      if (lock && stageSize.width > 0 && stageSize.height > 0) {
                        const pxW = nextRect.width * stageSize.width;
                        const pxH = nextRect.height * stageSize.height;
                        const side = Math.min(pxW, pxH);
                        nextRect = clampNormalizedRect({
                          ...nextRect,
                          width: side / stageSize.width,
                          height: side / stageSize.height,
                        });
                      }
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { shape: { kind: 'ellipse', lockAspect: lock }, stageRect: nextRect },
                        '切换正圆比例锁定'
                      );
                    }}
                  />
                </div>
              )}

              {selectedItem.shape?.kind === 'trapezoid' && (
                <div className="ds-field-row">
                  <span>
                    顶边内收 <strong className="tabular-nums">{Math.round(selectedItem.shape.topInset * 100)}%</strong>
                  </span>
                  <input
                    type="range"
                    min="0.02"
                    max="0.42"
                    step="0.01"
                    value={selectedItem.shape.topInset}
                    onChange={(e) =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { shape: { kind: 'trapezoid', topInset: Number(e.target.value) } },
                        '调整梯形顶边内收'
                      )
                    }
                  />
                </div>
              )}

              {selectedItem.shape?.kind === 'parallelogram' && (
                <div className="ds-field-row">
                  <span>
                    倾斜度 <strong className="tabular-nums">{Math.round(selectedItem.shape.skew * 100)}%</strong>
                  </span>
                  <input
                    type="range"
                    min="-0.35"
                    max="0.35"
                    step="0.01"
                    value={selectedItem.shape.skew}
                    onChange={(e) =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { shape: { kind: 'parallelogram', skew: Number(e.target.value) } },
                        '调整平行四边形倾斜'
                      )
                    }
                  />
                </div>
              )}

              {selectedItem.shape?.kind === 'chamfer' && (
                <div className="ds-field-row">
                  <span>
                    切角深度 <strong className="tabular-nums">{Math.round(selectedItem.shape.cut * 100)}%</strong>
                  </span>
                  <input
                    type="range"
                    min="0.02"
                    max="0.35"
                    step="0.01"
                    value={selectedItem.shape.cut}
                    onChange={(e) =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { shape: { kind: 'chamfer', cut: Number(e.target.value) } },
                        '调整切角深度'
                      )
                    }
                  />
                </div>
              )}

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`ds-btn ${slice.editingVerticesItemId === selectedItem.itemId ? 'ds-btn-primary' : ''}`}
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => {
                    if (slice.editingVerticesItemId === selectedItem.itemId) {
                      store.setState({ editingVerticesItemId: null });
                    } else {
                      if (selectedItem.shape?.kind !== 'polygon') {
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          selectedItem.itemId,
                          { shape: { kind: 'polygon', points: shapeToPolygonPoints(selectedItem.shape) } },
                          '进入钢笔顶点编辑'
                        );
                      }
                      store.setState({ editingVerticesItemId: selectedItem.itemId });
                    }
                  }}
                >
                  <PenTool size={13} />
                  {slice.editingVerticesItemId === selectedItem.itemId ? '完成顶点编辑' : '钢笔编辑顶点'}
                </button>
                <button
                  type="button"
                  className="ds-btn"
                  title="复制当前弹窗 (Ctrl/Cmd+D)"
                  disabled={selectedGroup.items.length >= MAX_POPUP_ITEMS_PER_GROUP}
                  onClick={() => onDuplicatePopupItem(selectedGroup.groupId, selectedItem.itemId)}
                >
                  <Copy size={13} /> 复制
                </button>
              </div>
            </div>

            {selectedGroup.items.length >= 2 && (
              <div className="ds-inspector-section">
                <div className="ds-inspector-title">同组排版与外观复用</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                  {(
                    [
                      ['left', '左齐'],
                      ['center-x', '居中'],
                      ['right', '右齐'],
                      ['top', '顶齐'],
                      ['center-y', '垂直中'],
                      ['bottom', '底齐'],
                      ['same-w', '等宽'],
                      ['same-h', '等高'],
                    ] as const
                  ).map(([mode, lbl]) => (
                    <button
                      key={mode}
                      type="button"
                      className="ds-btn"
                      style={{ height: 24, padding: '0 4px', fontSize: 11, justifyContent: 'center' }}
                      onClick={() => onAlignGroupItems(selectedGroup.groupId, mode)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="ds-btn"
                  style={{ justifyContent: 'center' }}
                  onClick={() => onApplyStyleToSiblings(selectedGroup.groupId, selectedItem)}
                >
                  <Paintbrush size={13} /> 将外观应用到同组其余项
                </button>
              </div>
            )}

            <div className="ds-inspector-section">
              <div className="ds-inspector-title">整屏压暗与下层视频</div>
              <div className="ds-field-row">
                <span>整屏压暗</span>
                <div className="ds-segmented" style={{ width: 164 }}>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.backgroundMode === 'clear' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { backgroundMode: 'clear' }, '设为清晰底页')
                    }
                  >
                    清晰底页
                  </button>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.backgroundMode === 'glass' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { backgroundMode: 'glass' },
                        '开启整屏压暗聚焦'
                      )
                    }
                  >
                    压暗聚焦
                  </button>
                </div>
              </div>

              {selectedItem.backgroundMode === 'glass' && (
                <div className="ds-field-row">
                  <span>整屏压暗强度</span>
                  <input
                    type="range"
                    min="0.2"
                    max="1"
                    step="0.05"
                    value={selectedItem.glassIntensity}
                    onChange={(e) =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { glassIntensity: Number(e.target.value) },
                        '调整整屏压暗强度'
                      )
                    }
                  />
                </div>
              )}

              <div className="ds-field-row">
                <span>下层视频</span>
                <div className="ds-segmented" style={{ width: 164 }}>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.lowerVideoPolicy === 'continue' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { lowerVideoPolicy: 'continue' },
                        '下层视频继续播放'
                      )
                    }
                  >
                    继续播放
                  </button>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.lowerVideoPolicy === 'pause' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(
                        selectedGroup.groupId,
                        selectedItem.itemId,
                        { lowerVideoPolicy: 'pause' },
                        '下层视频暂停'
                      )
                    }
                  >
                    暂停下层
                  </button>
                </div>
              </div>

              <div className="ds-field-row">
                <span>播完行为</span>
                <div className="ds-segmented" style={{ width: 164 }}>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.playEndMode === 'hold' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { playEndMode: 'hold' }, '播完停末帧')
                    }
                  >
                    停在末帧
                  </button>
                  <button
                    type="button"
                    className="ds-segmented-btn"
                    data-active={selectedItem.playEndMode === 'loop' ? 'true' : 'false'}
                    onClick={() =>
                      onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { playEndMode: 'loop' }, '循环播放')
                    }
                  >
                    循环播放
                  </button>
                </div>
              </div>

              <div className="ds-field-row">
                <span>跨页保留（翻页时不关闭）</span>
                <Switch.Root
                  checked={selectedItem.retainAcrossPages}
                  onCheckedChange={(checked) =>
                    onUpdatePopupItem(selectedGroup.groupId, selectedItem.itemId, { retainAcrossPages: checked }, '切换跨页保留')
                  }
                  style={{
                    width: 36,
                    height: 20,
                    borderRadius: 999,
                    border: 'none',
                    background: selectedItem.retainAcrossPages ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                    position: 'relative',
                    cursor: 'pointer',
                  }}
                >
                  <Switch.Thumb
                    style={{
                      display: 'block',
                      width: 16,
                      height: 16,
                      borderRadius: '50%',
                      background: '#FFF',
                      transform: selectedItem.retainAcrossPages ? 'translateX(17px)' : 'translateX(2px)',
                      transition: 'transform 160ms',
                    }}
                  />
                </Switch.Root>
              </div>
            </div>

            <div className="ds-inspector-section">
              <div className="ds-inspector-title">出入场动效</div>
              <div className="ds-field-row">
                <span>入场动效</span>
                <select
                  className="ds-select"
                  style={{ width: 164 }}
                  value={selectedItem.enterEffect}
                  onChange={(e) =>
                    onUpdatePopupItem(
                      selectedGroup.groupId,
                      selectedItem.itemId,
                      { enterEffect: e.target.value as EnterEffect },
                      '修改入场动效'
                    )
                  }
                >
                  <option value="hero-zoom">热区展开（Hero Zoom）</option>
                  <option value="glass-reveal">磨砂浮现</option>
                  <option value="bottom-sheet">底部抽屉</option>
                  <option value="side-drawer">侧边滑入</option>
                  <option value="none">无动效</option>
                </select>
              </div>
              <div className="ds-field-row">
                <span>退场动效</span>
                <select
                  className="ds-select"
                  style={{ width: 164 }}
                  value={selectedItem.exitEffect}
                  onChange={(e) =>
                    onUpdatePopupItem(
                      selectedGroup.groupId,
                      selectedItem.itemId,
                      { exitEffect: e.target.value as ExitEffect },
                      '修改退场动效'
                    )
                  }
                >
                  <option value="hero-zoom">热区收回（Hero Zoom）</option>
                  <option value="glass-reveal">磨砂淡收</option>
                  <option value="fade">渐隐淡出</option>
                  <option value="bottom-sheet">向下收起</option>
                  <option value="side-drawer">侧边滑出</option>
                  <option value="none">无动效</option>
                </select>
              </div>
            </div>
          </>
        ) : null}

        {selectedHotspot && (
          <div className="ds-inspector-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="ds-inspector-title">触发热区属性</span>
              <button
                type="button"
                className="ds-btn ds-btn-ghost ds-btn-danger"
                style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                onClick={() => onDeleteHotspot(selectedHotspot.hotspotId)}
              >
                <Trash2 size={12} /> 删除热区
              </button>
            </div>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
              热区名称
              <input
                className="ds-input"
                value={selectedHotspot.label}
                onChange={(e) =>
                  onCommitProject(
                    {
                      ...project,
                      hotspots: {
                        ...project.hotspots,
                        [selectedHotspot.hotspotId]: { ...selectedHotspot, label: e.target.value },
                      },
                    },
                    '修改热区名称'
                  )
                }
              />
            </label>

            {selectedHotspot.action.type === 'nav-goto' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
                目标主页面
                <select
                  className="ds-select"
                  value={selectedHotspot.action.targetSceneId}
                  onChange={(e) =>
                    onCommitProject(
                      {
                        ...project,
                        hotspots: {
                          ...project.hotspots,
                          [selectedHotspot.hotspotId]: {
                            ...selectedHotspot,
                            action: { type: 'nav-goto', targetSceneId: e.target.value },
                          },
                        },
                      },
                      '修改跳转目标页'
                    )
                  }
                >
                  {Object.values(project.scenes).map((sc) => (
                    <option key={sc.sceneId} value={sc.sceneId}>
                      {sc.title}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="ds-field-row" style={{ flexWrap: 'wrap' }}>
              <span>改版定位</span>
              <div className="ds-segmented" style={{ flex: '0 1 164px' }}>
                <button
                  type="button"
                  className="ds-segmented-btn"
                  data-active={selectedHotspot.anchorMode === 'fixed' ? 'true' : 'false'}
                  onClick={() => {
                    store.setState({ tool: { kind: 'idle' } });
                    onCommitProject(
                      {
                        ...project,
                        hotspots: {
                          ...project.hotspots,
                          [selectedHotspot.hotspotId]: { ...selectedHotspot, anchorMode: 'fixed', anchorRef: undefined, tombstoneReason: undefined },
                        },
                      },
                      '设为固定位置'
                    );
                  }}
                >
                  固定位置
                </button>
                <button
                  type="button"
                  className="ds-segmented-btn"
                  data-active={selectedHotspot.anchorMode === 'element' ? 'true' : 'false'}
                  disabled={!activeScene?.elementAnchors.length}
                  title="在画布上选择文本框、图片、形状或组合"
                  onClick={() => store.setState({ tool: slice.pickingAnchor ? { kind: 'idle' }
                    : { kind: 'pick-anchor', hotspotId: selectedHotspot.hotspotId } })}
                >
                  {slice.pickingAnchor ? '取消选取' : '跟随元素'}
                </button>
              </div>
              {(slice.pickingAnchor || selectedHotspot.tombstoneReason || selectedHotspot.anchorRef) && (
                <div style={{ flexBasis:'100%', overflowWrap:'anywhere', fontSize:12, color:'var(--text-secondary)' }}>
                  {slice.pickingAnchor ? '点选画布上的元素，重叠时可从列表中选择。' : selectedHotspot.tombstoneReason ||
                    [selectedHotspot.anchorRef?.name, '图元 ' + selectedHotspot.anchorRef?.elementId].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>

            {(selectedHotspot.action.type === 'nav-next' ||
              selectedHotspot.action.type === 'nav-prev' ||
              selectedHotspot.action.type === 'nav-home' ||
              selectedHotspot.action.type === 'nav-last') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button
                  type="button"
                  className="ds-btn ds-btn-primary"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={() => {
                    const {
                      project: nextProject,
                      addedCount,
                      skippedExistingCount,
                      skippedPopupCount,
                    } = applyNavHotspotToAllMain(project, selectedHotspot.hotspotId);
                    const summaryText =
                      addedCount > 0
                        ? `已成功应用到 ${addedCount} 个主页面（跳过 ${skippedExistingCount} 个已有、${skippedPopupCount} 个弹窗页）`
                        : `未新增：所有主页面均已存在同类型热区（跳过 ${skippedExistingCount} 个已有、${skippedPopupCount} 个弹窗页）`;
                    store.setState({
                      batchNavFeedback: {
                        hotspotId: selectedHotspot.hotspotId,
                        text: summaryText,
                        isZero: addedCount === 0,
                      },
                    });
                    onCommitProject(nextProject, summaryText);
                  }}
                >
                  应用到所有主页面（跳过已有及弹窗页）
                </button>
                {slice.batchNavFeedback && slice.batchNavFeedback.hotspotId === selectedHotspot.hotspotId && (
                  <div
                    role="status"
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 6,
                      padding: '7px 9px',
                      borderRadius: 7,
                      fontSize: 11,
                      lineHeight: 1.45,
                      background: slice.batchNavFeedback.isZero
                        ? 'var(--bg-elevated)'
                        : 'rgba(16, 185, 129, 0.12)',
                      border: `1px solid ${slice.batchNavFeedback.isZero ? 'var(--border-subtle)' : 'rgba(16, 185, 129, 0.38)'}`,
                      color: slice.batchNavFeedback.isZero ? 'var(--text-secondary)' : '#059669',
                    }}
                  >
                    <Check size={13} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{slice.batchNavFeedback.text}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {mediaScene && mediaScene.mediaSlots.length > 0 && (
          <div className="ds-inspector-section">
            <div className="ds-inspector-title">{selectedItem ? '弹窗页声音' : '本页声音'}</div>
            {!mediaBindingValid(mediaScene) ? (
              <span role="alert">图元与媒体控制无法唯一对应，请核对原稿。</span>
            ) : mediaScene.mediaSlots.map(slot => {
              const layer = slot.layer === 'master' ? '母版' : slot.layer === 'layout' ? '版式' : '';
              const label = layer + (slot.kind === 'video' ? '视频' : '音频') + '图元 ' + slot.objectId;
              return (
                <div key={slot.slotId} data-media-control={slot.slotId}>
                  <div className="ds-field-row">
                    <span>{label}</span>
                    <button className="ds-btn" type="button" disabled={!sound?.[slot.slotId]}
                      aria-label={label + ' 恢复原稿声音'} onClick={() => setSound(slot, null)}>
                      {sound?.[slot.slotId] ? '恢复原稿' : '沿用原稿'}
                    </button>
                  </div>
                  <div className="ds-field-row">
                    <label>
                      <input type="checkbox" aria-label={label + ' 静音'} checked={slot.muted}
                        onChange={e => setSound(slot, { muted: e.currentTarget.checked })} /> 静音
                    </label>
                    <label>音量 <input type="number" className="ds-input tabular-nums" style={{ width: 72 }}
                      aria-label={label + ' 音量百分比'} min={0} max={100} step="any"
                      key={slot.volume} defaultValue={Number((slot.volume * 100).toFixed(5))}
                      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                      onBlur={e => {
                        const field = e.currentTarget;
                        if (!field.validity.valid || !field.value) field.value = field.defaultValue;
                        if (field.value !== field.defaultValue) setSound(slot, { volume: field.valueAsNumber / 100 });
                      }} /> %</label>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {activeScene && (
          <div className="ds-inspector-section">
            <div className="ds-inspector-title">当前页与主流程</div>
            <div className="ds-field-row">
              <span>本页切换</span>
              <select
                className="ds-select"
                style={{ width: 164 }}
                value={activeScene.transition ?? 'inherit'}
                onChange={(e) => {
                  const val = e.target.value as SlideTransitionOverride;
                  onCommitProject(
                    {
                      ...project,
                      scenes: {
                        ...project.scenes,
                        [activeScene.sceneId]: {
                          ...activeScene,
                          transition: val === 'inherit' ? undefined : val,
                        },
                      },
                    },
                    '修改单页切换特效'
                  );
                }}
              >
                <option value="inherit">跟随全局默认</option>
                <option value="fade">丝滑淡入淡出</option>
                <option value="push">方向推入</option>
                <option value="cover">层叠覆盖（Cover）</option>
                <option value="wipe">帘幕擦除（Wipe）</option>
                <option value="depth-zoom">景深缩放</option>
                <option value="blur-dissolve">柔焦溶解</option>
                <option value="none">无特效</option>
              </select>
            </div>
            <div className="ds-field-row">
              <span>全局默认</span>
              <select
                className="ds-select"
                style={{ width: 164 }}
                value={project.mainTransition}
                onChange={(e) =>
                  onCommitProject(
                    { ...project, mainTransition: e.target.value as MainTransition },
                    '修改全局主页面切换特效'
                  )
                }
              >
                <option value="fade">丝滑淡入淡出</option>
                <option value="push">方向推入</option>
                <option value="cover">层叠覆盖（Cover）</option>
                <option value="wipe">帘幕擦除（Wipe）</option>
                <option value="depth-zoom">景深缩放</option>
                <option value="blur-dissolve">柔焦溶解</option>
                <option value="none">无特效</option>
              </select>
            </div>
            {activeScene.transition && activeScene.transition !== 'inherit' && (
              <button
                type="button"
                className="ds-btn"
                style={{ height: 26, fontSize: 11.5, justifyContent: 'center' }}
                onClick={() => {
                  const target = activeScene.transition as MainTransition;
                  const clearedScenes: Record<string, SlideScene> = {};
                  for (const [id, sc] of Object.entries(project.scenes)) {
                    clearedScenes[id] = sc.transition ? { ...sc, transition: undefined } : sc;
                  }
                  onCommitProject(
                    { ...project, mainTransition: target, scenes: clearedScenes },
                    '应用当前页切换到全部页面'
                  );
                }}
              >
                将本页特效应用到全部页
              </button>
            )}
            <div className="ds-field-row">
              <span>设为首页</span>
              <button
                type="button"
                className="ds-btn"
                disabled={project.homeSceneId === activeScene.sceneId}
                onClick={() =>
                  onCommitProject({ ...project, homeSceneId: activeScene.sceneId }, '设为首页')
                }
              >
                <Home size={13} /> {project.homeSceneId === activeScene.sceneId ? '当前首页' : '设为首页'}
              </button>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>
              画幅 <span className="tabular-nums">{activeScene.width} × {activeScene.height}</span> · 视频{' '}
              <span className="tabular-nums">{activeScene.mediaSlots.length}</span> 路
            </div>
          </div>
        )}
      </aside>
    );
  }
);
StudioInspector.displayName = 'StudioInspector';
