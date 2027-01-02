import { usePlaybackKeys } from './usePlaybackKeys.js';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AnimatePresence } from 'motion/react';
import { StageMotion, StageMotionPhase } from './StageMotion.js';
import { X } from 'lucide-react';
import {
  compilePopupChrome,
  computeFitLayout,
  normalizedToPixelRect,
  popupNavRect,
  soundForPage,
  type DeckProject,
  type EnterEffect,
  type ExitEffect,
  type Hotspot,
  type MainTransition,
  type MediaPlaybackRecoveryState,
  type PopupItem,
} from '@deckstage/project';
import type {
  PlaybackCommand,
  RuntimeGroupInstance,
  StagePlaybackState,
} from '@deckstage/playback';
import { PopupChrome } from './PopupChrome.js';
import { SlideRenderer } from './SlideRenderer.js';
import { StageRuntime, popupLayer, stageLocation } from '../runtime/stage-runtime.js';
import { useStageReports } from './useStageReports.js';
import { StageErrorBoundary } from './StageErrorBoundary.js';

export interface AudienceStageProps {
  project: DeckProject;
  state: StagePlaybackState;
  dispatch: (cmd: PlaybackCommand) => void;
  onReportMediaStates?: (states: Record<string, MediaPlaybackRecoveryState>) => void;
  /** 旧宿主的兼容入口，仅在明确确认结束后执行。 */
  onEscapeAtRoot?: () => void;
  onConfirmEnd?: () => void;
  onVerifyOutput?: () => void;
  penTool?: 'none' | 'laser' | 'pen';
  embedded?: boolean;
  gpuHardwareCompositing?: boolean;
}

const POPUP_ENTER_TRANSITION = {
  duration: 0.26,
  ease: [0.22, 1, 0.36, 1] as const,
};

function getEnterVariants(
  effect: EnterEffect | ExitEffect,
  originRect: { x: number; y: number; width: number; height: number } | undefined,
  targetRect: { x: number; y: number; width: number; height: number }
) {
  if (effect === 'none') {
    return {
      initial: { opacity: 1, scale: 1, x: 0, y: 0 },
      animate: { opacity: 1, scale: 1, x: 0, y: 0 },
      exit: { opacity: 0 },
    };
  }
  if (effect === 'fade') {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
    };
  }
  if (effect === 'bottom-sheet') {
    return {
      initial: { opacity: 0, y: 64, scale: 0.985 },
      animate: { opacity: 1, y: 0, scale: 1 },
      exit: { opacity: 0, y: 48, scale: 0.985 },
    };
  }
  if (effect === 'side-drawer') {
    return {
      initial: { opacity: 0, x: 76, scale: 0.985 },
      animate: { opacity: 1, x: 0, scale: 1 },
      exit: { opacity: 0, x: 64, scale: 0.985 },
    };
  }
  if (effect === 'glass-reveal') {
    return {
      initial: { opacity: 0, scale: 0.94, y: 8 },
      animate: { opacity: 1, scale: 1, y: 0 },
      exit: { opacity: 0, scale: 0.96, y: 4 },
    };
  }
  if (originRect && targetRect.width > 0 && targetRect.height > 0) {
    const ox = originRect.x + originRect.width / 2;
    const oy = originRect.y + originRect.height / 2;
    const tx = targetRect.x + targetRect.width / 2;
    const ty = targetRect.y + targetRect.height / 2;
    const initScale = Math.max(0.22, Math.min(0.86, originRect.width / targetRect.width));
    return {
      initial: { opacity: 0.15, x: ox - tx, y: oy - ty, scale: initScale },
      animate: { opacity: 1, x: 0, y: 0, scale: 1 },
      exit: { opacity: 0, x: (ox - tx) * 0.65, y: (oy - ty) * 0.65, scale: initScale },
    };
  }
  return {
    initial: { opacity: 0, scale: 0.92 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.94 },
  };
}

function getSlideTransitionSpec(transition: MainTransition, direction: 1 | -1) {
  const ease = [0.22, 1, 0.36, 1] as const;
  switch (transition) {
    case 'none':
      return {
        incomingInitial: { opacity: 1 },
        incomingAnimate: { opacity: 1 },
        outgoingInitial: { opacity: 1 },
        outgoingAnimate: { opacity: 1 },
        duration: 0,
        ease,
      };
    case 'push':
      return {
        incomingInitial: { x: direction > 0 ? '100%' : '-100%', opacity: 1 },
        incomingAnimate: { x: '0%', opacity: 1 },
        outgoingInitial: { x: '0%', opacity: 1 },
        outgoingAnimate: { x: direction > 0 ? '-100%' : '100%', opacity: 1 },
        duration: 0.34,
        ease,
      };
    case 'cover':
      return {
        incomingInitial: { x: direction > 0 ? '100%' : '-100%', opacity: 1 },
        incomingAnimate: { x: '0%', opacity: 1 },
        outgoingInitial: { opacity: 1, scale: 1 },
        outgoingAnimate: { opacity: 0.92, scale: 0.985 },
        duration: 0.34,
        ease,
      };
    case 'wipe':
      return {
        incomingInitial: {
          clipPath: direction > 0 ? 'inset(0 0 0 100%)' : 'inset(0 100% 0 0)',
          opacity: 1,
        },
        incomingAnimate: {
          clipPath: 'inset(0 0% 0 0%)',
          opacity: 1,
        },
        outgoingInitial: { opacity: 1 },
        outgoingAnimate: { opacity: 1 },
        duration: 0.36,
        ease,
      };
    case 'depth-zoom':
      return {
        incomingInitial: { opacity: 0, scale: direction > 0 ? 0.94 : 1.05 },
        incomingAnimate: { opacity: 1, scale: 1 },
        outgoingInitial: { opacity: 1, scale: 1 },
        outgoingAnimate: { opacity: 1, scale: direction > 0 ? 1.04 : 0.95 },
        duration: 0.32,
        ease,
      };
    case 'blur-dissolve':
      return {
        incomingInitial: { opacity: 0, filter: 'blur(8px)', scale: 1.015 },
        incomingAnimate: { opacity: 1, filter: 'blur(0px)', scale: 1 },
        outgoingInitial: { opacity: 1, filter: 'blur(0px)' },
        outgoingAnimate: { opacity: 1, filter: 'blur(4px)' },
        duration: 0.34,
        ease,
      };
    case 'fade':
    default:
      return {
        incomingInitial: { opacity: 0 },
        incomingAnimate: { opacity: 1 },
        outgoingInitial: { opacity: 1 },
        outgoingAnimate: { opacity: 1 },
        duration: 0.28,
        ease,
      };
  }
}

