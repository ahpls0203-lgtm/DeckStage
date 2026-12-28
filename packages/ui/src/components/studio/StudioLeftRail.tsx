import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerUpRight,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  getPopupItemPages,
  getSourceReferenceSummary,
  type DeckProject,
  type Diagnostic,
  type Hotspot,
  type NormalizedRect,
  type SlideScene,
} from '@deckstage/project';
import { BatchPages, selectPage } from './BatchPages.js';
import { RelationshipTree } from './RelationshipTree.js';
import { SlideRenderer } from '../SlideRenderer.js';
import { SERIES_COLORS, type BreadcrumbEntry } from './types.js';
import { shallowEqualSlice, useWorkbenchSelector, type WorkbenchStore } from './workbench-store.js';

interface ResponsiveThumbProps {
  scene: SlideScene;
  sharedCss?: string;
  hotspotRects?: Array<{ id: string; rect: NormalizedRect }>;
}

const ResponsiveThumb: React.FC<ResponsiveThumbProps> = React.memo(
  ({ scene, sharedCss, hotspotRects }) => {
    const boxRef = useRef<HTMLDivElement | null>(null);
    const [thumbWidth, setThumbWidth] = useState(208);
    const [isVisible, setIsVisible] = useState(false);

    useEffect(() => {
      const el = boxRef.current;
      if (!el) return;
      let rafId = 0;
      const update = () => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          const w = Math.floor(el.clientWidth);
          if (w > 40) {
            setThumbWidth((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
          }
        });
      };
      const initW = Math.floor(el.clientWidth);
      if (initW > 40) setThumbWidth(initW);
      const ro = new ResizeObserver(update);
      ro.observe(el);

      if (typeof IntersectionObserver !== 'undefined') {
        const io = new IntersectionObserver(
          (entries) => {
            const intersecting = entries.some((ent) => ent.isIntersecting);
            setIsVisible((prev) => (prev === intersecting ? prev : intersecting));
          },
          { rootMargin: '260px 0px' }
        );
        io.observe(el);
        return () => {
          if (rafId) cancelAnimationFrame(rafId);
          ro.disconnect();
          io.disconnect();
        };
      }
      setIsVisible(true);
      return () => {
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }, []);

    const ratio = scene.height > 0 ? scene.width / scene.height : 16 / 9;
    const thumbHeight = Math.max(60, Math.round(thumbWidth / ratio));

    return (
      <div
        ref={boxRef}
        style={{
          width: '100%',
          aspectRatio: `${ratio}`,
          borderRadius: 6,
          overflow: 'hidden',
          background: 'var(--bg-elevated)',
          position: 'relative',
          contain: 'layout style paint',
        }}
      >
        {isVisible ? (
          <SlideRenderer
            scene={scene}
            sharedCss={sharedCss}
            width={thumbWidth}
            height={thumbHeight}
            mode="thumbnail"
          />
        ) : (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 11,
              color: 'var(--text-tertiary)',
            }}
          >
            {scene.title}
          </div>
        )}
        {hotspotRects?.map((hs) => (
          <div
            key={hs.id}
            style={{
              position: 'absolute',
              left: `${hs.rect.x * 100}%`,
              top: `${hs.rect.y * 100}%`,
              width: `${hs.rect.width * 100}%`,
              height: `${hs.rect.height * 100}%`,
              border: '1.5px solid #3B82F6',
              background: 'rgba(59, 130, 246, 0.2)',
              borderRadius: 3,
              pointerEvents: 'none',
            }}
          />
        ))}
      </div>
    );
  },
  (prev, next) => {
    if (prev.scene !== next.scene || prev.sharedCss !== next.sharedCss) return false;
    const a = prev.hotspotRects ?? [];
    const b = next.hotspotRects ?? [];
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (
        a[i].id !== b[i].id ||
        a[i].rect.x !== b[i].rect.x ||
        a[i].rect.y !== b[i].rect.y ||
        a[i].rect.width !== b[i].rect.width ||
        a[i].rect.height !== b[i].rect.height
      ) {
        return false;
      }
    }
    return true;
  }
);
ResponsiveThumb.displayName = 'ResponsiveThumb';

export interface StudioLeftRailProps {
  project: DeckProject;
  locatedIssue?: Diagnostic;
  store: WorkbenchStore;
  collapsed: boolean;
  onImportPptx: () => void;
  onUpdateSourcePptx: (sourceId: string) => void;
  onRemoveSourceConfirmed: (sourceId: string) => void;
  onInsertSceneIntoMainFlow: (sceneId: string) => void;
  onInsertSceneAtMainIndex: (sceneId: string, insertIndex: number) => void;
  onCloneSourceSceneToMain: (sceneId: string) => void;
  onToggleSceneInMainFlow: (sceneId: string) => void;
  onMoveMainOrder: (sceneId: string, delta: -1 | 1) => void;
  onReorderMainOrder: (sourceSceneId: string, targetSceneId: string, position: 'before' | 'after') => void;
  onBindSlideToPopupItem: (sceneId: string, batch?: string[]) => void;
  onMovePageInPopupItem: (groupId: string, itemId: string, pageIndex: number, delta: -1 | 1) => void;
  onRenderDiagnostic?: () => void;
}

