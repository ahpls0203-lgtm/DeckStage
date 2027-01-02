import {
  createId, getPopupItemPages, resolveVideoCue, cueProblem, RecoverySnapshotSchema, type CueVideo,
  type DeckProject,
  type MediaPlaybackRecoveryState,
  type PopupItem,
  type RecoverySnapshot,
} from '@deckstage/project';
import type {
  LiveStageState, StageReport, StageSample,
  PlaybackCommand,
  PlaybackEngineCallbacks,
  RuntimeGroupInstance,
  RuntimePopupItemState,
  StagePlaybackState,
} from './types.js';
import { dropInactivePageMedia, readSample, serializeScene, snapshotMatches, type SceneRecord, type SessionState } from './stage-record.js';

type QueuedNavigation = Extract<PlaybackCommand, { type: 'nav-next' | 'nav-prev' | 'nav-goto' | 'stage-send' }>;

interface ScheduledTimer {
  runtimeInstanceId: string;
  itemId: string;
  handle: ReturnType<typeof setTimeout>;
  startedAt: number;
  durationMs: number;
}

const CLOSE_ANIMATION_MS = 300;
const STAGGER_STEP_MS = 50;

/**
 * Single-source-of-truth spatial presentation playback state machine.
 * Handles 1-8 independent popup windows per group (with top-left rounded square focus/pin
 * and per-window small × close) AND multi-page carousels inside each popup window
 * (with top-right circle pin/resume, auto-advance stopping at last page, and manual hotspot takeover).
 */
export class PlaybackEngine {
  private project: DeckProject;
  private state: SessionState;
  private readonly requireStageAck: boolean;
  private sample?: StageSample;
  private confirmed?: SceneRecord;
  private rollback?: SceneRecord;
  private returnPoint?: SceneRecord;
  private captureTarget?: string;
  private queued?: QueuedNavigation;
  private precedingNavEpoch?: number;
  private watchdog?: ReturnType<typeof setTimeout>;
  private retry?: 'capture' | 'return' | 'render';
  private mediaFault?: string;
  private needsReconstruction = false;
  private destroyed = false;
  private readonly listeners = new Set<(state: StagePlaybackState) => void>();
  private readonly timers = new Map<string, ScheduledTimer>();
  private readonly pageTimers = new Map<string, ScheduledTimer>();
  private readonly closeTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly recoveryHoldTargetPaused = new Map<string, boolean>();
  private readonly videoCues = new Map<PopupItem, CueVideo | undefined>();
  private readonly initialMediaRuns = new WeakSet<RuntimePopupItemState>();
  private epochCounter = 1;
  private instanceCounter = 1;
  private navEpoch = 1;
  private zOrderCounter = 10;

  constructor(project: DeckProject, callbacks?: PlaybackEngineCallbacks) {
    this.project = project;
    this.requireStageAck = Boolean(callbacks?.requireStageAck);
    const initialMain = project.homeSceneId ?? project.mainOrder[0] ?? Object.keys(project.scenes)[0] ?? null;
    this.state = {
      version: 1,
      live: { mode: 'live', epoch: 1, instanceId: createId('stage') },
      currentMainSceneId: initialMain,
      mainTransitionKey: 1,
      mainTransitionDirection: 1,
      activeGroups: [],
      pausedVideoLayers: [],
      topmostGlassGroupId: null,
      showGlobalCloseAll: false,
      showAudienceHotspotHints: false,
      laserPoint: null,
      awaitingRecoveryResume: false,
      restoredMediaStates: undefined,
      recoveryMediaMode: 'none',
    };
    if (callbacks?.onStateChange) {
      this.listeners.add(callbacks.onStateChange);
    }
  }