interface SceneSlot {
  id: string;
  state: StagePlaybackState;
  runtime: StageRuntime;
  generation: number;
  rebuiltAt?: number;
}

interface SceneProps extends AudienceStageProps {
  runtime: StageRuntime;
  viewport: { width: number; height: number };
  active: boolean;
  held: boolean;
  prepared: boolean;
  reveal: () => void;
  rebuild?: () => void;
  failure: (reason: string) => void;
}

// 保留插入顺序，返回时不移动原主线节点。备用重建只在原实例确实失效时进行一次。
export const AudienceStage: React.FC<AudienceStageProps> = props => {
  const { state, embedded, onConfirmEnd, onEscapeAtRoot, onVerifyOutput } = props;
  const live = state.live;
  const id = live?.instanceId ?? 'main';
  const pending = live?.pending;
  const epoch = live?.epoch ?? 0;
  const key = `${id}:${epoch}:${pending ?? ''}`;
  const [prepared, setPrepared] = useState('');
  const [replacement, setReplacement] = useState('');
  const [blocked, setBlocked] = useState('');
  const [confirming, setConfirming] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 1280, height: 720 });
  // 当前层和暂存层共用同一输出容器。原生改窗要在首个动画帧之前同步更新，
  // 嵌入试演等仅容器变化的场合仍由观察器跟进，两条路径按实际尺寸去重。
  useLayoutEffect(() => {
    const el = outputRef.current;
    if (!el) return;
    const measure = () => ({ width: el.clientWidth || 1280, height: el.clientHeight || 720 });
    let last = measure();
    setViewport(last);
    const syncSize = () => {
      const size = measure();
      if (size.width === last.width && size.height === last.height) return;
      last = size;
      flushSync(() => setViewport(size));
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    window.addEventListener('resize', syncSize);
    return () => {
      window.removeEventListener('resize', syncSize);
      ro.disconnect();
    };
  }, []);
  const finish = onConfirmEnd ?? onEscapeAtRoot;
  const requestEnd = finish && !embedded ? () => setConfirming(true) : undefined;
  const slotsRef = useRef<SceneSlot[]>([]);
  const primary = useRef(live?.returnSceneId ? null : id);
  const previous = useRef(id);
  const latest = useRef(props);
  latest.current = props;
  const preparing = pending === 'sending' || pending === 'returning' || pending === 'restoring';
  const last = preparing && prepared !== key ? previous.current : id;
  const slots = slotsRef.current.filter(slot => slot.id === id || slot.id === last ||
    (live?.returnSceneId && slot.id === primary.current));
  const at = slots.findIndex(slot => slot.id === id);
  const old = slots[at];
  const replace = pending === 'restoring' || replacement === key;
  const front: SceneSlot = old && (!replace || old.rebuiltAt === epoch)
    ? { ...old, state }
    : { id, state, runtime: new StageRuntime(), generation: (old?.generation ?? 0) + 1,
        rebuiltAt: replace ? epoch : undefined };
  if (at < 0) slots.push(front);
  else slots[at] = front;
  useLayoutEffect(() => {
    slotsRef.current = slots;
    if (!live?.returnSceneId) primary.current = id;
    if (!preparing) previous.current = id;
  });
  const identify = (cmd: PlaybackCommand) => {
    props.dispatch(live ? { epoch, instanceId: id, ...cmd } : cmd);
  };
  usePlaybackKeys(state, identify, requestEnd, Boolean(embedded || confirming));
  useEffect(() => {
    if (embedded || !finish) return;
    const request = () => setConfirming(true);
    const cancel = (event: KeyboardEvent) => {
      if (confirming && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setConfirming(false);
      }
    };
    window.addEventListener('deckstage-request-end', request);
    window.addEventListener('keydown', cancel, true);
    return () => {
      window.removeEventListener('deckstage-request-end', request);
      window.removeEventListener('keydown', cancel, true);
    };
  }, [embedded, finish, confirming]);

  const protectedOutput = Boolean(state.awaitingRecoveryResume || live?.fault ||
    (live && live.mode !== 'live') || pending || blocked === key);
  const fail = (reason: string) => {
    if (!live || latest.current.state.live?.epoch !== epoch ||
        latest.current.state.live?.instanceId !== id || blocked === key) return;
    front.runtime.silence();
    setBlocked(key);
    props.dispatch({ type: 'stage-failed', epoch, instanceId: id, reason });
  };
  const canRecover = !embedded && !confirming && !pending && Boolean(finish || onVerifyOutput);
  const recoveryAction = live?.retryable && live.fault
    ? { label: '重试', run: () => identify({ type: 'stage-retry' }) }
    : live?.fault && onVerifyOutput
      ? { label: '核对输出', run: onVerifyOutput }
      : !live?.fault && state.awaitingRecoveryResume && live?.mode !== 'black'
        ? { label: '继续', run: () => identify({ type: 'resume-from-recovery' }) }
        : undefined;
  const black = live?.mode === 'black' || blocked === key ||
    (preparing && last === id && prepared !== key);
  const viewStyle: React.CSSProperties = { position: 'absolute', inset: 0, background: '#000' };

  return (
    <div ref={outputRef} style={{ position: 'relative', width: '100%', height: '100%', background: '#000', overflow: 'hidden' }}
      data-stage-output={black ? 'black' : live?.mode ?? 'live'}>
      {slots.map(slot => {
        const active = slot.id === id;
        const visible = !black && slot.id === last;
        const inert = !active || !visible || protectedOutput || confirming;
        return (
          <div key={`${slot.id}:${slot.generation}`} data-stage-view={active ? 'active' : 'retained'}
            {...(inert ? { inert: '' } : {})} aria-hidden={!visible || undefined}
            style={{ ...viewStyle, zIndex: visible ? 1 : 0, opacity: visible ? 1 : 0,
              pointerEvents: inert ? 'none' : 'auto' }}>
            <StageErrorBoundary publicOutput resetKey={slot.state.currentMainSceneId ?? ''}
              onStageFailure={active ? () => fail('观众画面渲染失败') : undefined}>
              <AudienceScene {...props} state={slot.state} active={active} runtime={slot.runtime} viewport={viewport}
                held={!active || protectedOutput} prepared={active && prepared === key}
                dispatch={cmd => {
                  if (!active || latest.current.state.live?.epoch !== live?.epoch ||
                      latest.current.state.live?.instanceId !== live?.instanceId) return;
                  if (cmd.type === 'media-failed' && live) {
                    const group = state.activeGroups.find(g => g.runtimeInstanceId === cmd.runtimeInstanceId);
                    const item = group?.items.find(it => it.itemId === cmd.itemId);
                    const layer = group && item ? popupLayer(group.runtimeInstanceId, item.itemId,
                      item.pages.length > 1 ? item.pages[item.activePageIndex]?.pageId : undefined) : 'main';
                    fail(stageLocation(props.project, state, layer, cmd.mediaSlotId) + ' · 播放失败');
                    return;
                  }
                  if (!protectedOutput || cmd.type.startsWith('stage-')) identify(cmd);
                }}
                reveal={() => setPrepared(key)}
                failure={fail}
                rebuild={active && old && front.rebuiltAt !== epoch ? () => {
                  setPrepared('');
                  setReplacement(key);
                } : undefined}
              />
            </StageErrorBoundary>
          </div>
        );
      })}
      {black && <div data-stage-black aria-hidden="true" style={{ ...viewStyle, zIndex: 2 }} />}
      {canRecover && recoveryAction && (
        <button type="button" data-stage-explicit className="ds-btn" style={{ position: 'absolute', right: 20, bottom: 20, zIndex: 3 }}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
          }}
          onClick={recoveryAction.run}>{recoveryAction.label}</button>
      )}
      {finish && confirming && (
        <div role="alertdialog" aria-modal="true" aria-label="结束放映"
          style={{ ...viewStyle, zIndex: 5, background: 'rgba(0,0,0,.65)', display: 'flex',
            justifyContent: 'center', alignItems: 'center', gap: 12 }}>
          <button type="button" className="ds-btn" autoFocus onClick={() => setConfirming(false)}>取消</button>
          <button type="button" className="ds-btn" onClick={() => {
            front.runtime.silence();
            setConfirming(false);
            finish();
          }}>结束放映</button>
        </div>
      )}
    </div>
  );
};