export const StudioLeftRail: React.FC<StudioLeftRailProps> = React.memo(
  ({
    project,
    locatedIssue,
    store,
    collapsed,
    onImportPptx,
    onUpdateSourcePptx,
    onRemoveSourceConfirmed,
    onInsertSceneIntoMainFlow,
    onInsertSceneAtMainIndex,
    onCloneSourceSceneToMain,
    onToggleSceneInMainFlow,
    onMoveMainOrder,
    onReorderMainOrder,
    onBindSlideToPopupItem,
    onMovePageInPopupItem,
    onRenderDiagnostic,
  }) => {
    onRenderDiagnostic?.();

    const slice = useWorkbenchSelector(
      store,
      (s) => ({
        activeSceneId: s.activeSceneId,
        selectedHotspotId: s.selectedHotspotId,
        selectedItemId: s.selectedItemId,
        pickingSlideForItem: s.pickingSlideForItem,
        previewPageIndexByItem: s.previewPageIndexByItem,
        expandedScenes: s.expandedScenes,
        leftTab: s.leftTab,
        searchQuery: s.searchQuery,
        confirmRemoveSourceId: s.confirmRemoveSourceId,
        pendingInsertSceneId: s.pendingInsertSceneId,
        gapPickerIndex: s.gapPickerIndex,
      }),
      shallowEqualSlice
    );

    const [dragReorderSceneId, setDragReorderSceneId] = useState<string | null>(null);
    const [dropTarget, setDropTarget] = useState<{ sceneId: string; position: 'before' | 'after' } | null>(null);
    const pptTabsRef = useRef<HTMLDivElement | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const savedScrollTopRef = useRef<number>(0);

    // Ensure active PPT tab is scrolled into view inside the left rail
    useEffect(() => {
      const container = pptTabsRef.current;
      if (!container) return;
      const activeBtn = container.querySelector<HTMLElement>('.ds-ppt-tab[data-active="true"]');
      activeBtn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [slice.leftTab, project.sources]);

    // Preserve thumbnail scroll anchor across hotspot creation / tree expansion
    useLayoutEffect(() => {
      const el = scrollContainerRef.current;
      if (!el) return;
      if (Math.abs(el.scrollTop - savedScrollTopRef.current) > 2) {
        el.scrollTop = savedScrollTopRef.current;
      }
    }, [project.hotspots, project.popupGroups, slice.expandedScenes]);

    const sourceList = useMemo(() => Object.values(project.sources), [project.sources]);

    const boundPopupSceneIds = useMemo(() => {
      const set = new Set<string>();
      for (const grp of Object.values(project.popupGroups)) {
        for (const it of grp.items) {
          for (const pg of getPopupItemPages(it)) {
            if (pg.sceneId) set.add(pg.sceneId);
          }
        }
      }
      return set;
    }, [project.popupGroups]);

    const batch = slice.pickingSlideForItem?.batch;
    const orderedLeftScenes = useMemo(() => {
      const q = slice.searchQuery.trim().toLowerCase();
      if (slice.leftTab !== 'main' && project.sources[slice.leftTab]) {
        const list = Object.values(project.scenes)
          .filter((s) => s.sourceId === slice.leftTab && (!s.clonedFromSceneId || s.sceneId === locatedIssue?.sceneId))
          .sort((a, b) => a.identity.originalSlideNumber - b.identity.originalSlideNumber);
        if (!q) return list;
        return list.filter((s) => s.title.toLowerCase().includes(q));
      }
      const mainSet = new Set(project.mainOrder);
      const mainList = project.mainOrder
        .map((id) => project.scenes[id])
        .filter((s): s is SlideScene => Boolean(s));
      const poolList = slice.pickingSlideForItem || locatedIssue?.sceneId
        ? Object.values(project.scenes).filter((s) => !mainSet.has(s.sceneId) &&
          (!batch || s.sourceId === sourceList[0]?.sourceId || s.clonedFromSceneId) &&
          (slice.pickingSlideForItem || s.sceneId === locatedIssue?.sceneId))
        : [];
      const combined = [...mainList, ...poolList];
      if (!q) return combined;
      return combined.filter((s) => s.title.toLowerCase().includes(q));
    }, [project.scenes, project.mainOrder, project.sources, slice.leftTab, slice.searchQuery, slice.pickingSlideForItem, locatedIssue]);

    useLayoutEffect(() => {
      if (!locatedIssue?.sceneId || collapsed) return;
      const card = scrollContainerRef.current?.querySelector<HTMLElement>(
        '[data-scene-id="' + CSS.escape(locatedIssue.sceneId) + '"]');
      card?.scrollIntoView({ block: 'center', inline: 'nearest' });
    }, [locatedIssue, collapsed]);

    const popupHotspotsBySceneId = useMemo(() => {
      const map: Record<string, Hotspot[]> = {};
      for (const h of Object.values(project.hotspots)) {
        if (h.action.type !== 'popup-group') continue;
        (map[h.hostSceneId] ??= []).push(h);
      }
      return map;
    }, [project.hotspots]);

    const materialScenesList = useMemo(() => {
      const primaryId = sourceList[0]?.sourceId;
      return Object.values(project.scenes).filter(
        (s) => s.sourceId !== primaryId && !s.clonedFromSceneId
      );
    }, [project.scenes, sourceList]);

    const renderPopupTree = (
      hostSceneId: string,
      depth: number,
      visited: Set<string>,
      parentChain: BreadcrumbEntry[]
    ): React.ReactNode => {
      const hostScene = project.scenes[hostSceneId];
      const childHotspots = popupHotspotsBySceneId[hostSceneId] ?? [];
      if (childHotspots.length === 0) return null;
      const guideColor = SERIES_COLORS[depth % SERIES_COLORS.length];

      return childHotspots.map((hs) => {
        if (hs.action.type !== 'popup-group') return null;
        const grp = project.popupGroups[hs.action.groupId];
        if (!grp) return null;
        return (
          <div
            key={`${hostSceneId}_${hs.hotspotId}_${depth}`}
            style={{
              marginLeft: depth === 0 ? 12 : 10,
              paddingLeft: 9,
              borderLeft: `2px solid ${guideColor}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            <div
              style={{
                fontSize: 10.5,
                color: 'var(--text-tertiary)',
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              <span>↳ {hs.label || grp.name}</span>
              {depth > 0 && <span style={{ opacity: 0.75, fontSize: 9.5 }}>L{depth + 1}</span>}
            </div>
            {grp.items.map((item, idx) => {
              const pages = getPopupItemPages(item);
              const hasMultiPages = pages.length >= 2;
              const previewIdx = Math.min(
                slice.previewPageIndexByItem[item.itemId] ?? 0,
                Math.max(0, pages.length - 1)
              );
              const activePg = pages[previewIdx];
              const sc = activePg ? project.scenes[activePg.sceneId] : null;
              const selectedItemMatch =
                slice.selectedHotspotId === hs.hotspotId &&
                (slice.selectedItemId ? slice.selectedItemId === item.itemId : idx === 0);
              const nestedHotspots = sc ? popupHotspotsBySceneId[sc.sceneId] ?? [] : [];
              const isCycle = Boolean(sc && visited.has(sc.sceneId));
              const nestedExpandKey = `${hostSceneId}:${item.itemId}`;
              const isNestedExpanded = slice.expandedScenes[nestedExpandKey] ?? true;
              const hasExpandableChildren = hasMultiPages || (nestedHotspots.length > 0 && !isCycle);
              const nextChain = hostScene
                ? [...parentChain, { sceneId: hostScene.sceneId, label: hostScene.title }]
                : parentChain;

              return (
                <div key={item.itemId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    className="ds-elevated"
                    onClick={() => {
                      store.setState({
                        activeSceneId: hostSceneId,
                        breadcrumbStack: parentChain,
                        selectedHotspotId: hs.hotspotId,
                        selectedItemId: item.itemId,
                      });
                    }}
                    style={{
                      padding: '4px 6px',
                      borderRadius: 7,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 5,
                      cursor: 'pointer',
                      textAlign: 'left',
                      borderColor: selectedItemMatch ? 'var(--accent-primary)' : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                      {hasExpandableChildren && (
                        <button
                          type="button"
                          className="ds-btn ds-btn-ghost ds-btn-icon"
                          style={{ width: 16, height: 16, flexShrink: 0 }}
                          title={hasMultiPages ? '展开/收起弹窗内多页面' : '展开/收起下级弹窗'}
                          onClick={(e) => {
                            e.stopPropagation();
                            store.setState((prev) => ({
                              expandedScenes: {
                                ...prev.expandedScenes,
                                [nestedExpandKey]: !isNestedExpanded,
                              },
                            }));
                          }}
                        >
                          {isNestedExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        </button>
                      )}
                      <span
                        className="ds-item-pill"
                        title={`独立弹窗窗口 ${idx + 1}`}
                        style={{
                          background: SERIES_COLORS[idx % SERIES_COLORS.length],
                          width: 17,
                          height: 17,
                          minWidth: 17,
                          borderRadius: 4,
                          fontSize: 10,
                        }}
                      >
                        {idx + 1}
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          color: sc ? 'var(--text-primary)' : 'var(--series-5)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={sc ? sc.title : '未绑定 PPT 页'}
                      >
                        {sc ? sc.title : '未绑定 PPT 页'}
                      </span>
                      {hasMultiPages && (
                        <span
                          title={`此弹窗内含 ${pages.length} 个同位置页面`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 2,
                            fontSize: 9.5,
                            padding: '1px 4px',
                            borderRadius: 999,
                            background: 'var(--accent-primary-soft)',
                            color: 'var(--accent-primary)',
                            flexShrink: 0,
                            fontWeight: 600,
                          }}
                        >
                          ○{pages.length}
                        </span>
                      )}
                      {isCycle && (
                        <span style={{ fontSize: 9.5, color: 'var(--series-5)', flexShrink: 0 }}>
                          ↺循环
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      {sc && (
                        <button
                          type="button"
                          className="ds-btn ds-btn-ghost ds-btn-icon"
                          style={{ width: 20, height: 20 }}
                          title="进入此弹窗页编辑下级热区"
                          onClick={(e) => {
                            e.stopPropagation();
                            store.setState({
                              breadcrumbStack: nextChain,
                              activeSceneId: sc.sceneId,
                              selectedHotspotId: null,
                              selectedItemId: null,
                              editingVerticesItemId: null,
                            });
                          }}
                        >
                          <CornerUpRight size={11} />
                        </button>
                      )}
                      <div
                        style={{
                          width: 52,
                          height: 30,
                          borderRadius: 4,
                          overflow: 'hidden',
                          flexShrink: 0,
                          background: 'var(--bg-canvas)',
                          border: '1px solid var(--border-hairline)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {sc ? (
                          <SlideRenderer
                            scene={sc}
                            sharedCss={project.sourceStyles?.[sc.sourceId]}
                            width={52}
                            height={30}
                            mode="thumbnail"
                          />
                        ) : (
                          <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>空</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {hasMultiPages && isNestedExpanded && (
                    <div
                      style={{
                        marginLeft: 12,
                        paddingLeft: 8,
                        borderLeft: '1.5px dashed var(--border-subtle)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      {pages.map((pg, pIdx) => {
                        const pgScene = project.scenes[pg.sceneId];
                        const isPreviewActive = selectedItemMatch && previewIdx === pIdx;
                        return (
                          <div
                            key={pg.pageId}
                            className="ds-elevated"
                            onClick={(e) => {
                              e.stopPropagation();
                              store.setState((prev) => ({
                                activeSceneId: hostSceneId,
                                breadcrumbStack: parentChain,
                                selectedHotspotId: hs.hotspotId,
                                selectedItemId: item.itemId,
                                previewPageIndexByItem: {
                                  ...prev.previewPageIndexByItem,
                                  [item.itemId]: pIdx,
                                },
                              }));
                            }}
                            style={{
                              padding: '3px 6px',
                              borderRadius: 6,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 4,
                              cursor: 'pointer',
                              borderColor: isPreviewActive ? 'var(--accent-primary)' : undefined,
                              background: isPreviewActive ? 'var(--accent-primary-soft)' : undefined,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                              <span
                                title={`弹窗内第 ${pIdx + 1} 页`}
                                style={{
                                  width: 15,
                                  height: 15,
                                  minWidth: 15,
                                  borderRadius: 999,
                                  border: '1.5px solid var(--accent-primary)',
                                  color: isPreviewActive ? '#fff' : 'var(--accent-primary)',
                                  background: isPreviewActive ? 'var(--accent-primary)' : 'transparent',
                                  fontSize: 9.5,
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
                                  fontSize: 10.5,
                                  color: 'var(--text-primary)',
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
                                style={{ width: 18, height: 18 }}
                                disabled={pIdx === 0}
                                title="上移此页"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onMovePageInPopupItem(grp.groupId, item.itemId, pIdx, -1);
                                }}
                              >
                                <ArrowUp size={10} />
                              </button>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon"
                                style={{ width: 18, height: 18 }}
                                disabled={pIdx === pages.length - 1}
                                title="下移此页"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onMovePageInPopupItem(grp.groupId, item.itemId, pIdx, 1);
                                }}
                              >
                                <ArrowDown size={10} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {sc &&
                    nestedHotspots.length > 0 &&
                    !isCycle &&
                    isNestedExpanded &&
                    renderPopupTree(sc.sceneId, depth + 1, new Set([...visited, sc.sceneId]), nextChain)}
                </div>
              );
            })}
          </div>
        );
      });
    };

    return (
      <aside className="ds-sidebar ds-left-panel" data-testid="studio-left-rail">
        {!collapsed && (
          <>
            {slice.pickingSlideForItem && (
              <div
                style={{
                  padding: '9px 12px',
                  background: 'var(--accent-primary-soft)',
                  borderBottom: '1px solid var(--accent-primary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent-primary)' }}>
                    {slice.pickingSlideForItem.mode === 'add-page'
                      ? batch ? '已选 '+batch.ids.length+' 页' : '点击一页直接添加'
                      : slice.pickingSlideForItem.mode === 'replace-page'
                        ? '替换弹窗内页面（点击左侧 PPT 页）'
                        : '选择弹窗 PPT 页（可切换素材标签）'}
                  </span>
                  <button
                    type="button"
                    className="ds-btn ds-btn-ghost ds-btn-icon"
                    style={{ height: 22, width: 22 }}
                    onClick={() => store.setState({ pickingSlideForItem: null })}
                  >
                    <X size={13} />
                  </button>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={slice.pickingSlideForItem.keepInMainFlow}
                    onChange={(e) =>
                      store.setState((prev) => ({
                        pickingSlideForItem: prev.pickingSlideForItem
                          ? { ...prev.pickingSlideForItem, keepInMainFlow: e.target.checked }
                          : null,
                      }))
                    }
                  />
                  同时保留在主流程中
                </label>
                {slice.pickingSlideForItem.mode === 'add-page' &&
                  <BatchPages pick={slice.pickingSlideForItem} store={store} commit={onBindSlideToPopupItem}/>}
              </div>
            )}

            <div ref={pptTabsRef} className="ds-ppt-tabs">
              <button
                type="button"
                className="ds-ppt-tab"
                data-active={slice.leftTab === 'main' ? 'true' : 'false'}
                onClick={() => store.setState({ leftTab: 'main', confirmRemoveSourceId: null })}
              >
                <span>主流程</span>
                <span className="tabular-nums" style={{ opacity: 0.72, fontSize: 10 }}>
                  {project.mainOrder.length}
                </span>
              </button>

              {!slice.pickingSlideForItem && <button type="button" className="ds-ppt-tab"
                data-active={slice.leftTab === 'relations'} onClick={() => store.setState({
                  leftTab:'relations',confirmRemoveSourceId:null,pendingInsertSceneId:null,gapPickerIndex:null,
                })}>关系树</button>}

              {sourceList.slice(1).map((src) => {
                const shortName = src.fileName.replace(/\.pptx$/i, '');
                return (
                  <button
                    key={src.sourceId}
                    type="button"
                    className="ds-ppt-tab"
                    data-active={slice.leftTab === src.sourceId ? 'true' : 'false'}
                    title={`${src.fileName}（${src.slideCount} 页，只读素材库）`}
                    onClick={() => store.setState({ leftTab: src.sourceId, confirmRemoveSourceId: null })}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{shortName}</span>
                    <span className="tabular-nums" style={{ opacity: 0.72, fontSize: 10 }}>
                      {src.slideCount}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                className="ds-ppt-tab"
                onClick={onImportPptx}
                title="再导入一个 PPTX 作为素材库"
                style={{ color: 'var(--accent-primary)', padding: '0 6px' }}
              >
                <Plus size={12} /> 添加 PPT
              </button>
            </div>

            {slice.leftTab === 'relations' && !slice.pickingSlideForItem
              ? <RelationshipTree project={project} store={store}/> : <>
            <div
              style={{
                padding: '8px 10px',
                borderBottom: '1px solid var(--border-hairline)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                flexShrink: 0,
              }}
            >
              <div style={{ position: 'relative' }}>
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 9,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-tertiary)',
                  }}
                />
                <input
                  className="ds-input"
                  style={{ width: '100%', paddingLeft: 28 }}
                  placeholder={slice.leftTab === 'main' ? '搜索主流程页面…' : '搜索当前素材 PPT…'}
                  value={slice.searchQuery}
                  onChange={(e) => store.setState({ searchQuery: e.target.value })}
                />
              </div>

              {slice.leftTab !== 'main' &&
                project.sources[slice.leftTab] &&
                (() => {
                  const activeSrc = project.sources[slice.leftTab];
                  const refSummary = getSourceReferenceSummary(project, activeSrc.sourceId);
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 4,
                          fontSize: 11,
                          color: 'var(--text-tertiary)',
                        }}
                      >
                        <span
                          style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={activeSrc.fileName}
                        >
                          素材库 · {activeSrc.slideCount}页
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="ds-btn ds-btn-ghost"
                            style={{ height: 22, padding: '0 5px', fontSize: 10.5 }}
                            onClick={() => onUpdateSourcePptx(activeSrc.sourceId)}
                            title="拖入新版 PPT 热更新"
                          >
                            <RefreshCw size={10} /> 热更新
                          </button>
                          <button
                            type="button"
                            className="ds-btn ds-btn-ghost ds-btn-danger"
                            style={{ height: 22, padding: '0 5px', fontSize: 10.5 }}
                            onClick={() => {
                              const hasRefs =
                                refSummary.inMainCount > 0 ||
                                refSummary.inPopupCount > 0 ||
                                refSummary.inNavGotoCount > 0 ||
                                refSummary.clonedCount > 0;
                              if (!hasRefs) {
                                onRemoveSourceConfirmed(activeSrc.sourceId);
                              } else {
                                store.setState({
                                  confirmRemoveSourceId:
                                    slice.confirmRemoveSourceId === activeSrc.sourceId ? null : activeSrc.sourceId,
                                });
                              }
                            }}
                            title="从工程中移除此素材 PPT"
                          >
                            <Trash2 size={10} />
                          </button>
                        </div>
                      </div>
                      {slice.confirmRemoveSourceId === activeSrc.sourceId && (
                        <div
                          className="ds-elevated"
                          style={{
                            padding: '6px 8px',
                            borderRadius: 7,
                            fontSize: 11,
                            color: 'var(--text-secondary)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            borderColor: 'var(--series-6)',
                          }}
                        >
                          <span>
                            此 PPT 关联 {refSummary.inMainCount} 页主流程
                            {refSummary.clonedCount > 0 ? `（含 ${refSummary.clonedCount} 页副本）` : ''}
                            、{refSummary.inPopupCount} 处弹窗引用
                            {refSummary.inNavGotoCount > 0 ? `、${refSummary.inNavGotoCount} 处跳转热区` : ''}
                            ，移除将同时清理相关引用。确认移除？
                          </span>
                          <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="ds-btn"
                              style={{ height: 22, fontSize: 10.5, padding: '0 7px' }}
                              onClick={() => store.setState({ confirmRemoveSourceId: null })}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="ds-btn ds-btn-danger"
                              style={{ height: 22, fontSize: 10.5, padding: '0 7px' }}
                              onClick={() => onRemoveSourceConfirmed(activeSrc.sourceId)}
                            >
                              确认移除
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

              {slice.leftTab === 'main' && sourceList.length >= 1 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 11,
                    color: 'var(--text-tertiary)',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {sourceList[0].fileName} ({sourceList[0].slideCount}页)
                  </span>
                  <button
                    type="button"
                    className="ds-btn ds-btn-ghost"
                    style={{ height: 22, padding: '0 6px', fontSize: 11, flexShrink: 0 }}
                    onClick={() => onUpdateSourcePptx(sourceList[0].sourceId)}
                    title="拖入新版 PPT 热更新"
                  >
                    <RefreshCw size={11} /> 更新源PPT
                  </button>
                </div>
              )}
            </div>

            {slice.leftTab === 'main' &&
              slice.pendingInsertSceneId &&
              project.scenes[slice.pendingInsertSceneId] && (
                <div
                  style={{
                    padding: '7px 10px',
                    background: 'var(--accent-primary-soft)',
                    borderBottom: '1px solid var(--accent-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    fontSize: 11.5,
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      color: 'var(--accent-primary)',
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    待插入「{project.scenes[slice.pendingInsertSceneId].title}」：点下方虚线 + 插入
                  </span>
                  <button
                    type="button"
                    className="ds-btn ds-btn-ghost ds-btn-icon"
                    style={{ width: 20, height: 20, flexShrink: 0 }}
                    onClick={() => store.setState({ pendingInsertSceneId: null })}
                    title="取消插入"
                  >
                    <X size={12} />
                  </button>
                </div>
              )}

            <div
              ref={scrollContainerRef}
              className="ds-left-scroll"
              data-testid="studio-left-scroll"
              onScroll={(e) => {
                savedScrollTopRef.current = e.currentTarget.scrollTop;
              }}
            >
              {orderedLeftScenes.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 12px', color: 'var(--text-tertiary)', fontSize: 13 }}>
                  {slice.leftTab === 'main'
                    ? '拖入 `.pptx` 文件或点击上方「导入 PPT」开始编排'
                    : '当前素材 PPT 无匹配页面'}
                </div>
              ) : (
                orderedLeftScenes.map((scene, leftIdx) => {
                  const order = batch ? batch.ids.indexOf(scene.sceneId)+1 : 0;
                  const isSourceCatalog = slice.leftTab !== 'main';
                  const mainIdx = project.mainOrder.indexOf(scene.sceneId);
                  const inMain = mainIdx >= 0;
                  const isBoundPopup = boundPopupSceneIds.has(scene.sceneId);
                  const isHome = project.homeSceneId === scene.sceneId;
                  const isSelected = slice.activeSceneId === scene.sceneId;
                  const isImportedFromOtherPpt =
                    !isSourceCatalog && sourceList.length > 0 && scene.sourceId !== sourceList[0]?.sourceId;
                  const importedSourceName = isImportedFromOtherPpt
                    ? project.sources[scene.sourceId]?.fileName.replace(/\.pptx$/i, '')
                    : null;
                  const childHotspots = popupHotspotsBySceneId[scene.sceneId] ?? [];
                  const isExpanded = slice.expandedScenes[scene.sceneId] ?? childHotspots.length > 0;
                  const dropClass =
                    dropTarget?.sceneId === scene.sceneId
                      ? dropTarget.position === 'before'
                        ? 'ds-left-card-drop-before'
                        : 'ds-left-card-drop-after'
                      : '';

                  const renderGapZone = (insertIndex: number) => {
                    if (isSourceCatalog || slice.pickingSlideForItem) return null;
                    const isPickerOpen = slice.gapPickerIndex === insertIndex;
                    return (
                      <div key={`gap_${insertIndex}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div
                          className={`ds-left-gap-zone ${slice.pendingInsertSceneId || isPickerOpen ? 'is-active' : ''}`}
                          data-active={slice.pendingInsertSceneId || isPickerOpen ? 'true' : 'false'}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              if (slice.pendingInsertSceneId) {
                                onInsertSceneAtMainIndex(slice.pendingInsertSceneId, insertIndex);
                              } else {
                                store.setState({ gapPickerIndex: isPickerOpen ? null : insertIndex });
                              }
                            }
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (slice.pendingInsertSceneId) {
                              onInsertSceneAtMainIndex(slice.pendingInsertSceneId, insertIndex);
                            } else {
                              store.setState({ gapPickerIndex: isPickerOpen ? null : insertIndex });
                            }
                          }}
                          title={slice.pendingInsertSceneId ? '点击插入到此处' : '点击从素材 PPT 插入页面到此处'}
                        >
                          <div className="ds-left-gap-line" />
                          <button type="button" className="ds-left-gap-add">
                            <Plus size={11} />
                          </button>
                        </div>
                        {isPickerOpen && (
                          <div
                            className="ds-elevated"
                            style={{
                              padding: 6,
                              borderRadius: 8,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              borderColor: 'var(--accent-primary)',
                              maxHeight: 160,
                              overflowY: 'auto',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: 11,
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <span>插入素材页到第 {insertIndex + 1} 位</span>
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon"
                                style={{ width: 18, height: 18 }}
                                onClick={() => store.setState({ gapPickerIndex: null })}
                              >
                                <X size={11} />
                              </button>
                            </div>
                            {materialScenesList.length === 0 ? (
                              <button
                                type="button"
                                className="ds-btn"
                                style={{ height: 24, fontSize: 11, justifyContent: 'center' }}
                                onClick={() => {
                                  store.setState({ gapPickerIndex: null });
                                  onImportPptx();
                                }}
                              >
                                <Plus size={11} /> 先导入其他 PPT 素材
                              </button>
                            ) : (
                              materialScenesList.map((ms) => (
                                <button
                                  key={ms.sceneId}
                                  type="button"
                                  className="ds-btn ds-btn-ghost"
                                  style={{
                                    height: 24,
                                    fontSize: 11,
                                    justifyContent: 'flex-start',
                                    padding: '0 6px',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  onClick={() => onInsertSceneAtMainIndex(ms.sceneId, insertIndex)}
                                >
                                  <span style={{ opacity: 0.65, marginRight: 4 }}>
                                    {project.sources[ms.sourceId]?.fileName.replace(/\.pptx$/i, '')} · P
                                    {ms.identity.originalSlideNumber}
                                  </span>
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{ms.title}</span>
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  };

                  return (
                    <React.Fragment key={scene.sceneId}>
                      {leftIdx === 0 && inMain && renderGapZone(0)}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div
                          className={`ds-surface ${isImportedFromOtherPpt ? 'ds-left-card-imported' : ''} ${dropClass}`}
                          data-scene-id={scene.sceneId}
                          data-batch-order={order || undefined}
                          draggable={!slice.pickingSlideForItem}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('application/x-deckstage-scene-id', scene.sceneId);
                            if (!isSourceCatalog && inMain) {
                              e.dataTransfer.setData('application/x-deckstage-reorder-id', scene.sceneId);
                              setDragReorderSceneId(scene.sceneId);
                              e.dataTransfer.effectAllowed = 'copyMove';
                            } else {
                              e.dataTransfer.effectAllowed = 'copyLink';
                            }
                          }}
                          onDragOver={(e) => {
                            if (!isSourceCatalog && inMain && dragReorderSceneId && dragReorderSceneId !== scene.sceneId) {
                              e.preventDefault();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const pos = e.clientY - rect.top < rect.height / 2 ? 'before' : 'after';
                              if (dropTarget?.sceneId !== scene.sceneId || dropTarget?.position !== pos) {
                                setDropTarget({ sceneId: scene.sceneId, position: pos });
                              }
                            }
                          }}
                          onDragLeave={() => {
                            if (dropTarget?.sceneId === scene.sceneId) {
                              setDropTarget(null);
                            }
                          }}
                          onDrop={(e) => {
                            if (!isSourceCatalog && inMain && dragReorderSceneId && dragReorderSceneId !== scene.sceneId) {
                              e.preventDefault();
                              e.stopPropagation();
                              onReorderMainOrder(dragReorderSceneId, scene.sceneId, dropTarget?.position ?? 'after');
                              setDragReorderSceneId(null);
                              setDropTarget(null);
                            }
                          }}
                          onDragEnd={() => {
                            setDragReorderSceneId(null);
                            setDropTarget(null);
                          }}
                          title={
                            isSourceCatalog
                              ? '点击预览；拖到画布弹窗框可直接跨 PPT 绑定弹窗'
                              : '点击编辑；上下拖拽可调整主流程顺序；拖到画布弹窗框上可绑定弹窗'
                          }
                          onClick={(e) => {
                            if (slice.pickingSlideForItem) {
                              if (batch) {
                                const next = selectPage(batch,scene.sceneId,slice.leftTab,e.shiftKey,
                                  orderedLeftScenes.map(s => s.sceneId),project,slice.searchQuery);
                                store.setState({pickingSlideForItem:{...slice.pickingSlideForItem,batch:next}});
                              } else onBindSlideToPopupItem(scene.sceneId);
                            } else {
                              store.setState({
                                activeSceneId: scene.sceneId,
                                breadcrumbStack: [],
                                selectedHotspotId: null,
                                selectedItemId: null,
                                editingVerticesItemId: null,
                              });
                            }
                          }}
                          style={{
                            padding: 7,
                            borderRadius: 10,
                            cursor: 'pointer',
                            borderColor: slice.pickingSlideForItem
                              ? 'var(--series-2)'
                              : isSelected
                                ? 'var(--accent-primary)'
                                : undefined,
                          }}
                        >
                          <div className="ds-left-card-header">
                            <div className="ds-left-card-meta">
                              {order > 0 && <b className="ds-batch-order">{order}</b>}
                              {!isSourceCatalog && childHotspots.length > 0 && (
                                <button
                                  type="button"
                                  className="ds-btn ds-btn-ghost ds-btn-icon"
                                  style={{ width: 18, height: 18, flexShrink: 0 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    store.setState((prev) => ({
                                      expandedScenes: { ...prev.expandedScenes, [scene.sceneId]: !isExpanded },
                                    }));
                                  }}
                                >
                                  {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                </button>
                              )}
                              <span
                                className="tabular-nums"
                                style={{
                                  fontSize: 11,
                                  fontWeight: 600,
                                  whiteSpace: 'nowrap',
                                  flexShrink: 0,
                                  color: inMain ? 'var(--accent-primary)' : 'var(--text-tertiary)',
                                }}
                              >
                                {isSourceCatalog
                                  ? `P${String(scene.identity.originalSlideNumber).padStart(2, '0')}`
                                  : inMain
                                    ? String(mainIdx + 1).padStart(2, '0')
                                    : '弹窗'}
                              </span>
                              {isHome && !isSourceCatalog && <span className="ds-home-badge">首页</span>}
                              {importedSourceName && (
                                <span
                                  className="ds-home-badge"
                                  style={{
                                    background: 'rgba(16, 185, 129, 0.14)',
                                    color: 'var(--series-2)',
                                    maxWidth: 64,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                  title={`来自素材 PPT：${importedSourceName}`}
                                >
                                  {importedSourceName}
                                </span>
                              )}
                              {isSourceCatalog && inMain && <span className="ds-home-badge">主流程</span>}
                              {isSourceCatalog && !inMain && isBoundPopup && (
                                <span
                                  className="ds-home-badge"
                                  style={{ background: 'rgba(16, 185, 129, 0.14)', color: 'var(--series-2)' }}
                                >
                                  弹窗
                                </span>
                              )}
                            </div>

                            {!slice.pickingSlideForItem && (
                              <div className="ds-left-card-actions" onClick={(e) => e.stopPropagation()}>
                                {isSourceCatalog ? (
                                  <>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-ghost"
                                      style={{ height: 20, padding: '0 4px', fontSize: 10, whiteSpace: 'nowrap' }}
                                      title={inMain ? '跳转到主流程中的此页' : '将此页插入主流程'}
                                      onClick={() => onInsertSceneIntoMainFlow(scene.sceneId)}
                                    >
                                      {inMain ? '定位' : '+主流程'}
                                    </button>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-ghost"
                                      style={{ height: 20, padding: '0 4px', fontSize: 10, whiteSpace: 'nowrap' }}
                                      title="选择此页并在主流程中点选插入位置"
                                      onClick={() =>
                                        store.setState({ pendingInsertSceneId: scene.sceneId, leftTab: 'main' })
                                      }
                                    >
                                      插指定位
                                    </button>
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-ghost ds-btn-icon"
                                      style={{ width: 20, height: 20 }}
                                      title="复制为独立副本并插入主流程"
                                      onClick={() => onCloneSourceSceneToMain(scene.sceneId)}
                                    >
                                      <Copy size={11} />
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {inMain && (
                                      <>
                                        <button
                                          type="button"
                                          className="ds-btn ds-btn-ghost ds-btn-icon"
                                          style={{ width: 18, height: 18 }}
                                          onClick={() => onMoveMainOrder(scene.sceneId, -1)}
                                          title="上移"
                                        >
                                          <ArrowUp size={11} />
                                        </button>
                                        <button
                                          type="button"
                                          className="ds-btn ds-btn-ghost ds-btn-icon"
                                          style={{ width: 18, height: 18 }}
                                          onClick={() => onMoveMainOrder(scene.sceneId, 1)}
                                          title="下移"
                                        >
                                          <ArrowDown size={11} />
                                        </button>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      className="ds-btn ds-btn-ghost"
                                      style={{
                                        height: 20,
                                        padding: '0 4px',
                                        fontSize: 10,
                                        whiteSpace: 'nowrap',
                                        flexShrink: 0,
                                      }}
                                      title={inMain ? '移出主流程' : '加入主流程'}
                                      onClick={() => onToggleSceneInMainFlow(scene.sceneId)}
                                    >
                                      {inMain ? '移出' : '加入'}
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          <ResponsiveThumb
                            scene={scene}
                            sharedCss={project.sourceStyles?.[scene.sourceId]}
                            hotspotRects={childHotspots.map((hs) => ({ id: hs.hotspotId, rect: hs.rect }))}
                          />

                          <div
                            style={{
                              marginTop: 5,
                              fontSize: 12,
                              fontWeight: 500,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {scene.title}
                          </div>
                        </div>

                        {!slice.pickingSlideForItem && !isSourceCatalog &&
                          isExpanded &&
                          renderPopupTree(scene.sceneId, 0, new Set([scene.sceneId]), [])}
                      </div>
                      {inMain && renderGapZone(mainIdx + 1)}
                    </React.Fragment>
                  );
                })
              )}
            </div>
            </>}
          </>
        )}
      </aside>
    );
  }
);
StudioLeftRail.displayName = 'StudioLeftRail';