  subscribe(listener: (state: StagePlaybackState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  updateProject(project: DeckProject): void {
    this.videoCues.clear();
    this.project = project;
    if (this.state.currentMainSceneId && !project.scenes[this.state.currentMainSceneId]) {
      this.state.currentMainSceneId = project.homeSceneId ?? project.mainOrder[0] ?? null;
    }
    this.recomputeAndEmit();
  }

  getState(): SessionState {
    const retainOutgoingSceneId = this.queuedReverseSceneId();
    return {
      ...this.state,
      ...(retainOutgoingSceneId ? { retainOutgoingSceneId } : {}),
      live: { ...this.state.live },
      restoredMediaStates: structuredClone(this.state.restoredMediaStates),
      restoredAnimationStates: structuredClone(this.state.restoredAnimationStates),
      activeGroups: this.state.activeGroups.map((g) => ({
        ...g,
        items: g.items.map((it) => ({ ...it, pages: [...it.pages] })),
      })),
    };
  }

  // 直接投影已排程的两个时钟。前窗尚未出场时不生成倒计时，也无需每秒广播状态。
  getPresenterState(): StagePlaybackState {
    const snapshot = this.getState();
    for (const group of snapshot.activeGroups) {
      if (group.closing) continue;
      for (const item of group.items) {
        const key = group.runtimeInstanceId + ':' + item.itemId;
        const delay = this.timers.get(key);
        const page = this.pageTimers.get(key);
        if (delay && item.status === 'waiting') item.delayDueAt = delay.startedAt + delay.durationMs;
        if (page && item.status === 'visible') item.pageDueAt = page.startedAt + page.durationMs;
      }
    }
    return snapshot;
  }

  destroy(): void {
    this.destroyed = true;
    this.nextEpoch();
    this.queued = this.returnPoint = this.rollback = this.sample = this.confirmed = undefined;
    this.clearClocks();
    this.listeners.clear();
  }

  private clearClocks(): void {
    for (const t of this.timers.values()) clearTimeout(t.handle);
    this.timers.clear();
    for (const pt of this.pageTimers.values()) clearTimeout(pt.handle);
    this.pageTimers.clear();
    for (const ct of this.closeTimers) clearTimeout(ct);
    this.closeTimers.clear();
  }

  handleEscape(): boolean {
    if (this.destroyed || this.locked || this.state.live.closingForNavigation) return false;
    const openGroups = this.state.activeGroups.filter((g) => !g.closing);
    if (openGroups.length === 0) return false;
    const topmost = openGroups[openGroups.length - 1];
    this.dispatch({ type: 'close-group', runtimeInstanceId: topmost.runtimeInstanceId });
    return true;
  }

  dispatch(cmd: PlaybackCommand): void {
    if (this.destroyed || this.routeStageCommand(cmd)) return;
    switch (cmd.type) {
      case 'nav-next':
        this.navigateMainDelta(1);
        return;
      case 'nav-prev':
        this.navigateMainDelta(-1);
        return;
      case 'nav-home': {
        const home = this.project.homeSceneId ?? this.project.mainOrder[0];
        if (home) this.navigateToMain(home);
        return;
      }
      case 'nav-last': {
        const last = this.project.mainOrder[this.project.mainOrder.length - 1];
        if (last) this.navigateToMain(last);
        return;
      }
      case 'nav-goto':
        if (this.project.scenes[cmd.sceneId]) {
          this.navigateToMain(cmd.sceneId);
        }
        return;
      case 'trigger-hotspot':
        this.triggerHotspot(cmd.hostInstanceId, cmd.hotspotId, cmd.originRect);
        return;
      case 'switch-popup-item':
        this.switchPopupItem(cmd.runtimeInstanceId, cmd.targetItemId, cmd.delta);
        return;
      case 'click-popup-square':
        this.handlePopupSquareClick(cmd.runtimeInstanceId, cmd.targetItemId, cmd.sourceItemId);
        return;
      case 'switch-popup-page':
        this.switchPopupPage(
          cmd.runtimeInstanceId,
          cmd.itemId,
          cmd.targetPageIndex,
          cmd.delta,
          cmd.source
        );
        return;
      case 'close-popup-item':
        this.closeSinglePopupItem(cmd.runtimeInstanceId, cmd.itemId);
        return;
      case 'close-group':
        this.closeGroupWithDescendants(cmd.runtimeInstanceId);
        return;
      case 'close-all':
        this.closeAllGroups();
        return;
      case 'pause-group':
        this.pauseGroup(cmd.runtimeInstanceId);
        return;
      case 'resume-group':
        this.resumeGroup(cmd.runtimeInstanceId);
        return;
      case 'advance-next-item':
        this.advanceNextWaitingItem(cmd.runtimeInstanceId);
        return;
      case 'media-ended':
      case 'media-failed':
      case 'media-recovered':
        this.handleMediaEvent(cmd);
        return;
      case 'toggle-audience-hints':
        this.state.showAudienceHotspotHints =
          cmd.enabled !== undefined ? cmd.enabled : !this.state.showAudienceHotspotHints;
        this.recomputeAndEmit();
        return;
      case 'set-laser':
        this.state.laserPoint = cmd.point;
        this.recomputeAndEmit();
        return;
    }
  }

  private get locked(): boolean {
    const live = this.state.live;
    return this.state.awaitingRecoveryResume || live.mode !== 'live' || Boolean(live.pending || live.fault);
  }

  private get exiting(): boolean {
    return this.state.activeGroups.some(group => group.closing || group.items.some(item => item.status === 'exiting'));
  }

  private nextEpoch(navigating = false): void {
    const live = this.state.live;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.precedingNavEpoch = navigating ? live.epoch : undefined;
    live.epoch += 1;
    live.pending = undefined;
    live.closingForNavigation = undefined;
    this.captureTarget = undefined;
  }

  private routeStageCommand(cmd: PlaybackCommand): boolean {
    const live = this.state.live;
    const step = cmd.type === 'nav-next' || cmd.type === 'nav-prev';
    // 遮挡优先，允许同会话的紧急按键抢断尚未送达的换页通知。窗口身份由宿主校验。
    const emergency = cmd.type === 'stage-black' || cmd.type === 'stage-hold' ||
      cmd.type === 'stage-protect' || cmd.type === 'stage-cancel-queue';
    if (!emergency && cmd.instanceId !== undefined && cmd.instanceId !== live.instanceId) return true;
    if (!emergency && cmd.epoch !== undefined && cmd.epoch !== live.epoch) {
      // 第二个独立按键可能发自尚未收到新页状态的窗口，只跨相邻一次普通翻页。
      const sendDuringNavigation = cmd.type === 'stage-send' && (live.pending === 'navigate' || live.closingForNavigation);
      if ((!step && !sendDuringNavigation) || cmd.epoch !== this.precedingNavEpoch || cmd.instanceId !== live.instanceId) return true;
      this.precedingNavEpoch = undefined;
    }
    switch (cmd.type) {
      case 'stage-captured':
      case 'stage-ready':
      case 'stage-failed':
      case 'stage-sample':
        this.onStageReport(cmd);
        return true;
      case 'stage-cancel-queue':
        this.setQueuedNavigation();
        return true;
      case 'stage-protect':
        this.protect(cmd.black ? 'black' : 'hold', cmd.reason || '请核实放映设备', false, cmd.rendererLost);
        return true;
      case 'stage-black':
        if (live.mode !== 'black' || live.pending) this.protect('black');
        return true;
      case 'stage-hold':
        if (live.mode === 'live' || live.pending === 'resume') this.protect('hold');
        return true;
      case 'stage-clear-fault':
        if (live.fault && !live.retryable && !live.pending) {
          this.nextEpoch();
          live.fault = this.mediaFault;
          live.retryable = Boolean(this.mediaFault);
          if (this.needsReconstruction && !live.fault) {
            // 认屏通过不代表解码和定位成功。只有新进程核实每一路后才能撤黑。
            this.needsReconstruction = false;
            this.waitFor('restoring');
          } else this.recomputeAndEmit();
        }
        return true;
      case 'stage-retry':
        if (live.fault && live.retryable && !live.pending) {
          live.fault = live.retryable = undefined;
          if (this.retry === 'return' && this.returnPoint) this.returnToMain(true);
          else if (this.retry === 'capture') {
            this.nextEpoch();
            this.waitFor('capture');
          } else this.rebuild();
        }
        return true;
      case 'restart-current-main':
        if (!live.pending && !live.closingForNavigation &&
            (live.fault ? live.retryable : this.state.awaitingRecoveryResume || live.mode === 'live')) this.restartMain();
        return true;
      case 'restore-snapshot':
        if (!this.locked && !this.returnPoint && (!this.requireStageAck || !live.closingForNavigation)) {
          this.restoreSnapshot(cmd.snapshot, cmd.pauseOnRestore);
        }
        return true;
    }
    if (live.fault) return true;
    if (live.pending === 'navigate' || live.closingForNavigation || this.exiting) {
      if (cmd.type === 'stage-return' && this.returnPoint) {
        this.returnToMain();
      } else if (step || cmd.type === 'nav-goto' || cmd.type === 'stage-send') {
        this.queueNavigation(cmd);
      } else if (!live.pending && !live.closingForNavigation) {
        return this.locked;
      }
      return true;
    }
    if (live.pending) return true;
    switch (cmd.type) {
      case 'stage-unblack':
        if (live.mode === 'black') this.protect('hold');
        return true;
      case 'stage-resume':
      case 'resume-from-recovery':
        if (live.mode === 'hold' && this.state.awaitingRecoveryResume === (cmd.type === 'resume-from-recovery')) {
          this.nextEpoch();
          this.waitFor('resume');
        }
        return true;
      case 'stage-send':
        if (this.canSend(cmd.sceneId)) this.sendReference(cmd.sceneId);
        return true;
      case 'stage-return':
        if (this.returnPoint && !this.state.awaitingRecoveryResume) this.returnToMain();
        return true;
      default:
        return this.locked;
    }
  }

  // 只为单个已排队的原路返回保留现有两层，清队或送出接管时同步撤销。
  private queuedReverseSceneId(): string | undefined {
    const cmd = this.queued;
    const { live } = this.state;
    const previous = this.rollback?.state.currentMainSceneId;
    if (!this.requireStageAck || !cmd || cmd.type === 'stage-send' || live.pending !== 'navigate' ||
        cmd.instanceId !== live.instanceId || cmd.epoch !== live.epoch ||
        !previous || !this.project.scenes[previous]) return;
    const target = cmd.type === 'nav-goto' ? cmd.sceneId : this.mainStep(cmd.type === 'nav-next' ? 1 : -1);
    if (target === previous) return previous;
  }

  private setQueuedNavigation(cmd?: QueuedNavigation): void {
    const previous = this.queuedReverseSceneId();
    this.queued = cmd;
    if (previous !== this.queuedReverseSceneId()) this.recomputeAndEmit();
  }

  // 换页画面可能先于观众回执到达。普通跳页和翻页笔共用一个位置，明确送出优先。
  private queueNavigation(cmd: QueuedNavigation): void {
    const { live, currentMainSceneId } = this.state;
    if (cmd.type === 'stage-send') {
      if (!this.canSend(cmd.sceneId)) return;
    } else {
      if (this.queued || live.mode !== 'live' || this.state.awaitingRecoveryResume) return;
      if (cmd.type === 'nav-goto' && (!this.project.scenes[cmd.sceneId] ||
          (!live.closingForNavigation && cmd.sceneId === currentMainSceneId))) return;
      // 明确点回正在离场的原页，直接撤回未核准的切换。原快照仍受保护，新代须单独回执。
      if (cmd.type === 'nav-goto' && live.pending === 'navigate' &&
          this.rollback?.state.currentMainSceneId === cmd.sceneId) {
        const { mainTransitionKey, mainTransitionDirection } = this.state;
        this.install(this.rollback);
        this.nextEpoch();
        this.state.mainTransitionKey = mainTransitionKey + 1;
        this.state.mainTransitionDirection = mainTransitionDirection === 1 ? -1 : 1;
        this.waitFor('navigate');
        return;
      }
    }
    // 只在本次正在等待的切换被确认后执行，保护、换场或失焦会作废待办。
    this.setQueuedNavigation({ ...cmd, epoch: live.epoch, instanceId: live.instanceId });
  }

  private canSend(sceneId: string): boolean {
    return !this.state.awaitingRecoveryResume && this.state.live.mode !== 'black' &&
      this.project.mainOrder.includes(sceneId) && Boolean(this.project.scenes[sceneId]);
  }

  private waitFor(pending: NonNullable<LiveStageState['pending']>): void {
    const live = this.state.live;
    live.pending = pending;
    if (!this.requireStageAck) {
      this.completePhase();
      return;
    }
    const { epoch, instanceId } = live;
    // 计时只能触发保护。收到观众端本实例、本代回执后才可提交。
    this.watchdog = setTimeout(() => {
      if (this.state.live.epoch === epoch && this.state.live.instanceId === instanceId && this.state.live.pending === pending) {
        this.protect('black', '观众画面尚未确认，请核对设备后重试', true);
      }
    }, 20_000);
    this.recomputeAndEmit();
  }

  private onStageReport(report: StageReport): void {
    const live = this.state.live;
    if (report.epoch !== live.epoch || report.instanceId !== live.instanceId) return;
    if (report.type === 'stage-failed') {
      if (!live.fault) this.protect('black', report.reason || '观众画面未就绪，请重试', true);
      return;
    }
    if (report.type === 'stage-sample') {
      if (live.pending || live.closingForNavigation || live.fault || this.exiting) return;
    } else if (report.type === 'stage-captured' ? live.pending !== 'capture' : !live.pending || live.pending === 'capture') {
      return;
    }
    const sample = readSample(this.project, this.state, report, this.sample?.ink);
    if (!sample) {
      if (report.type !== 'stage-sample') this.protect('hold', '未收齐当前页的媒体或动画位置，请重试', true);
      return;
    }
    const expected = this.returnPoint?.state.live.instanceId === live.instanceId
      ? this.returnPoint.sample?.mediaStates : this.state.restoredMediaStates;
    if ((live.pending === 'returning' || live.pending === 'restoring') && expected) {
      for (const [key, saved] of Object.entries(expected)) {
        const actual = sample.mediaStates[key];
        if (!actual || Math.abs(actual.currentTime * 1000 - saved.currentTime * 1000) > 50 ||
            actual.ended !== saved.ended || actual.paused !== saved.paused ||
            (saved.muted !== undefined && actual.muted !== saved.muted) ||
            (saved.volume !== undefined && actual.volume !== saved.volume)) {
          this.protect('black', '原现场媒体位置、播停或音量不一致，请重试', true);
          return;
        }
      }
    }
    this.sample = sample;
    if (report.type === 'stage-sample') {
      this.confirmed = this.checkpoint();
      return;
    }
    if (report.type === 'stage-captured' && this.captureTarget) this.openReference(this.captureTarget);
    else this.completePhase();
  }

  private completePhase(): void {
    const live = this.state.live;
    const pending = live.pending;
    const reverse = this.queuedReverseSceneId() && this.queued;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.rollback = undefined;
    live.pending = undefined;
    this.needsReconstruction = false;
    this.mediaFault = this.retry = undefined;
    if (pending === 'returning' || (pending === 'restoring' && this.returnPoint?.state.live.instanceId === live.instanceId)) {
      this.returnPoint = undefined;
      live.returnSceneId = undefined;
    }
    if (this.sample) this.confirmed = this.checkpoint();
    if (reverse) {
      // 首跳已经真实呈现。直接进入下一代，避免中间短暂解静音、重启计时和卸载原层。
      this.queued = undefined;
      this.dispatch(reverse);
      return;
    }
    if (pending === 'resume') {
      live.mode = 'live';
      if (this.state.awaitingRecoveryResume) return this.resumeFromRecovery();
    }
    this.resumeClocks();
    this.recomputeAndEmit();
  }

  private protect(mode: 'hold' | 'black', reason?: string, retryable = false, rendererLost = false): void {
    const before = this.state.live;
    const returning = before.pending === 'returning' ||
      (before.pending === 'restoring' && this.returnPoint?.state.live.instanceId === before.instanceId);
    if (reason && retryable) {
      this.retry = returning ? 'return' : before.pending === 'capture' ? 'capture' : 'render';
      this.mediaFault = reason;
    }
    this.queued = undefined;
    this.freezeClocks();
    if (this.rollback) {
      this.install(this.rollback);
      if (before.pending === 'sending' && this.returnPoint?.state.live.instanceId === this.state.live.instanceId) {
        this.returnPoint = undefined;
      }
      this.rollback = undefined;
    }
    if (rendererLost) {
      // 新窗口没有旧的媒体元素。优先保留冻结瞬间的计时，缺路时整体退回完整现场。
      const valid = readSample(this.project, this.state, this.sample ?? {});
      if (valid) {
        this.sample = valid;
        this.applySample();
      } else if (this.confirmed?.state.live.instanceId === this.state.live.instanceId) {
        this.install(this.confirmed);
      } else {
        this.clearSample();
        this.mediaFault = '中断前未取得完整位置，请核对后重开当前页。';
        this.retry = 'render';
      }
      this.needsReconstruction = true;
    }
    this.nextEpoch();
    const live = this.state.live;
    live.mode = before.mode === 'black' && reason ? 'black' : mode;
    live.fault = reason ?? before.fault ?? this.mediaFault;
    live.retryable = reason ? retryable : before.retryable ?? Boolean(this.mediaFault);
    this.state.laserPoint = null;
    this.recomputeAndEmit();
  }

  private writeRemaining(state: StagePlaybackState): void {
    const now = Date.now();
    for (const group of state.activeGroups) for (const item of group.items) {
      const key = `${group.runtimeInstanceId}:${item.itemId}`;
      const page = this.pageTimers.get(key);
      const delay = this.timers.get(key);
      if (page) item.pageRemainingMs = Math.max(1, page.durationMs - (now - page.startedAt));
      if (delay) item.remainingDelayMs = Math.max(0, delay.durationMs - (now - delay.startedAt));
    }
  }

  private freezeClocks(): void {
    this.writeRemaining(this.state);
    this.navEpoch++;
    this.clearClocks();
  }

  private resumeClocks(): void {
    if (this.locked) return;
    for (const group of this.state.activeGroups) {
      const def = this.project.popupGroups[group.groupId];
      if (!def || group.closing) continue;
      for (const item of group.items) {
        const itemDef = def.items.find(d => d.itemId === item.itemId);
        if (!itemDef) continue;
        if (item.status === 'visible') {
          this.schedulePopupPageTimer(group, item, itemDef, item.pageRemainingMs);
        } else if (!group.paused && item.status === 'waiting' && item.delayStarted && itemDef.cue.type === 'afterDelay') {
          this.startDelayTimer(group, item, itemDef, item.remainingDelayMs);
        }
      }
    }
  }

  private checkpoint(): SceneRecord {
    const state = structuredClone(this.state);
    this.writeRemaining(state);
    state.laserPoint = null;
    state.live.pending = undefined;
    state.live.closingForNavigation = undefined;
    for (const group of state.activeGroups) group.paused = this.recoveryHoldTargetPaused.get(group.runtimeInstanceId) ?? group.paused;
    return { state, sample: this.sample, savedAt: new Date().toISOString() };
  }

  private install(record: SceneRecord): void {
    const { version, live } = this.state;
    this.state = structuredClone(record.state);
    this.state.version = version;
    this.state.live.epoch = live.epoch;
    this.sample = record.sample;
    this.applySample();
  }

  private applySample(): void {
    if (!this.sample) return;
    this.state.restoredMediaStates = this.sample.mediaStates;
    this.state.restoredAnimationStates = this.sample.animationStates;
    this.state.restoredInk = this.sample.ink;
  }

  private clearSample(): void {
    this.sample = undefined;
    this.state.restoredMediaStates = undefined;
    this.state.restoredAnimationStates = undefined;
    this.state.restoredInk = undefined;
    this.state.recoveryMediaMode = 'none';
    this.state.laserPoint = null;
  }

  private sendReference(sceneId: string): void {
    this.queued = undefined;
    this.freezeClocks();
    if (!this.requireStageAck || this.returnPoint) return this.openReference(sceneId);
    this.nextEpoch();
    this.captureTarget = sceneId;
    this.waitFor('capture');
  }

  private openReference(sceneId: string): void {
    this.rollback = this.checkpoint();
    this.returnPoint ??= this.rollback;
    this.nextEpoch();
    this.state.live.returnSceneId = this.returnPoint.state.currentMainSceneId ?? undefined;
    this.state.live.instanceId = createId('stage');
    this.closeAllGroupsImmediate();
    this.clearSample();
    this.state.currentMainSceneId = sceneId;
    this.state.mainTransitionKey++;
    this.state.mainTransitionDirection = 1;
    this.waitFor('sending');
  }

  private returnToMain(rebuild = false): void {
    if (!this.returnPoint) return;
    this.queued = undefined;
    this.freezeClocks();
    this.rollback ??= this.checkpoint();
    const { mode } = this.state.live;
    this.install(this.returnPoint);
    this.nextEpoch();
    if (mode !== 'live') this.state.live.mode = mode;
    this.state.live.returnSceneId = this.state.currentMainSceneId ?? undefined;
    this.waitFor(rebuild ? 'restoring' : 'returning');
  }

  private rebuild(): void {
    this.nextEpoch();
    this.applySample();
    this.waitFor('restoring');
  }

  private restartMain(): void {
    this.queued = this.rollback = undefined;
    this.needsReconstruction = false;
    this.mediaFault = this.retry = undefined;
    this.nextEpoch();
    this.state.live.fault = this.state.live.retryable = undefined;
    this.state.awaitingRecoveryResume = false;
    this.recoveryHoldTargetPaused.clear();
    this.closeAllGroupsImmediate();
    this.clearSample();
    this.state.mainTransitionKey++;
    this.waitFor('restoring');
  }

  exportRecoverySnapshot(
    mediaTimes: Record<string, number> = {},
    mediaStates?: Record<string, MediaPlaybackRecoveryState>
  ): RecoverySnapshot {
    // 纯计算调用可读取退出动画的中间态。实际放映与持久化始终走稳定入口。
    if (this.requireStageAck) return this.exportStableRecoverySnapshot(mediaTimes, mediaStates);
    return this.includeMainScene(serializeScene(this.project, this.checkpoint(), mediaTimes, mediaStates));
  }

  exportStableRecoverySnapshot(
    mediaTimes: Record<string, number> = {},
    mediaStates?: Record<string, MediaPlaybackRecoveryState>
  ): RecoverySnapshot {
    const record = this.rollback ?? this.checkpoint();
    const sample = readSample(this.project, record.state, record.sample ?? {
      mediaStates: this.rollback ? record.state.restoredMediaStates : mediaStates ?? record.state.restoredMediaStates,
      animationStates: record.state.restoredAnimationStates, ink: record.state.restoredInk,
    });
    // 新弹窗或内页尚未采齐时，不能把旧时码套在新的可见窗口集合上。
    const confirmed = this.confirmed;
    if (!sample && confirmed?.state.live.instanceId === record.state.live.instanceId) {
      return this.includeMainScene(serializeScene(this.project, confirmed));
    }
    const current = sample
      ? serializeScene(this.project, { ...record, sample })
      : serializeScene(this.project, record, mediaTimes, mediaStates);
    return this.includeMainScene(current);
  }

  private includeMainScene(current: RecoverySnapshot): RecoverySnapshot {
    const main = this.returnPoint;
    if (!main || main.state.live.instanceId === current.instanceId) return current;
    return { ...serializeScene(this.project, main), reference: current };
  }

  private restoreSnapshot(snapshot: RecoverySnapshot, pauseOnRestore?: boolean): void {
    if (this.requireStageAck) {
      const parsed = RecoverySnapshotSchema.safeParse(snapshot);
      if (!parsed.success || !snapshotMatches(this.project, parsed.data)) {
        this.protect('black', '恢复记录与当前工程或素材不符，未应用旧记录');
        return;
      }
      snapshot = parsed.data;
    }
    this.nextEpoch();
    this.queued = this.rollback = this.returnPoint = this.confirmed = undefined;
    this.needsReconstruction = false;
    this.mediaFault = this.retry = undefined;
    this.closeAllGroupsImmediate();
    this.clearSample();
    this.recoveryHoldTargetPaused.clear();
    // 正式放映重启一律等待人工核准。无观众的旧调用仍支持显式直接恢复。
    const holdOnRestore = this.requireStageAck || (pauseOnRestore ?? true);
    const black = snapshot.mode === 'black' || snapshot.reference?.mode === 'black';
    this.state.live = {
      mode: holdOnRestore ? black ? 'black' : 'hold' : 'live',
      epoch: this.state.live.epoch, instanceId: createId('stage'),
    };
    this.state.mainTransitionKey = snapshot.mainTransitionKey ?? this.state.mainTransitionKey + 1;
    this.state.showAudienceHotspotHints = Boolean(snapshot.showAudienceHotspotHints);
    this.state.restoredAnimationStates = structuredClone(snapshot.animationStates);
    this.state.restoredInk = snapshot.ink;
    this.state.awaitingRecoveryResume = holdOnRestore;
    if (snapshot.currentMainSceneId && this.project.scenes[snapshot.currentMainSceneId]) {
      this.state.currentMainSceneId = snapshot.currentMainSceneId;
    }

    // Reconstruct restored media timecodes (strictly distinguishing exact vs legacy start-of-media fallback)
    const restoredMedia: Record<string, MediaPlaybackRecoveryState> = {};
    if (snapshot.mediaStates) {
      for (const [k, v] of Object.entries(snapshot.mediaStates)) {
        if (typeof v?.currentTime === 'number' && Number.isFinite(v.currentTime) && v.currentTime >= 0) {
          restoredMedia[k] = {
            ...v,
            currentTime: v.currentTime,
            paused: Boolean(v.paused),
            ended: Boolean(v.ended),
          };
        }
      }
    }
    for (const saved of snapshot.activeGroups) {
      for (const [k, sec] of Object.entries(saved.mediaTimes ?? {})) {
        if (!restoredMedia[k] && typeof sec === 'number' && Number.isFinite(sec) && sec >= 0) {
          restoredMedia[k] = { currentTime: sec, paused: false, ended: false };
        }
      }
    }
    for (const saved of snapshot.activeGroups) {
      const groupDef = this.project.popupGroups[saved.groupId];
      if (!groupDef) continue;
      const instance = this.createGroupInstance(
        saved.groupId,
        saved.hotspotId,
        saved.hostInstanceId,
        saved.originRect,
        true,
        saved.runtimeInstanceId
      );
      const targetPausedAfterResume = saved.paused ?? false;
      if (holdOnRestore) {
        this.recoveryHoldTargetPaused.set(instance.runtimeInstanceId, targetPausedAfterResume);
        instance.paused = true;
      } else {
        instance.paused = targetPausedAfterResume;
      }
      instance.pinnedItemId = saved.pinnedItemId ?? null;
      instance.retained = Boolean(saved.retained);
      for (const itemState of instance.items) {
        const savedItem = saved.itemStates?.[itemState.itemId];
        if (savedItem && itemState.pages.length > 0) {
          let restoredIdx = savedItem.activePageIndex;
          if (savedItem.activePageId) {
            const byId = itemState.pages.findIndex((p) => p.pageId === savedItem.activePageId);
            if (byId >= 0) restoredIdx = byId;
          }
          restoredIdx = Math.max(0, Math.min(itemState.pages.length - 1, restoredIdx));
          itemState.activePageIndex = restoredIdx;
          itemState.pageTransitionKey = savedItem.pageTransitionKey ?? itemState.pageTransitionKey;
          itemState.mediaRunId = savedItem.mediaRunId ?? itemState.mediaRunId;
          itemState.zOrder = savedItem.zOrder ?? itemState.zOrder;
          this.zOrderCounter = Math.max(this.zOrderCounter, itemState.zOrder + 1);
          itemState.sceneId = itemState.pages[restoredIdx].sceneId;
          const auto = groupDef.items.find(d => d.itemId === itemState.itemId)?.pageSwitchMode === 'auto';
          const hasNext = auto && restoredIdx < itemState.pages.length - 1;
          itemState.pageManualTakeover = auto && Boolean(savedItem.pageManualTakeover);
          itemState.pagePinned = hasNext && !itemState.pageManualTakeover && Boolean(savedItem.pagePinned);
          itemState.pageRemainingMs = hasNext ? savedItem.pageRemainingMs : 0;
          itemState.delayStarted = savedItem.delayStarted;
          if (typeof savedItem.remainingDelayMs === 'number') {
            itemState.remainingDelayMs = savedItem.remainingDelayMs;
          }
        }
        // 旧快照曾把取消项从数组删掉。仅在有生命周期记录且该项不在可见名单时补取消态。
        const removed = !savedItem && !saved.visibleItemIds.includes(itemState.itemId) &&
          Object.values(saved.itemStates ?? {}).some(it => it.status !== undefined);
        const savedStatus = savedItem?.status;
        if (removed || savedStatus === 'replaced' || savedStatus === 'exiting') {
          this.retireItem(instance, itemState);
        } else if (
          savedStatus === 'visible' ||
          savedStatus === 'entering' ||
          saved.visibleItemIds.includes(itemState.itemId)
        ) {
          itemState.status = 'visible';
          itemState.remainingDelayMs = 0;
          itemState.waitingReason = undefined;
          instance.focusedItemId = itemState.itemId;
        } else if (savedStatus === 'ready-while-paused') {
          const target = groupDef.items.find(it => it.itemId === itemState.itemId);
          const valid = target && (target.cue.type !== 'afterMediaEnd' || this.videoFor(instance, target)?.looping === false);
          itemState.status = valid ? 'ready-while-paused' : 'waiting';
          itemState.remainingDelayMs = 0;
        } else {
          itemState.status = 'waiting';
        }
      }
      if (instance.items.some(it => it.itemId === saved.focusedItemId && it.status === 'visible')) {
        instance.focusedItemId = saved.focusedItemId ?? null;
      }
      this.state.activeGroups.push(instance);
      if (!holdOnRestore) {
        for (const itemState of instance.items) {
          if (itemState.status !== 'visible') continue;
          const itemDef = groupDef.items.find((d) => d.itemId === itemState.itemId);
          if (itemDef) {
            this.schedulePopupPageTimer(instance, itemState, itemDef, itemState.pageRemainingMs);
          }
        }
        if (!instance.paused) {
          for (const st of instance.items) {
            const itemDef = groupDef.items.find((d) => d.itemId === st.itemId);
            if (st.status === 'ready-while-paused' && itemDef) {
              this.activateItem(instance, st, itemDef);
            } else if (st.status === 'waiting' && itemDef?.cue.type === 'afterDelay') {
              this.startDelayTimer(instance, st, itemDef, st.remainingDelayMs);
            }
          }
        }
      }
    }
    for (const g of this.state.activeGroups) {
      let depth = 1;
      let cursor = g.hostInstanceId;
      const seen = new Set<string>([g.runtimeInstanceId]);
      while (cursor && cursor !== 'main') {
        const parentId = cursor.includes(':') ? cursor.split(':')[0] : cursor;
        if (seen.has(parentId)) break;
        seen.add(parentId);
        const parent = this.state.activeGroups.find((x) => x.runtimeInstanceId === parentId);
        if (!parent) break;
        depth += 1;
        cursor = parent.hostInstanceId;
      }
      g.depth = depth;
    }

    // Compute whether restored stage has media and whether exact timecodes were present
    const mainSc = this.state.currentMainSceneId
      ? this.project.scenes[this.state.currentMainSceneId]
      : undefined;
    let stageHasMedia = Boolean(mainSc && mainSc.mediaSlots.length > 0);
    if (!stageHasMedia) {
      for (const g of this.state.activeGroups) {
        for (const it of g.items) {
          if (it.status !== 'visible') continue;
          const sc = this.project.scenes[it.sceneId];
          if (sc && sc.mediaSlots.length > 0) {
            stageHasMedia = true;
            break;
          }
        }
        if (stageHasMedia) break;
      }
    }
    if (this.requireStageAck) dropInactivePageMedia(this.project, this.state, restoredMedia);
    this.state.restoredMediaStates = Object.keys(restoredMedia).length > 0 ? restoredMedia : undefined;
    this.sample = readSample(this.project, this.state, {
      mediaStates: restoredMedia, animationStates: snapshot.animationStates, ink: snapshot.ink,
    });
    this.state.recoveryMediaMode = !this.sample ? 'fallback-start' : stageHasMedia ? 'exact' : 'none';
    if (this.requireStageAck) this.waitFor('restoring');
    else this.recomputeAndEmit();
  }

  private resumeFromRecovery(): void {
    if (!this.state.awaitingRecoveryResume) return;
    this.state.awaitingRecoveryResume = false;
    this.state.recoveryMediaMode = 'none';
    for (const group of this.state.activeGroups) {
      if (group.closing) continue;
      const groupDef = this.project.popupGroups[group.groupId];
      if (!groupDef) continue;
      const targetPaused = this.recoveryHoldTargetPaused.get(group.runtimeInstanceId) ?? false;
      group.paused = targetPaused;
      for (const itemState of group.items) {
        const itemDef = groupDef.items.find((d) => d.itemId === itemState.itemId);
        if (!itemDef) continue;
        if (itemState.status === 'visible') {
          this.schedulePopupPageTimer(group, itemState, itemDef, itemState.pageRemainingMs);
        } else if (!group.paused && itemState.status === 'ready-while-paused') {
          this.activateItem(group, itemState, itemDef);
        } else if (!group.paused && itemState.status === 'waiting' && itemDef.cue.type === 'afterDelay') {
          this.startDelayTimer(group, itemState, itemDef, itemState.remainingDelayMs);
        }
      }
    }
    this.recoveryHoldTargetPaused.clear();
    this.recomputeAndEmit();
  }

  private mainStep(delta: number): string | undefined {
    const order = this.project.mainOrder;
    const idx = this.state.currentMainSceneId ? order.indexOf(this.state.currentMainSceneId) : 0;
    return order[idx + delta];
  }

  private navigateMainDelta(delta: number): void {
    const target = this.mainStep(delta);
    if (target) this.navigateToMain(target, delta < 0 ? -1 : 1);
  }

  private retireItem(group: RuntimeGroupInstance, item: RuntimePopupItemState): void {
    item.status = 'replaced';
    item.remainingDelayMs = 0;
    item.waitingReason = undefined;
    if (group.pinnedItemId === item.itemId) group.pinnedItemId = null;
    if (group.focusedItemId === item.itemId) {
      group.focusedItemId = group.items.find(it => it.status === 'visible')?.itemId ?? null;
    }
  }

  private navigateToMain(targetSceneId: string, explicitDirection?: 1 | -1): void {
    if (targetSceneId === this.state.currentMainSceneId || !this.project.scenes[targetSceneId] || this.exiting) return;
    this.freezeClocks();
    this.rollback = this.checkpoint();
    this.nextEpoch(true);
    this.state.live.closingForNavigation = true;
    const myNavEpoch = ++this.navEpoch;
    const order = this.project.mainOrder;
    const curIdx = this.state.currentMainSceneId ? order.indexOf(this.state.currentMainSceneId) : -1;
    const nextIdx = order.indexOf(targetSceneId);
    const direction: 1 | -1 =
      explicitDirection ?? (curIdx >= 0 && nextIdx >= 0 && nextIdx < curIdx ? -1 : 1);

    const toCloseIds = new Set<string>();
    const partialCleanups: Array<{ runtimeInstanceId: string; exitingItemIds: Set<string> }> = [];
    for (const group of this.state.activeGroups) {
      if (group.closing || toCloseIds.has(group.runtimeInstanceId)) continue;
      const def = this.project.popupGroups[group.groupId];
      const hasVisibleRetained = group.items.some((st) => {
        const itemDef = def?.items.find((d) => d.itemId === st.itemId);
        return st.status === 'visible' && Boolean(itemDef?.retainAcrossPages);
      });

      if (hasVisibleRetained) {
        this.cancelGroupTimers(group.runtimeInstanceId);
        group.retained = true;
        const exitingIds = new Set<string>();
        for (const st of group.items) {
          const itemDef = def?.items.find((d) => d.itemId === st.itemId);
          if (st.status === 'waiting' || st.status === 'ready-while-paused') {
            this.retireItem(group, st);
          } else if ((st.status === 'visible' || st.status === 'entering') && !itemDef?.retainAcrossPages) {
            this.cancelPageTimer(group.runtimeInstanceId, st.itemId);
            for (const child of this.state.activeGroups) {
              if (child.hostInstanceId !== `${group.runtimeInstanceId}:${st.itemId}`) continue;
              toCloseIds.add(child.runtimeInstanceId);
              for (const nested of this.collectDescendants(child.runtimeInstanceId)) toCloseIds.add(nested.runtimeInstanceId);
            }
            st.status = 'exiting';
            st.exitDelayMs = 0;
            exitingIds.add(st.itemId);
          }
        }
        if (exitingIds.size > 0) {
          partialCleanups.push({ runtimeInstanceId: group.runtimeInstanceId, exitingItemIds: exitingIds });
        }
      } else {
        toCloseIds.add(group.runtimeInstanceId);
        // Retention requires a live host. Use the same exit and timer cleanup
        // for the entire removed subtree, without closing unrelated windows.
        for (const child of this.collectDescendants(group.runtimeInstanceId)) {
          if (!child.closing) toCloseIds.add(child.runtimeInstanceId);
        }
      }
    }

    for (const rid of toCloseIds) {
      this.cancelGroupTimers(rid);
      this.cancelGroupPageTimers(rid);
      this.recoveryHoldTargetPaused.delete(rid);
      const g = this.state.activeGroups.find((x) => x.runtimeInstanceId === rid);
      if (g) {
        g.closing = true;
        for (const it of g.items) {
          if (it.status === 'visible') {
            it.status = 'exiting';
            it.exitDelayMs = 0;
          }
        }
      }
    }

    const publish = () => {
      this.clearSample();
      this.state.currentMainSceneId = targetSceneId;
      this.state.mainTransitionDirection = direction;
      this.state.mainTransitionKey++;
      this.state.live.closingForNavigation = undefined;
      this.waitFor('navigate');
    };
    if (toCloseIds.size > 0 || partialCleanups.length > 0) {
      const ct = setTimeout(() => {
        if (!this.closeTimers.delete(ct)) return;
        this.state.activeGroups = this.state.activeGroups.filter((g) => !toCloseIds.has(g.runtimeInstanceId));
        for (const pc of partialCleanups) {
          const g = this.state.activeGroups.find((x) => x.runtimeInstanceId === pc.runtimeInstanceId);
          if (g) {
            for (const it of g.items) {
              if (it.status === 'exiting' && pc.exitingItemIds.has(it.itemId)) this.retireItem(g, it);
            }
          }
        }
        if (this.navEpoch === myNavEpoch) publish();
      }, 240);
      this.closeTimers.add(ct);
      this.recomputeAndEmit();
    } else publish();
  }

  private triggerHotspot(
    hostInstanceId: string,
    hotspotId: string,
    originRect?: { x: number; y: number; width: number; height: number }
  ): void {
    const hs = this.project.hotspots[hotspotId];
    if (!hs || hs.disabled) return;
    if (this.requireStageAck) {
      const [groupId, itemId] = hostInstanceId.split(':');
      const host = this.state.activeGroups.find(g => !g.closing && g.runtimeInstanceId === groupId);
      const sceneId = hostInstanceId === 'main' ? this.state.currentMainSceneId
        : host?.items.find(item => item.itemId === itemId && item.status === 'visible')?.sceneId;
      if (sceneId !== hs.hostSceneId) return;
    }

    if (hs.action.type === 'nav-next' || hs.action.type === 'nav-prev') {
      if (hostInstanceId !== 'main') {
        const [parentGroupId, sourceItemId] = hostInstanceId.includes(':')
          ? hostInstanceId.split(':')
          : [hostInstanceId, undefined];
        const parentGroup = this.state.activeGroups.find(
          (g) => g.runtimeInstanceId === parentGroupId && !g.closing
        );
        if (parentGroup && sourceItemId) {
          const sourceItem = parentGroup.items.find((i) => i.itemId === sourceItemId);
          if (sourceItem && sourceItem.pages.length >= 2) {
            this.switchPopupPage(
              parentGroupId,
              sourceItemId,
              undefined,
              hs.action.type === 'nav-prev' ? -1 : 1,
              'hotspot'
            );
            return;
          }
        }
      }
      return this.navigateMainDelta(hs.action.type === 'nav-next' ? 1 : -1);
    }
    if (hs.action.type === 'nav-home') return this.dispatch({ type: 'nav-home' });
    if (hs.action.type === 'nav-last') return this.dispatch({ type: 'nav-last' });
    if (hs.action.type === 'nav-goto') return this.navigateToMain(hs.action.targetSceneId);

    const groupId = hs.action.groupId;
    const groupDef = this.project.popupGroups[groupId];
    if (!groupDef || groupDef.items.length === 0) return;

    const existing = this.state.activeGroups.find(
      (g) => g.hotspotId === hotspotId && !g.closing
    );
    if (existing) {
      this.closeGroupWithDescendants(existing.runtimeInstanceId);
      return;
    }

    const firstTargetSceneId = getPopupItemPages(groupDef.items[0])[0]?.sceneId;
    if (firstTargetSceneId && hostInstanceId !== 'main') {
      const ancestor = this.findAncestorByScene(hostInstanceId, firstTargetSceneId);
      if (ancestor) {
        const descendants = this.collectDescendants(ancestor.runtimeInstanceId);
        for (const d of descendants) {
          this.closeGroupWithDescendants(d.runtimeInstanceId);
        }
        return;
      }
    }

    const instance = this.createGroupInstance(groupId, hotspotId, hostInstanceId, originRect, false);
    this.state.activeGroups.push(instance);
    this.scheduleGroupItems(instance);
    this.recomputeAndEmit();
  }

  private createGroupInstance(
    groupId: string,
    hotspotId: string,
    hostInstanceId: string,
    originRect: { x: number; y: number; width: number; height: number } | undefined,
    paused: boolean,
    explicitRuntimeInstanceId?: string
  ): RuntimeGroupInstance {
    const def = this.project.popupGroups[groupId];
    const parentGroupId = hostInstanceId.includes(':') ? hostInstanceId.split(':')[0] : null;
    const parentGroup = parentGroupId
      ? this.state.activeGroups.find((g) => g.runtimeInstanceId === parentGroupId)
      : null;

    let runtimeInstanceId: string;
    if (explicitRuntimeInstanceId) {
      runtimeInstanceId = explicitRuntimeInstanceId;
      const numMatch = explicitRuntimeInstanceId.match(/^grp_rt_(\d+)$/);
      if (numMatch) {
        this.instanceCounter = Math.max(this.instanceCounter, Number(numMatch[1]) + 1);
      }
    } else {
      runtimeInstanceId = `grp_rt_${this.instanceCounter++}`;
    }

    const items: RuntimePopupItemState[] = (def?.items ?? [])
      .map((it) => ({ item: it, pages: getPopupItemPages(it) }))
      .filter(({ pages }) => pages.length > 0)
      .map(({ item, pages }, idx) => ({
        itemId: item.itemId,
        index: idx + 1,
        sceneId: pages[0].sceneId,
        pages,
        activePageIndex: 0,
        pageTransitionKey: 1,
        mediaRunId: createId('mediaRun'),
        pageTransitionDirection: 1,
        pagePinned: false,
        pageManualTakeover: false,
        pageRemainingMs: item.pageIntervalMs ?? 5000,
        zOrder: this.zOrderCounter++,
        status: 'waiting',
        remainingDelayMs: item.cue.type === 'afterDelay' ? item.cue.delayMs : 0,
        waitingReason:
          item.cue.type === 'afterDelay'
            ? `等待 ${(item.cue.delayMs / 1000).toFixed(1)} 秒`
            : item.cue.type === 'afterMediaEnd'
              ? '等待指定视频播放结束'
              : undefined,
      }));

    if (!explicitRuntimeInstanceId) for (const item of items) this.initialMediaRuns.add(item);
    return {
      runtimeInstanceId,
      groupId,
      hotspotId,
      hostInstanceId,
      originRect,
      activationEpoch: this.epochCounter++,
      openedAt: Date.now(),
      paused,
      pinnedItemId: null,
      focusedItemId: items[0]?.itemId ?? null,
      closing: false,
      retained: false,
      depth: parentGroup ? parentGroup.depth + 1 : 1,
      items,
    };
  }

  private scheduleGroupItems(group: RuntimeGroupInstance): void {
    const def = this.project.popupGroups[group.groupId];
    if (!def) return;

    for (const st of group.items) {
      if (st.status !== 'waiting') continue;
      const itemDef = def.items.find((d) => d.itemId === st.itemId);
      if (!itemDef) continue;

      if (itemDef.cue.type === 'immediate') {
        this.activateItem(group, st, itemDef);
      } else if (itemDef.cue.type === 'afterDelay' && itemDef.cue.base === 'group') {
        this.startDelayTimer(group, st, itemDef, st.remainingDelayMs);
      }
    }
  }

  private activateItem(
    group: RuntimeGroupInstance,
    itemState: RuntimePopupItemState,
    itemDef: PopupItem
  ): void {
    if (group.closing) return;

    if (itemDef.replaceItemIds.length > 0) {
      for (const repId of itemDef.replaceItemIds) {
        const target = group.items.find((i) => i.itemId === repId);
        if (target && target.status === 'visible') {
          this.cancelPageTimer(group.runtimeInstanceId, repId);
          this.retireItem(group, target);
          const hostKey = `${group.runtimeInstanceId}:${repId}`;
          const hostedChildren = this.state.activeGroups.filter(
            (g) => !g.closing && g.hostInstanceId === hostKey
          );
          for (const child of hostedChildren) {
            this.closeGroupWithDescendants(child.runtimeInstanceId);
          }
        }
      }
    }

    if (itemState.activatedAt !== undefined || itemState.status === 'replaced' || itemState.status === 'exiting') {
      this.initialMediaRuns.delete(itemState);
      itemState.mediaRunId = createId('mediaRun');
      itemState.failedMediaSlots = undefined;
    }
    itemState.status = 'visible';
    itemState.remainingDelayMs = 0;
    itemState.waitingReason = undefined;
    itemState.activatedAt = Date.now();
    itemState.zOrder = this.zOrderCounter++;
    group.focusedItemId = itemState.itemId;

    // Start internal multi-page auto-advance timer when this popup becomes visible
    this.schedulePopupPageTimer(group, itemState, itemDef);

    const def = this.project.popupGroups[group.groupId];
    if (!def || group.paused) return;
    for (const nextSt of group.items) {
      if (nextSt.status !== 'waiting') continue;
      const nextDef = def.items.find((d) => d.itemId === nextSt.itemId);
      if (
        nextDef &&
        nextDef.cue.type === 'afterDelay' &&
        nextDef.cue.base === 'prevItem' &&
        nextDef.cue.baseItemId === itemState.itemId
      ) {
        this.startDelayTimer(group, nextSt, nextDef, nextSt.remainingDelayMs);
      }
    }
  }

  private schedulePopupPageTimer(
    group: RuntimeGroupInstance,
    itemState: RuntimePopupItemState,
    itemDef: PopupItem,
    explicitDelayMs?: number
  ): void {
    this.cancelPageTimer(group.runtimeInstanceId, itemState.itemId);
    if (this.locked) return;
    if (group.closing || itemState.status !== 'visible') return;
    if (itemDef.pageSwitchMode !== 'auto' || itemState.activePageIndex >= itemState.pages.length - 1) {
      itemState.pageRemainingMs = 0;
      itemState.pagePinned = false;
      return;
    }
    if (itemState.pageManualTakeover || itemState.pagePinned) return;

    // Preserve exact remaining ms on pin/unpin or snapshot resume; only apply 200ms floor to fresh intervals
    const intervalMs =
      explicitDelayMs !== undefined
        ? Math.max(1, Math.round(explicitDelayMs))
        : Math.max(200, itemDef.pageIntervalMs ?? 5000);
    itemState.pageRemainingMs = intervalMs;
    const key = `${group.runtimeInstanceId}:${itemState.itemId}`;
    const epoch = group.activationEpoch;

    const handle = setTimeout(() => {
      if (this.pageTimers.get(key)?.handle !== handle || this.locked) return;
      this.pageTimers.delete(key);
      const curGroup = this.state.activeGroups.find(
        (g) => g.runtimeInstanceId === group.runtimeInstanceId && g.activationEpoch === epoch
      );
      if (!curGroup || curGroup.closing) return;
      const st = curGroup.items.find((i) => i.itemId === itemState.itemId);
      if (!st || st.status !== 'visible' || st.pagePinned || st.pageManualTakeover) return;
      const def = this.project.popupGroups[curGroup.groupId];
      const latestDef = def?.items.find((d) => d.itemId === itemState.itemId);
      if (!latestDef || (latestDef.pageSwitchMode ?? 'manual') !== 'auto') return;
      if (st.activePageIndex >= st.pages.length - 1) return;

      this.handleChildPopupsOnInternalPageSwitch(curGroup.runtimeInstanceId, st.itemId);
      st.activePageIndex += 1;
      st.sceneId = st.pages[st.activePageIndex].sceneId;
      st.pageTransitionDirection = 1;
      st.pageTransitionKey += 1;
      st.failedMediaSlots = undefined;
      this.schedulePopupPageTimer(curGroup, st, latestDef);
      this.recomputeAndEmit();
    }, intervalMs);

    this.pageTimers.set(key, {
      runtimeInstanceId: group.runtimeInstanceId,
      itemId: itemState.itemId,
      handle,
      startedAt: Date.now(),
      durationMs: intervalMs,
    });
  }

  private cancelPageTimer(runtimeInstanceId: string, itemId: string): void {
    const key = `${runtimeInstanceId}:${itemId}`;
    const existing = this.pageTimers.get(key);
    if (existing) {
      clearTimeout(existing.handle);
      this.pageTimers.delete(key);
    }
  }

  private cancelGroupPageTimers(runtimeInstanceId: string): void {
    for (const [key, timer] of this.pageTimers.entries()) {
      if (timer.runtimeInstanceId === runtimeInstanceId) {
        clearTimeout(timer.handle);
        this.pageTimers.delete(key);
      }
    }
  }

  private switchPopupPage(
    runtimeInstanceId: string,
    itemId: string,
    targetPageIndex?: number,
    delta?: 1 | -1,
    source: 'hotspot' | 'circle' = 'circle'
  ): void {
    const group = this.state.activeGroups.find(
      (g) => g.runtimeInstanceId === runtimeInstanceId && !g.closing
    );
    if (!group) return;
    const st = group.items.find((i) => i.itemId === itemId && i.status === 'visible');
    if (!st || st.pages.length === 0) return;
    const def = this.project.popupGroups[group.groupId];
    const itemDef = def?.items.find((d) => d.itemId === itemId);
    if (!itemDef) return;

    const pageCount = st.pages.length;
    const key = `${runtimeInstanceId}:${itemId}`;

    if (source === 'hotspot') {
      if (pageCount < 2) return;
      const step = delta ?? 1;
      const nextIdx = (st.activePageIndex + step + pageCount) % pageCount;
      this.cancelPageTimer(runtimeInstanceId, itemId);
      this.handleChildPopupsOnInternalPageSwitch(runtimeInstanceId, itemId);
      st.activePageIndex = nextIdx;
      st.sceneId = st.pages[nextIdx].sceneId;
      st.pageTransitionDirection = step < 0 ? -1 : 1;
      st.pageTransitionKey += 1;
      st.failedMediaSlots = undefined;
      st.pagePinned = false;
      st.pageManualTakeover = itemDef.pageSwitchMode === 'auto';
      st.pageRemainingMs = 0;
      this.recomputeAndEmit();
      return;
    }

    // source === 'circle'
    const resolvedTarget =
      targetPageIndex !== undefined
        ? Math.max(0, Math.min(pageCount - 1, targetPageIndex))
        : st.activePageIndex;

    if (resolvedTarget === st.activePageIndex) {
      if (itemDef.pageSwitchMode !== 'auto') return;
      if (st.pageManualTakeover) {
        // 2A 只重排本窗的时钟。保持当前页、媒体代际和下钻子窗不变。
        st.pageManualTakeover = false;
        st.pagePinned = false;
        this.schedulePopupPageTimer(group, st, itemDef);
        this.recomputeAndEmit();
        return;
      }
      if (st.activePageIndex === pageCount - 1) return;
      // Clicking the active page's circle toggles pin/unpin (solid inner circle)
      if (!st.pagePinned) {
        st.pagePinned = true;
        const running = this.pageTimers.get(key);
        if (running) {
          st.pageRemainingMs = Math.max(1, Math.round(running.durationMs - (Date.now() - running.startedAt)));
          clearTimeout(running.handle);
          this.pageTimers.delete(key);
        }
      } else {
        st.pagePinned = false;
        if (
          (itemDef.pageSwitchMode ?? 'manual') === 'auto' &&
          !st.pageManualTakeover &&
          st.activePageIndex < pageCount - 1
        ) {
          this.schedulePopupPageTimer(group, st, itemDef, st.pageRemainingMs);
        }
      }
      this.recomputeAndEmit();
      return;
    }

    // Clicking a different page's circle jumps there, unpins, and restarts auto-advance (Option A)
    this.cancelPageTimer(runtimeInstanceId, itemId);
    this.handleChildPopupsOnInternalPageSwitch(runtimeInstanceId, itemId);
    st.pageTransitionDirection = resolvedTarget < st.activePageIndex ? -1 : 1;
    st.activePageIndex = resolvedTarget;
    st.sceneId = st.pages[resolvedTarget].sceneId;
    st.pageTransitionKey += 1;
    st.failedMediaSlots = undefined;
    st.pagePinned = false;
    st.pageManualTakeover = false;
    st.pageRemainingMs = itemDef.pageIntervalMs ?? 5000;
    this.schedulePopupPageTimer(group, st, itemDef);
    this.recomputeAndEmit();
  }

  /**
   * When an independent popup window switches internal pages, close child drill-down popups
   * hosted on this window unless they explicitly have `retainAcrossPages` items.
   */
  private handleChildPopupsOnInternalPageSwitch(runtimeInstanceId: string, itemId: string): void {
    const hostKey = `${runtimeInstanceId}:${itemId}`;
    const directChildren = this.state.activeGroups.filter(
      (g) => !g.closing && g.hostInstanceId === hostKey
    );
    if (directChildren.length) this.rollback ??= this.checkpoint();
    for (const child of directChildren) {
      const def = this.project.popupGroups[child.groupId];
      const retainIds = new Set(
        (def?.items ?? []).filter((d) => d.retainAcrossPages).map((d) => d.itemId)
      );
      const hasRetainedVisible = child.items.some(
        (it) => retainIds.has(it.itemId) && (it.status === 'visible' || it.status === 'entering')
      );
      if (!hasRetainedVisible) {
        this.closeGroupWithDescendants(child.runtimeInstanceId);
        continue;
      }
      child.retained = true;
      for (const it of child.items) {
        if (!retainIds.has(it.itemId)) {
          const key = child.runtimeInstanceId + ':' + it.itemId;
          const delay = this.timers.get(key);
          if (delay) clearTimeout(delay.handle);
          this.timers.delete(key);
          this.cancelPageTimer(child.runtimeInstanceId, it.itemId);
          this.closeDescendantsHostedOnItem(child.runtimeInstanceId, it.itemId);
          if (it.status === 'visible' || it.status === 'entering') {
            it.status = 'exiting';
            it.exitDelayMs = 0;
          } else if (it.status === 'waiting' || it.status === 'ready-while-paused') {
            this.retireItem(child, it);
          }
        }
      }
      const childId = child.runtimeInstanceId;
      const ct = setTimeout(() => {
        if (!this.closeTimers.delete(ct)) return;
        const cur = this.state.activeGroups.find((g) => g.runtimeInstanceId === childId);
        if (!cur || cur.closing) return;
        for (const it of cur.items) {
          if (it.status === 'exiting' && !retainIds.has(it.itemId)) this.retireItem(cur, it);
        }
        this.recomputeAndEmit();
      }, CLOSE_ANIMATION_MS);
      this.closeTimers.add(ct);
    }
  }

  private handlePopupSquareClick(runtimeInstanceId: string, targetItemId: string, sourceItemId?: string): void {
    const group = this.state.activeGroups.find(
      (g) => g.runtimeInstanceId === runtimeInstanceId && !g.closing
    );
    if (!group) return;
    const target = group.items.find((i) => i.itemId === targetItemId);
    if (!target) return;
    const def = this.project.popupGroups[group.groupId];
    const targetDef = def?.items.find((d) => d.itemId === targetItemId);

    const ownSquare = sourceItemId ? sourceItemId === targetItemId
      : group.focusedItemId === targetItemId || group.items.filter(i => i.status === 'visible').length === 1;
    if (target.status === 'visible' && ownSquare) {
      // Toggle pin on this popup window (solid inner rounded square pauses/resumes group timeline)
      if (group.pinnedItemId === targetItemId) {
        group.pinnedItemId = null;
        this.resumeGroup(runtimeInstanceId);
      } else {
        group.pinnedItemId = targetItemId;
        if (group.paused) this.recomputeAndEmit();
        else this.pauseGroup(runtimeInstanceId);
      }
      return;
    }

    // Clicking a different popup's square unpins any timeline pause and focuses/reveals that popup
    if (group.pinnedItemId !== null) {
      group.pinnedItemId = null;
      if (group.paused) {
        this.resumeGroup(runtimeInstanceId);
      }
    }

    if (target.status === 'visible') {
      target.zOrder = this.zOrderCounter++;
      group.focusedItemId = target.itemId;
      this.recomputeAndEmit();
      return;
    }

    if (targetDef) {
      const key = `${runtimeInstanceId}:${target.itemId}`;
      const existing = this.timers.get(key);
      if (existing) {
        clearTimeout(existing.handle);
        this.timers.delete(key);
      }
      this.activateItem(group, target, targetDef);
      this.recomputeAndEmit();
    }
  }

  private closeSinglePopupItem(runtimeInstanceId: string, itemId: string): void {
    const group = this.state.activeGroups.find(
      (g) => g.runtimeInstanceId === runtimeInstanceId && !g.closing
    );
    if (!group) return;
    const target = group.items.find((i) => i.itemId === itemId);
    if (!target || target.status !== 'visible') return;

    this.rollback ??= this.checkpoint();
    // Close any child popup groups hosted inside this window
    const hostKey = `${runtimeInstanceId}:${itemId}`;
    for (const child of this.state.activeGroups) {
      if (!child.closing && child.hostInstanceId === hostKey) {
        this.closeGroupWithDescendants(child.runtimeInstanceId);
      }
    }

    this.cancelPageTimer(runtimeInstanceId, itemId);
    // Closing the LAST visible window in a group MUST end the entire group and cancel any waiting windows
    const otherVisibleOrEntering = group.items.some(
      (it) =>
        it.itemId !== itemId &&
        (it.status === 'visible' || it.status === 'entering')
    );

    if (!otherVisibleOrEntering) {
      this.closeGroupWithDescendants(runtimeInstanceId);
      return;
    }

    target.status = 'exiting';
    target.exitDelayMs = 0;
    if (group.pinnedItemId === itemId) {
      group.pinnedItemId = null;
      if (group.paused) this.resumeGroup(runtimeInstanceId);
    }
    if (group.focusedItemId === itemId) {
      const fallback = [...group.items]
        .filter((i) => i.status === 'visible')
        .sort((a, b) => b.zOrder - a.zOrder)[0];
      group.focusedItemId = fallback?.itemId ?? null;
    }

    const ct = setTimeout(() => {
      if (!this.closeTimers.delete(ct)) return;
      const curGroup = this.state.activeGroups.find((g) => g.runtimeInstanceId === runtimeInstanceId);
      if (!curGroup || curGroup.closing) return;
      const item = curGroup.items.find((i) => i.itemId === itemId);
      if (item && item.status === 'exiting') {
        item.status = 'replaced';
      }
      const anyRemaining = curGroup.items.some(
        (i) => i.status === 'visible' || i.status === 'waiting' || i.status === 'ready-while-paused'
      );
      if (!anyRemaining) {
        this.state.activeGroups = this.state.activeGroups.filter(
          (g) => g.runtimeInstanceId !== runtimeInstanceId
        );
      }
      this.recomputeAndEmit();
    }, CLOSE_ANIMATION_MS);
    this.closeTimers.add(ct);
    this.recomputeAndEmit();
  }

  private startDelayTimer(
    group: RuntimeGroupInstance,
    itemState: RuntimePopupItemState,
    itemDef: PopupItem,
    delayMs: number
  ): void {
    const key = `${group.runtimeInstanceId}:${itemState.itemId}`;
    // 固定和恢复不能提前启动以另一窗出场为起点的倒计时。已启动的任务即使前窗关闭仍保留余时。
    if (this.locked || this.timers.has(key)) return;
    if (itemDef.cue.base === 'prevItem' && !itemState.delayStarted &&
        !group.items.some(st => st.itemId === itemDef.cue.baseItemId && st.status === 'visible')) return;
    itemState.delayStarted = true;

    const epoch = group.activationEpoch;
    const safeDelay = Math.max(0, delayMs);
    const handle = setTimeout(() => {
      if (this.timers.get(key)?.handle !== handle || this.locked) return;
      this.timers.delete(key);
      const currentGroup = this.state.activeGroups.find(
        (g) => g.runtimeInstanceId === group.runtimeInstanceId && g.activationEpoch === epoch
      );
      if (!currentGroup || currentGroup.closing || currentGroup.paused) return;
      const st = currentGroup.items.find((i) => i.itemId === itemState.itemId);
      if (!st || st.status !== 'waiting') return;
      this.activateItem(currentGroup, st, itemDef);
      this.recomputeAndEmit();
    }, safeDelay);

    this.timers.set(key, {
      runtimeInstanceId: group.runtimeInstanceId,
      itemId: itemState.itemId,
      handle,
      startedAt: Date.now(),
      durationMs: safeDelay,
    });
  }

  private videoFor(group: RuntimeGroupInstance, item: PopupItem) {
    if (!this.videoCues.has(item)) {
      this.videoCues.set(item, resolveVideoCue(this.project, this.project.popupGroups[group.groupId], item));
    }
    return this.videoCues.get(item);
  }

  private videoWait(group: RuntimeGroupInstance, item: PopupItem): string {
    const video = this.videoFor(group, item);
    if (!video) return cueProblem(item);
    const source = group.items.find(st => st.itemId === video.source.itemId);
    const reason = !source || source.status === 'exiting' ? '已关闭'
      : source.status === 'replaced' ? '已被替换或关闭'
      : source.pages[source.activePageIndex]?.pageId === video.page.pageId &&
        source.failedMediaSlots?.includes(video.slot.slotId) ? '播放失败'
      : video.looping ? '循环播放，无自然结束' : '';
    if (reason) return video.label + ' ' + reason + '，可手动放行';
    return '等待' + video.label + '播完';
  }

  private handleMediaEvent(cmd: Extract<PlaybackCommand, { type: 'media-ended' | 'media-failed' | 'media-recovered' }>): void {
    if (this.state.awaitingRecoveryResume || !cmd.mediaSlotId) return;
    const group = this.state.activeGroups.find(g => g.runtimeInstanceId === cmd.runtimeInstanceId);
    if (!group || group.closing) return;
    const def = this.project.popupGroups[group.groupId];
    const source = group.items.find(st => st.itemId === cmd.itemId);
    if (!def || !source || source.status !== 'visible') return;
    // 旧的内存调用仅在全新、未换页的单页窗口可用。跨进程事件必须同时携带代际和页序号。
    if (cmd.mediaRunId === undefined && cmd.pageTransitionKey === undefined) {
      if (!this.initialMediaRuns.has(source) || source.pages.length !== 1 || source.pageTransitionKey !== 1) return;
    } else if (cmd.mediaRunId !== source.mediaRunId || cmd.pageTransitionKey !== source.pageTransitionKey) return;
    const page = source.pages[source.activePageIndex];
    if (!page || page.sceneId !== source.sceneId) return;
    let changed = false;
    for (const st of group.items) {
      if (st.status !== 'waiting') continue;
      const target = def.items.find(it => it.itemId === st.itemId);
      if (target?.cue.type !== 'afterMediaEnd') continue;
      const video = this.videoFor(group, target);
      if (!video || video.source.itemId !== source.itemId || video.slot.slotId !== cmd.mediaSlotId ||
        video.page.pageId !== page.pageId || video.scene.sceneId !== page.sceneId) continue;
      // 同一页的多个等待目标可指向不同视频。失败只改变本代本槽的等待原因。
      const failed = source.failedMediaSlots ?? [];
      if (cmd.type === 'media-failed') {
        if (failed.includes(cmd.mediaSlotId)) continue;
        source.failedMediaSlots = [...failed, cmd.mediaSlotId];
      } else if (cmd.type === 'media-recovered') {
        if (!failed.includes(cmd.mediaSlotId)) continue;
        source.failedMediaSlots = failed.filter(id => id !== cmd.mediaSlotId);
      } else if (video.looping) {
        continue;
      } else if (group.paused) {
        st.status = 'ready-while-paused';
        st.waitingReason = '视频已播完（已暂停，继续后立即出场）';
      } else {
        this.activateItem(group, st, target);
      }
      changed = true;
    }
    if (changed) this.recomputeAndEmit();
  }

  private pauseGroup(runtimeInstanceId: string): void {
    const group = this.state.activeGroups.find((g) => g.runtimeInstanceId === runtimeInstanceId);
    if (!group || group.paused || group.closing) return;
    group.paused = true;
    const now = Date.now();
    for (const [key, timer] of this.timers.entries()) {
      if (timer.runtimeInstanceId !== runtimeInstanceId) continue;
      clearTimeout(timer.handle);
      this.timers.delete(key);
      const st = group.items.find((i) => i.itemId === timer.itemId);
      if (st && st.status === 'waiting') {
        st.remainingDelayMs = Math.max(0, timer.durationMs - (now - timer.startedAt));
      }
    }
    this.recomputeAndEmit();
  }

  private resumeGroup(runtimeInstanceId: string): void {
    const group = this.state.activeGroups.find((g) => g.runtimeInstanceId === runtimeInstanceId);
    if (!group || !group.paused || group.closing || this.state.awaitingRecoveryResume) return;
    // 讲者「继续」与观众解除方框固定走同一条路径，避免余时已恢复而方芯仍实心。
    group.pinnedItemId = null;
    group.paused = false;
    const def = this.project.popupGroups[group.groupId];
    if (!def) return;

    for (const st of group.items) {
      const itemDef = def.items.find((d) => d.itemId === st.itemId);
      if (!itemDef) continue;
      if (st.status === 'ready-while-paused') {
        this.activateItem(group, st, itemDef);
      } else if (st.status === 'waiting' && itemDef.cue.type === 'afterDelay') {
        this.startDelayTimer(group, st, itemDef, st.remainingDelayMs);
      }
    }
    this.recomputeAndEmit();
  }

  private advanceNextWaitingItem(runtimeInstanceId: string): void {
    const group = this.state.activeGroups.find((g) => g.runtimeInstanceId === runtimeInstanceId);
    if (!group || group.closing) return;
    const def = this.project.popupGroups[group.groupId];
    if (!def) return;

    const next = group.items.find((i) => i.status === 'waiting' || i.status === 'ready-while-paused');
    if (!next) return;
    const key = `${runtimeInstanceId}:${next.itemId}`;
    const timer = this.timers.get(key);
    if (timer) {
      clearTimeout(timer.handle);
      this.timers.delete(key);
    }
    const itemDef = def.items.find((d) => d.itemId === next.itemId);
    if (itemDef) {
      this.activateItem(group, next, itemDef);
      this.recomputeAndEmit();
    }
  }

  private switchPopupItem(
    runtimeInstanceId: string,
    targetItemId?: string,
    delta?: 1 | -1,
    sourceItemId?: string
  ): void {
    const group = this.state.activeGroups.find(
      (g) => g.runtimeInstanceId === runtimeInstanceId && !g.closing
    );
    if (!group || group.items.length === 0) return;

    const sourceIdx = sourceItemId
      ? group.items.findIndex((i) => i.itemId === sourceItemId)
      : -1;
    const currentIdx =
      sourceIdx >= 0
        ? sourceIdx
        : Math.max(0, group.items.findIndex((i) => i.status === 'visible'));
    let nextIdx = currentIdx;
    if (targetItemId) {
      const found = group.items.findIndex((i) => i.itemId === targetItemId);
      if (found < 0) return;
      nextIdx = found;
    } else if (delta) {
      nextIdx = (currentIdx + delta + group.items.length) % group.items.length;
    }

    const targetItem = group.items[nextIdx];
    if (!targetItem) return;

    this.cancelGroupTimers(runtimeInstanceId);
    this.cancelGroupPageTimers(runtimeInstanceId);
    const keepHostKey = `${runtimeInstanceId}:${targetItem.itemId}`;
    for (const child of this.state.activeGroups) {
      if (
        !child.closing &&
        child.hostInstanceId.startsWith(`${runtimeInstanceId}:`) &&
        child.hostInstanceId !== keepHostKey
      ) {
        this.closeGroupWithDescendants(child.runtimeInstanceId);
      }
    }

    const def = this.project.popupGroups[group.groupId];
    for (let i = 0; i < group.items.length; i += 1) {
      const it = group.items[i];
      const itemDef = def?.items.find((d) => d.itemId === it.itemId);
      if (i === nextIdx) {
        if (it.status !== 'visible') {
          this.initialMediaRuns.delete(it);
          it.mediaRunId = createId('mediaRun');
          it.failedMediaSlots = undefined;
        }
        it.status = 'visible';
        it.remainingDelayMs = 0;
        it.waitingReason = undefined;
        it.activatedAt = Date.now();
        it.zOrder = this.zOrderCounter++;
        group.focusedItemId = it.itemId;
        if (itemDef) this.schedulePopupPageTimer(group, it, itemDef);
      } else if (it.status !== 'replaced' && it.status !== 'exiting') {
        it.status = 'waiting';
        it.delayStarted = false;
        it.remainingDelayMs = itemDef?.cue.type === 'afterDelay' ? itemDef.cue.delayMs : 0;
        it.waitingReason =
          itemDef?.cue.type === 'afterDelay'
            ? `等待 ${(itemDef.cue.delayMs / 1000).toFixed(1)} 秒`
            : itemDef?.cue.type === 'afterMediaEnd'
              ? '等待指定视频播放结束'
              : undefined;
      }
    }

    if (def && !group.paused) {
      for (const st of group.items) {
        if (st.status !== 'waiting') continue;
        const itemDef = def.items.find((d) => d.itemId === st.itemId);
        if (!itemDef || itemDef.cue.type !== 'afterDelay') continue;
        const shouldScheduleGroupBase = nextIdx === 0 && itemDef.cue.base === 'group';
        const shouldSchedulePrevBase =
          itemDef.cue.base === 'prevItem' && itemDef.cue.baseItemId === targetItem.itemId;
        if (shouldScheduleGroupBase || shouldSchedulePrevBase) {
          this.startDelayTimer(group, st, itemDef, st.remainingDelayMs);
        }
      }
    }
    this.recomputeAndEmit();
  }

  private closeGroupWithDescendants(runtimeInstanceId: string): void {
    const root = this.state.activeGroups.find((g) => g.runtimeInstanceId === runtimeInstanceId);
    if (!root || root.closing) return;

    this.rollback ??= this.checkpoint();
    const descendants = this.collectDescendants(runtimeInstanceId);
    const allTargets = [root, ...descendants];
    const maxDepth = Math.max(...allTargets.map((g) => g.depth));
    const stepMs = allTargets.length > 3 ? Math.max(25, Math.floor(120 / allTargets.length)) : STAGGER_STEP_MS;

    for (const g of allTargets) {
      this.cancelGroupTimers(g.runtimeInstanceId);
      this.cancelGroupPageTimers(g.runtimeInstanceId);
      g.closing = true;
      const delay = (maxDepth - g.depth) * stepMs;
      for (const it of g.items) {
        if (it.status === 'visible') {
          it.status = 'exiting';
          it.exitDelayMs = delay;
        }
      }
    }

    const maxExitDelay = Math.max(
      0,
      ...allTargets.flatMap((g) => g.items.map((it) => it.exitDelayMs ?? 0))
    );
    const targetIds = new Set(allTargets.map((g) => g.runtimeInstanceId));
    const ct = setTimeout(() => {
      if (!this.closeTimers.delete(ct)) return;
      this.state.activeGroups = this.state.activeGroups.filter((g) => !targetIds.has(g.runtimeInstanceId));
      this.recomputeAndEmit();
    }, maxExitDelay + CLOSE_ANIMATION_MS);
    this.closeTimers.add(ct);
    this.recomputeAndEmit();
  }

  private closeAllGroups(): void {
    const active = this.state.activeGroups.filter((g) => !g.closing);
    if (active.length === 0) return;
    this.rollback ??= this.checkpoint();

    const maxDepth = Math.max(...active.map((g) => g.depth));
    const stepMs = maxDepth > 3 ? Math.max(25, Math.floor(120 / maxDepth)) : STAGGER_STEP_MS;
    let maxExitDelay = 0;

    for (const g of active) {
      this.cancelGroupTimers(g.runtimeInstanceId);
      this.cancelGroupPageTimers(g.runtimeInstanceId);
      g.closing = true;
      const delay = (maxDepth - g.depth) * stepMs;
      if (delay > maxExitDelay) maxExitDelay = delay;
      for (const it of g.items) {
        if (it.status === 'visible') {
          it.status = 'exiting';
          it.exitDelayMs = delay;
        }
      }
    }

    const closingIds = new Set(active.map((g) => g.runtimeInstanceId));
    const ct = setTimeout(() => {
      if (!this.closeTimers.delete(ct)) return;
      this.state.activeGroups = this.state.activeGroups.filter((g) => !closingIds.has(g.runtimeInstanceId));
      this.recomputeAndEmit();
    }, maxExitDelay + CLOSE_ANIMATION_MS);
    this.closeTimers.add(ct);
    this.recomputeAndEmit();
  }

  private closeAllGroupsImmediate(): void {
    ++this.navEpoch;
    this.clearClocks();
    this.state.activeGroups = [];
  }

  private cancelGroupTimers(runtimeInstanceId: string): void {
    for (const [key, timer] of this.timers.entries()) {
      if (timer.runtimeInstanceId === runtimeInstanceId) {
        clearTimeout(timer.handle);
        this.timers.delete(key);
      }
    }
  }

  /**
   * Recursively close all child popup groups (and their descendants) hosted on a specific
   * exiting/replaced popup window item, without touching sibling retained windows' subtrees.
   */
  private closeDescendantsHostedOnItem(runtimeInstanceId: string, itemId: string): void {
    const hostKey = `${runtimeInstanceId}:${itemId}`;
    const directChildren = this.state.activeGroups.filter(
      (g) => !g.closing && g.hostInstanceId === hostKey
    );
    for (const child of directChildren) {
      this.closeGroupWithDescendants(child.runtimeInstanceId);
    }
  }

  private collectDescendants(runtimeInstanceId: string): RuntimeGroupInstance[] {
    const result: RuntimeGroupInstance[] = [];
    const queue = [runtimeInstanceId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const g of this.state.activeGroups) {
        const parentId = g.hostInstanceId.includes(':') ? g.hostInstanceId.split(':')[0] : g.hostInstanceId;
        if (parentId === current && !result.includes(g)) {
          result.push(g);
          queue.push(g.runtimeInstanceId);
        }
      }
    }
    return result;
  }

  private findAncestorByScene(hostInstanceId: string, sceneId: string): RuntimeGroupInstance | null {
    let cursor = hostInstanceId;
    while (cursor && cursor !== 'main') {
      const parentId = cursor.includes(':') ? cursor.split(':')[0] : cursor;
      const g = this.state.activeGroups.find((x) => x.runtimeInstanceId === parentId);
      if (!g) break;
      if (g.items.some((it) => it.sceneId === sceneId && it.status === 'visible')) {
        return g;
      }
      cursor = g.hostInstanceId;
    }
    return null;
  }

  private recomputeAndEmit(): void {
    const pausedLayers = new Set<string>();
    let topmostGlassGroupId: string | null = null;
    let visibleWindowCount = 0;

    if (this.locked) {
      pausedLayers.add('main');
    }

    for (const g of this.state.activeGroups) {
      if (g.closing) continue;
      const def = this.project.popupGroups[g.groupId];
      if (!def) continue;

      let groupHasGlass = false;
      let groupPausesLower = false;

      for (const st of g.items) {
        if (st.status === 'waiting' || st.status === 'ready-while-paused') {
          const waiting = def.items.find(d => d.itemId === st.itemId);
          if (waiting?.cue.type === 'afterMediaEnd') {
            if (st.status === 'ready-while-paused' && this.videoFor(g, waiting)?.looping !== false) st.status = 'waiting';
            if (st.status === 'waiting') st.waitingReason = this.videoWait(g, waiting);
          }
        }
        if (st.status !== 'visible') continue;
        visibleWindowCount += 1;
        if (this.locked) {
          pausedLayers.add(`${g.runtimeInstanceId}:${st.itemId}`);
        }
        const itemDef = def.items.find((d) => d.itemId === st.itemId);
        if (!itemDef) continue;
        if (itemDef.backgroundMode === 'glass') groupHasGlass = true;
        if (itemDef.lowerVideoPolicy === 'pause') groupPausesLower = true;
      }

      if (groupHasGlass) {
        topmostGlassGroupId = g.runtimeInstanceId;
      }

      if (groupPausesLower) {
        let cursor = g.hostInstanceId;
        while (cursor) {
          pausedLayers.add(cursor);
          if (cursor === 'main') break;
          const parentId = cursor.includes(':') ? cursor.split(':')[0] : cursor;
          const parent = this.state.activeGroups.find((x) => x.runtimeInstanceId === parentId);
          cursor = parent ? parent.hostInstanceId : 'main';
        }
      }
    }

    this.state.pausedVideoLayers = Array.from(pausedLayers);
    this.state.topmostGlassGroupId = topmostGlassGroupId;
    this.state.showGlobalCloseAll = visibleWindowCount >= 2;
    this.state.version += 1;

    const idle = !this.state.live.pending && !this.state.live.closingForNavigation && !this.exiting;
    if (idle) this.rollback = undefined;
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
    if (idle && this.queued && this.state.version === snapshot.version) {
      const queued = this.queued;
      this.queued = undefined;
      this.dispatch(queued);
    }
  }
}
