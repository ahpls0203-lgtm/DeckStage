import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eye,
  EyeOff,
  FastForward,
  Home,
  LayoutGrid,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { compilePopupChrome, computeFitLayout, type DeckProject, type Hotspot, type PopupGroup, type PopupItem } from '@deckstage/project';
import type { PlaybackCommand, RuntimeGroupInstance, StagePlaybackState } from '@deckstage/playback';
import { usePlaybackKeys } from './usePlaybackKeys.js';
import { SlideRenderer } from './SlideRenderer.js';

export interface PresenterViewProps {
  project: DeckProject;
  state: StagePlaybackState;
  dispatch: (cmd: PlaybackCommand) => void;
  onExit: () => void;
  penTool: 'none' | 'laser' | 'pen';
  onChangePenTool: (tool: 'none' | 'laser' | 'pen') => void;
}

const SERIES_COLORS = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
  'var(--series-7)',
  'var(--series-8)',
];

type RuntimeItem = RuntimeGroupInstance['items'][number];

function scheduleLabel(group: RuntimeGroupInstance, item: RuntimeItem, def: PopupItem | undefined, now: number, restoring: boolean) {
  const seconds = (ms: number) => (Math.ceil(Math.max(0, ms) / 100) / 10).toFixed(1) + ' 秒';
  const cue = def?.cue;
  if (item.status === 'replaced') return '已替换或关闭';
  if (item.status === 'exiting') return '收回中';
  if (item.status === 'ready-while-paused') return '视频已结束，继续后出场';
  if (item.status === 'waiting') {
    if (cue?.type !== 'afterDelay') return item.waitingReason || '等待出场';
    const base = group.items.find(i => i.itemId === cue.baseItemId);
    if (cue.base === 'prevItem' && !item.delayStarted && base?.status !== 'visible') {
      if (!base || base.status === 'replaced' || base.status === 'exiting') return '前窗已关闭，可手动放行';
      return '等第 ' + base.index + ' 窗出场后 ' + seconds(item.remainingDelayMs);
    }
    return item.delayDueAt === undefined
      ? '出场暂停 · 余 ' + seconds(item.remainingDelayMs)
      : '出场倒计时 ' + seconds(item.delayDueAt - now);
  }
  if (item.pageManualTakeover) return '手动接管';
  if (item.pages.length === 1) return '单页';
  if (def?.pageSwitchMode !== 'auto') return '手动翻页';
  if (item.activePageIndex === item.pages.length - 1) return '末页停留';
  if (item.pagePinned) return '内页固定 · 余 ' + seconds(item.pageRemainingMs);
  if (restoring || item.pageDueAt === undefined) return '翻页暂停 · 余 ' + seconds(item.pageRemainingMs);
  return '自动翻页 ' + seconds(item.pageDueAt - now);
}

