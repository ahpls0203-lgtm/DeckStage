import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deckStageIconForTheme } from '../brand.js';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowLeft,
  ChevronDown,
  FolderOpen,
  Moon,
  MonitorCheck,
  MoreHorizontal,
  MousePointer2,
  Navigation,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Redo2,
  Rocket,
  Save,
  Sun,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import {
  MAX_POPUP_ITEMS_PER_GROUP,
  clampNormalizedRect,
  cloneSceneToMainFlow,
  createId,
  getPopupItemPages,
  removeBatchNavHotspotsFromScene,
  removeSourceFromProject,
  syncMultiPagePopupNavHotspots,
  type DeckProject,
  type Diagnostic,
  type Hotspot,
  type NormalizedRect,
  type PopupGroup,
  type PopupItem,
  type PopupPage,
  type SourceUpdatePlan,
  type SlideScene,
} from '@deckstage/project';
import { PlaybackEngine, type StagePlaybackState } from '@deckstage/playback';
import { AudienceStage } from './AudienceStage.js';
import { PreflightPublishModal } from './PreflightPublishModal.js';
import { SourceUpdateModal } from './SourceUpdateModal.js';
import { StudioLeftRail } from './studio/StudioLeftRail.js';
import { StudioStageCanvas } from './studio/StudioStageCanvas.js';
import { StudioTimelineBar } from './studio/StudioTimelineBar.js';
import { StudioInspector } from './studio/StudioInspector.js';
import { WorkbenchStore, shallowEqualSlice, useWorkbenchSelector } from './studio/workbench-store.js';
import type { ToolMode } from './studio/types.js';

