import type {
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

export interface StagePlaybackState {
  version: number;
  currentMainSceneId: string | null;
  mainTransitionKey: number;
  mainTransitionDirection: 1 | -1;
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

export type PlaybackCommand =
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
  | { type: 'restart-current-main' };

export interface PlaybackEngineCallbacks {
  onStateChange?: (state: StagePlaybackState) => void;
}

export interface GroupDefinitionLookup {
  group: PopupGroup;
  items: PopupItem[];
}