// 只刷新调度区。灰框预览、缩略图和观众端不参与倒计时刷新。
function PresenterSchedule({ project, state, dispatch }: Pick<PresenterViewProps, 'project' | 'state' | 'dispatch'>) {
  const groups = state.activeGroups.filter(g => !g.closing);
  const running = groups.some(g => g.items.some(i => i.pageDueAt !== undefined || i.delayDueAt !== undefined));
  const [, tick] = React.useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [running]);
  const now = Date.now();
  const hold = state.awaitingRecoveryResume;
  return <section className="ds-surface ds-presenter-schedule" aria-label="弹窗调度">
    <div className="ds-schedule-heading">
      <strong>弹窗调度 · {groups.length} 组</strong>
      <button type="button" className="ds-btn" title="从当前主页面重开" disabled={hold}
        onClick={() => dispatch({ type: 'restart-current-main' })}>
        <RotateCcw size={14} /> 重开本页
      </button>
    </div>
    {!groups.length && <p>在预览或观众屏点击热区，查看各窗出场和翻页进度。</p>}
    {groups.map(g => {
      const def = project.popupGroups[g.groupId];
      const opened = g.items.filter(i => i.status === 'visible' || i.status === 'entering').length;
      const waiting = g.items.filter(i => i.status === 'waiting' || i.status === 'ready-while-paused').length;
      const pinned = g.items.find(i => i.itemId === g.pinnedItemId);
      const runtimeInstanceId = g.runtimeInstanceId;
      return <article className="ds-elevated ds-schedule-group" key={runtimeInstanceId} data-depth={g.depth}>
        <h3>{def?.name || '弹窗组'}{g.retained && ' · 跨页保留'}</h3>
        <div className="ds-schedule-count tabular-nums">
          <span>第 {g.depth} 层</span><span>已开 {opened} / {g.items.length}</span><span>等待 {waiting}</span>
          {pinned && <b>外层固定 · 第 {pinned.index} 窗</b>}
          {g.paused && !pinned && <b>{hold ? '恢复暂停' : '出场暂停'}</b>}
        </div>
        {g.items.map(it => {
          const item = def?.items.find(x => x.itemId === it.itemId);
          const scene = project.scenes[it.sceneId];
          const title = item?.label || scene?.title || '弹窗';
          const pending = it.status === 'waiting' || it.status === 'ready-while-paused';
          return <div key={it.itemId} data-window={it.index} data-status={it.status} className="ds-schedule-window">
            <span className="ds-item-pill" style={{ background: SERIES_COLORS[(it.index - 1) % SERIES_COLORS.length] }}>{it.index}</span>
            <span className="ds-schedule-name" title={scene?.title}>{title}</span>
            <span className="tabular-nums">第 {it.activePageIndex + 1} / {it.pages.length} 页</span>
            <span className="ds-schedule-time tabular-nums" data-waiting={pending}>
              {scheduleLabel(g, it, item, now, hold)}
            </span>
          </div>;
        })}
        <div className="ds-schedule-actions">
          {(waiting > 0 || g.paused) && <button type="button" className="ds-btn" disabled={hold}
            title="仅控制本组窗口出场，内页独立计时"
            onClick={() => dispatch({ type: g.paused ? 'resume-group' : 'pause-group', runtimeInstanceId })}>
            {g.paused ? <Play size={15} /> : <Pause size={15} />}{g.paused ? '继续' : '暂停'}
          </button>}
          {waiting > 0 && <button type="button" className="ds-btn ds-btn-primary" disabled={hold}
            onClick={() => dispatch({ type: 'advance-next-item', runtimeInstanceId })}>
            <FastForward size={15} /> 立即显示下一窗
          </button>}
          <button type="button" className="ds-btn ds-btn-danger" disabled={hold}
            onClick={() => dispatch({ type: 'close-group', runtimeInstanceId })}>
            <X size={15} /> 收回
          </button>
        </div>
      </article>;
    })}
  </section>;
}

