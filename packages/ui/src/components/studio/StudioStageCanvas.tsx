import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  ChevronDown,
  CornerUpRight,
  Eye,
  Frame,
  Home,
  Layers,
  Plus,
  SkipForward,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_POPUP_ITEMS_PER_GROUP,
  bindElement,
  clampNormalizedRect,
  compilePopupChrome,
  computeFitLayout,
  getPopupItemPages,
  normalizedToPixelRect,
  shapeToPolygonPoints,
  type DeckProject,
  type Diagnostic,
  type NormalizedRect,
  type PopupItem,
  type SlideElementAnchor,
  type SlideScene,
} from '@deckstage/project';
import { SlideRenderer } from '../SlideRenderer.js';
import { VertexShapeEditor } from '../VertexShapeEditor.js';
import { SERIES_COLORS, type ToolMode } from './types.js';
import { shallowEqualSlice, useWorkbenchSelector, type WorkbenchStore } from './workbench-store.js';

// 按图元实际四角裁切命中区域。组合旋转后，外接框的空角不能挡住下层图元。
function anchorClip({ transform, rect }: SlideElementAnchor) {
  if (!transform) return;
  const [a,b,c,d,e,f] = transform;
  const points = [[0,0],[1,0],[1,1],[0,1]].map(([x,y]) =>
    ((a*x+c*y+e-rect.x)/rect.width*100)+'% '+((b*x+d*y+f-rect.y)/rect.height*100)+'%');
  return 'polygon(' + points.join(',') + ')';
}

function AnchorTargets({ anchors, onBind }: {
  anchors: SlideElementAnchor[];
  onBind: (anchor: SlideElementAnchor) => void;
}) {
  const [choices, setChoices] = useState<SlideElementAnchor[]>([]);
  return <div className="ds-anchor-picker" onPointerDown={e => e.stopPropagation()}>
    {anchors.map((anchor, i) => (
      <button type="button" key={i} className="ds-anchor-target" data-anchor-index={i}
        style={{ width: anchor.rect.width * 100 + '%', height: anchor.rect.height * 100 + '%',
          left: anchor.rect.x * 100 + '%', top: anchor.rect.y * 100 + '%', clipPath: anchorClip(anchor) }}
        title={'跟随 ' + (anchor.name || anchor.elementId)}
        onClick={e => {
          // 保留同名、同位置及组合内的全部命中项。键盘聚焦已明确指定目标。
          const host = e.currentTarget.parentElement;
          const hits = e.detail ? document.elementsFromPoint(e.clientX,e.clientY)
            .filter(el => el.parentElement === host && el.hasAttribute('data-anchor-index'))
            .map(el => anchors[Number(el.getAttribute('data-anchor-index'))]) : [anchor];
          if (hits.length > 1) setChoices(hits);
          else if (hits.length) onBind(hits[0]);
        }} />
    ))}
    {choices.length > 1 && <div className="ds-elevated ds-anchor-choices" role="group" aria-label="选择重叠元素">
      <div>请选择要跟随的元素</div>
      {choices.map((a,i) => <button type="button" className="ds-btn" key={i}
        onClick={() => onBind(a)}><span>{a.name || '未命名'}</span>图元 {a.elementId}</button>)}
      <button type="button" className="ds-btn" onClick={() => setChoices([])}>重新选取</button>
    </div>}
  </div>;
}

export interface StudioStageCanvasProps {
  project: DeckProject;
  locatedIssue?: Diagnostic;
  onLocateIssue?: (issue: Diagnostic) => void;
  onDismissIssue?: () => void;
  store: WorkbenchStore;
  stageSize: { width: number; height: number };
  viewportRef: React.MutableRefObject<HTMLDivElement | null>;
  importProgress?: { stage: string; pct: number } | null;
  noticeBanner?: string | null;
  onDismissNotice?: () => void;
  onImportPptx: () => void;
  onCommitProject: (next: DeckProject, label: string) => void;
  onConfirmTriggerRect: (
    actionType: Extract<ToolMode, { kind: 'draw-trigger' }>['actionType'],
    rect: NormalizedRect
  ) => void;
  onCreatePopupItemInGroup: (groupId: string, stageRect: NormalizedRect) => void;
  onBindSlideDirect: (
    groupId: string,
    itemId: string,
    sceneId: string,
    keepInMainFlow: boolean,
    options?: { mode?: 'replace-item' | 'add-page' | 'replace-page'; pageId?: string }
  ) => void;
  onUpdatePopupItem: (groupId: string, itemId: string, patch: Partial<PopupItem>, label: string) => void;
  enforceCircleAspect: (rect: NormalizedRect, anchorAxis: 'width' | 'height' | 'max') => NormalizedRect;
  onCancelActiveToolRef?: React.MutableRefObject<(() => void) | null>;
  onRenderDiagnostic?: () => void;
}

