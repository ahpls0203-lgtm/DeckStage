import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  Monitor,
  MonitorOff,
  MonitorCheck,
  Snowflake,
  Undo2,
  TriangleAlert,
  X,
  XCircle,
} from 'lucide-react';
import { compilePopupChrome, computeFitLayout, type DeckProject, type Hotspot, type PopupGroup, type PopupItem } from '@deckstage/project';
import type { PlaybackCommand, RuntimeGroupInstance, StagePlaybackState } from '@deckstage/playback';
import { deckStageIconForTheme } from '../brand.js';
import { PresenterOverview, PresenterThumbnail } from './PresenterOverview.js';
import './presenter.css';
import { stageControls, usePlaybackKeys } from './usePlaybackKeys.js';
import { SlideRenderer } from './SlideRenderer.js';

export interface PresenterViewProps {
  project: DeckProject;
  state: StagePlaybackState;
  dispatch: (cmd: PlaybackCommand) => void;
  onExit: () => void;
  onVerifyOutput?: () => void;
  mediaWarning?: string;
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
function PresenterSchedule({ project, state, dispatch, onVerifyOutput, onRestart, hasPopup }:
  Pick<PresenterViewProps, 'project' | 'state' | 'dispatch' | 'onVerifyOutput'> & { onRestart: () => void; hasPopup: boolean }) {
  const groups = state.activeGroups.filter(g => !g.closing);
  const running = groups.some(g => g.items.some(i => i.pageDueAt !== undefined || i.delayDueAt !== undefined));
  const [, tick] = React.useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [running]);
  const now = Date.now();
  const hold = !stageControls(state).canInteract;
  return <section className="ds-surface ds-presenter-schedule" aria-label="弹窗调度">
    <div className="ds-schedule-heading">
      <strong>弹窗调度 · {groups.length} 组</strong>
      {!state.awaitingRecoveryResume && !state.live?.retryable && <button type="button" className="ds-btn"
        title="从当前主页面重开" disabled={hold} onClick={onRestart}>
        <RotateCcw size={14} /> 重开本页
      </button>}
    </div>
    {!groups.length && <p>{hasPopup ? '点击热区后，可在这里查看出场和翻页进度。' : '本页没有可用的弹窗热区。'}</p>}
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
          {g.paused && !pinned && <b>{state.awaitingRecoveryResume ? '恢复暂停' : '出场暂停'}</b>}
        </div>
        {g.items.map(it => {
          const item = def?.items.find(x => x.itemId === it.itemId);
          const scene = project.scenes[it.sceneId];
          const title = item?.label || scene?.title || '弹窗';
          const pending = it.status === 'waiting' || it.status === 'ready-while-paused';
          return <div key={it.itemId} data-window={it.index} data-status={it.status} className="ds-schedule-window">
            <span className="ds-item-pill" data-series={it.index} style={{ background: SERIES_COLORS[(it.index - 1) % SERIES_COLORS.length] }}>{it.index}</span>
            <span className="ds-schedule-name" title={title}>{title}</span>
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
    {onVerifyOutput && <button type="button" className="ds-btn ds-btn-ghost ds-verify-output"
      onClick={onVerifyOutput}><MonitorCheck size={16} />核对屏幕与声音</button>}
  </section>;
}

type ConfirmAction = 'end' | 'restart';

export function PresenterConfirmation({ action, cancel, confirm }: {
  action: ConfirmAction; cancel: () => void; confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ending = action === 'end';
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('button')?.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="ds-surface ds-presenter-confirm" aria-labelledby="ds-confirm-title"
    aria-describedby="ds-confirm-message" onCancel={event => { event.preventDefault(); cancel(); }}>
    <h2 id="ds-confirm-title">{ending ? '结束放映？' : '重开本页？'}</h2>
    <p id="ds-confirm-message">{ending ? '将停止声音并关闭放映窗口。' : '将关闭本页弹窗，媒体、动画和计时从头开始。'}</p>
    <div>
      <button type="button" className="ds-btn ds-btn-primary" onClick={cancel}>取消</button>
      <button type="button" className="ds-btn ds-btn-danger" onClick={confirm}>
        {ending ? '确认结束' : '确认重开'}
      </button>
    </div>
  </dialog>;
}

export const PresenterView: React.FC<PresenterViewProps> = ({
  project,
  state,
  dispatch,
  onExit,
  onVerifyOutput,
  mediaWarning,
  penTool,
  onChangePenTool,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showOverview, setShowOverview] = useState(false);
  const [confirmation, setConfirmation] = useState<ConfirmAction>();
  const requestEnd = () => setConfirmation('end');
  const closeOverview = () => setShowOverview(false);
  const cancel = () => setConfirmation(undefined);
  usePlaybackKeys(state, dispatch, requestEnd, false, {
    onDismiss: confirmation ? cancel : showOverview ? closeOverview : undefined,
    modal: !!confirmation,
  });
  useEffect(() => {
    window.addEventListener('deckstage-request-end', requestEnd);
    return () => window.removeEventListener('deckstage-request-end', requestEnd);
  }, []);
  const { canNavigate, canInteract, canReturn, holdAction, blackAction, black } = stageControls(state);
  const { live } = state;
  const canRestart = !live?.pending && !live?.closingForNavigation &&
    (live?.fault ? !!live.retryable : state.awaitingRecoveryResume || canInteract);
  const resume = holdAction !== 'stage-hold' && (live?.mode !== 'live' || state.awaitingRecoveryResume);
  const fault = live?.fault || mediaWarning;
  const returnPage = live?.returnSceneId ? project.mainOrder.indexOf(live.returnSceneId) + 1 : 0;
  const restart = () => setConfirmation('restart');
  // 其他窗口已换页或已进入另一轮保护时，不能确认重开新现场。
  useEffect(() => {
    setConfirmation(action => action === 'restart' ? undefined : action);
  }, [live?.epoch, state.currentMainSceneId]);
  const confirm = () => {
    if (confirmation === 'end') onExit();
    else if (confirmation === 'restart' && canRestart) dispatch({ type: 'restart-current-main' });
    cancel();
  };
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [previewBox, setPreviewBox] = useState({ width: 560, height: 315 });

  // 只以当前预览容器测量热区，窗口缩放不改变相对坐标。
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

  return (
    <div className="ds-canvas ds-presenter" data-theme={project.theme}>
      <header className="ds-glass ds-presenter-header">
        <div className="ds-presenter-identity">
          <img src={deckStageIconForTheme(project.theme)} alt="" width={26} height={26} />
          <strong>放映控制</strong>
          <b className="tabular-nums">{currentIdx >= 0 ? currentIdx + 1 : 0} / {mainOrder.length}</b>
          <span title={currentScene?.title}>{currentScene?.title}</span>
        </div>
        {live?.returnSceneId && <button type="button" className="ds-btn ds-btn-primary ds-presenter-return"
          disabled={!canReturn} data-stage-explicit="" onClick={event => {
            if (event.detail <= 1 && canReturn) {
              dispatch({ type: 'stage-return' });
              closeOverview();
            }
          }}>
          <Undo2 size={17} />返回原现场{returnPage > 0 && ' · 第 ' + returnPage + ' 页'}
        </button>}
        <div className="ds-presenter-tools">
          <button type="button" className={`ds-btn ${state.showAudienceHotspotHints ? 'ds-btn-active' : ''}`}
            disabled={!canInteract} onClick={() => dispatch({ type: 'toggle-audience-hints' })}
            aria-label="热区提示" aria-pressed={state.showAudienceHotspotHints} title="在观众屏显隐热区呼吸点 (H)">
            {state.showAudienceHotspotHints ? <Eye size={17} /> : <EyeOff size={17} />}热区提示
          </button>
          <button type="button" className={`ds-btn ${penTool === 'laser' ? 'ds-btn-active' : ''}`}
            disabled={!canInteract} onClick={() => onChangePenTool(penTool === 'laser' ? 'none' : 'laser')}
            aria-label="激光笔" aria-pressed={penTool === 'laser'} title="激光笔">
            <Crosshair size={17} />激光笔
          </button>
          <button type="button" className={`ds-btn ${penTool === 'pen' ? 'ds-btn-active' : ''}`}
            disabled={!canInteract} onClick={() => onChangePenTool(penTool === 'pen' ? 'none' : 'pen')}
            aria-label="画笔" aria-pressed={penTool === 'pen'} title="画笔">
            <Pencil size={17} />画笔
          </button>
          <button type="button" className={`ds-btn ds-presenter-overview-toggle ${showOverview ? 'ds-btn-active' : ''}`}
            onClick={() => setShowOverview(value => !value)} aria-expanded={showOverview}
            aria-label="空间总览" title="空间总览">
            <LayoutGrid size={17} />空间总览
          </button>
          <button type="button" className="ds-btn ds-btn-danger"
            disabled={!canInteract || !state.activeGroups.some(group => !group.closing)}
            onClick={() => dispatch({ type: 'close-all' })} aria-label="关闭全部" title="关闭全部">
            <XCircle size={17} />关闭全部
          </button>
        </div>
        <div className="ds-presenter-protection">
          <button type="button" className={`ds-btn ${resume && !black ? 'ds-btn-primary' : ''}`}
            disabled={!holdAction} data-stage-explicit={resume ? '' : undefined}
            title={black ? '请先撤黑' : state.awaitingRecoveryResume ? '核对后继续放映' : resume ? '继续放映 (F)' : '定格画面并静音 (F)'}
            onClick={event => { if (event.detail <= 1 && holdAction) dispatch({ type: holdAction }); }}>
            {resume ? <Play size={17} /> : <Snowflake size={17} />}{resume ? '继续' : '定格'}
          </button>
          <button type="button" className={`ds-btn ${black ? 'ds-btn-active' : ''}`}
            disabled={!blackAction} data-stage-explicit={black ? '' : undefined}
            title={black ? '撤黑后保持定格 (B)' : '黑屏并静音 (B)'}
            onClick={event => { if (event.detail <= 1 && blackAction) dispatch({ type: blackAction }); }}>
            {black ? <Monitor size={17} /> : <MonitorOff size={17} />}{black ? '撤黑' : '黑屏'}
          </button>
        </div>
        <button type="button" className="ds-btn ds-btn-ghost ds-presenter-end"
          onClick={requestEnd} title="结束放映" aria-label="结束放映">
          <X size={17} />结束放映
        </button>
      </header>
      {(fault || state.awaitingRecoveryResume) && (
        <section className="ds-presenter-notice" data-fault={!!fault}
          role={fault ? 'alert' : 'status'} data-testid={fault ? 'presenter-fault' : 'presenter-recovery-banner'}>
          <div>
            {fault ? <><strong data-testid={mediaWarning ? "live-media-warning" : undefined}><TriangleAlert size={16} />{fault}</strong>
              {mediaWarning && mediaWarning !== fault && <p>{mediaWarning}</p>}</> :
              <><strong>已恢复第 {currentIdx + 1} 页，等待确认</strong>
                <p>{state.recoveryMediaMode === 'fallback-start' ? '旧记录缺少媒体时码，本页媒体将从头播放。' :
                  state.recoveryMediaMode === 'exact' ? '已定位到保存的媒体时码。' : '请核对画面和声音。'}
                  {black ? '请先撤黑，再点「继续」。' : '核对后点「继续」放映。'}</p></>}
          </div>
          <div>
            {live?.retryable && <button type="button" className="ds-btn ds-btn-primary"
              disabled={!!live.pending} onClick={() => dispatch({ type: 'stage-retry' })}>重试</button>}
            {live?.fault && !live.retryable && onVerifyOutput && <button type="button" className="ds-btn ds-btn-primary"
              onClick={onVerifyOutput}>核对设备</button>}
            {(live?.retryable || state.awaitingRecoveryResume) && <button type="button" className="ds-btn"
              disabled={!canRestart} onClick={restart}>重开本页</button>}
          </div>
        </section>
      )}
      {showOverview ? (
        <PresenterOverview project={project} state={state} dispatch={dispatch}
          query={searchQuery} setQuery={setSearchQuery} onClose={closeOverview} />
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
          {/* 主页面预览和按原始比例对齐的热区。 */}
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
                <span title="灰框为弹窗位置，蓝框为热区" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {black ? '撤黑后预览' : '当前观众页'}<span className="ds-presenter-legend">（灰框为弹窗，蓝框为热区）</span>
                </span>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="ds-btn"
                    style={{ height: 40, padding: '0 12px' }}
                    disabled={!canInteract}
                    onClick={() => dispatch({ type: 'nav-home' })}
                  >
                    <Home size={15} /> 首页
                  </button>
                  <button
                    type="button"
                    className="ds-btn"
                    style={{ height: 40, padding: '0 12px' }}
                    disabled={!canNavigate || currentIdx <= 0}
                    onClick={() => dispatch({ type: 'nav-prev' })}
                  >
                    <ChevronLeft size={16} /> 上一页
                  </button>
                  <button
                    type="button"
                    className="ds-btn ds-btn-primary"
                    style={{ height: 40, padding: '0 14px' }}
                    disabled={!canNavigate || currentIdx < 0 || currentIdx >= mainOrder.length - 1}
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

                    {/* 弹窗灰框与实际外形保持一致。 */}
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
                          boxShadow: 'inset 0 0 0 1px rgba(5,5,7,.45)',
                          overflow: 'hidden',
                          padding: 6,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 4,
                        }}
                      >
                        <span className="ds-item-pill" data-series={box.index}
                          style={{ background: SERIES_COLORS[(box.index - 1) % SERIES_COLORS.length] }}>
                          {box.index}
                        </span>
                        <span className="ds-preview-label">{box.label}</span>
                      </div>
                      );
                    })}

                    {currentHotspots.map((hs: Hotspot) => (
                      <button
                        key={hs.hotspotId}
                        disabled={!canInteract}
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: 'trigger-hotspot',
                            hostInstanceId: 'main',
                            hotspotId: hs.hotspotId,
                          })
                        }
                        title={hs.label || '点击触发热区'}
                        aria-label={hs.label || (hs.action.type === 'popup-group' && project.popupGroups[hs.action.groupId]?.name) || '点击触发热区'}
                        style={{
                          position: 'absolute',
                          left: `${hs.rect.x * 100}%`,
                          top: `${hs.rect.y * 100}%`,
                          width: `${hs.rect.width * 100}%`,
                          height: `${hs.rect.height * 100}%`,
                          border: '2px solid #3B82F6',
                          background: 'rgba(59, 130, 246, 0.18)',
                          borderRadius: 6,
                          cursor: canInteract ? 'pointer' : 'not-allowed',
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 下一页及各弹窗出场、内页翻页计时。 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, minWidth: 0 }}>
            <div className="ds-surface ds-presenter-next" style={{ borderRadius: 14, padding: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                下一主页面{nextScene && <span className="ds-next-number"> · 第 {currentIdx + 2} 页</span>}
              </div>
              {nextScene ? (
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <PresenterThumbnail scene={nextScene} project={project} />
                  <div className="ds-next-title" title={nextScene.title}>{nextScene.title}</div>
                </div>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>已到达主流程末页</div>
              )}
            </div>

            <PresenterSchedule project={project} state={state} dispatch={dispatch}
              onRestart={restart} hasPopup={previewPopupBoxes.length > 0} onVerifyOutput={onVerifyOutput} />
          </div>
        </div>
      )}
      {confirmation && <PresenterConfirmation key={confirmation} action={confirmation} cancel={cancel} confirm={confirm} />}
    </div>
  );
};