export const PresenterView: React.FC<PresenterViewProps> = ({
  project,
  state,
  dispatch,
  onExit,
  penTool,
  onChangePenTool,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showOverview, setShowOverview] = useState(false);
  usePlaybackKeys(state, dispatch, onExit, showOverview);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewBox, setPreviewBox] = useState({ width: 560, height: 315 });

  // Measure preview container responsively so 960px never clips
  useEffect(() => {
    const el = previewContainerRef.current;
    if (!el) return;
    const recalc = () => {
      setPreviewBox({
        width: Math.max(1, el.clientWidth - 16),
        height: Math.max(1, el.clientHeight - 16),
      });
    };
    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showOverview]);

  useEffect(() => {
    if (!showOverview) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); setShowOverview(false); }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [showOverview]);

  const mainOrder = project.mainOrder;
  const currentIdx = state.currentMainSceneId ? mainOrder.indexOf(state.currentMainSceneId) : -1;
  const currentScene = state.currentMainSceneId ? project.scenes[state.currentMainSceneId] : null;
  const nextSceneId =
    currentIdx >= 0 && currentIdx + 1 < mainOrder.length ? mainOrder[currentIdx + 1] : null;
  const nextScene = nextSceneId ? project.scenes[nextSceneId] : null;

  const currentLayout = useMemo(() => {
    const sw = currentScene?.width ?? 1280;
    const sh = currentScene?.height ?? 720;
    return computeFitLayout(previewBox.width, previewBox.height, sw, sh, 'contain');
  }, [previewBox.width, previewBox.height, currentScene?.width, currentScene?.height]);

  const currentHotspots = useMemo(
    () =>
      currentScene
        ? Object.values(project.hotspots).filter(
            (h) => h.hostSceneId === currentScene.sceneId && !h.disabled
          )
        : [],
    [project.hotspots, currentScene]
  );

  const previewPopupBoxes = useMemo(() => {
    const boxes: Array<{
      key: string;
      index: number;
      label: string;
      rect: { x: number; y: number; width: number; height: number };
      item: PopupItem;
      isOpen: boolean;
      hotspotId: string;
    }> = [];
    for (const hs of currentHotspots) {
      if (hs.action.type !== 'popup-group') continue;
      const grp: PopupGroup | undefined = project.popupGroups[hs.action.groupId];
      if (!grp) continue;
      const runtimeGrp = state.activeGroups.find((g) => g.groupId === grp.groupId && !g.closing);
      grp.items.forEach((it, idx) => {
        const isOpen = Boolean(
          runtimeGrp?.items.some((ri) => ri.itemId === it.itemId && ri.status === 'visible')
        );
        boxes.push({
          key: `${grp.groupId}_${it.itemId}`,
          index: idx + 1,
          label: it.label || (it.sceneId ? project.scenes[it.sceneId]?.title : '') || `弹窗 ${idx + 1}`,
          rect: it.stageRect,
          item: it,
          isOpen,
          hotspotId: hs.hotspotId,
        });
      });
    }
    return boxes;
  }, [currentHotspots, project.popupGroups, project.scenes, state.activeGroups]);

  const { mainScenesFiltered, popupOnlyScenesFiltered } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const mainSet = new Set(project.mainOrder);
    const mains = project.mainOrder
      .map((id) => project.scenes[id])
      .filter((s) => Boolean(s) && (!q || s.title.toLowerCase().includes(q)));
    const popups = Object.values(project.scenes).filter(
      (s) => !mainSet.has(s.sceneId) && (!q || s.title.toLowerCase().includes(q))
    );
    return { mainScenesFiltered: mains, popupOnlyScenesFiltered: popups };
  }, [project.scenes, project.mainOrder, searchQuery]);

  return (
    <div
      className="ds-canvas ds-presenter"
      data-theme="dark"
      style={{
        display: 'grid',
        gridTemplateRows: state.awaitingRecoveryResume ? '56px auto 1fr' : '56px 1fr',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
      }}
    >
      {/* Presenter Top Control Bar (dim-room high-contrast >=40px buttons) */}
      <header
        className="ds-glass ds-presenter-header"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          gap: 8,
          borderTop: 'none',
          borderLeft: 'none',
          borderRight: 'none',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span style={{ fontWeight: 600, fontSize: 15, whiteSpace: 'nowrap' }}>讲者控制台</span>
          <span
            className="tabular-nums"
            style={{
              fontSize: 14,
              fontWeight: 600,
              padding: '3px 10px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-hairline)',
              color: 'var(--text-primary)',
              whiteSpace: 'nowrap',
            }}
          >
            {currentIdx >= 0 ? `${currentIdx + 1} / ${mainOrder.length}` : '0 / 0'}
          </span>
          {currentScene && (
            <span
              style={{
                color: 'var(--text-secondary)',
                fontSize: 13,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {currentScene.title}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className={`ds-btn ${state.showAudienceHotspotHints ? 'ds-btn-active' : ''}`}
            style={{ height: 40, padding: '0 12px' }}
            onClick={() => dispatch({ type: 'toggle-audience-hints' })}
            title="在观众屏显隐热区呼吸点 (H)"
          >
            {state.showAudienceHotspotHints ? <Eye size={16} /> : <EyeOff size={16} />}
            热区提示
          </button>

          <button title="激光笔"
            type="button"
            className={`ds-btn ${penTool === 'laser' ? 'ds-btn-active' : ''}`}
            style={{ height: 40, padding: '0 12px' }}
            onClick={() => onChangePenTool(penTool === 'laser' ? 'none' : 'laser')}
          >
            <Crosshair size={16} />
            激光笔
          </button>

          <button title="画笔"
            type="button"
            className={`ds-btn ${penTool === 'pen' ? 'ds-btn-active' : ''}`}
            style={{ height: 40, padding: '0 12px' }}
            onClick={() => onChangePenTool(penTool === 'pen' ? 'none' : 'pen')}
          >
            <Pencil size={16} />
            画笔
          </button>

          <button title="空间总览"
            type="button"
            className={`ds-btn ${showOverview ? 'ds-btn-active' : ''}`}
            style={{ height: 40, padding: '0 12px' }}
            onClick={() => setShowOverview((v) => !v)}
          >
            <LayoutGrid size={16} />
            空间总览
          </button>

          <button title="关闭全部"
            type="button"
            className="ds-btn ds-btn-danger"
            style={{ height: 40, padding: '0 12px' }}
            disabled={state.activeGroups.length === 0}
            onClick={() => dispatch({ type: 'close-all' })}
          >
            <XCircle size={16} />
            关闭全部
          </button>

          <button title="结束放映"
            type="button"
            className="ds-btn"
            style={{ height: 40, padding: '0 12px' }}
            onClick={onExit}
          >
            <X size={16} />
            结束放映
          </button>
        </div>
      </header>

      {state.awaitingRecoveryResume && (
        <div
          data-testid="presenter-recovery-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 16px',
            background: 'rgba(59, 130, 246, 0.16)',
            borderBottom: '1px solid rgba(59, 130, 246, 0.38)',
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, color: '#E2E8F0' }}>
            {state.recoveryMediaMode === 'fallback-start'
              ? '旧快照未记录媒体时码，已从该页媒体起点恢复并安全暂停，点击「继续」恢复播放'
              : state.recoveryMediaMode === 'exact'
                ? '已恢复到保存的放映位置与媒体时码，当前处于安全暂停状态，点击「继续」恢复播放'
                : '已恢复到保存的放映位置，当前处于安全暂停状态（观众端音视频与定时出场均已暂停），点击「继续」恢复播放'}
          </div>
          <button
            type="button"
            className="ds-btn ds-btn-primary"
            style={{ height: 40, padding: '0 18px', fontWeight: 600, flexShrink: 0 }}
            onClick={() => dispatch({ type: 'resume-from-recovery' })}
          >
            <Play size={16} /> 继续
          </button>
        </div>
      )}

      {/* Main Presenter Body */}
      {showOverview ? (
        <div style={{ padding: 20, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ position: 'relative', flex: 1, maxWidth: 380 }}>
              <Search
                size={15}
                style={{
                  position: 'absolute',
                  left: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-tertiary)',
                }}
              />
              <input
                className="ds-input"
                style={{ width: '100%', height: 40, paddingLeft: 34 }}
                placeholder="按标题搜索主流程页面…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              点击主流程页面立即跳转（纯弹窗素材页仅作参考，不破坏主流程顺序）
            </span>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 10 }}>
              主流程页面（{mainScenesFiltered.length}）
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                gap: 14,
              }}
            >
              {mainScenesFiltered.map((scene) => {
                const isCurrent = scene.sceneId === state.currentMainSceneId;
                return (
                  <button
                    key={scene.sceneId}
                    type="button"
                    className="ds-surface"
                    onClick={() => {
                      dispatch({ type: 'nav-goto', sceneId: scene.sceneId });
                      setShowOverview(false);
                    }}
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      textAlign: 'left',
                      cursor: 'pointer',
                      borderColor: isCurrent ? 'var(--accent-primary)' : undefined,
                    }}
                  >
                    <div style={{ borderRadius: 6, overflow: 'hidden', background: '#000' }}>
                      <SlideRenderer scene={scene} sharedCss={project.sourceStyles?.[scene.sourceId]} width={190} height={107} mode="thumbnail" />
                    </div>
                    <div
                      style={{
                        marginTop: 8,
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span className="tabular-nums" style={{ color: 'var(--accent-primary)', marginRight: 6 }}>
                        {String(mainOrder.indexOf(scene.sceneId) + 1).padStart(2, '0')}
                      </span>
                      {scene.title}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {popupOnlyScenesFiltered.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: 10 }}>
                弹窗素材页（{popupOnlyScenesFiltered.length} · 请在对应主页面通过热区触发）
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
                  gap: 12,
                }}
              >
                {popupOnlyScenesFiltered.map((scene) => (
                  <div
                    key={scene.sceneId}
                    className="ds-elevated"
                    style={{ padding: 8, borderRadius: 10, opacity: 0.78 }}
                  >
                    <div style={{ borderRadius: 6, overflow: 'hidden', background: '#000' }}>
                      <SlideRenderer scene={scene} sharedCss={project.sourceStyles?.[scene.sourceId]} width={164} height={92} mode="thumbnail" />
                    </div>
                    <div
                      style={{
                        marginTop: 6,
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {scene.title}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="ds-presenter-body"
          style={{
            display: 'grid',
            gap: 16,
            padding: 16,
            minHeight: 0,
            overflow: 'hidden',
          }}
        >
          {/* Left: Responsive Current Slide Preview + Aligned Translucent Gray Popup Zones + Clickable Hotspots */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, minWidth: 0 }}>
            <div
              className="ds-surface"
              style={{
                flex: 1,
                borderRadius: 14,
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                minHeight: 0,
                minWidth: 0,
              }}
            >
              <div className="ds-presenter-nav" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  当前观众页（灰框 = 弹窗位置，蓝框 = 可点热区）
                </span>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="ds-btn"
                    style={{ height: 40, padding: '0 12px' }}
                    onClick={() => dispatch({ type: 'nav-home' })}
                  >
                    <Home size={15} /> 首页
                  </button>
                  <button
                    type="button"
                    className="ds-btn"
                    style={{ height: 40, padding: '0 12px' }}
                    disabled={currentIdx <= 0}
                    onClick={() => dispatch({ type: 'nav-prev' })}
                  >
                    <ChevronLeft size={16} /> 上一页
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-btn-primary"
                    style={{ height: 40, padding: '0 14px' }}
                    disabled={currentIdx < 0 || currentIdx >= mainOrder.length - 1}
                    onClick={() => dispatch({ type: 'nav-next' })}
                  >
                    下一页 <ChevronRight size={16} />
                  </button>
                </div>
              </div>

              <div
                ref={previewContainerRef}
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: '#000',
                  borderRadius: 10,
                  overflow: 'hidden',
                  position: 'relative',
                }}
              >
                {currentScene && (
                  <div
                    style={{
                      position: 'relative',
                      width: currentLayout.contentRect.width,
                      height: currentLayout.contentRect.height,
                    }}
                  >
                    <SlideRenderer
                      scene={currentScene}
                      sharedCss={project.sourceStyles?.[currentScene.sourceId]}
                      width={currentLayout.contentRect.width}
                      height={currentLayout.contentRect.height}
                      mode="thumbnail"
                    />

                    {/* Translucent gray boxes aligned strictly to contentRect & synced to popup shape */}
                    {previewPopupBoxes.map((box) => {
                      const chrome = compilePopupChrome(
                        box.item,
                        box.rect.width * currentLayout.contentRect.width,
                        box.rect.height * currentLayout.contentRect.height
                      );
                      return (
                      <div
                        key={box.key}
                        style={{
                          position: 'absolute',
                          left: `${box.rect.x * 100}%`,
                          top: `${box.rect.y * 100}%`,
                          width: `${box.rect.width * 100}%`,
                          height: `${box.rect.height * 100}%`,
                          borderRadius: chrome.clipMode === 'polygon' ? 0 : chrome.borderRadiusCss,
                          clipPath: chrome.clipPathCss ?? undefined,
                          border: box.isOpen
                            ? `2px solid ${SERIES_COLORS[(box.index - 1) % SERIES_COLORS.length]}`
                            : '1.5px dashed rgba(255,255,255,0.45)',
                          background: box.isOpen
                            ? 'rgba(59, 130, 246, 0.22)'
                            : 'rgba(148, 163, 184, 0.26)',
                          pointerEvents: 'none',
                          padding: 6,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 6,
                        }}
                      >
                        <span
                          className="ds-item-pill"
                          style={{
                            background: SERIES_COLORS[(box.index - 1) % SERIES_COLORS.length],
                            fontSize: 11,
                            height: 20,
                            minWidth: 20,
                          }}
                        >
                          {box.index}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: '#FFF',
                            textShadow: '0 1px 3px rgba(0,0,0,0.85)',
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {box.label}
                        </span>
                      </div>
                      );
                    })}

                    {/* Clickable hotspot trigger markers */}
                    {currentHotspots.map((hs: Hotspot) => (
                      <button
                        key={hs.hotspotId}
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: 'trigger-hotspot',
                            hostInstanceId: 'main',
                            hotspotId: hs.hotspotId,
                          })
                        }
                        title={hs.label || '点击触发热区'}
                        style={{
                          position: 'absolute',
                          left: `${hs.rect.x * 100}%`,
                          top: `${hs.rect.y * 100}%`,
                          width: `${hs.rect.width * 100}%`,
                          height: `${hs.rect.height * 100}%`,
                          border: '2px solid #3B82F6',
                          background: 'rgba(59, 130, 246, 0.18)',
                          borderRadius: 6,
                          cursor: 'pointer',
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Next Main Slide + Active Popup Groups Schedule & Dim-Room Controls */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, minWidth: 0 }}>
            <div className="ds-surface ds-presenter-next" style={{ borderRadius: 14, padding: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                下一主页面
              </div>
              {nextScene ? (
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ borderRadius: 6, overflow: 'hidden', background: '#000', flexShrink: 0 }}>
                    <SlideRenderer scene={nextScene} sharedCss={project.sourceStyles?.[nextScene.sourceId]} width={160} height={90} mode="thumbnail" />
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 600, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {nextScene.title}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>已到达主流程末页</div>
              )}
            </div>

            <PresenterSchedule project={project} state={state} dispatch={dispatch} />
          </div>
        </div>
      )}
    </div>
  );
};