const AudienceScene: React.FC<SceneProps> = ({
  project,
  state,
  dispatch,
  onReportMediaStates,
  runtime,
  viewport,
  active,
  held,
  prepared,
  reveal,
  rebuild,
  failure,
  penTool = 'none',
  embedded = false,
  gpuHardwareCompositing = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const penCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const mediaStatesMapRef = useRef<Record<string, MediaPlaybackRecoveryState>>({});
  const onReportMediaStatesRef = useRef(onReportMediaStates);
  onReportMediaStatesRef.current = active && !held ? onReportMediaStates : undefined;
  const prevMainSceneForMediaRef = useRef<string | null>(state.currentMainSceneId);

  const handleMediaStateReport = (mediaKey: string, mediaState: MediaPlaybackRecoveryState) => {
    mediaStatesMapRef.current[mediaKey] = mediaState;
    onReportMediaStatesRef.current?.({ ...mediaStatesMapRef.current });
  };

  useEffect(() => {
    if (prevMainSceneForMediaRef.current !== state.currentMainSceneId) {
      prevMainSceneForMediaRef.current = state.currentMainSceneId;
      for (const key of Object.keys(mediaStatesMapRef.current)) {
        if (key.startsWith('main:')) {
          delete mediaStatesMapRef.current[key];
        }
      }
    }
  }, [state.currentMainSceneId]);

  useEffect(() => {
    if (embedded || !active) return;
    const flush = () => {
      if (Object.keys(mediaStatesMapRef.current).length > 0) {
        onReportMediaStatesRef.current?.({ ...mediaStatesMapRef.current });
      }
    };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [embedded, active]);

  // Pre-warm images for adjacent slides
  useEffect(() => {
    if (!active || !state.currentMainSceneId || typeof Image === 'undefined') return;
    const idx = project.mainOrder.indexOf(state.currentMainSceneId);
    if (idx < 0) return;
    const neighborIds = [project.mainOrder[idx + 1], project.mainOrder[idx - 1]].filter(
      (id): id is string => Boolean(id)
    );
    const urls = new Set<string>();
    const imgSrcRegex = /<img[^>]+src=["']([^"']+)["']/gi;
    for (const nid of neighborIds) {
      const sc = project.scenes[nid];
      if (!sc?.html) continue;
      let match: RegExpExecArray | null;
      while ((match = imgSrcRegex.exec(sc.html)) !== null) {
        if (match[1] && !match[1].startsWith('data:image/svg')) {
          urls.add(match[1]);
        }
      }
    }
    for (const url of urls) {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    }
  }, [state.currentMainSceneId, project.mainOrder, project.scenes]);

  const markInk = useStageReports({ active, samplePeriodically: !embedded, project, state, runtime,
    surface: containerRef, ink: penCanvasRef, dispatch, reveal, rebuild, failure });
  useLayoutEffect(() => {
    if (!held) return;
    drawingRef.current = false;
    runtime.silence();
  }, [held, runtime]);

  const mainScene = state.currentMainSceneId ? project.scenes[state.currentMainSceneId] : null;
  const stageLayout = useMemo(() => {
    const sw = mainScene?.width ?? 1280;
    const sh = mainScene?.height ?? 720;
    return computeFitLayout(viewport.width, viewport.height, sw, sh, 'contain');
  }, [viewport.width, viewport.height, mainScene?.width, mainScene?.height]);

  const stageRect = stageLayout.contentRect;
  const pausedSet = useMemo(() => new Set(state.pausedVideoLayers), [state.pausedVideoLayers]);

  const navigating = active && state.live?.pending === 'navigate';
  const phase = navigating ? (prepared ? 'play' : 'prepare')
    : active && held && state.live?.pending ? 'settle' : held ? 'hold' : 'play';

  const activeMainTransition: MainTransition =
    mainScene?.transition && mainScene.transition !== 'inherit'
      ? mainScene.transition
      : project.mainTransition;

  const preparingTx = useRef<number>();
  const [slideTx, setSlideTx] = useState<{
    currentSceneId: string | null;
    outgoingSceneId: string | null;
    reversed: boolean;
    settled?: boolean;
    txKey: number;
    transition: MainTransition;
    direction: 1 | -1;
  }>(() => ({
    currentSceneId: mainScene?.sceneId ?? null,
    outgoingSceneId: null,
    reversed: false,
    txKey: state.mainTransitionKey,
    transition: 'none',
    direction: 1,
  }));

  let activeTx = slideTx;
  if (mainScene && slideTx.currentSceneId !== mainScene.sceneId) {
    const prevId =
      slideTx.currentSceneId && project.scenes[slideTx.currentSceneId]
        ? slideTx.currentSceneId
        : null;
    // 立即反向时沿原来的两层退回，保持绘制顺序，避免移动视频 DOM 导致浏览器中断播放。
    const returning = slideTx.outgoingSceneId === mainScene.sceneId;
    // 新页仍在准备时撤回，不能把尚未核准的隐藏页突然露在原页上。
    const unrevealed = returning && preparingTx.current === slideTx.txKey;
    const nextTx = {
      reversed: returning && !slideTx.reversed,
      currentSceneId: mainScene.sceneId,
      outgoingSceneId: unrevealed || (activeMainTransition === 'none' && !navigating) ? null : prevId,
      txKey: state.mainTransitionKey,
      transition: returning ? slideTx.transition : activeMainTransition,
      direction: returning ? slideTx.direction : (state.mainTransitionDirection ?? 1) as 1 | -1,
    };
    activeTx = nextTx;
    setSlideTx(nextTx);
  }

  const transitionSpec = getSlideTransitionSpec(activeTx.transition, activeTx.direction);
  const outgoingScene =
    activeTx.outgoingSceneId && activeTx.outgoingSceneId !== mainScene?.sceneId
      ? project.scenes[activeTx.outgoingSceneId] ?? null
      : null;

  const reversed = !!outgoingScene && activeTx.reversed;
  const slides = reversed ? [mainScene, outgoingScene] : [outgoingScene, mainScene];
  const retain = navigating && state.retainOutgoingSceneId === activeTx.outgoingSceneId;
  const finishTransition = () => {
    setSlideTx(prev => {
      if (prev.txKey !== activeTx.txKey || !prev.outgoingSceneId) return prev;
      if (retain) return prev.settled ? prev : { ...prev, settled: true };
      return { ...prev, outgoingSceneId: null, reversed: false };
    });
  };

  // 首跳完成后，仅反向待办保留静音原层。失焦、接管和保护都同步释放不再需要的层。
  useLayoutEffect(() => {
    preparingTx.current = phase === 'prepare' ? activeTx.txKey : undefined;
    if (!activeTx.outgoingSceneId) return;
    if ((activeTx.settled && !retain) || (held && !navigating && active && !state.live?.pending)) finishTransition();
    else if (activeTx.transition === 'none' && phase === 'play') finishTransition();
  }, [activeTx.outgoingSceneId, activeTx.txKey, activeTx.settled, held, navigating, phase, retain]);

  const hotspotsForScene = (sceneId: string, multi = false): Hotspot[] =>
    Object.values(project.hotspots).filter(h => h.hostSceneId === sceneId && !h.disabled && (multi || !h.autoPopupNavGroupId));

  const handleHotspotClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    hostInstanceId: string,
    hs: Hotspot
  ) => {
    e.stopPropagation();
    const box = e.currentTarget.getBoundingClientRect();
    const stageEl = containerRef.current?.getBoundingClientRect();
    const originRect = stageEl
      ? {
          x: box.left - stageEl.left - stageRect.x,
          y: box.top - stageEl.top - stageRect.y,
          width: box.width,
          height: box.height,
        }
      : undefined;
    dispatch({
      type: 'trigger-hotspot',
      hostInstanceId,
      hotspotId: hs.hotspotId,
      originRect,
    });
  };

  const glassGroupIndex = state.topmostGlassGroupId
    ? state.activeGroups.findIndex((g) => g.runtimeInstanceId === state.topmostGlassGroupId)
    : -1;

  const { concurrentVideos, totalFrostedCards } = useMemo(() => {
    let vids = mainScene ? mainScene.mediaSlots.filter((m) => m.kind === 'video').length : 0;
    let frosted = 0;
    for (const grp of state.activeGroups) {
      const def = project.popupGroups[grp.groupId];
      if (!def) continue;
      for (const st of grp.items) {
        if (st.status !== 'visible') continue;
        const itemDef = def.items.find((d) => d.itemId === st.itemId);
        if (!itemDef) continue;
        if (itemDef.surface?.mode === 'frosted-glass') frosted++;
        const activePage = st.pages[st.activePageIndex];
        const scId = activePage?.sceneId ?? itemDef.sceneId;
        const sc = scId ? project.scenes[scId] : undefined;
        if (sc) vids += sc.mediaSlots.filter((m) => m.kind === 'video').length;
      }
    }
    return { concurrentVideos: vids, totalFrostedCards: frosted };
  }, [mainScene, state.activeGroups, project.popupGroups, project.scenes]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (held) return;
    if (penTool === 'laser') {
      const bounds = e.currentTarget.getBoundingClientRect();
      dispatch({
        type: 'set-laser',
        point: {
          x: (e.clientX - bounds.left) / bounds.width,
          y: (e.clientY - bounds.top) / bounds.height,
        },
      });
    } else if (penTool === 'pen' && drawingRef.current && penCanvasRef.current) {
      const canvas = penCanvasRef.current;
      const bounds = canvas.getBoundingClientRect();
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.lineTo((e.clientX - bounds.left) * canvas.width / bounds.width,
          (e.clientY - bounds.top) * canvas.height / bounds.height);
        markInk();
        ctx.stroke();
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (held || penTool !== 'pen' || !penCanvasRef.current) return;
    drawingRef.current = true;
    const canvas = penCanvasRef.current;
    const bounds = canvas.getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.strokeStyle = '#F87171';
      ctx.lineWidth = 3 * canvas.width / bounds.width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo((e.clientX - bounds.left) * canvas.width / bounds.width,
        (e.clientY - bounds.top) * canvas.height / bounds.height);
    }
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  return (
    <StageMotionPhase.Provider value={phase}>
    <div
      ref={containerRef}
      data-stage-frozen={held || undefined}
      data-stage-still={held && !navigating || undefined}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: '#000000',
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* 回滚只复位核准主页面的转场容器。推移到一半时卸掉另一层，不能留下半页黑边。 */}
      <style>{`
        [data-stage-frozen] *, [data-stage-frozen] *::before, [data-stage-frozen] *::after {
          animation-play-state: paused !important;
        }
        [data-stage-still] [data-slide-slot="incoming"] {
          transform: none !important; clip-path: none !important; filter: none !important; opacity: 1 !important;
        }
        [data-stage-still] [data-slide-slot="outgoing"] { visibility: hidden !important; }
      `}</style>
      {/* Active Stage Canvas */}
      <div
        style={{
          position: 'absolute',
          left: stageRect.x,
          top: stageRect.y,
          width: stageRect.width,
          height: stageRect.height,
          overflow: 'hidden',
          background: '#000000',
        }}
      >
        {/* 页身份固定，进出场只换角色。保留同一个播放器、已提交帧和动效时钟。 */}
        {slides.map(scene => {
          if (!scene) return null;
          const leaving = scene === outgoingScene;
          const top = reversed ? leaving : !leaving;
          const target = top
            ? (reversed ? transitionSpec.incomingInitial : transitionSpec.incomingAnimate)
            : (reversed ? transitionSpec.outgoingInitial : transitionSpec.outgoingAnimate);
          return (
            <StageMotion
              key={scene.sceneId}
              data-slide-slot={leaving ? (activeTx.settled ? 'retained' : 'outgoing') : 'incoming'}
              aria-hidden={leaving || undefined}
              initial={outgoingScene && top && !reversed ? transitionSpec.incomingInitial : false}
              animate={target}
              transition={{ duration: outgoingScene ? transitionSpec.duration : 0, ease: transitionSpec.ease }}
              onAnimationComplete={outgoingScene && top ? finishTransition : undefined}
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: top ? 2 : 1,
                visibility: (leaving && activeTx.settled) || (phase === 'prepare' && !leaving && outgoingScene && !reversed)
                  ? 'hidden' : undefined,
                pointerEvents: leaving || glassGroupIndex >= 0 ? 'none' : 'auto',
                willChange: leaving ? 'transform, opacity, filter' : 'transform, opacity, clip-path, filter',
              }}
            >
              <StageErrorBoundary publicOutput resetKey={scene.sceneId}
                onStageFailure={leaving || !active ? undefined : () => failure('主页面渲染失败')}>
                <SlideRenderer
                  scene={soundForPage(scene, scene.mediaSound)}
                  sharedCss={project.sourceStyles?.[scene.sourceId]}
                  width={stageRect.width}
                  height={stageRect.height}
                  fitMode="contain"
                  mode="live"
                  mediaLayerKey="main"
                  stageRuntime={runtime}
                  restoredAnimationStates={state.restoredAnimationStates}
                  onMediaFailed={leaving ? undefined : (mediaSlotId, recovered) => dispatch({
                    type: recovered ? 'media-recovered' : 'media-failed',
                    runtimeInstanceId: 'main', itemId: scene.sceneId, mediaRunId: scene.sceneId,
                    pageTransitionKey: state.mainTransitionKey, mediaSlotId,
                  })}
                  restoredMediaStates={state.restoredMediaStates}
                  onMediaStateReport={leaving ? undefined : handleMediaStateReport}
                  videosPaused={held || leaving || pausedSet.has('main')}
                />
              </StageErrorBoundary>
              {!leaving && hotspotsForScene(scene.sceneId).map((hs) => {
                const px = normalizedToPixelRect(hs.rect, stageRect.width, stageRect.height);
                return (
                  <button
                    key={hs.hotspotId}
                    type="button"
                    className="ds-audience-hotspot"
                    title={hs.label || '点击交互'}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => handleHotspotClick(e, 'main', hs)}
                    style={{
                      left: px.x,
                      top: px.y,
                      width: px.width,
                      height: px.height,
                    }}
                  >
                    {state.showAudienceHotspotHints && <span className="ds-hotspot-pulse-dot" />}
                  </button>
                );
              })}
            </StageMotion>
          );
        })}

        {/* Active Popup Groups */}
        {(() => {
          let globalFrostedOrdinal = 0;
          const anyFrostedCardOnStage = totalFrostedCards > 0;
          return state.activeGroups.map((group: RuntimeGroupInstance, gIdx: number) => {
            const groupDef = project.popupGroups[group.groupId];
            if (!groupDef) return null;

            const visibleItems = group.items.filter(
              (st) => st.status === 'visible' || st.status === 'exiting'
            );
            // 只调同组层级，保持媒体节点的挂载顺序，不让多次置顶越过下钻组。
            const layers = [...visibleItems].sort((a,b) => a.zOrder - b.zOrder);
            if (visibleItems.length === 0) return null;

            const hasGlass = visibleItems.some((st) => {
              const def = groupDef.items.find((d) => d.itemId === st.itemId);
              return def?.backgroundMode === 'glass';
            });
            const maxGlassIntensity = visibleItems.reduce((acc, st) => {
              const def = groupDef.items.find((d) => d.itemId === st.itemId);
              return def?.backgroundMode === 'glass' ? Math.max(acc, def.glassIntensity) : acc;
            }, 0.65);

            const blockedByHigherGlass = glassGroupIndex > gIdx;
            const zBase = 100 + gIdx * 20;
            const allowFullScreenBlur = gpuHardwareCompositing && !anyFrostedCardOnStage;
            const pinnedWindowIndex = group.pinnedItemId
              ? group.items.findIndex((i) => i.itemId === group.pinnedItemId)
              : -1;

            return (
              <React.Fragment key={group.runtimeInstanceId}>
                {hasGlass && (
                  <StageMotion
                    initial={{ opacity: 0 }}
                    animate={{ opacity: group.closing ? 0 : 1 }}
                    transition={{ duration: 0.22 }}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      zIndex: zBase,
                      background: `rgba(8, 10, 14, ${(anyFrostedCardOnStage ? 0.18 : 0.25 + maxGlassIntensity * 0.35).toFixed(2)})`,
                      backdropFilter:
                        allowFullScreenBlur && !group.closing
                          ? `blur(${Math.round(8 + maxGlassIntensity * 12)}px)`
                          : 'none',
                      WebkitBackdropFilter:
                        allowFullScreenBlur && !group.closing
                          ? `blur(${Math.round(8 + maxGlassIntensity * 12)}px)`
                          : 'none',
                      pointerEvents: 'auto',
                    }}
                  />
                )}

                {visibleItems.map((itemState) => {
                  const itemDef: PopupItem | undefined = groupDef.items.find(
                    (d) => d.itemId === itemState.itemId
                  );
                  if (!itemDef) return null;
                  const activePage = itemState.pages[itemState.activePageIndex];
                  const activeSceneId = activePage?.sceneId ?? itemDef.sceneId;
                  if (!activeSceneId) return null;
                  const itemScene = project.scenes[activeSceneId];
                  if (!itemScene) return null;

                  const rawBoxPx = normalizedToPixelRect(
                    itemDef.stageRect,
                    stageRect.width,
                    stageRect.height
                  );
                  // Zero-Gap Rounded Border Fit (Option A): in contain mode, hug the exact rendered contentRect
                  let boxPx = rawBoxPx;
                  if (itemDef.fitMode === 'contain') {
                    const fit = computeFitLayout(
                      rawBoxPx.width,
                      rawBoxPx.height,
                      itemScene.width,
                      itemScene.height,
                      'contain'
                    );
                    boxPx = {
                      x: rawBoxPx.x + fit.contentRect.x,
                      y: rawBoxPx.y + fit.contentRect.y,
                      width: fit.contentRect.width,
                      height: fit.contentRect.height,
                    };
                  }

                  const cardIndex =
                    itemDef.surface?.mode === 'frosted-glass' ? globalFrostedOrdinal++ : 0;
                  const chrome = compilePopupChrome(itemDef, boxPx.width, boxPx.height, itemScene.plate, {
                    stageWidth: stageRect.width,
                    concurrentVideos,
                    frostedCardCount: totalFrostedCards,
                    cardIndex,
                    gpuHardwareCompositing,
                  });
                  const enterVariants = getEnterVariants(itemDef.enterEffect, group.originRect, boxPx);
                  const exitVariants = getEnterVariants(itemDef.exitEffect, group.originRect, boxPx);
                  const instanceLayerKey = `${group.runtimeInstanceId}:${itemDef.itemId}`;
                  const multi = itemState.pages.length > 1;
                  const itemHotspots = hotspotsForScene(itemScene.sceneId, multi);
                  // 旧工程可能没有编辑器自动生成的角落热区，仅在这次多页放映中补齐。
                  const corners = multi ? (['nav-prev','nav-next'] as const)
                    .filter(type => !itemHotspots.some(h => h.action.type === type)) : [];
                  const contentLayout = computeFitLayout(
                    boxPx.width,
                    boxPx.height,
                    itemScene.width,
                    itemScene.height,
                    itemDef.fitMode
                  );
                  const isExiting = itemState.status === 'exiting';
                  const itemIndexInGroup = group.items.findIndex((i) => i.itemId === itemState.itemId);
                  const pageTxSpec = getSlideTransitionSpec(
                    itemDef.pageTransition ?? 'fade',
                    itemState.pageTransitionDirection ?? 1
                  );

                  return (
                    <PopupChrome
                      key={instanceLayerKey}
                      chrome={chrome}
                      left={boxPx.x}
                      top={boxPx.y}
                      width={boxPx.width}
                      height={boxPx.height}
                      zIndex={zBase + 2 + layers.indexOf(itemState)}
                      exiting={isExiting}
                      blocked={blockedByHigherGlass}
                      initialMotion={enterVariants.initial}
                      animateMotion={
                        isExiting
                          ? {
                              ...exitVariants.exit,
                              transition: {
                                duration: itemDef.exitEffect === 'none' ? 0.01 : 0.22,
                                ease: [0.4, 0, 1, 1],
                                delay: (itemState.exitDelayMs ?? 0) / 1000,
                              },
                            }
                          : enterVariants.animate
                      }
                      transition={
                        itemDef.enterEffect === 'none'
                          ? { duration: 0.01 }
                          : POPUP_ENTER_TRANSITION
                      }
                      windowCount={group.items.length}
                      activeWindowIndex={itemIndexInGroup}
                      pinnedWindowIndex={pinnedWindowIndex}
                      windowVisibility={group.items.map(it => it.status === 'visible')}
                      onSelectWindow={(idx) => {
                        const target = group.items[idx];
                        if (target) {
                          dispatch({
                            type: 'click-popup-square',
                            sourceItemId: itemState.itemId,
                            runtimeInstanceId: group.runtimeInstanceId,
                            targetItemId: target.itemId,
                          });
                        }
                      }}
                      pageCount={Math.max(1, itemState.pages.length)}
                      activePageIndex={itemState.activePageIndex}
                      pagePinned={itemState.pagePinned}
                      pageAuto={itemDef.pageSwitchMode === 'auto'}
                      pageManualTakeover={itemState.pageManualTakeover}
                      indicatorTone={
                        itemScene.plate?.ink === 'light' || (itemScene.plate?.bgLuminance ?? 1) < 0.45
                          ? 'light'
                          : 'dark'
                      }
                      onSelectPage={(idx) => {
                        dispatch({
                          type: 'switch-popup-page',
                          runtimeInstanceId: group.runtimeInstanceId,
                          itemId: itemDef.itemId,
                          targetPageIndex: idx,
                          source: 'circle',
                        });
                      }}
                      onClose={() =>
                        dispatch({
                          type: 'close-popup-item',
                          runtimeInstanceId: group.runtimeInstanceId,
                          itemId: itemDef.itemId,
                        })
                      }
                    >
                      <AnimatePresence mode="sync" initial={false}>
                        <StageMotion
                          key={`${itemState.mediaRunId}_${activeSceneId}_${itemState.pageTransitionKey}`}
                          initial={
                            itemState.pageTransitionKey > 0 && itemDef.pageTransition !== 'none'
                              ? pageTxSpec.incomingInitial
                              : false
                          }
                          animate={pageTxSpec.incomingAnimate}
                          exit={
                            itemDef.pageTransition === 'none'
                              ? { opacity: 0, transition: { duration: 0.01 } }
                              : {
                                  ...pageTxSpec.outgoingAnimate,
                                  opacity: 0,
                                  transition: { duration: pageTxSpec.duration, ease: pageTxSpec.ease },
                                }
                          }
                          transition={{
                            duration: itemDef.pageTransition === 'none' ? 0 : pageTxSpec.duration,
                            ease: pageTxSpec.ease,
                          }}
                          style={{ position: 'absolute', inset: 0 }}
                        >
                          <StageErrorBoundary publicOutput onStageFailure={!active ? undefined : () => failure('弹窗渲染失败')} resetKey={`${instanceLayerKey}:${activeSceneId}`}>
                            <SlideRenderer
                              scene={soundForPage(itemScene, activePage?.mediaSound)}
                              sharedCss={project.sourceStyles?.[itemScene.sourceId]}
                              width={boxPx.width + 1}
                              height={boxPx.height + 1}
                              fitMode={itemDef.fitMode}
                              mode="live"
                              plateMode={chrome.isFrosted ? 'strip' : 'keep'}
                              stripCss={chrome.stripCss}
                              transparentHost={chrome.isFrosted}
                              mediaLayerKey={popupLayer(group.runtimeInstanceId, itemDef.itemId,
                                itemState.pages.length > 1 ? activePage?.pageId : undefined)}
                              mediaRunId={itemState.mediaRunId}
                              stageRuntime={runtime}
                              restoredAnimationStates={state.restoredAnimationStates}
                              restoredMediaStates={state.restoredMediaStates}
                              onMediaStateReport={isExiting || group.closing ? undefined : handleMediaStateReport}
                              videosPaused={held || isExiting || group.closing || pausedSet.has(instanceLayerKey)}
                              playEndMode={itemDef.playEndMode}
                              onMediaEnded={(slotId) =>
                                dispatch({
                                  type: 'media-ended',
                                  mediaRunId: itemState.mediaRunId,
                                  pageTransitionKey: itemState.pageTransitionKey,
                                  runtimeInstanceId: group.runtimeInstanceId,
                                  itemId: itemDef.itemId,
                                  mediaSlotId: slotId,
                                })
                              }
                              onMediaFailed={(slotId, recovered) =>
                                dispatch({
                                  type: recovered ? 'media-recovered' : 'media-failed',
                                  mediaRunId: itemState.mediaRunId,
                                  pageTransitionKey: itemState.pageTransitionKey,
                                  runtimeInstanceId: group.runtimeInstanceId,
                                  itemId: itemDef.itemId,
                                  mediaSlotId: slotId,
                                })
                              }
                            />
                          </StageErrorBoundary>

                          {/* Nested Hotspots inside Popup Page */}
                          {corners.map(type => {
                            const box = normalizedToPixelRect(popupNavRect(type),contentLayout.contentRect.width,contentLayout.contentRect.height);
                            return <button key={type} type="button" className="ds-audience-hotspot"
                              title={type === 'nav-prev' ? '上一页' : '下一页'}
                              style={{ left:contentLayout.contentRect.x+box.x, top:contentLayout.contentRect.y+box.y,
                                width:box.width, height:box.height, zIndex:20 }}
                              onPointerDown={e=>e.stopPropagation()}
                              onClick={e=>{
                                e.stopPropagation();
                                dispatch({type:'switch-popup-page',runtimeInstanceId:group.runtimeInstanceId,
                                  itemId:itemState.itemId,source:'hotspot',delta:type==='nav-prev'?-1:1});
                              }}>
                              {state.showAudienceHotspotHints && <span className="ds-hotspot-pulse-dot" />}
                            </button>;
                          })}
                          {itemHotspots.map((hs) => {
                            const hsPx = normalizedToPixelRect(
                              hs.rect,
                              contentLayout.contentRect.width,
                              contentLayout.contentRect.height
                            );
                            return (
                              <button
                                key={hs.hotspotId}
                                type="button"
                                className="ds-audience-hotspot"
                                title={hs.label || '点击交互'}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => handleHotspotClick(e, instanceLayerKey, hs)}
                                style={{
                                  left: contentLayout.contentRect.x + hsPx.x,
                                  top: contentLayout.contentRect.y + hsPx.y,
                                  width: hsPx.width,
                                  height: hsPx.height,
                                  zIndex: 20,
                                }}
                              >
                                {state.showAudienceHotspotHints && (
                                  <span className="ds-hotspot-pulse-dot" />
                                )}
                              </button>
                            );
                          })}
                        </StageMotion>
                      </AnimatePresence>
                    </PopupChrome>
                  );
                })}
              </React.Fragment>
            );
          });
        })()}

        {/* Independent Pen Annotation Canvas Overlay */}
        <canvas
          ref={penCanvasRef}
          width={Math.max(1, Math.round(mainScene?.width ?? 1280))}
          height={Math.max(1, Math.round(mainScene?.height ?? 720))}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%', height: '100%',
            zIndex: 880,
            pointerEvents: penTool === 'pen' ? 'auto' : 'none',
            cursor: penTool === 'pen' ? 'crosshair' : 'default',
          }}
        />

        {/* Laser Pointer Dot */}
        {!held && state.laserPoint && (
          <div
            style={{
              position: 'absolute',
              left: `${state.laserPoint.x * 100}%`,
              top: `${state.laserPoint.y * 100}%`,
              width: 14,
              height: 14,
              marginLeft: -7,
              marginTop: -7,
              borderRadius: '50%',
              background: '#EF4444',
              boxShadow: '0 0 14px 4px rgba(239, 68, 68, 0.85)',
              zIndex: 900,
              pointerEvents: 'none',
            }}
          />
        )}
      </div>

      {/* Global Big × (appears when >= 2 popup windows are visible; staggered close all) */}
      <AnimatePresence>
        {state.showGlobalCloseAll && (
          <StageMotion button
            className="ds-popup-close-all"
            aria-label="关闭全部弹窗"
            title="关闭全部弹窗"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={{ duration: 0.18 }}
            onClick={() => dispatch({ type: 'close-all' })}
          >
            <X size={20} strokeWidth={2.4} />
          </StageMotion>
        )}
      </AnimatePresence>

    </div>
    </StageMotionPhase.Provider>
  );
};