export interface StudioWorkbenchProps {
  project: DeckProject;
  saveStatus: 'saved' | 'saving' | 'unsaved' | 'error';
  canUndo: boolean;
  canRedo: boolean;
  importProgress?: { stage: string; pct: number } | null;
  publishing: boolean;
  publishStatus?: string;
  updatePlan?: { sourceId: string; fileName: string; plan: SourceUpdatePlan; newScenes: SlideScene[]; newCss?: string } | null;
  onCommitProject: (next: DeckProject, label: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onImportPptx: () => void;
  onImportPptxPath?: (filePath: string) => void;
  onDropFiles?: (files: File[]) => void;
  lastImportedSourceId?: string | null;
  onConsumeLastImportedSource?: () => void;
  noticeBanner?: string | null;
  onDismissNotice?: () => void;
  onUpdateSourcePptx: (sourceId: string) => void;
  onApplySourceUpdate: (plan: SourceUpdatePlan) => Promise<void>;
  onDismissSourceUpdate: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
  onSaveCopy?: () => void;
  onStartPresentation: (startSceneId?: string) => void;
  onRehearsal?: () => void;
  onReturnToLibrary?: () => void;
  onOptimizeVideo?: (assetId: string) => void;
  inspectDelivery?: (project: DeckProject) => Promise<import('@deckstage/project').PreflightReport>;
  onPublishOfflineBundle: () => void;
  onPublishLightHtml: () => void;
  onPublishWebBundle: (format:'directory'|'zip') => void;
  /** Optional render-count hooks for automated performance & isolation tests */
  onPanelRender?: {
    leftRail?: () => void;
    stageCanvas?: () => void;
    timelineBar?: () => void;
    inspector?: () => void;
  };
}

interface StudioTopbarProps {
  onRenameProject: (name: string) => void;
  project: DeckProject;
  store: WorkbenchStore;
  leftCollapsed: boolean;
  saveStatus: 'saved' | 'saving' | 'unsaved' | 'error';
  canUndo: boolean;
  canRedo: boolean;
  onToggleLeftCollapsed: () => void;
  onReturnToLibrary?: () => void;
  onImportPptx: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
  onSaveCopy?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleTheme: () => void;
  onStartPresentation: (startSceneId?: string) => void;
  onRehearsal?: () => void;
  onOpenPublishModal: () => void;
}

const StudioTopbar: React.FC<StudioTopbarProps> = React.memo(
  ({
    project,
    store,
    leftCollapsed,
    saveStatus,
    canUndo,
    canRedo,
    onToggleLeftCollapsed,
    onReturnToLibrary,
    onImportPptx,
    onOpenProject,
    onSaveProject,
    onSaveCopy,
    onRenameProject,
    onUndo,
    onRedo,
    onToggleTheme,
    onStartPresentation,
    onRehearsal,
    onOpenPublishModal,
  }) => {
    const slice = useWorkbenchSelector(
      store,
      (s) => ({
        activeSceneId: s.activeSceneId,
        tool: s.tool,
      }),
      shallowEqualSlice
    );
    const activeScene = slice.activeSceneId ? project.scenes[slice.activeSceneId] ?? null : null;

    return (
      <header className="ds-topbar">
        <div className="ds-topbar-group">
          <button
            type="button"
            className="ds-btn ds-btn-ghost ds-btn-icon"
            onClick={onToggleLeftCollapsed}
            title="收起/展开左侧栏"
          >
            {leftCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>

          {onReturnToLibrary && (
            <button
              type="button"
              className="ds-btn ds-btn-ghost"
              style={{ padding: '0 8px', height: 30, fontSize: 12 }}
              onClick={onReturnToLibrary}
              title="返回项目库"
            >
              <ArrowLeft size={14} />
              <span className="ds-topbar-hide-narrow"> 项目库</span>
            </button>
          )}
          <div className="ds-topbar-brand">
            <img src={deckStageIconForTheme(project.theme)} alt="" width={22} height={22} />
            <span>DeckStage</span>
          </div>

          <span
            className="ds-topbar-hide-narrow"
            style={{
              fontSize: 12,
              color: 'var(--text-tertiary)',
              padding: '2px 8px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-hairline)',
            }}
          >
            {saveStatus === 'saved'
              ? '已保存'
              : saveStatus === 'saving'
                ? '保存中…'
                : saveStatus === 'error'
                  ? '保存失败'
                  : '未保存变更'}
          </span>

          <button type="button" className="ds-btn" onClick={onImportPptx}>
            <Upload size={14} /> 导入 PPT
          </button>
          <button type="button" className="ds-btn ds-topbar-hide-narrow" onClick={onOpenProject}>
            <FolderOpen size={14} /> 打开
          </button>
          <button type="button" className="ds-btn ds-topbar-hide-narrow" onClick={onSaveProject}>
            <Save size={14} /> 保存
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="ds-btn ds-btn-ghost ds-btn-icon"
                title="更多文件操作"
              >
                <MoreHorizontal size={15} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="ds-dropdown-content ds-glass" sideOffset={6}>
                <label style={{ display: 'grid', gap: 6, padding: '8px 10px', fontSize: 12 }}>
                  项目名称
                  <input
                    key={project.name}
                    className="ds-input"
                    defaultValue={project.name}
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        event.currentTarget.value = project.name;
                        return;
                      }
                      event.stopPropagation();
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur();
                    }}
                    onBlur={event => {
                      const next = event.currentTarget.value.trim();
                      if (next && next !== project.name) onRenameProject(next);
                      else event.currentTarget.value = project.name;
                    }}
                  />
                </label>
                {onSaveCopy && (
                  <DropdownMenu.Item className="ds-dropdown-item" onSelect={onSaveCopy}>
                    另存为新副本…
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item className="ds-dropdown-item" onSelect={onSaveProject}>
                  保存工程 (.deckstage)
                </DropdownMenu.Item>
                <DropdownMenu.Item className="ds-dropdown-item" onSelect={onOpenProject}>
                  打开工程 (.deckstage)
                </DropdownMenu.Item>
                <DropdownMenu.Item className="ds-dropdown-item" disabled>
                  状态：
                  {saveStatus === 'saved'
                    ? '已保存'
                    : saveStatus === 'saving'
                      ? '保存中…'
                      : saveStatus === 'error'
                        ? '保存失败'
                        : '未保存变更'}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

        <div className="ds-topbar-group">
          <button
            type="button"
            className={`ds-btn ${slice.tool.kind === 'idle' ? 'ds-btn-active' : ''}`}
            onClick={() => store.setState({ tool: { kind: 'idle' } })}
            title="选择与调整"
          >
            <MousePointer2 size={14} />
            <span className="ds-topbar-hide-narrow"> 选择</span>
          </button>

          <button
            type="button"
            className={`ds-btn ${slice.tool.kind === 'draw-trigger' && slice.tool.actionType === 'popup-group' ? 'ds-btn-active' : ''}`}
            disabled={!activeScene}
            onClick={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'popup-group' } })}
          >
            <Plus size={14} /> 弹窗热区
          </button>

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className={`ds-btn ${slice.tool.kind === 'draw-trigger' && slice.tool.actionType !== 'popup-group' ? 'ds-btn-active' : ''}`}
                disabled={!activeScene}
              >
                <Navigation size={14} /> 导航热区 <ChevronDown size={13} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="ds-dropdown-content ds-glass" sideOffset={6}>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  onSelect={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'nav-next' } })}
                >
                  画框 → 跳转下一页
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  onSelect={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'nav-prev' } })}
                >
                  画框 → 跳转上一页
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  onSelect={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'nav-home' } })}
                >
                  画框 → 返回首页
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  onSelect={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'nav-last' } })}
                >
                  画框 → 跳转尾页
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  onSelect={() => store.setState({ tool: { kind: 'draw-trigger', actionType: 'nav-goto' } })}
                >
                  画框 → 跳到指定页
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <button
            type="button"
            className="ds-btn ds-btn-ghost ds-btn-icon"
            disabled={!canUndo}
            onClick={onUndo}
            title="撤销 (Ctrl/Cmd+Z)"
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            className="ds-btn ds-btn-ghost ds-btn-icon"
            disabled={!canRedo}
            onClick={onRedo}
            title="重做 (Ctrl/Cmd+Shift+Z)"
          >
            <Redo2 size={15} />
          </button>
        </div>

        <div className="ds-topbar-group">
          <button
            type="button"
            className="ds-btn ds-btn-ghost ds-btn-icon"
            onClick={onToggleTheme}
            title={project.theme === 'dark' ? '切换浅色瓷白主题' : '切换黑曜石深色主题'}
          >
            {project.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          <button
            type="button"
            className="ds-btn ds-topbar-hide-narrow"
            disabled={!activeScene}
            onClick={() => activeScene && onStartPresentation(activeScene.sceneId)}
            title="从当前选中页面开始放映"
          >
            <Play size={14} /> 从当前页放映
          </button>
          <button
            type="button"
            className="ds-btn"
            disabled={project.mainOrder.length === 0}
            onClick={() => onStartPresentation()}
          >
            <Play size={14} /> 放映当前稿
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className={'ds-btn ds-btn-ghost ds-btn-icon' + (onRehearsal ? '' : ' ds-topbar-show-narrow')}
                disabled={!activeScene && !onRehearsal}
                aria-label="更多放映选项"
                title="更多放映选项"
              >
                <ChevronDown size={14} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="ds-dropdown-content ds-glass" sideOffset={6}>
                <DropdownMenu.Item
                  className="ds-dropdown-item"
                  disabled={!activeScene}
                  onSelect={() => activeScene && onStartPresentation(activeScene.sceneId)}
                >
                  <Play size={14} aria-hidden />从当前页放映
                </DropdownMenu.Item>
                {onRehearsal && (
                  <DropdownMenu.Item className="ds-dropdown-item" onSelect={onRehearsal}>
                    <MonitorCheck size={14} aria-hidden />会前彩排
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button
            type="button"
            className="ds-btn ds-btn-primary"
            disabled={Object.keys(project.scenes).length === 0}
            onClick={onOpenPublishModal}
          >
            <Rocket size={14} /> 发布
          </button>
        </div>
      </header>
    );
  }
);
StudioTopbar.displayName = 'StudioTopbar';

