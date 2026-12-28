import {
  createId, getPopupItemPages, resolveVideoCue, cueProblem, type CueVideo,
  type DeckProject,
  type MediaPlaybackRecoveryState,
  type PopupItem,
  type RecoverySnapshot,
} from '@deckstage/project';
import type {
  PlaybackCommand,
  PlaybackEngineCallbacks,
  RuntimeGroupInstance,
  RuntimePopupItemState,
  StagePlaybackState,
} from './types.js';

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
  private state: StagePlaybackState;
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
    const initialMain = project.homeSceneId ?? project.mainOrder[0] ?? Object.keys(project.scenes)[0] ?? null;
    this.state = {
      version: 1,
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

  getState(): StagePlaybackState {
    return {
      ...this.state,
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
    for (const t of this.timers.values()) clearTimeout(t.handle);
    this.timers.clear();
    for (const pt of this.pageTimers.values()) clearTimeout(pt.handle);
    this.pageTimers.clear();
    for (const ct of this.closeTimers) clearTimeout(ct);
    this.closeTimers.clear();
    this.listeners.clear();
  }

  handleEscape(): boolean {
    const openGroups = this.state.activeGroups.filter((g) => !g.closing);
    if (openGroups.length === 0) return false;
    const topmost = openGroups[openGroups.length - 1];
    this.dispatch({ type: 'close-group', runtimeInstanceId: topmost.runtimeInstanceId });
    return true;
  }

  dispatch(cmd: PlaybackCommand): void {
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
      case 'restart-current-main':
        this.state.awaitingRecoveryResume = false;
        this.state.restoredMediaStates = undefined;
        this.state.recoveryMediaMode = 'none';
        this.recoveryHoldTargetPaused.clear();
        this.closeAllGroupsImmediate();
        this.state.mainTransitionKey += 1;
        this.recomputeAndEmit();
        return;
      case 'restore-snapshot':
        this.restoreSnapshot(cmd.snapshot, cmd.pauseOnRestore);
        return;
      case 'resume-from-recovery':
        this.resumeFromRecovery();
        return;
    }
  }

  exportRecoverySnapshot(
    mediaTimes: Record<string, number> = {},
    mediaStates?: Record<string, MediaPlaybackRecoveryState>
  ): RecoverySnapshot {
    const now = Date.now();
    const normalizedMediaStates: Record<string, MediaPlaybackRecoveryState> = {};
    const normalizedMediaTimes: Record<string, number> = { ...mediaTimes };
    if (mediaStates) {
      for (const [k, v] of Object.entries(mediaStates)) {
        if (typeof v?.currentTime === 'number' && Number.isFinite(v.currentTime) && v.currentTime >= 0) {
          normalizedMediaStates[k] = {
            currentTime: v.currentTime,
            paused: Boolean(v.paused),
            ended: Boolean(v.ended),
          };
          normalizedMediaTimes[k] = v.currentTime;
        }
      }
    }
    return {
      savedAt: new Date(now).toISOString(),
      projectRevision: this.project.activeRevision,
      currentMainSceneId: this.state.currentMainSceneId ?? '',
      mediaStates: Object.keys(normalizedMediaStates).length > 0 ? normalizedMediaStates : undefined,
      activeGroups: this.state.activeGroups
        .filter((g) => !g.closing)
        .map((g) => {
          const itemStates: Record<
            string,
            {
              activePageIndex: number;
              activePageId?: string;
              pagePinned: boolean;
              pageManualTakeover: boolean;
              pageRemainingMs: number;
              remainingDelayMs?: number;
              delayStarted?: boolean;
              status?: RuntimePopupItemState['status'];
            }
          > = {};
          for (const item of g.items) {
            const key = `${g.runtimeInstanceId}:${item.itemId}`;
            const running = this.pageTimers.get(key);
            const liveRemainingMs = running
              ? Math.max(1, Math.round(running.durationMs - (now - running.startedAt)))
              : item.pageRemainingMs;
            const runningDelay = this.timers.get(key);
            const liveDelayMs = runningDelay
              ? Math.max(0, Math.round(runningDelay.durationMs - (now - runningDelay.startedAt)))
              : item.remainingDelayMs;
            itemStates[item.itemId] = {
              activePageIndex: item.activePageIndex,
              activePageId: item.pages[item.activePageIndex]?.pageId,
              pagePinned: item.pagePinned,
              pageManualTakeover: item.pageManualTakeover,
              pageRemainingMs: liveRemainingMs,
              remainingDelayMs: liveDelayMs,
              delayStarted: item.delayStarted,
              status: item.status,
            };
          }
          return {
            runtimeInstanceId: g.runtimeInstanceId,
            groupId: g.groupId,
            hotspotId: g.hotspotId,
            hostInstanceId: g.hostInstanceId,
            visibleItemIds: g.items.filter((i) => i.status === 'visible').map((i) => i.itemId),
            mediaTimes: normalizedMediaTimes,
            pinnedItemId: g.pinnedItemId,
            focusedItemId: g.focusedItemId,
            paused: g.paused,
            itemStates,
          };
        }),
    };
  }

  private restoreSnapshot(snapshot: RecoverySnapshot, pauseOnRestore?: boolean): void {
    this.closeAllGroupsImmediate();
    this.recoveryHoldTargetPaused.clear();
    // Default safe hold: pause media & timers until speaker explicitly clicks Resume unless pauseOnRestore === false
    const holdOnRestore = pauseOnRestore ?? true;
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
    this.state.restoredMediaStates =
      Object.keys(restoredMedia).length > 0 ? restoredMedia : undefined;

    for (const saved of snapshot.activeGroups) {
      const groupDef = this.project.popupGroups[saved.groupId];
      if (!groupDef) continue;
      const instance = this.createGroupInstance(
        saved.groupId,
        saved.hotspotId,
        saved.hostInstanceId,
        undefined,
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
    this.state.recoveryMediaMode = !stageHasMedia
      ? 'none'
      : this.state.restoredMediaStates
        ? 'exact'
        : 'fallback-start';

    this.recomputeAndEmit();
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

  private navigateMainDelta(delta: number): void {
    const order = this.project.mainOrder;
    if (order.length === 0) return;
    const idx = this.state.currentMainSceneId ? order.indexOf(this.state.currentMainSceneId) : 0;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= order.length) return;
    this.navigateToMain(order[nextIdx], delta < 0 ? -1 : 1);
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
    if (targetSceneId === this.state.currentMainSceneId) return;
    this.state.restoredMediaStates = undefined;
    this.state.recoveryMediaMode = 'none';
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
            this.closeDescendantsHostedOnItem(group.runtimeInstanceId, st.itemId);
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

    if (toCloseIds.size > 0 || partialCleanups.length > 0) {
      this.recomputeAndEmit();
      const ct = setTimeout(() => {
        this.closeTimers.delete(ct);
        this.state.activeGroups = this.state.activeGroups.filter((g) => !toCloseIds.has(g.runtimeInstanceId));
        for (const pc of partialCleanups) {
          const g = this.state.activeGroups.find((x) => x.runtimeInstanceId === pc.runtimeInstanceId);
          if (g) {
            for (const it of g.items) {
              if (it.status === 'exiting' && pc.exitingItemIds.has(it.itemId)) this.retireItem(g, it);
            }
          }
        }
        if (this.navEpoch === myNavEpoch) {
          this.state.currentMainSceneId = targetSceneId;
          this.state.mainTransitionDirection = direction;
          this.state.mainTransitionKey += 1;
        }
        this.recomputeAndEmit();
      }, 240);
      this.closeTimers.add(ct);
    } else {
      this.state.currentMainSceneId = targetSceneId;
      this.state.mainTransitionDirection = direction;
      this.state.mainTransitionKey += 1;
      this.recomputeAndEmit();
    }
  }

  private triggerHotspot(
    hostInstanceId: string,
    hotspotId: string,
    originRect?: { x: number; y: number; width: number; height: number }
  ): void {
    const hs = this.project.hotspots[hotspotId];
    if (!hs || hs.disabled) return;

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
    if (this.state.awaitingRecoveryResume) return;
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
        this.closeTimers.delete(ct);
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

    this.recomputeAndEmit();

    const ct = setTimeout(() => {
      this.closeTimers.delete(ct);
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
  }

  private startDelayTimer(
    group: RuntimeGroupInstance,
    itemState: RuntimePopupItemState,
    itemDef: PopupItem,
    delayMs: number
  ): void {
    const key = `${group.runtimeInstanceId}:${itemState.itemId}`;
    // 固定和恢复不能提前启动以另一窗出场为起点的倒计时。已启动的任务即使前窗关闭仍保留余时。
    if (this.timers.has(key)) return;
    if (itemDef.cue.base === 'prevItem' && !itemState.delayStarted &&
        !group.items.some(st => st.itemId === itemDef.cue.baseItemId && st.status === 'visible')) return;
    itemState.delayStarted = true;

    const epoch = group.activationEpoch;
    const safeDelay = Math.max(0, delayMs);
    const handle = setTimeout(() => {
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

    this.recomputeAndEmit();

    const maxExitDelay = Math.max(
      0,
      ...allTargets.flatMap((g) => g.items.map((it) => it.exitDelayMs ?? 0))
    );
    const targetIds = new Set(allTargets.map((g) => g.runtimeInstanceId));
    const ct = setTimeout(() => {
      this.closeTimers.delete(ct);
      this.state.activeGroups = this.state.activeGroups.filter((g) => !targetIds.has(g.runtimeInstanceId));
      this.recomputeAndEmit();
    }, maxExitDelay + CLOSE_ANIMATION_MS);
    this.closeTimers.add(ct);
  }

  private closeAllGroups(): void {
    const active = this.state.activeGroups.filter((g) => !g.closing);
    if (active.length === 0) return;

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

    this.recomputeAndEmit();

    const closingIds = new Set(active.map((g) => g.runtimeInstanceId));
    const ct = setTimeout(() => {
      this.closeTimers.delete(ct);
      this.state.activeGroups = this.state.activeGroups.filter((g) => !closingIds.has(g.runtimeInstanceId));
      this.recomputeAndEmit();
    }, maxExitDelay + CLOSE_ANIMATION_MS);
    this.closeTimers.add(ct);
  }

  private closeAllGroupsImmediate(): void {
    ++this.navEpoch;
    for (const timer of this.closeTimers) clearTimeout(timer);
    this.closeTimers.clear();
    for (const t of this.timers.values()) clearTimeout(t.handle);
    this.timers.clear();
    for (const pt of this.pageTimers.values()) clearTimeout(pt.handle);
    this.pageTimers.clear();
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

    if (this.state.awaitingRecoveryResume) {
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
        if (this.state.awaitingRecoveryResume) {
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

    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
