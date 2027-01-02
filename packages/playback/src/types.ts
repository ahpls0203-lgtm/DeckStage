import type {
  AnimationRecoveryState,
  MediaPlaybackRecoveryState,
  PopupGroup,
  PopupItem,
  PopupPage,
  RecoverySnapshot,
} from '@deckstage/project';

export type RuntimeItemStatus = 'waiting' | 'ready-while-paused' | 'entering' | 'visible' | 'exiting' | 'replaced';

export interface RuntimePopupItemState {
  itemId: string;
  index: number;
  sceneId: string;
  pages: PopupPage[];
  activePageIndex: number;
  pageTransitionKey: number;
  mediaRunId: string;
  failedMediaSlots?: readonly string[];
  pageTransitionDirection: 1 | -1;
  pagePinned: boolean;
  pageManualTakeover: boolean;
  pageRemainingMs: number;
  // 仅讲者快照携带运行中的截止时刻。暂停、固定和恢复等待使用冻结的余时。
  pageDueAt?: number;
  delayDueAt?: number;
  zOrder: number;
  status: RuntimeItemStatus;
  remainingDelayMs: number;
  delayStarted?: boolean;
  waitingReason?: string;
  activatedAt?: number;
  exitDelayMs?: number;
}

export interface RuntimeGroupInstance {
  runtimeInstanceId: string;
  groupId: string;
  hotspotId: string;
  hostInstanceId: string; // 'main' or parent runtimeInstanceId:itemId
  originRect?: { x: number; y: number; width: number; height: number };
  activationEpoch: number;
  openedAt: number;
  paused: boolean;
  pinnedItemId: string | null;
  focusedItemId: string | null;
  closing: boolean;
  retained: boolean;
  depth: number;
  items: RuntimePopupItemState[];
}

export interface LiveStageState {
  mode: 'live' | 'hold' | 'black';
  epoch: number;
  instanceId: string;
  returnSceneId?: string;
  pending?: 'capture' | 'sending' | 'returning' | 'resume' | 'navigate' | 'restoring';
  closingForNavigation?: boolean;
  fault?: string;
  retryable?: boolean;
}

export interface StageIdentity {
  epoch: number;
  instanceId: string;
}

export interface StageSample {
  mediaStates: Record<string, MediaPlaybackRecoveryState>;
  animationStates: Record<string, AnimationRecoveryState>;
  ink?: string;
}

export interface StagePlaybackState {
  live?: LiveStageState;
  restoredAnimationStates?: Record<string, AnimationRecoveryState>;
  restoredInk?: string;
  version: number;
  currentMainSceneId: string | null;
  mainTransitionKey: number;
  mainTransitionDirection: 1 | -1;
  /** 仅由当前反向待办派生，观众端把原层保留到首跳确认，不写入存档。 */
  retainOutgoingSceneId?: string;
  activeGroups: RuntimeGroupInstance[];
  /** Runtime layer keys ('main' or `${runtimeInstanceId}:${itemId}`) whose videos should pause */
  pausedVideoLayers: string[];
  /** Topmost group runtimeInstanceId that has an active glass backdrop mask */
  topmostGlassGroupId: string | null;
  /** Whether global big × should be shown (>= 2 visible popup windows) */
  showGlobalCloseAll: boolean;
  /** Presenter-controlled hotspot hint on audience screen */
  showAudienceHotspotHints: boolean;
  /** Presenter laser pointer (normalized 0..1) */
  laserPoint: { x: number; y: number } | null;
  /** True after live recovery when waiting for speaker to explicitly click Resume */
  awaitingRecoveryResume: boolean;
  /** Restored media timecodes & paused/ended state keyed by `${layerKey}:${sceneId}:${slotId}` */
  restoredMediaStates?: Record<string, MediaPlaybackRecoveryState>;
  /** Explicit indicator distinguishing exact timecode recovery vs legacy start-of-media fallback */
  recoveryMediaMode?: 'none' | 'exact' | 'fallback-start';
}

// 观众回执必须绑定本次切换。旧调用可省略业务命令的标识，桌面宿主另验窗口和会话。
export type StageReport = StageIdentity & (
  | ({ type: 'stage-captured' } & StageSample)
  | ({ type: 'stage-sample' } & StageSample)
  | ({ type: 'stage-ready' } & Partial<StageSample>)
  | { type: 'stage-failed'; reason: string }
);

export type PlaybackCommand = StageReport | (Partial<StageIdentity> & (
  | { type: 'stage-hold' }
  | { type: 'stage-resume' }
  | { type: 'stage-black' }
  | { type: 'stage-unblack' }
  | { type: 'stage-send'; sceneId: string }
  | { type: 'stage-return' }
  | { type: 'stage-retry' }
  | { type: 'stage-clear-fault' }
  | { type: 'stage-cancel-queue' }
  | { type: 'stage-protect'; reason: string; black?: boolean; rendererLost?: boolean }
  | { type: 'nav-next' }
  | { type: 'nav-prev' }
  | { type: 'nav-home' }
  | { type: 'nav-last' }
  | { type: 'nav-goto'; sceneId: string }
  | {
      type: 'trigger-hotspot';
      hostInstanceId: string;
      hotspotId: string;
      originRect?: { x: number; y: number; width: number; height: number };
    }
  | { type: 'switch-popup-item'; runtimeInstanceId: string; targetItemId?: string; delta?: 1 | -1 }
  | { type: 'click-popup-square'; runtimeInstanceId: string; targetItemId: string; sourceItemId?: string }
  | {
      type: 'switch-popup-page';
      runtimeInstanceId: string;
      itemId: string;
      targetPageIndex?: number;
      delta?: 1 | -1;
      source: 'hotspot' | 'circle';
    }
  | { type: 'close-popup-item'; runtimeInstanceId: string; itemId: string }
  | { type: 'close-group'; runtimeInstanceId: string }
  | { type: 'close-all' }
  | { type: 'pause-group'; runtimeInstanceId: string }
  | { type: 'resume-group'; runtimeInstanceId: string }
  | { type: 'advance-next-item'; runtimeInstanceId: string }
  | {
      type: 'media-ended' | 'media-failed' | 'media-recovered';
      runtimeInstanceId: string;
      itemId: string;
      mediaSlotId: string;
      mediaRunId?: string;
      pageTransitionKey?: number;
    }
  | { type: 'toggle-audience-hints'; enabled?: boolean }
  | { type: 'set-laser'; point: { x: number; y: number } | null }
  | { type: 'restore-snapshot'; snapshot: RecoverySnapshot; pauseOnRestore?: boolean }
  | { type: 'resume-from-recovery' }
  | { type: 'restart-current-main' }
));

export interface PlaybackEngineCallbacks {
  requireStageAck?: boolean;
  onStateChange?: (state: StagePlaybackState) => void;
}

export interface GroupDefinitionLookup {
  group: PopupGroup;
  items: PopupItem[];
}