export const StudioWorkbench: React.FC<StudioWorkbenchProps> = ({
  project,
  saveStatus,
  canUndo,
  canRedo,
  importProgress,
  publishing,
  publishStatus,
  updatePlan,
  onCommitProject,
  onUndo,
  onRedo,
  onImportPptx,
  onImportPptxPath,
  onDropFiles,
  lastImportedSourceId,
  onConsumeLastImportedSource,
  noticeBanner,
  onDismissNotice,
  onUpdateSourcePptx,
  onApplySourceUpdate,
  onDismissSourceUpdate,
  onOpenProject,
  onSaveProject,
  onSaveCopy,
  onStartPresentation,
  onRehearsal,
  onReturnToLibrary,
  onOptimizeVideo,
  inspectDelivery,
  onPublishOfflineBundle,
  onPublishLightHtml,
  onPublishWebBundle,
  onPanelRender,
}) => {
  const store = useMemo(
    () =>
      new WorkbenchStore(
        project.homeSceneId ?? project.mainOrder[0] ?? Object.keys(project.scenes)[0] ?? null
      ),
    []
  );

  const projectRef = useRef(project);
  projectRef.current = project;
  const onCommitRef = useRef(onCommitProject);
  onCommitRef.current = onCommitProject;

  const picking = useWorkbenchSelector(store, s => s.pickingSlideForItem !== null);
  const [leftCollapsed, setLeftCollapsed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth <= 1279
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1279px)');
    const sync = (e: MediaQueryListEvent | MediaQueryList) => setLeftCollapsed(e.matches);
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [locatedIssue, setLocatedIssue] = useState<Diagnostic>();
  useEffect(() => setLocatedIssue(undefined), [project]);
  useEffect(() => {
    if (!locatedIssue) return;
    return store.subscribe(() => {
      if (store.getState().activeSceneId !== locatedIssue.sceneId) {
        setLocatedIssue(current => current === locatedIssue ? undefined : current);
      }
    });
  }, [locatedIssue, store]);
  useEffect(() => {
    if (picking) {
      setLeftCollapsed(false);
      if (store.getState().leftTab === 'relations') store.setState({ leftTab: 'main' });
    }
  }, [picking, store]);
  const [previewGroupId, setPreviewGroupId] = useState<string | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 800, height: 450 });
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;

  const cancelActiveToolRef = useRef<(() => void) | null>(null);

  // Sync activeSceneId if project loads new slides
  useEffect(() => {
    const cur = store.getState().activeSceneId;
    if (!cur || !project.scenes[cur]) {
      const first = project.homeSceneId ?? project.mainOrder[0] ?? Object.keys(project.scenes)[0] ?? null;
      store.setState({ activeSceneId: first });
    }
  }, [project.scenes, project.mainOrder, project.homeSceneId, store]);

  // Auto-switch left tab for newly imported 2nd/3rd+ material PPTs
  useEffect(() => {
    if (lastImportedSourceId && project.sources[lastImportedSourceId]) {
      const primarySourceId = Object.values(project.sources)[0]?.sourceId;
      store.setState({
        leftTab: lastImportedSourceId !== primarySourceId ? lastImportedSourceId : 'main',
        confirmRemoveSourceId: null,
      });
      onConsumeLastImportedSource?.();
    }
  }, [lastImportedSourceId, project.sources, onConsumeLastImportedSource, store]);

  // Reset leftTab if active source tab was removed
  useEffect(() => {
    const lt = store.getState().leftTab;
    if (lt !== 'main' && !project.sources[lt]) {
      store.setState({ leftTab: 'main', confirmRemoveSourceId: null });
    }
  }, [project.sources, store]);

  // Keep stage fit inside center viewport (invariant across timeline collapse/expand since timeline is overlay)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const recalc = () => {
      const insets = getComputedStyle(el);
      const availW = Math.max(1, el.clientWidth - parseFloat(insets.paddingLeft) - parseFloat(insets.paddingRight));
      const availH = Math.max(1, el.clientHeight - parseFloat(insets.paddingTop) - parseFloat(insets.paddingBottom));
      const activeId = store.getState().activeSceneId;
      const sc = activeId ? projectRef.current.scenes[activeId] : null;
      const ratio = sc ? sc.width / sc.height : 16 / 9;
      let w = availW;
      let h = w / ratio;
      if (h > availH) {
        h = availH;
        w = h * ratio;
      }
      const nw = Math.round(w);
      const nh = Math.round(h);
      setStageSize((prev) => (prev.width === nw && prev.height === nh ? prev : { width: nw, height: nh }));
    };
    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(el);
    const unsub = store.subscribe(recalc);
    return () => {
      ro.disconnect();
      unsub();
    };
  }, [project.scenes, store]);

  // Live preview engine for "预览本组"
  const [previewState, setPreviewState] = useState<StagePlaybackState | null>(null);
  const previewEngineRef = useRef<PlaybackEngine | null>(null);
  useEffect(() => {
    const activeSceneId = store.getState().activeSceneId;
    if (!previewGroupId || !activeSceneId) {
      previewEngineRef.current?.destroy();
      previewEngineRef.current = null;
      setPreviewState(null);
      return;
    }
    const grp = project.popupGroups[previewGroupId];
    if (!grp) return;
    const engine = new PlaybackEngine(project, {
      onStateChange: (st) => setPreviewState(st),
    });
    previewEngineRef.current = engine;
    engine.dispatch({ type: 'nav-goto', sceneId: activeSceneId });
    engine.dispatch({ type: 'trigger-hotspot', hostInstanceId: 'main', hotspotId: grp.hotspotId });
    return () => {
      engine.destroy();
      previewEngineRef.current = null;
    };
  }, [previewGroupId, project, store]);

  const enforceCircleAspect = useCallback(
    (rect: NormalizedRect, anchorAxis: 'width' | 'height' | 'max'): NormalizedRect => {
      const scId = store.getState().activeSceneId;
      const sc = scId ? projectRef.current.scenes[scId] : null;
      const sw = stageSizeRef.current.width > 0 ? stageSizeRef.current.width : (sc?.width ?? 1280);
      const sh = stageSizeRef.current.height > 0 ? stageSizeRef.current.height : (sc?.height ?? 720);
      const maxPxW = Math.max(24, (1 - rect.x) * sw);
      const maxPxH = Math.max(24, (1 - rect.y) * sh);
      const rawSide =
        anchorAxis === 'width'
          ? rect.width * sw
          : anchorAxis === 'height'
            ? rect.height * sh
            : Math.max(rect.width * sw, rect.height * sh);
      const side = Math.max(24, Math.min(rawSide, maxPxW, maxPxH));
      return clampNormalizedRect({
        ...rect,
        width: side / sw,
        height: side / sh,
      });
    },
    [store]
  );

  const updatePopupItem = useCallback(
    (groupId: string, itemId: string, patch: Partial<PopupItem>, label: string) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp) return;
      const nextGroup: PopupGroup = {
        ...grp,
        items: grp.items.map((it) => (it.itemId === itemId ? { ...it, ...patch } : it)),
      };
      onCommitRef.current(
        {
          ...p,
          popupGroups: { ...p.popupGroups, [groupId]: nextGroup },
        },
        label
      );
    },
    []
  );

  const duplicatePopupItem = useCallback(
    (groupId: string, itemId: string) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp || grp.items.length >= MAX_POPUP_ITEMS_PER_GROUP) return;
      const src = grp.items.find((it) => it.itemId === itemId);
      if (!src) return;
      const newId = createId('itm');
      const clone: PopupItem = {
        ...src,
        itemId: newId,
        label: `${src.label || '窗口'} 副本`,
        stageRect: clampNormalizedRect({
          ...src.stageRect,
          x: src.stageRect.x + 0.02,
          y: src.stageRect.y + 0.02,
        }),
        replaceItemIds: [],
      };
      onCommitRef.current(
        {
          ...p,
          popupGroups: { ...p.popupGroups, [groupId]: { ...grp, items: [...grp.items, clone] } },
        },
        '复制弹窗项'
      );
      store.setState({ selectedItemId: newId });
    },
    [store]
  );

  const deletePopupItem = useCallback(
    (groupId: string, itemId: string) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp) return;
      const remaining = grp.items.filter((it) => it.itemId !== itemId);
      if (store.getState().editingVerticesItemId === itemId) {
        store.setState({ editingVerticesItemId: null });
      }
      let nextProject: DeckProject = {
        ...p,
        popupGroups: { ...p.popupGroups, [groupId]: { ...grp, items: remaining } },
      };
      nextProject = syncMultiPagePopupNavHotspots(nextProject, groupId);
      onCommitRef.current(nextProject, '删除弹窗项');
      store.setState({ selectedItemId: remaining[0]?.itemId ?? null });
    },
    [store]
  );

  const deleteHotspot = useCallback(
    (hotspotId: string) => {
      const p = projectRef.current;
      const hs = p.hotspots[hotspotId];
      if (!hs) return;
      const nextHotspots = { ...p.hotspots };
      delete nextHotspots[hotspotId];
      const nextGroups = { ...p.popupGroups };
      if (hs.action.type === 'popup-group') {
        const removedGroupId = hs.action.groupId;
        delete nextGroups[removedGroupId];
        for (const [hid, h] of Object.entries(nextHotspots)) {
          if (h.autoPopupNavGroupId === removedGroupId) {
            delete nextHotspots[hid];
          }
        }
      }
      store.setState({ editingVerticesItemId: null, selectedHotspotId: null, selectedItemId: null });
      onCommitRef.current({ ...p, hotspots: nextHotspots, popupGroups: nextGroups }, '删除热区');
    },
    [store]
  );

  const confirmTriggerRect = useCallback(
    (actionType: Extract<ToolMode, { kind: 'draw-trigger' }>['actionType'], rect: NormalizedRect) => {
      const activeSceneId = store.getState().activeSceneId;
      if (!activeSceneId) return;
      const p = projectRef.current;
      const hotspotId = createId('hs');
      if (actionType === 'popup-group') {
        const groupId = createId('grp');
        const count =
          Object.values(p.hotspots).filter(
            (h) => h.hostSceneId === activeSceneId && h.action.type === 'popup-group'
          ).length + 1;
        const newHotspot: Hotspot = {
          hotspotId,
          hostSceneId: activeSceneId,
          label: `弹窗热区 ${count}`,
          rect,
          anchorMode: 'fixed',
          action: { type: 'popup-group', groupId },
          disabled: false,
        };
        const newGroup: PopupGroup = {
          groupId,
          hotspotId,
          name: `弹窗组 ${count}`,
          items: [],
        };
        onCommitRef.current(
          {
            ...p,
            hotspots: { ...p.hotspots, [hotspotId]: newHotspot },
            popupGroups: { ...p.popupGroups, [groupId]: newGroup },
          },
          '新建弹窗热区'
        );
        store.setState((prev) => ({
          selectedHotspotId: hotspotId,
          expandedScenes: { ...prev.expandedScenes, [activeSceneId]: true },
          tool: { kind: 'draw-display', hotspotId, groupId },
        }));
      } else {
        const labelMap = {
          'nav-next': '下一页',
          'nav-prev': '上一页',
          'nav-home': '返回首页',
          'nav-last': '跳转尾页',
          'nav-goto': '跳到指定页',
        } as const;
        const action =
          actionType === 'nav-goto'
            ? { type: 'nav-goto' as const, targetSceneId: p.mainOrder[0] ?? activeSceneId }
            : { type: actionType };
        const newHotspot: Hotspot = {
          hotspotId,
          hostSceneId: activeSceneId,
          label: labelMap[actionType],
          rect,
          anchorMode: 'fixed',
          action,
          disabled: false,
        };
        onCommitRef.current(
          {
            ...p,
            hotspots: { ...p.hotspots, [hotspotId]: newHotspot },
          },
          `新建导航热区：${labelMap[actionType]}`
        );
        store.setState({ selectedHotspotId: hotspotId, selectedItemId: null, tool: { kind: 'idle' } });
      }
    },
    [store]
  );

  const createPopupItemInGroup = useCallback(
    (groupId: string, stageRect: NormalizedRect) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp || grp.items.length >= MAX_POPUP_ITEMS_PER_GROUP) return;
      const itemId = createId('itm');
      const newItem: PopupItem = {
        itemId,
        sceneId: null,
        pages: [],
        pageSwitchMode: 'manual',
        pageIntervalMs: 4000,
        pageTransition: 'fade',
        label: `窗口 ${grp.items.length + 1}`,
        stageRect,
        fitMode: 'contain',
        backgroundMode: 'clear',
        glassIntensity: 0.65,
        lowerVideoPolicy: 'continue',
        playEndMode: 'hold',
        enterEffect: 'hero-zoom',
        exitEffect: 'hero-zoom',
        retainAcrossPages: false,
        cue: { type: 'immediate', base: 'group', delayMs: 0 },
        replaceItemIds: [],
      };
      onCommitRef.current(
        {
          ...p,
          popupGroups: { ...p.popupGroups, [groupId]: { ...grp, items: [...grp.items, newItem] } },
        },
        '绘制弹窗显示区'
      );
      store.setState({ selectedItemId: itemId, tool: { kind: 'idle' } });
    },
    [store]
  );

  const bindSlideDirect = useCallback(
    (
      groupId: string,
      itemId: string,
      sceneId: string,
      keepInMainFlow: boolean,
      options?: { mode?: 'replace-item' | 'add-page' | 'replace-page'; pageId?: string; batch?: string[] }
    ) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      const targetScene = p.scenes[sceneId];
      const ids = options?.batch ?? [sceneId];
      if (!grp?.items.some(it => it.itemId === itemId) || !targetScene || ids.some(id => !p.scenes[id])) return;
      const mode = options?.mode ?? 'replace-item';
      const st = store.getState();
      let nextPreviewIndex: number | null = null;

      const nextGroup: PopupGroup = {
        ...grp,
        items: grp.items.map((it) => {
          if (it.itemId !== itemId) return it;
          const existingPages = getPopupItemPages(it);
          let nextPages: PopupPage[];
          if (mode === 'add-page') {
            nextPages = [
              ...existingPages,
              ...ids.map(id => ({ pageId: createId('pp'), sceneId: id, label: p.scenes[id].title })),
            ];
            nextPreviewIndex = nextPages.length - 1;
          } else if (mode === 'replace-page' && options?.pageId) {
            nextPages = existingPages.map((pg, idx) => {
              if (pg.pageId === options.pageId) {
                nextPreviewIndex = idx;
                return pg.sceneId === sceneId ? pg : { pageId: pg.pageId, sceneId, label: targetScene.title };
              }
              return pg;
            });
          } else if (existingPages.length > 1) {
            const curIdx = Math.min(
              st.previewPageIndexByItem[itemId] ?? 0,
              existingPages.length - 1
            );
            nextPreviewIndex = curIdx;
            nextPages = existingPages.map((pg, idx) =>
              idx === curIdx && pg.sceneId !== sceneId ? { pageId: pg.pageId, sceneId, label: targetScene.title } : pg
            );
          } else {
            nextPreviewIndex = 0;
            nextPages = [
              existingPages[0]?.sceneId === sceneId ? existingPages[0] : {
                pageId: existingPages[0]?.pageId ?? createId('pp'),
                sceneId,
                label: targetScene.title,
              },
            ];
          }
          return {
            ...it,
            pages: nextPages,
            sceneId: nextPages[0]?.sceneId ?? null,
            label: nextPages[0]?.label || targetScene.title,
          };
        }),
      };

      let nextProject: DeckProject = {
        ...p,
        popupGroups: { ...p.popupGroups, [groupId]: nextGroup },
      };

      if (!keepInMainFlow) {
        const remove = new Set(ids.filter(id => id !== st.activeSceneId && id !== p.homeSceneId));
        nextProject = { ...nextProject, mainOrder: p.mainOrder.filter(id => !remove.has(id)) };
        for (const id of remove) nextProject = removeBatchNavHotspotsFromScene(nextProject, id);
      }

      nextProject = syncMultiPagePopupNavHotspots(nextProject, groupId);
      if (nextPreviewIndex !== null) {
        store.setState((prev) => ({
          previewPageIndexByItem: { ...prev.previewPageIndexByItem, [itemId]: nextPreviewIndex! },
        }));
      }
      onCommitRef.current(
        nextProject,
        options?.batch ? `弹窗内批量添加 ${ids.length} 页` : mode === 'add-page' ? `弹窗内添加页面：${targetScene.title}` : `绑定弹窗素材：${targetScene.title}`
      );
    },
    [store]
  );

  const bindSlideToPopupItem = useCallback(
    (sceneId: string, batch?: string[]) => {
      const picking = store.getState().pickingSlideForItem;
      if (!picking) return;
      bindSlideDirect(picking.groupId, picking.itemId, sceneId, picking.keepInMainFlow, {
        mode: picking.mode,
        pageId: picking.pageId, batch,
      });
      store.setState({ pickingSlideForItem: null });
    },
    [bindSlideDirect, store]
  );

  const movePageInPopupItem = useCallback(
    (groupId: string, itemId: string, pageIndex: number, delta: -1 | 1) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp) return;
      const targetIdx = pageIndex + delta;
      let moved = false;
      const nextGroup: PopupGroup = {
        ...grp,
        items: grp.items.map((it) => {
          if (it.itemId !== itemId) return it;
          const pages = [...getPopupItemPages(it)];
          if (pageIndex < 0 || pageIndex >= pages.length || targetIdx < 0 || targetIdx >= pages.length) {
            return it;
          }
          const [itemPage] = pages.splice(pageIndex, 1);
          pages.splice(targetIdx, 0, itemPage);
          moved = true;
          return { ...it, pages, sceneId: pages[0]?.sceneId ?? null, label: pages[0]?.label || it.label };
        }),
      };
      if (!moved) return;
      store.setState((prev) => ({
        previewPageIndexByItem: { ...prev.previewPageIndexByItem, [itemId]: targetIdx },
      }));
      onCommitRef.current({ ...p, popupGroups: { ...p.popupGroups, [groupId]: nextGroup } }, '调整弹窗内页面播放顺序');
    },
    [store]
  );

  const removePageFromPopupItem = useCallback(
    (groupId: string, itemId: string, pageIndex: number) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp) return;
      let nextLen = 0;
      const nextGroup: PopupGroup = {
        ...grp,
        items: grp.items.map((it) => {
          if (it.itemId !== itemId) return it;
          const pages = getPopupItemPages(it).filter((_, idx) => idx !== pageIndex);
          nextLen = pages.length;
          return { ...it, pages, sceneId: pages[0]?.sceneId ?? null, label: pages[0]?.label || it.label };
        }),
      };
      let nextProject: DeckProject = { ...p, popupGroups: { ...p.popupGroups, [groupId]: nextGroup } };
      nextProject = syncMultiPagePopupNavHotspots(nextProject, groupId);
      store.setState((prev) => ({
        previewPageIndexByItem: {
          ...prev.previewPageIndexByItem,
          [itemId]: Math.max(0, Math.min(prev.previewPageIndexByItem[itemId] ?? 0, nextLen - 1)),
        },
      }));
      onCommitRef.current(nextProject, '删除弹窗内页面');
    },
    [store]
  );

  const alignGroupItems = useCallback(
    (
      groupId: string,
      mode: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'same-w' | 'same-h'
    ) => {
      const p = projectRef.current;
      const grp = p.popupGroups[groupId];
      if (!grp || grp.items.length < 2) return;
      const selItemId = store.getState().selectedItemId;
      const anchor = grp.items.find((it) => it.itemId === selItemId) ?? grp.items[0];
      const nextItems = grp.items.map((it) => {
        let r = { ...it.stageRect };
        const isLockedCircle = it.shape?.kind === 'ellipse' && it.shape.lockAspect;
        if (mode === 'left') r.x = anchor.stageRect.x;
        else if (mode === 'center-x') r.x = anchor.stageRect.x + (anchor.stageRect.width - r.width) / 2;
        else if (mode === 'right') r.x = anchor.stageRect.x + anchor.stageRect.width - r.width;
        else if (mode === 'top') r.y = anchor.stageRect.y;
        else if (mode === 'center-y') r.y = anchor.stageRect.y + (anchor.stageRect.height - r.height) / 2;
        else if (mode === 'bottom') r.y = anchor.stageRect.y + anchor.stageRect.height - r.height;
        else if (mode === 'same-w') {
          r.width = anchor.stageRect.width;
          if (isLockedCircle) r = enforceCircleAspect(r, 'width');
        } else if (mode === 'same-h') {
          r.height = anchor.stageRect.height;
          if (isLockedCircle) r = enforceCircleAspect(r, 'height');
        }
        return { ...it, stageRect: clampNormalizedRect(r) };
      });
      onCommitRef.current(
        { ...p, popupGroups: { ...p.popupGroups, [groupId]: { ...grp, items: nextItems } } },
        '对齐同组弹窗'
      );
    },
    [enforceCircleAspect, store]
  );

  const applyStyleToSiblings = useCallback((groupId: string, sourceItem: PopupItem) => {
    const p = projectRef.current;
    const grp = p.popupGroups[groupId];
    if (!grp || grp.items.length < 2) return;
    const nextItems = grp.items.map((it) =>
      it.itemId === sourceItem.itemId
        ? it
        : {
            ...it,
            fitMode: sourceItem.fitMode,
            backgroundMode: sourceItem.backgroundMode,
            glassIntensity: sourceItem.glassIntensity,
            lowerVideoPolicy: sourceItem.lowerVideoPolicy,
            playEndMode: sourceItem.playEndMode,
            enterEffect: sourceItem.enterEffect,
            exitEffect: sourceItem.exitEffect,
            surface: sourceItem.surface ? { ...sourceItem.surface } : undefined,
            shape: sourceItem.shape ? JSON.parse(JSON.stringify(sourceItem.shape)) : undefined,
          }
    );
    onCommitRef.current(
      { ...p, popupGroups: { ...p.popupGroups, [groupId]: { ...grp, items: nextItems } } },
      '应用外观到同组其余弹窗'
    );
  }, []);

  const toggleTheme = useCallback(() => {
    const p = projectRef.current;
    onCommitRef.current({ ...p, theme: p.theme === 'dark' ? 'light' : 'dark' }, '切换深浅主题');
  }, []);

  const toggleSceneInMainFlow = useCallback((sceneId: string) => {
    const p = projectRef.current;
    const exists = p.mainOrder.includes(sceneId);
    const nextOrder = exists ? p.mainOrder.filter((id) => id !== sceneId) : [...p.mainOrder, sceneId];
    let nextProject: DeckProject = { ...p, mainOrder: nextOrder };
    if (exists) {
      nextProject = removeBatchNavHotspotsFromScene(nextProject, sceneId);
    }
    onCommitRef.current(nextProject, exists ? '移出主流程' : '加入主流程');
  }, []);

  const moveMainOrder = useCallback((sceneId: string, delta: -1 | 1) => {
    const p = projectRef.current;
    const idx = p.mainOrder.indexOf(sceneId);
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= p.mainOrder.length) return;
    const copy = [...p.mainOrder];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    onCommitRef.current({ ...p, mainOrder: copy }, '调整主流程顺序');
  }, []);

  const reorderMainOrder = useCallback(
    (sourceSceneId: string, targetSceneId: string, position: 'before' | 'after') => {
      const p = projectRef.current;
      if (sourceSceneId === targetSceneId) return;
      const srcIdx = p.mainOrder.indexOf(sourceSceneId);
      if (srcIdx < 0) return;
      const copy = p.mainOrder.filter((id) => id !== sourceSceneId);
      const tgtIdx = copy.indexOf(targetSceneId);
      if (tgtIdx < 0) return;
      const insertAt = position === 'before' ? tgtIdx : tgtIdx + 1;
      copy.splice(insertAt, 0, sourceSceneId);
      onCommitRef.current({ ...p, mainOrder: copy }, '拖拽调整主流程顺序');
    },
    []
  );

  const insertSceneAtMainIndex = useCallback(
    (sceneId: string, insertIndex: number) => {
      const p = projectRef.current;
      const filtered = p.mainOrder.filter((id) => id !== sceneId);
      const clampedIdx = Math.max(0, Math.min(filtered.length, insertIndex));
      filtered.splice(clampedIdx, 0, sceneId);
      onCommitRef.current(
        { ...p, mainOrder: filtered, homeSceneId: p.homeSceneId ?? sceneId },
        '插入页面到指定位置'
      );
      store.setState({
        leftTab: 'main',
        activeSceneId: sceneId,
        breadcrumbStack: [],
        pendingInsertSceneId: null,
        gapPickerIndex: null,
      });
    },
    [store]
  );

  const insertSceneIntoMainFlow = useCallback(
    (sceneId: string) => {
      const p = projectRef.current;
      if (p.mainOrder.includes(sceneId)) {
        store.setState({ leftTab: 'main', activeSceneId: sceneId, breadcrumbStack: [] });
        return;
      }
      const nextOrder = [...p.mainOrder];
      const activeSceneId = store.getState().activeSceneId;
      const anchorIdx = activeSceneId ? nextOrder.indexOf(activeSceneId) : -1;
      if (anchorIdx >= 0) nextOrder.splice(anchorIdx + 1, 0, sceneId);
      else nextOrder.push(sceneId);
      onCommitRef.current(
        { ...p, mainOrder: nextOrder, homeSceneId: p.homeSceneId ?? sceneId },
        '插入页面到主流程'
      );
      store.setState({ leftTab: 'main', activeSceneId: sceneId, breadcrumbStack: [] });
    },
    [store]
  );

  const handleCloneSourceSceneToMain = useCallback(
    (sceneId: string) => {
      const res = cloneSceneToMainFlow(projectRef.current, sceneId, store.getState().activeSceneId);
      if (!res) return;
      onCommitRef.current(res.project, '复制素材页为独立主流程页');
      store.setState({ leftTab: 'main', activeSceneId: res.clonedSceneId, breadcrumbStack: [] });
    },
    [store]
  );

  const handleRemoveSourceConfirmed = useCallback(
    (sourceId: string) => {
      const p = projectRef.current;
      const nextProject = removeSourceFromProject(p, sourceId);
      onCommitRef.current(nextProject, `移除源 PPT：${p.sources[sourceId]?.fileName ?? ''}`);
      const curActive = store.getState().activeSceneId;
      if (curActive && !nextProject.scenes[curActive]) {
        store.setState({
          confirmRemoveSourceId: null,
          leftTab: 'main',
          activeSceneId: nextProject.homeSceneId ?? nextProject.mainOrder[0] ?? null,
          selectedHotspotId: null,
          selectedItemId: null,
        });
      } else {
        store.setState({ confirmRemoveSourceId: null, leftTab: 'main' });
      }
    },
    [store]
  );

  // Global keyboard shortcuts (reads latest state from store without re-binding on every click)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onSaveProject();
        return;
      }
      if (inField) return;
      const st = store.getState();
      const p = projectRef.current;
      const selHotspot = st.selectedHotspotId ? p.hotspots[st.selectedHotspotId] ?? null : null;
      const selGroup =
        selHotspot?.action.type === 'popup-group' ? p.popupGroups[selHotspot.action.groupId] ?? null : null;
      const selItem =
        selGroup && st.selectedItemId
          ? selGroup.items.find((i) => i.itemId === st.selectedItemId) ?? selGroup.items[0] ?? null
          : selGroup?.items[0] ?? null;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selGroup && selItem) {
        e.preventDefault();
        duplicatePopupItem(selGroup.groupId, selItem.itemId);
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !st.editingVerticesItemId) {
        if (selGroup && selItem) {
          e.preventDefault();
          deletePopupItem(selGroup.groupId, selItem.itemId);
          return;
        }
        if (selHotspot) {
          e.preventDefault();
          deleteHotspot(selHotspot.hotspotId);
          return;
        }
      }
      if (
        !st.editingVerticesItemId &&
        st.tool.kind === 'idle' &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
      ) {
        const step = e.shiftKey ? 0.001 : 0.005;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        if (selGroup && selItem) {
          e.preventDefault();
          updatePopupItem(
            selGroup.groupId,
            selItem.itemId,
            {
              stageRect: clampNormalizedRect({
                ...selItem.stageRect,
                x: selItem.stageRect.x + dx,
                y: selItem.stageRect.y + dy,
              }),
            },
            '方向键微调弹窗位置'
          );
          return;
        }
        if (selHotspot) {
          e.preventDefault();
          onCommitRef.current(
            {
              ...p,
              hotspots: {
                ...p.hotspots,
                [selHotspot.hotspotId]: {
                  ...selHotspot,
                  rect: clampNormalizedRect({
                    ...selHotspot.rect,
                    x: selHotspot.rect.x + dx,
                    y: selHotspot.rect.y + dy,
                  }),
                },
              },
            },
            '方向键微调热区位置'
          );
          return;
        }
      }
      if (e.key === 'Escape') {
        if (st.editingVerticesItemId) {
          store.setState({ editingVerticesItemId: null });
          return;
        }
        if (st.pickingSlideForItem) {
          store.setState({ pickingSlideForItem: null });
          return;
        }
        if (st.tool.kind !== 'idle') {
          cancelActiveToolRef.current?.();
        }
      } else if (e.key === 'Enter' && st.tool.kind === 'confirm-trigger') {
        e.preventDefault();
        confirmTriggerRect(st.tool.actionType, st.tool.rect);
      } else if (e.key === 'Enter' && st.tool.kind === 'confirm-display') {
        e.preventDefault();
        createPopupItemInGroup(st.tool.groupId, st.tool.rect);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    store,
    onUndo,
    onRedo,
    onSaveProject,
    duplicatePopupItem,
    deletePopupItem,
    deleteHotspot,
    updatePopupItem,
    confirmTriggerRect,
    createPopupItemInGroup,
  ]);

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setFileDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    if (onDropFiles) {
      onDropFiles(files);
      return;
    }
    const file = files[0] as (File & { path?: string }) | undefined;
    if (file?.path && file.path.toLowerCase().endsWith('.pptx') && onImportPptxPath) {
      onImportPptxPath(file.path);
    }
  };

  const handleJumpToDiagnostic = useCallback(
    (diag: Diagnostic) => {
      const current = projectRef.current;
      const scene = diag.sceneId ? current.scenes[diag.sceneId] : undefined;
      const source = scene?.sourceId ?? diag.sourceId;
      const catalog = source && Object.keys(current.sources).slice(1).includes(source) &&
        !(scene?.clonedFromSceneId && current.mainOrder.includes(scene.sceneId));
      if (source) setLeftCollapsed(false);
      store.setState((prev) => ({
        activeSceneId: scene?.sceneId ?? prev.activeSceneId,
        leftTab: source ? (catalog ? source : 'main') : prev.leftTab,
        searchQuery: '', pickingSlideForItem: null, pendingInsertSceneId: null, gapPickerIndex: null,
        tool: { kind: 'idle' }, editingVerticesItemId: null,
        breadcrumbStack: scene ? [] : prev.breadcrumbStack,
        selectedHotspotId: diag.hotspotId ?? null,
        selectedItemId: diag.itemId ?? null,
        confirmRemoveSourceId: null,
      }));
      setLocatedIssue(scene ? { ...diag } : undefined);
    },
    [store]
  );

  const toggleLeftCollapsed = useCallback(() => setLeftCollapsed((v) => !v), []);
  const openPublishModal = useCallback(() => setPublishModalOpen(true), []);

  return (
    <div
      className="ds-studio-shell"
      data-theme={project.theme}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes('Files') && !fileDragActive) {
          setFileDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setFileDragActive(false);
      }}
      onDrop={handleFileDrop}
      style={
        fileDragActive
          ? { outline: '2px dashed var(--accent-primary)', outlineOffset: -2 }
          : undefined
      }
    >
      <StudioTopbar
        project={project}
        store={store}
        leftCollapsed={leftCollapsed}
        saveStatus={saveStatus}
        canUndo={canUndo}
        canRedo={canRedo}
        onToggleLeftCollapsed={toggleLeftCollapsed}
        onReturnToLibrary={onReturnToLibrary}
        onImportPptx={onImportPptx}
        onOpenProject={onOpenProject}
        onSaveProject={onSaveProject}
        onSaveCopy={onSaveCopy}
        onRenameProject={name => onCommitProject({ ...project, name }, '修改项目名称')}
        onUndo={onUndo}
        onRedo={onRedo}
        onToggleTheme={toggleTheme}
        onStartPresentation={onStartPresentation}
        onRehearsal={onRehearsal}
        onOpenPublishModal={openPublishModal}
      />

      <div className="ds-workspace-body" data-left-collapsed={leftCollapsed ? 'true' : 'false'}>
        <StudioLeftRail
          project={project}
          locatedIssue={locatedIssue}
          store={store}
          collapsed={leftCollapsed}
          onImportPptx={onImportPptx}
          onUpdateSourcePptx={onUpdateSourcePptx}
          onRemoveSourceConfirmed={handleRemoveSourceConfirmed}
          onInsertSceneIntoMainFlow={insertSceneIntoMainFlow}
          onInsertSceneAtMainIndex={insertSceneAtMainIndex}
          onCloneSourceSceneToMain={handleCloneSourceSceneToMain}
          onToggleSceneInMainFlow={toggleSceneInMainFlow}
          onMoveMainOrder={moveMainOrder}
          onReorderMainOrder={reorderMainOrder}
          onBindSlideToPopupItem={bindSlideToPopupItem}
          onMovePageInPopupItem={movePageInPopupItem}
          onRenderDiagnostic={onPanelRender?.leftRail}
        />

        <main className="ds-center-column">
          <StudioStageCanvas
            project={project}
            store={store}
            locatedIssue={locatedIssue}
            onLocateIssue={handleJumpToDiagnostic}
            onDismissIssue={() => setLocatedIssue(undefined)}
            stageSize={stageSize}
            viewportRef={viewportRef}
            importProgress={importProgress}
            noticeBanner={noticeBanner}
            onDismissNotice={onDismissNotice}
            onImportPptx={onImportPptx}
            onCommitProject={onCommitProject}
            onConfirmTriggerRect={confirmTriggerRect}
            onCreatePopupItemInGroup={createPopupItemInGroup}
            onBindSlideDirect={bindSlideDirect}
            onUpdatePopupItem={updatePopupItem}
            enforceCircleAspect={enforceCircleAspect}
            onCancelActiveToolRef={cancelActiveToolRef}
            onRenderDiagnostic={onPanelRender?.stageCanvas}
          />

          <StudioTimelineBar
            project={project}
            store={store}
            onUpdatePopupItem={updatePopupItem}
            onPreviewGroup={setPreviewGroupId}
            onRenderDiagnostic={onPanelRender?.timelineBar}
          />
        </main>

        <StudioInspector
          project={project}
          store={store}
          stageSize={stageSize}
          onCommitProject={onCommitProject}
          onUpdatePopupItem={updatePopupItem}
          onDeletePopupItem={deletePopupItem}
          onDuplicatePopupItem={duplicatePopupItem}
          onDeleteHotspot={deleteHotspot}
          onMovePageInPopupItem={movePageInPopupItem}
          onRemovePageFromPopupItem={removePageFromPopupItem}
          onAlignGroupItems={alignGroupItems}
          onApplyStyleToSiblings={applyStyleToSiblings}
          enforceCircleAspect={enforceCircleAspect}
          onRenderDiagnostic={onPanelRender?.inspector}
        />
      </div>

      {previewGroupId && previewState && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            background: '#000',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            className="ds-glass"
            style={{
              height: 44,
              padding: '0 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 600 }}>真实放映器试演：本组弹窗预览</span>
            <button type="button" className="ds-btn" onClick={() => setPreviewGroupId(null)}>
              <X size={14} /> 退出试演
            </button>
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <AudienceStage
              project={project}
              state={previewState}
              dispatch={(cmd) => previewEngineRef.current?.dispatch(cmd)}
              onEscapeAtRoot={() => setPreviewGroupId(null)}
            />
          </div>
        </div>
      )}

      <PreflightPublishModal
        open={publishModalOpen}
        onOpenChange={setPublishModalOpen}
        project={project}
        publishing={publishing}
        publishStatus={publishStatus}
        onJumpToIssue={handleJumpToDiagnostic}
        onOptimizeVideo={onOptimizeVideo}
        inspectDelivery={inspectDelivery}
        onPublishOfflineBundle={onPublishOfflineBundle}
        onPublishLightHtml={onPublishLightHtml}
        onPublishWebBundle={onPublishWebBundle}
      />

      {updatePlan && <SourceUpdateModal
        key={updatePlan.plan.incomingIds[0]} project={project}
        preview={updatePlan} onDismiss={onDismissSourceUpdate} onApply={onApplySourceUpdate}
      />}
    </div>
  );
};