export const StudioStageCanvas: React.FC<StudioStageCanvasProps> = React.memo(
  ({
    project,
    locatedIssue,
    onLocateIssue,
    onDismissIssue,
    store,
    stageSize,
    viewportRef,
    importProgress,
    noticeBanner,
    onDismissNotice,
    onImportPptx,
    onCommitProject,
    onConfirmTriggerRect,
    onCreatePopupItemInGroup,
    onBindSlideDirect,
    onUpdatePopupItem,
    enforceCircleAspect,
    onCancelActiveToolRef,
    onRenderDiagnostic,
  }) => {
    onRenderDiagnostic?.();

    const slice = useWorkbenchSelector(
      store,
      (s) => ({
        activeSceneId: s.activeSceneId,
        selectedHotspotId: s.selectedHotspotId,
        selectedItemId: s.selectedItemId,
        tool: s.tool,
        editingVerticesItemId: s.editingVerticesItemId,
        materialPreview: s.materialPreview,
        showSafeArea: s.showSafeArea,
        breadcrumbStack: s.breadcrumbStack,
        previewPageIndexByItem: s.previewPageIndexByItem,
        batchNavFeedback: s.batchNavFeedback,
      }),
      shallowEqualSlice
    );

    const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);

    const stageBoxRef = useRef<HTMLDivElement | null>(null);
    const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
    const activeDragRectRef = useRef<NormalizedRect | null>(null);
    const dragTargetElRef = useRef<HTMLDivElement | null>(null);
    const drawPreviewElRef = useRef<HTMLDivElement | null>(null);
    const guideXElRef = useRef<HTMLDivElement | null>(null);
    const guideYElRef = useRef<HTMLDivElement | null>(null);
    const readoutElRef = useRef<HTMLDivElement | null>(null);
    const spotTopRef = useRef<HTMLDivElement | null>(null);
    const spotBottomRef = useRef<HTMLDivElement | null>(null);
    const spotLeftRef = useRef<HTMLDivElement | null>(null);
    const spotRightRef = useRef<HTMLDivElement | null>(null);
    const moveDragRef = useRef<{
      target: 'hotspot' | 'display' | 'confirm-display';
      id: string;
      groupId?: string;
      mode: 'move' | 'resize';
      startMouse: { x: number; y: number };
      startRect: NormalizedRect;
    } | null>(null);

    const activeScene: SlideScene | null = slice.activeSceneId
      ? project.scenes[slice.activeSceneId] ?? null
      : null;
    const issue = activeScene && locatedIssue?.objectId && locatedIssue.sceneId === activeScene.sceneId ? locatedIssue : undefined;
    // 母版和版式可与页面使用相同编号。旧稿缺少所属层证据时也不能猜测坐标。
    const slidePart = issue?.sourcePart && /^\/?ppt\/slides\//i.test(issue.sourcePart);
    const marker = issue && slidePart && activeScene?.elementAnchors.find(a => a.elementId === issue.objectId)?.rect;
    const candidate = activeScene?.clonedFromSceneId && project.scenes[activeScene.clonedFromSceneId];
    const original = candidate && activeScene && !candidate.clonedFromSceneId &&
      candidate.sceneId !== activeScene.sceneId && candidate.sourceId === activeScene.sourceId &&
      candidate.identity.contentHash === activeScene.identity.contentHash &&
      candidate.identity.originalSlideNumber === activeScene.identity.originalSlideNumber ? candidate : undefined;
    const sceneHotspots = useMemo(
      () =>
        slice.activeSceneId
          ? Object.values(project.hotspots).filter((h) => h.hostSceneId === slice.activeSceneId)
          : [],
      [project.hotspots, slice.activeSceneId]
    );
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

    const getStageNormalizedPoint = (clientX: number, clientY: number) => {
      const box = stageBoxRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
      return {
        x: Math.max(0, Math.min(1, (clientX - box.left) / box.width)),
        y: Math.max(0, Math.min(1, (clientY - box.top) / box.height)),
      };
    };

    const applySmartSnap = (
      rect: NormalizedRect,
      excludeId: string,
      disableSnap: boolean
    ): { rect: NormalizedRect; guideX: number | null; guideY: number | null } => {
      if (disableSnap || stageSize.width <= 0 || stageSize.height <= 0) {
        return { rect, guideX: null, guideY: null };
      }
      const tolX = 6 / stageSize.width;
      const tolY = 6 / stageSize.height;
      const xTargets: number[] = [0, 0.5, 1];
      const yTargets: number[] = [0, 0.5, 1];
      if (selectedGroup) {
        for (const it of selectedGroup.items) {
          if (it.itemId === excludeId) continue;
          xTargets.push(
            it.stageRect.x,
            it.stageRect.x + it.stageRect.width / 2,
            it.stageRect.x + it.stageRect.width
          );
          yTargets.push(
            it.stageRect.y,
            it.stageRect.y + it.stageRect.height / 2,
            it.stageRect.y + it.stageRect.height
          );
        }
      }

      let snappedX = rect.x;
      let guideX: number | null = null;
      const xEdges = [
        { val: rect.x, offset: 0 },
        { val: rect.x + rect.width / 2, offset: rect.width / 2 },
        { val: rect.x + rect.width, offset: rect.width },
      ];
      outerX: for (const edge of xEdges) {
        for (const t of xTargets) {
          if (Math.abs(edge.val - t) <= tolX) {
            snappedX = t - edge.offset;
            guideX = t;
            break outerX;
          }
        }
      }

      let snappedY = rect.y;
      let guideY: number | null = null;
      const yEdges = [
        { val: rect.y, offset: 0 },
        { val: rect.y + rect.height / 2, offset: rect.height / 2 },
        { val: rect.y + rect.height, offset: rect.height },
      ];
      outerY: for (const edge of yEdges) {
        for (const t of yTargets) {
          if (Math.abs(edge.val - t) <= tolY) {
            snappedY = t - edge.offset;
            guideY = t;
            break outerY;
          }
        }
      }

      return {
        rect: clampNormalizedRect({ ...rect, x: snappedX, y: snappedY }),
        guideX,
        guideY,
      };
    };

    const updateSpotlightMaskDom = (rect: NormalizedRect | null) => {
      const sw = stageSize.width;
      const sh = stageSize.height;
      const topEl = spotTopRef.current;
      const botEl = spotBottomRef.current;
      const leftEl = spotLeftRef.current;
      const rightEl = spotRightRef.current;
      if (!topEl || !botEl || !leftEl || !rightEl) return;
      if (!rect) {
        topEl.style.height = `${sh}px`;
        botEl.style.height = '0px';
        leftEl.style.height = '0px';
        rightEl.style.height = '0px';
        return;
      }
      const rx = Math.round(rect.x * sw);
      const ry = Math.round(rect.y * sh);
      const rw = Math.round(rect.width * sw);
      const rh = Math.round(rect.height * sh);
      topEl.style.height = `${Math.max(0, ry)}px`;
      botEl.style.top = `${ry + rh}px`;
      botEl.style.height = `${Math.max(0, sh - (ry + rh))}px`;
      leftEl.style.top = `${ry}px`;
      leftEl.style.height = `${rh}px`;
      leftEl.style.width = `${Math.max(0, rx)}px`;
      rightEl.style.top = `${ry}px`;
      rightEl.style.left = `${rx + rw}px`;
      rightEl.style.height = `${rh}px`;
      rightEl.style.width = `${Math.max(0, sw - (rx + rw))}px`;
    };

    const hideDragOverlaysDom = () => {
      if (guideXElRef.current) guideXElRef.current.style.display = 'none';
      if (guideYElRef.current) guideYElRef.current.style.display = 'none';
      if (readoutElRef.current) readoutElRef.current.style.display = 'none';
      if (drawPreviewElRef.current) drawPreviewElRef.current.style.display = 'none';
    };

    const updateDragOverlaysDom = (
      guideX: number | null,
      guideY: number | null,
      rect: NormalizedRect
    ) => {
      if (guideXElRef.current) {
        if (guideX !== null) {
          guideXElRef.current.style.display = 'block';
          guideXElRef.current.style.left = `${guideX * stageSize.width}px`;
        } else {
          guideXElRef.current.style.display = 'none';
        }
      }
      if (guideYElRef.current) {
        if (guideY !== null) {
          guideYElRef.current.style.display = 'block';
          guideYElRef.current.style.top = `${guideY * stageSize.height}px`;
        } else {
          guideYElRef.current.style.display = 'none';
        }
      }
      if (readoutElRef.current) {
        readoutElRef.current.style.display = 'block';
        readoutElRef.current.textContent = `X ${Math.round(rect.x * 100)}% · Y ${Math.round(rect.y * 100)}% · ${Math.round(rect.width * (activeScene?.width ?? 1280))}×${Math.round(rect.height * (activeScene?.height ?? 720))}`;
      }
    };

    const cancelActiveTool = () => {
      dragOriginRef.current = null;
      activeDragRectRef.current = null;
      moveDragRef.current = null;
      store.cancelTransientDrag();
      if (dragTargetElRef.current) {
        dragTargetElRef.current.style.transform = '';
        dragTargetElRef.current.classList.remove('ds-dragging-box');
        dragTargetElRef.current = null;
      }
      hideDragOverlaysDom();
      store.setState({ tool: { kind: 'idle' } });
    };

    if (onCancelActiveToolRef) {
      onCancelActiveToolRef.current = cancelActiveTool;
    }

    useEffect(() => {
      if (slice.tool.kind === 'draw-display') {
        updateSpotlightMaskDom(null);
      } else if (slice.tool.kind === 'confirm-display') {
        updateSpotlightMaskDom(slice.tool.rect);
      }
    }, [slice.tool, stageSize]);

    const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if (slice.tool.kind === 'idle' && !slice.editingVerticesItemId) {
        if (slice.selectedHotspotId !== null || slice.selectedItemId !== null) {
          store.setState({ selectedHotspotId: null, selectedItemId: null });
        }
        return;
      }
      if (slice.tool.kind === 'draw-trigger' || slice.tool.kind === 'draw-display') {
        const pt = getStageNormalizedPoint(e.clientX, e.clientY);
        dragOriginRef.current = pt;
        const initRect: NormalizedRect = { x: pt.x, y: pt.y, width: 0.01, height: 0.01 };
        activeDragRectRef.current = initRect;
        if (drawPreviewElRef.current) {
          drawPreviewElRef.current.style.display = 'block';
          drawPreviewElRef.current.style.left = `${initRect.x * stageSize.width}px`;
          drawPreviewElRef.current.style.top = `${initRect.y * stageSize.height}px`;
          drawPreviewElRef.current.style.width = `${initRect.width * stageSize.width}px`;
          drawPreviewElRef.current.style.height = `${initRect.height * stageSize.height}px`;
        }
        if (slice.tool.kind === 'draw-display') {
          updateSpotlightMaskDom(initRect);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    };

    const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const pt = getStageNormalizedPoint(e.clientX, e.clientY);
      if (dragOriginRef.current && (slice.tool.kind === 'draw-trigger' || slice.tool.kind === 'draw-display')) {
        const ox = dragOriginRef.current.x;
        const oy = dragOriginRef.current.y;
        const next = clampNormalizedRect({
          x: Math.min(ox, pt.x),
          y: Math.min(oy, pt.y),
          width: Math.abs(pt.x - ox),
          height: Math.abs(pt.y - oy),
        });
        activeDragRectRef.current = next;
        if (drawPreviewElRef.current) {
          drawPreviewElRef.current.style.display = 'block';
          drawPreviewElRef.current.style.left = `${next.x * stageSize.width}px`;
          drawPreviewElRef.current.style.top = `${next.y * stageSize.height}px`;
          drawPreviewElRef.current.style.width = `${next.width * stageSize.width}px`;
          drawPreviewElRef.current.style.height = `${next.height * stageSize.height}px`;
        }
        if (slice.tool.kind === 'draw-display') {
          updateSpotlightMaskDom(next);
        }
        updateDragOverlaysDom(null, null, next);
        return;
      }

      if (moveDragRef.current) {
        const m = moveDragRef.current;
        const dx = pt.x - m.startMouse.x;
        const dy = pt.y - m.startMouse.y;
        let nextRect =
          m.mode === 'move'
            ? clampNormalizedRect({
                x: m.startRect.x + dx,
                y: m.startRect.y + dy,
                width: m.startRect.width,
                height: m.startRect.height,
              })
            : clampNormalizedRect({
                x: m.startRect.x,
                y: m.startRect.y,
                width: m.startRect.width + dx,
                height: m.startRect.height + dy,
              });
        if (m.mode === 'resize' && m.target === 'display' && m.groupId) {
          const resizeItem = project.popupGroups[m.groupId]?.items.find((it) => it.itemId === m.id);
          if (resizeItem?.shape?.kind === 'ellipse' && resizeItem.shape.lockAspect) {
            nextRect = enforceCircleAspect(nextRect, Math.abs(dx) >= Math.abs(dy) ? 'width' : 'height');
          }
        }
        let guideX: number | null = null;
        let guideY: number | null = null;
        if (m.mode === 'move') {
          const snapped = applySmartSnap(nextRect, m.id, e.altKey);
          nextRect = snapped.rect;
          guideX = snapped.guideX;
          guideY = snapped.guideY;
        }
        activeDragRectRef.current = nextRect;
        store.updateTransientDragFrame(nextRect);

        // Direct GPU-composited DOM update — zero React re-renders during drag!
        const el = dragTargetElRef.current;
        if (el) {
          if (m.mode === 'move') {
            const tx = (nextRect.x - m.startRect.x) * stageSize.width;
            const ty = (nextRect.y - m.startRect.y) * stageSize.height;
            el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
          } else {
            el.style.width = `${nextRect.width * stageSize.width}px`;
            el.style.height = `${nextRect.height * stageSize.height}px`;
          }
        }
        if (m.target === 'confirm-display') {
          updateSpotlightMaskDom(nextRect);
        }
        updateDragOverlaysDom(guideX, guideY, nextRect);
      }
    };

    const handleStagePointerUp = () => {
      hideDragOverlaysDom();
      if (dragOriginRef.current && activeDragRectRef.current) {
        const finalRect = activeDragRectRef.current;
        dragOriginRef.current = null;
        activeDragRectRef.current = null;

        if (finalRect.width < 0.02 || finalRect.height < 0.02) {
          if (slice.tool.kind === 'draw-display') updateSpotlightMaskDom(null);
          return;
        }

        if (slice.tool.kind === 'draw-trigger') {
          store.setState({
            tool: { kind: 'confirm-trigger', actionType: slice.tool.actionType, rect: finalRect },
          });
        } else if (slice.tool.kind === 'draw-display') {
          store.setState({
            tool: {
              kind: 'confirm-display',
              hotspotId: slice.tool.hotspotId,
              groupId: slice.tool.groupId,
              rect: finalRect,
            },
          });
        }
        return;
      }

      if (moveDragRef.current) {
        const m = moveDragRef.current;
        const finalRect = activeDragRectRef.current;
        moveDragRef.current = null;
        activeDragRectRef.current = null;
        store.finishTransientDrag();
        if (dragTargetElRef.current) {
          dragTargetElRef.current.style.transform = '';
          dragTargetElRef.current.classList.remove('ds-dragging-box');
          dragTargetElRef.current = null;
        }
        if (!finalRect) return;

        // Single history commit on release
        if (m.target === 'hotspot') {
          const hs = project.hotspots[m.id];
          if (hs) {
            const target = hs.anchorMode === 'element' ? activeScene?.elementAnchors.find(a =>
              a.elementId === hs.anchorRef?.elementId && a.creationId === hs.anchorRef?.creationId) : undefined;
            const anchorRef = target ? bindElement(finalRect, target) : hs.anchorRef;
            onCommitProject(
              { ...project, hotspots: { ...project.hotspots, [m.id]: { ...hs, rect: finalRect, anchorRef } } },
              '调整热区位置/尺寸'
            );
          }
        } else if (m.target === 'display' && m.groupId) {
          onUpdatePopupItem(m.groupId, m.id, { stageRect: finalRect }, '调整弹窗显示区');
        } else if (m.target === 'confirm-display' && slice.tool.kind === 'confirm-display') {
          store.setState({ tool: { ...slice.tool, rect: finalRect } });
        }
      }
    };

    return (
      <>
        <div
          style={{
            height: 36,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            borderBottom: '1px solid var(--border-hairline)',
            background: 'var(--bg-surface)',
            fontSize: 12,
            minWidth: 0,
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>
            {slice.breadcrumbStack.length > 0 ? (
              <>
                {slice.breadcrumbStack.map((b, i) => (
                  <React.Fragment key={`${b.sceneId}_${i}`}>
                    <button
                      type="button"
                      className="ds-btn ds-btn-ghost"
                      style={{ height: 24, padding: '0 6px', fontSize: 12 }}
                      onClick={() =>
                        store.setState({
                          activeSceneId: b.sceneId,
                          breadcrumbStack: slice.breadcrumbStack.slice(0, i),
                          selectedHotspotId: null,
                          selectedItemId: null,
                        })
                      }
                    >
                      {b.label}
                    </button>
                    <ChevronRight size={12} color="var(--text-tertiary)" />
                  </React.Fragment>
                ))}
                <span style={{ fontWeight: 600 }}>{activeScene?.title}</span>
              </>
            ) : (
              <span style={{ color: 'var(--text-secondary)' }}>
                {activeScene ? `当前编辑：${activeScene.title}` : '请先导入 PPTX 文稿'}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span
              style={{
                color: 'var(--accent-primary)',
                fontWeight: 500,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {slice.editingVerticesItemId
                ? '钢笔编辑：拖拽顶点（Shift 锁45°/吸附）· 悬停边线 + 增点 · 双击/Backspace 删点 · Esc 完成'
                : slice.tool.kind === 'draw-trigger'
                  ? '步骤 1/2：在画布上拖出隐藏触发热区（右键取消）'
                  : slice.tool.kind === 'confirm-trigger'
                    ? '点击 ✓ 确认触发区，或 × 重新绘制（右键取消）'
                    : slice.tool.kind === 'draw-display'
                      ? '步骤 2/2：在蒙版上拖出弹窗显示区域（右键取消）'
                      : slice.tool.kind === 'confirm-display'
                        ? '可微调透明弹窗区域，点击 ✓ 确认并恢复画面（右键取消）'
                        : importProgress
                          ? `${importProgress.stage} (${importProgress.pct}%)`
                          : slice.batchNavFeedback
                            ? slice.batchNavFeedback.text
                            : noticeBanner ?? ''}
            </span>
            {slice.editingVerticesItemId && (
              <button
                type="button"
                className="ds-btn ds-btn-primary"
                style={{ height: 24, padding: '0 8px', fontSize: 11, flexShrink: 0 }}
                onClick={() => store.setState({ editingVerticesItemId: null })}
              >
                <Check size={12} /> 完成顶点编辑
              </button>
            )}
            {noticeBanner && !importProgress && slice.tool.kind === 'idle' && !slice.editingVerticesItemId && onDismissNotice && (
              <button
                type="button"
                className="ds-btn ds-btn-ghost ds-btn-icon"
                style={{ width: 20, height: 20 }}
                onClick={onDismissNotice}
                title="关闭提示"
              >
                <X size={12} />
              </button>
            )}
            {activeScene && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  className={`ds-btn ds-btn-ghost ${slice.materialPreview ? 'ds-btn-active' : ''}`}
                  style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                  onClick={() => store.setState((prev) => ({ materialPreview: !prev.materialPreview }))}
                  title="在画布上直接预览真实磨砂玻璃、异形裁切与描边"
                >
                  <Eye size={12} /> 材质预览
                </button>
                <button
                  type="button"
                  className={`ds-btn ds-btn-ghost ${slice.showSafeArea ? 'ds-btn-active' : ''}`}
                  style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                  onClick={() => store.setState((prev) => ({ showSafeArea: !prev.showSafeArea }))}
                  title="显示 5% 大屏/LED 安全区参考框"
                >
                  <Frame size={12} /> 安全区
                </button>
              </div>
            )}
          </div>
        </div>

        <div
          ref={viewportRef}
          className="ds-stage-viewport"
          data-testid="studio-stage-viewport"
          onPointerDown={(e) => {
            if (e.button === 0 && e.target === e.currentTarget && slice.tool.kind === 'idle' && !slice.editingVerticesItemId) {
              store.setState({ selectedHotspotId: null, selectedItemId: null });
            }
          }}
          onContextMenu={(e) => {
            if (slice.tool.kind !== 'idle') {
              e.preventDefault();
              cancelActiveTool();
            }
          }}
        >
          {issue && activeScene && (
            <div className="ds-elevated" role="status" data-testid="media-location" data-scene-id={activeScene.sceneId}
              data-object-id={issue.objectId} style={{ position: 'absolute', zIndex: 90, bottom: 8, left: 12, right: 12,
                display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', fontSize: 12, borderRadius: 8 }}>
              <span style={{ flex: 1, overflowWrap: 'anywhere' }}>
                {project.sources[activeScene.sourceId]?.fileName} · 原稿第 {activeScene.identity.originalSlideNumber} 页
                {activeScene.clonedFromSceneId ? '（副本）' : ''} · 图元 {issue.objectId}
                {issue.relationshipId && ' · ' + issue.relationshipId}　{issue.message}
              </span>
              {original && <button type="button" className="ds-btn" onClick={() => onLocateIssue?.({
                ...issue, sceneId: original.sceneId, sourceId: original.sourceId,
              })}>定位原稿</button>}
              <button type="button" className="ds-btn" onClick={onDismissIssue}>关闭定位</button>
            </div>
          )}
          {!activeScene ? (
            <div
              className="ds-surface"
              style={{
                padding: '44px 52px',
                borderRadius: 18,
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 14,
              }}
            >
              <Layers size={40} color="var(--accent-primary)" />
              <div style={{ fontSize: 18, fontWeight: 600 }}>拖入 PowerPoint 文稿开始立体编排</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)', maxWidth: 380 }}>
                支持 4～5GB 多视频重稿秒级导入、母版背景完整继承、单热区 1～8 窗时间线与 Windows 离线双屏放映。
              </div>
              <button type="button" className="ds-btn ds-btn-primary" onClick={onImportPptx}>
                <Upload size={15} /> 选择 PPTX 文件
              </button>
            </div>
          ) : (
            <div
              ref={stageBoxRef}
              data-testid="studio-stage-box"
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onContextMenu={(e) => {
                if (slice.tool.kind !== 'idle') {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelActiveTool();
                }
              }}
              style={{
                position: 'relative',
                width: stageSize.width,
                height: stageSize.height,
                borderRadius: 8,
                overflow: 'visible',
                boxShadow: 'var(--shadow-md)',
                cursor:
                  slice.tool.kind === 'draw-trigger' || slice.tool.kind === 'draw-display'
                    ? 'crosshair'
                    : 'default',
              }}
            >
              <div style={{ position: 'absolute', inset: 0, borderRadius: 8, overflow: 'hidden', background: '#000' }}>
                <SlideRenderer
                  scene={activeScene}
                  sharedCss={project.sourceStyles?.[activeScene.sourceId]}
                  width={stageSize.width}
                  height={stageSize.height}
                  mode="editor"
                />
              </div>

              {marker && (
                <div data-testid="media-object-marker" data-object-id={issue?.objectId} aria-hidden="true"
                  style={{ position: 'absolute', zIndex: 65, pointerEvents: 'none', border: '2px solid var(--series-6)',
                    boxShadow: '0 0 0 1px white', left: marker.x * stageSize.width, top: marker.y * stageSize.height,
                    width: marker.width * stageSize.width, height: marker.height * stageSize.height }} />
              )}
              {slice.tool.kind === 'pick-anchor' && selectedHotspot &&
                selectedHotspot.hotspotId === slice.tool.hotspotId && selectedHotspot.hostSceneId === activeScene.sceneId && (
                <AnchorTargets key={selectedHotspot.hotspotId} anchors={activeScene.elementAnchors} onBind={anchor => {
                  const bound = { ...selectedHotspot, anchorMode: 'element' as const,
                    anchorRef: bindElement(selectedHotspot.rect, anchor), tombstoneReason: undefined };
                  onCommitProject({ ...project, hotspots: { ...project.hotspots, [bound.hotspotId]: bound } }, '跟随 PPT 元素');
                  store.setState({ tool: { kind: 'idle' } });
                }} />
              )}

              {sceneHotspots.map((hs) => {
                const isSel = slice.selectedHotspotId === hs.hotspotId;
                const px = normalizedToPixelRect(hs.rect, stageSize.width, stageSize.height);
                return (
                  <div
                    key={hs.hotspotId}
                    className="ds-stage-trigger-box"
                    data-hotspot-id={hs.hotspotId}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || slice.tool.kind !== 'idle') return;
                      e.stopPropagation();
                      const nextItemId =
                        hs.action.type === 'popup-group'
                          ? project.popupGroups[hs.action.groupId]?.items[0]?.itemId ?? null
                          : null;
                      store.setState({ selectedHotspotId: hs.hotspotId, selectedItemId: nextItemId });
                      dragTargetElRef.current = e.currentTarget;
                      e.currentTarget.classList.add('ds-dragging-box');
                      store.beginTransientDrag('hotspot', hs.hotspotId, 'move', hs.rect);
                      moveDragRef.current = {
                        target: 'hotspot',
                        id: hs.hotspotId,
                        mode: 'move',
                        startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                        startRect: hs.rect,
                      };
                      stageBoxRef.current?.setPointerCapture(e.pointerId);
                    }}
                    style={{
                      left: px.x,
                      top: px.y,
                      width: px.width,
                      height: px.height,
                      zIndex: isSel ? 30 : 20,
                      borderColor: hs.action.type === 'popup-group' ? 'var(--series-1)' : 'var(--series-5)',
                    }}
                  >
                    <div className="ds-hotspot-pill" data-flip={hs.rect.y < 0.08 ? 'bottom' : 'top'}>
                      {hs.action.type === 'popup-group' ? (
                        <Layers size={11} color="#60A5FA" style={{ flexShrink: 0 }} />
                      ) : hs.action.type === 'nav-next' ? (
                        <ArrowRight size={11} color="#FBBF24" style={{ flexShrink: 0 }} />
                      ) : hs.action.type === 'nav-prev' ? (
                        <ArrowLeft size={11} color="#FBBF24" style={{ flexShrink: 0 }} />
                      ) : hs.action.type === 'nav-home' ? (
                        <Home size={11} color="#34D399" style={{ flexShrink: 0 }} />
                      ) : hs.action.type === 'nav-last' ? (
                        <SkipForward size={11} color="#FBBF24" style={{ flexShrink: 0 }} />
                      ) : (
                        <CornerUpRight size={11} color="#FBBF24" style={{ flexShrink: 0 }} />
                      )}
                      <span className="ds-hotspot-pill-text">{hs.label || '热区'}</span>
                    </div>
                    {isSel && (
                      <div
                        className="ds-resize-handle"
                        style={{ right: -5, bottom: -5, cursor: 'nwse-resize' }}
                        onPointerDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          const parentBox = e.currentTarget.parentElement as HTMLDivElement | null;
                          dragTargetElRef.current = parentBox;
                          parentBox?.classList.add('ds-dragging-box');
                          store.beginTransientDrag('hotspot', hs.hotspotId, 'resize', hs.rect);
                          moveDragRef.current = {
                            target: 'hotspot',
                            id: hs.hotspotId,
                            mode: 'resize',
                            startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                            startRect: hs.rect,
                          };
                          stageBoxRef.current?.setPointerCapture(e.pointerId);
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {slice.showSafeArea && (
                <div
                  style={{
                    position: 'absolute',
                    left: '5%',
                    top: '5%',
                    width: '90%',
                    height: '90%',
                    border: '1px dashed rgba(245, 158, 11, 0.65)',
                    borderRadius: 4,
                    pointerEvents: 'none',
                    zIndex: 15,
                  }}
                />
              )}

              <div
                ref={guideXElRef}
                style={{
                  display: 'none',
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: 1,
                  height: '100%',
                  background: 'var(--accent-primary)',
                  pointerEvents: 'none',
                  zIndex: 95,
                }}
              />
              <div
                ref={guideYElRef}
                style={{
                  display: 'none',
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: '100%',
                  height: 1,
                  background: 'var(--accent-primary)',
                  pointerEvents: 'none',
                  zIndex: 95,
                }}
              />
              <div
                ref={readoutElRef}
                className="ds-glass tabular-nums"
                style={{
                  display: 'none',
                  position: 'absolute',
                  left: 10,
                  bottom: 10,
                  padding: '3px 9px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  pointerEvents: 'none',
                  zIndex: 98,
                }}
              />

              {selectedGroup &&
                selectedGroup.items.map((item, idx) => {
                  const isItemSel = selectedItem?.itemId === item.itemId;
                  const full = selectedGroup.items.length >= MAX_POPUP_ITEMS_PER_GROUP;
                  const draw = () => store.setState({
                    pickingSlideForItem: null,
                    tool: { kind: 'draw-display', hotspotId: selectedGroup.hotspotId, groupId: selectedGroup.groupId },
                  });
                  const isVertexEditing = slice.editingVerticesItemId === item.itemId;
                  const px = normalizedToPixelRect(item.stageRect, stageSize.width, stageSize.height);
                  const itemPages = getPopupItemPages(item);
                  const previewIdx = Math.min(
                    slice.previewPageIndexByItem[item.itemId] ?? 0,
                    Math.max(0, itemPages.length - 1)
                  );
                  const activePg = itemPages[previewIdx];
                  const boundScene = activePg ? project.scenes[activePg.sceneId] : null;
                  const color = SERIES_COLORS[idx % SERIES_COLORS.length];
                  const useRealChrome = slice.materialPreview && !isVertexEditing;
                  const hugContent = Boolean(useRealChrome && item.fitMode === 'contain' && boundScene);
                  const contentBox =
                    hugContent && boundScene
                      ? computeFitLayout(px.width, px.height, boundScene.width, boundScene.height, 'contain').contentRect
                      : { x: 0, y: 0, width: px.width, height: px.height };
                  const chrome = compilePopupChrome(item, contentBox.width, contentBox.height, boundScene?.plate);
                  const clipStyle: React.CSSProperties =
                    useRealChrome && chrome.clipMode === 'polygon' && chrome.clipPathCss
                      ? { clipPath: chrome.clipPathCss, WebkitClipPath: chrome.clipPathCss, borderRadius: 0 }
                      : { borderRadius: useRealChrome ? chrome.borderRadiusCss : 8 };
                  const visualBorderColor = dragOverItemId === item.itemId ? 'var(--series-2)' : color;

                  return (
                    <div
                      key={item.itemId}
                      className="ds-stage-display-box"
                      data-item-id={item.itemId}
                      data-preview-index={previewIdx}
                      data-selected={isItemSel}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('application/x-deckstage-scene-id')) {
                          e.preventDefault();
                          e.stopPropagation();
                          if (dragOverItemId !== item.itemId) setDragOverItemId(item.itemId);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverItemId === item.itemId) setDragOverItemId(null);
                      }}
                      onDrop={(e) => {
                        const droppedId = e.dataTransfer.getData('application/x-deckstage-scene-id');
                        if (droppedId) {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverItemId(null);
                          onBindSlideDirect(selectedGroup.groupId, item.itemId, droppedId, e.altKey);
                        }
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0 || slice.tool.kind !== 'idle' || isVertexEditing) return;
                        e.stopPropagation();
                        store.setState({ selectedItemId: item.itemId });
                        dragTargetElRef.current = e.currentTarget;
                        e.currentTarget.classList.add('ds-dragging-box');
                        store.beginTransientDrag('display', item.itemId, 'move', item.stageRect, selectedGroup.groupId);
                        moveDragRef.current = {
                          target: 'display',
                          id: item.itemId,
                          groupId: selectedGroup.groupId,
                          mode: 'move',
                          startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                          startRect: item.stageRect,
                        };
                        stageBoxRef.current?.setPointerCapture(e.pointerId);
                      }}
                      style={{
                        left: px.x,
                        top: px.y,
                        width: px.width,
                        height: px.height,
                        zIndex: isVertexEditing ? 65 : isItemSel ? 45 : 35 + idx,
                        borderColor:
                          hugContent || (useRealChrome && chrome.clipMode === 'polygon')
                            ? 'transparent'
                            : visualBorderColor,
                        borderStyle: isItemSel ? 'solid' : 'dashed',
                        borderRadius:
                          useRealChrome && chrome.clipMode === 'polygon'
                            ? 0
                            : useRealChrome
                              ? chrome.borderRadiusCss
                              : 8,
                        boxShadow: hugContent || (useRealChrome && chrome.clipMode === 'polygon') ? 'none' : undefined,
                        background: 'transparent',
                      }}
                    >
                      <div
                        style={{
                          position: 'absolute',
                          left: contentBox.x,
                          top: contentBox.y,
                          width: contentBox.width,
                          height: contentBox.height,
                          pointerEvents: 'none',
                          ...clipStyle,
                        }}
                      >
                        {useRealChrome && chrome.isFrosted && (
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              background: chrome.plateRgba,
                              backdropFilter: chrome.blurPx > 0 ? `blur(${chrome.blurPx}px) saturate(140%)` : 'none',
                              WebkitBackdropFilter: chrome.blurPx > 0 ? `blur(${chrome.blurPx}px) saturate(140%)` : 'none',
                              pointerEvents: 'none',
                              ...clipStyle,
                            }}
                          />
                        )}

                        {boundScene ? (
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              overflow: 'hidden',
                              pointerEvents: 'none',
                              ...clipStyle,
                            }}
                          >
                            <div
                              style={{
                                position: 'absolute',
                                inset: -0.5,
                                width: contentBox.width + 1,
                                height: contentBox.height + 1,
                              }}
                            >
                              <SlideRenderer
                                scene={boundScene}
                                sharedCss={project.sourceStyles?.[boundScene.sourceId]}
                                width={contentBox.width + 1}
                                height={contentBox.height + 1}
                                fitMode={hugContent ? 'stretch' : item.fitMode}
                                mode="thumbnail"
                                plateMode={chrome.isFrosted && slice.materialPreview ? 'strip' : 'keep'}
                                stripCss={chrome.stripCss}
                                transparentHost={chrome.isFrosted && slice.materialPreview}
                              />
                            </div>
                          </div>
                        ) : (
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              pointerEvents: 'auto',
                            }}
                          >
                            <button
                              type="button"
                              className="ds-btn ds-btn-primary"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                store.setState({
                                  pickingSlideForItem: {
                                    groupId: selectedGroup.groupId,
                                    itemId: item.itemId,
                                    keepInMainFlow: false,
                                  },
                                });
                              }}
                            >
                              <Plus size={15} /> 添加 PPT 页
                            </button>
                          </div>
                        )}

                        {hugContent && chrome.clipMode !== 'polygon' && (
                          <div
                            style={{
                              position: 'absolute',
                              inset: 0,
                              border: `2px ${isItemSel ? 'solid' : 'dashed'} ${visualBorderColor}`,
                              borderRadius: chrome.borderRadiusCss,
                              pointerEvents: 'none',
                              boxSizing: 'border-box',
                            }}
                          />
                        )}

                        {useRealChrome && chrome.hairlineColor && chrome.clipMode === 'polygon' && chrome.svgPointsAttr && (
                          <svg
                            viewBox="0 0 100 100"
                            preserveAspectRatio="none"
                            style={{
                              position: 'absolute',
                              inset: 0,
                              width: '100%',
                              height: '100%',
                              pointerEvents: 'none',
                              overflow: 'visible',
                            }}
                          >
                            <polygon
                              points={chrome.svgPointsAttr}
                              fill="none"
                              stroke={chrome.hairlineColor}
                              strokeWidth="1"
                              vectorEffect="non-scaling-stroke"
                            />
                          </svg>
                        )}
                      </div>

                      {isVertexEditing && (
                        <VertexShapeEditor
                          points={shapeToPolygonPoints(item.shape)}
                          width={px.width}
                          height={px.height}
                          accentColor="#3B82F6"
                          onCommitPoints={(nextPts) =>
                            onUpdatePopupItem(
                              selectedGroup.groupId,
                              item.itemId,
                              { shape: { kind: 'polygon', points: nextPts } },
                              '编辑弹窗多边形顶点'
                            )
                          }
                          onExit={() => store.setState({ editingVerticesItemId: null })}
                        />
                      )}

                      {!isVertexEditing && (
                        <div
                          style={{
                            position: 'absolute',
                            top: 8,
                            left: 8,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            zIndex: 10,
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          <span
                            className="ds-item-pill"
                            style={{ background: color, borderRadius: 5 }}
                            title={`独立弹窗窗口 ${idx + 1}`}
                          >
                            {idx + 1}
                          </span>
                          {itemPages.length >= 2 && (
                            <span
                              style={{
                                height: 24,
                                padding: '0 7px',
                                borderRadius: 999,
                                background: 'rgba(15, 23, 42, 0.78)',
                                color: '#fff',
                                fontSize: 10.5,
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                              }}
                            >
                              ○ {previewIdx + 1}/{itemPages.length}
                            </span>
                          )}
                          {boundScene && (
                            <button
                              type="button"
                              className="ds-btn"
                              style={{ height: 24, fontSize: 11, padding: '0 7px' }}
                              onClick={() =>
                                store.setState({
                                  pickingSlideForItem: {
                                    groupId: selectedGroup.groupId,
                                    itemId: item.itemId,
                                    keepInMainFlow: project.mainOrder.includes(boundScene.sceneId),
                                    mode: activePg ? 'replace-page' : 'replace-item',
                                    pageId: activePg?.pageId,
                                  },
                                })
                              }
                            >
                              换页
                            </button>
                          )}
                        </div>
                      )}

                      {isItemSel && !isVertexEditing && (
                        <div className="ds-add-window" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
                          <button type="button" className="ds-btn ds-btn-primary" disabled={full} onClick={draw}
                            title={full ? '单热区最多支持 8 个弹窗页' : '在同热区新增下一个弹窗显示区'}>
                            <Plus size={14} />
                          </button>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger asChild>
                              <button type="button" className="ds-btn ds-btn-primary" aria-label="更多添加选项"><ChevronDown size={14} /></button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content className="ds-dropdown-content ds-glass" sideOffset={5} align="end">
                                <DropdownMenu.Item className="ds-dropdown-item" disabled={full} onSelect={draw}>添加独立弹窗</DropdownMenu.Item>
                                <DropdownMenu.Item className="ds-dropdown-item" onSelect={() => store.setState({
                                  pickingSlideForItem: { groupId: selectedGroup.groupId, itemId: item.itemId, mode: 'add-page', keepInMainFlow: false },
                                  tool: { kind: 'idle' },
                                })}>添加同位置页面</DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                        </div>
                      )}

                      {isItemSel && !isVertexEditing && (
                        <div
                          className="ds-resize-handle"
                          style={{ right: -5, bottom: -5, cursor: 'nwse-resize', zIndex: 12 }}
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            const parentBox = e.currentTarget.parentElement as HTMLDivElement | null;
                            dragTargetElRef.current = parentBox;
                            parentBox?.classList.add('ds-dragging-box');
                            store.beginTransientDrag(
                              'display',
                              item.itemId,
                              'resize',
                              item.stageRect,
                              selectedGroup.groupId
                            );
                            moveDragRef.current = {
                              target: 'display',
                              id: item.itemId,
                              groupId: selectedGroup.groupId,
                              mode: 'resize',
                              startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                              startRect: item.stageRect,
                            };
                            stageBoxRef.current?.setPointerCapture(e.pointerId);
                          }}
                        />
                      )}
                    </div>
                  );
                })}

              {(slice.tool.kind === 'draw-display' || slice.tool.kind === 'confirm-display') && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    borderRadius: 8,
                    overflow: 'hidden',
                    pointerEvents: 'none',
                    zIndex: 75,
                  }}
                >
                  <div
                    ref={spotTopRef}
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: 0,
                      width: '100%',
                      height: stageSize.height,
                      background: 'rgba(5, 5, 7, 0.34)',
                    }}
                  />
                  <div
                    ref={spotBottomRef}
                    style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: 0, background: 'rgba(5, 5, 7, 0.34)' }}
                  />
                  <div
                    ref={spotLeftRef}
                    style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, background: 'rgba(5, 5, 7, 0.34)' }}
                  />
                  <div
                    ref={spotRightRef}
                    style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, background: 'rgba(5, 5, 7, 0.34)' }}
                  />
                </div>
              )}

              <div
                ref={drawPreviewElRef}
                className={
                  slice.tool.kind === 'draw-trigger' ? 'ds-stage-trigger-box' : 'ds-stage-display-box'
                }
                style={{
                  display: 'none',
                  left: 0,
                  top: 0,
                  width: 0,
                  height: 0,
                  zIndex: 82,
                  background: slice.tool.kind === 'draw-display' ? 'transparent' : undefined,
                  pointerEvents: 'none',
                }}
              />

              {slice.tool.kind === 'confirm-trigger' && (
                <div
                  className="ds-stage-trigger-box"
                  style={{
                    left: slice.tool.rect.x * stageSize.width,
                    top: slice.tool.rect.y * stageSize.height,
                    width: slice.tool.rect.width * stageSize.width,
                    height: slice.tool.rect.height * stageSize.height,
                    zIndex: 90,
                  }}
                >
                  <div
                    className="ds-glass"
                    style={{
                      position: 'absolute',
                      right: 0,
                      bottom: -38,
                      display: 'flex',
                      gap: 4,
                      padding: 4,
                      borderRadius: 8,
                    }}
                  >
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary ds-btn-icon"
                      style={{ width: 28, height: 28 }}
                      title="确认热区 (Enter)"
                      data-testid="confirm-trigger-ok"
                      onClick={() =>
                        slice.tool.kind === 'confirm-trigger' &&
                        onConfirmTriggerRect(slice.tool.actionType, slice.tool.rect)
                      }
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-btn-icon"
                      style={{ width: 28, height: 28 }}
                      title="重新绘制"
                      data-testid="confirm-trigger-redraw"
                      onClick={() =>
                        slice.tool.kind === 'confirm-trigger' &&
                        store.setState({
                          tool: { kind: 'draw-trigger', actionType: slice.tool.actionType },
                        })
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}

              {slice.tool.kind === 'confirm-display' && (
                <div
                  className="ds-stage-display-box"
                  onPointerDown={(e) => {
                    if (e.button !== 0 || slice.tool.kind !== 'confirm-display') return;
                    e.stopPropagation();
                    dragTargetElRef.current = e.currentTarget;
                    e.currentTarget.classList.add('ds-dragging-box');
                    store.beginTransientDrag('confirm-display', slice.tool.groupId, 'move', slice.tool.rect);
                    moveDragRef.current = {
                      target: 'confirm-display',
                      id: slice.tool.groupId,
                      mode: 'move',
                      startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                      startRect: slice.tool.rect,
                    };
                    stageBoxRef.current?.setPointerCapture(e.pointerId);
                  }}
                  style={{
                    left: slice.tool.rect.x * stageSize.width,
                    top: slice.tool.rect.y * stageSize.height,
                    width: slice.tool.rect.width * stageSize.width,
                    height: slice.tool.rect.height * stageSize.height,
                    zIndex: 90,
                    background: 'transparent',
                    borderStyle: 'solid',
                    cursor: 'move',
                  }}
                >
                  <div
                    className="ds-resize-handle"
                    style={{ right: -5, bottom: -5, cursor: 'nwse-resize', zIndex: 12 }}
                    onPointerDown={(e) => {
                      if (e.button !== 0 || slice.tool.kind !== 'confirm-display') return;
                      e.stopPropagation();
                      const parentBox = e.currentTarget.parentElement as HTMLDivElement | null;
                      dragTargetElRef.current = parentBox;
                      parentBox?.classList.add('ds-dragging-box');
                      store.beginTransientDrag('confirm-display', slice.tool.groupId, 'resize', slice.tool.rect);
                      moveDragRef.current = {
                        target: 'confirm-display',
                        id: slice.tool.groupId,
                        mode: 'resize',
                        startMouse: getStageNormalizedPoint(e.clientX, e.clientY),
                        startRect: slice.tool.rect,
                      };
                      stageBoxRef.current?.setPointerCapture(e.pointerId);
                    }}
                  />
                  <div
                    className="ds-glass"
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{
                      position: 'absolute',
                      right: 0,
                      bottom: -38,
                      display: 'flex',
                      gap: 4,
                      padding: 4,
                      borderRadius: 8,
                    }}
                  >
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary ds-btn-icon"
                      style={{ width: 28, height: 28 }}
                      title="确认弹窗显示区并恢复画面 (Enter)"
                      data-testid="confirm-display-ok"
                      onClick={() =>
                        slice.tool.kind === 'confirm-display' &&
                        onCreatePopupItemInGroup(slice.tool.groupId, slice.tool.rect)
                      }
                    >
                      <Check size={14} />
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-btn-icon"
                      style={{ width: 28, height: 28 }}
                      title="重新绘制弹窗区"
                      data-testid="confirm-display-redraw"
                      onClick={() =>
                        slice.tool.kind === 'confirm-display' &&
                        store.setState({
                          tool: {
                            kind: 'draw-display',
                            hotspotId: slice.tool.hotspotId,
                            groupId: slice.tool.groupId,
                          },
                        })
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </>
    );
  }
);
StudioStageCanvas.displayName = 'StudioStageCanvas';
