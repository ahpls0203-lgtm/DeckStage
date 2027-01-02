import type { RecoveryContext, RecoveryReceipt } from '../shared/ipc.js';
import type {
  DeckProject,
  MediaPlaybackRecoveryState,
  RecoverySnapshot,
} from '@deckstage/project';

export interface LiveRecoverySessionConfig {
  context?: RecoveryContext;
  audienceSender: unknown;
  portableProject: DeckProject;
  exportSnapshot: (
    mediaStates: Record<string, MediaPlaybackRecoveryState>
  ) => RecoverySnapshot;
  initialMediaStates?: Record<string, MediaPlaybackRecoveryState>;
}

export interface LiveRecoveryCoordinatorOptions {
  persist: (
    portableProject: DeckProject,
    snapshot: RecoverySnapshot,
    context?: RecoveryContext
  ) => Promise<{ ok: boolean; error?: string } | void>;
  /** Trailing debounce for discrete playback state transitions (page/popup commands). Default: 600ms */
  stateDebounceMs?: number;
  /** Bounded interval for continuous media timeupdate reporting. Default: 1500ms */
  mediaIntervalMs?: number;
  /** Hard upper bound from first dirty signal to disk write (prevents debounce starvation). Default: 1500ms */
  maxWaitMs?: number;
  now?: () => number;
}

interface ActiveSession {
  id: number;
  context?: RecoveryContext;
  audienceSender: unknown;
  portableProject: DeckProject;
  exportSnapshot: (
    mediaStates: Record<string, MediaPlaybackRecoveryState>
  ) => RecoverySnapshot;
  mediaStates: Record<string, MediaPlaybackRecoveryState>;
  dirty: boolean;
  dirtySinceMs: number | null;
  persistedCount: number;
  receipt?: RecoveryReceipt;
}

/**
 * Coordinates crash-resilient live presentation recovery writes:
 * - Prevents debounce starvation during continuous video timeupdate reports via a single pending timer + maxWait bound.
 * - Strictly binds media reports & scheduled writes to the active presentation session and its Audience WebContents.
 * - Serializes disk writes (single-flight) and clears all stale media state on session switch or close.
 * - Performs at most one final exit flush on normal session teardown.
 */
export class LiveRecoveryCoordinator {
  private readonly persist: LiveRecoveryCoordinatorOptions['persist'];
  private readonly stateDebounceMs: number;
  private readonly mediaIntervalMs: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;

  private nextSessionId = 1;
  private activeSession: ActiveSession | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDueAtMs: number | null = null;
  private inFlightSessionId: number | null = null;
  private inFlightPromise: Promise<void> | null = null;

  constructor(options: LiveRecoveryCoordinatorOptions) {
    this.persist = options.persist;
    this.stateDebounceMs = options.stateDebounceMs ?? 600;
    this.mediaIntervalMs = options.mediaIntervalMs ?? 1500;
    this.maxWaitMs = options.maxWaitMs ?? 1500;
    this.now = options.now ?? (() => Date.now());
  }

  beginSession(config: LiveRecoverySessionConfig): number {
    if (this.activeSession) {
      void this.endSession();
    }
    this.clearTimer();
    const id = this.nextSessionId++;
    this.activeSession = {
      id,
      context: config.context,
      audienceSender: config.audienceSender,
      portableProject: config.portableProject,
      exportSnapshot: config.exportSnapshot,
      mediaStates: config.initialMediaStates ? { ...config.initialMediaStates } : {},
      dirty: true,
      dirtySinceMs: this.now(),
      persistedCount: 0,
    };
    this.schedule('state');
    return id;
  }

  // 观众进程重新创建时保留当前记录、写入序号和最后一次可靠采样。
  replaceAudience(previous: unknown, replacement: unknown): boolean {
    if (!this.activeSession || this.activeSession.audienceSender !== previous) return false;
    this.activeSession.audienceSender = replacement;
    return true;
  }

  getActiveSessionId(): number | null {
    return this.activeSession?.id ?? null;
  }

  getActiveMediaStates(): Record<string, MediaPlaybackRecoveryState> {
    return this.activeSession ? { ...this.activeSession.mediaStates } : {};
  }

  reportMediaStates(
    sender: unknown,
    states: Record<string, MediaPlaybackRecoveryState>
  ): boolean {
    const session = this.activeSession;
    if (!session || sender !== session.audienceSender) {
      return false;
    }
    if (!states || typeof states !== 'object') {
      return false;
    }
    session.mediaStates = { ...states };
    this.markDirty('media');
    return true;
  }

  notifyPlaybackStateChanged(immediate = false): void {
    if (!this.activeSession) return;
    if (immediate) {
      // 若上笔仍在写，沿用现有串行队列，前一笔完成后立即取最新完整状态。
      this.activeSession.dirty = true;
      this.activeSession.dirtySinceMs = this.now() - this.maxWaitMs;
      this.clearTimer();
      this.triggerFlush(this.activeSession.id);
      return;
    }
    this.markDirty('state');
  }

  /**
   * End the active presentation session cleanly:
   * - Cancels any pending timer immediately
   * - Detaches the active session & clears media state so stale IPC reports are ignored
   * - Performs at most ONE final exit flush if dirty or never persisted yet
   */
  async endSession(): Promise<RecoveryReceipt> {
    this.clearTimer();
    const ending = this.activeSession;
    this.activeSession = null;

    if (!ending) {
      await this.inFlightPromise;
      return { ok: false, error: '当前没有放映会话' };
    }

    const shouldFlush = ending.dirty || ending.persistedCount === 0;
    const finalSnapshot = shouldFlush
      ? ending.exportSnapshot({ ...ending.mediaStates })
      : null;
    ending.mediaStates = {};
    ending.dirty = false;
    ending.dirtySinceMs = null;

    if (!finalSnapshot) {
      await this.inFlightPromise;
      return ending.receipt ?? { ok: false, error: '现场保存未确认' };
    }

    const runFinal = async () => {
      try {
        ending.receipt = await this.persist(ending.portableProject, finalSnapshot, ending.context) ?? { ok: true };
      } catch (error) {
        ending.receipt = { ok: false, error: String(error) };
      }
    };

    const chained = this.inFlightPromise
      ? this.inFlightPromise.then(runFinal, runFinal)
      : runFinal();
    const pending = chained.finally(() => {
      if (this.inFlightPromise === pending) {
        this.inFlightPromise = null;
      }
    });
    this.inFlightPromise = pending;
    await pending;
    return ending.receipt ?? { ok: false, error: '现场保存未确认' };
  }

  /**
   * Simulate an abrupt process kill/crash in tests without performing normal exit flush.
   */
  abortForTest(): void {
    this.clearTimer();
    this.activeSession = null;
    this.inFlightSessionId = null;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timerDueAtMs = null;
  }

  private markDirty(reason: 'state' | 'media'): void {
    const session = this.activeSession;
    if (!session) return;
    session.dirty = true;
    if (session.dirtySinceMs === null) {
      session.dirtySinceMs = this.now();
    }
    if (this.inFlightSessionId === session.id) {
      // Single-flight: follow-up will be scheduled as soon as the current write finishes
      return;
    }
    this.schedule(reason);
  }

  private schedule(reason: 'state' | 'media'): void {
    const session = this.activeSession;
    if (!session || !session.dirty) return;
    if (this.inFlightSessionId === session.id) return;

    const currentNow = this.now();
    const dirtySince = session.dirtySinceMs ?? currentNow;
    const maxDueAt = dirtySince + this.maxWaitMs;
    const remainingMaxWait = Math.max(0, maxDueAt - currentNow);

    if (reason === 'media') {
      // Single pending timer: never push back an existing timer that already satisfies maxWait
      if (this.timer !== null && this.timerDueAtMs !== null && this.timerDueAtMs <= maxDueAt) {
        return;
      }
      const delay = Math.min(this.mediaIntervalMs, remainingMaxWait);
      this.armTimer(session.id, currentNow + delay, delay);
      return;
    }

    // Discrete playback state change: debounce promptly while strictly respecting maxWait
    const delay = Math.min(this.stateDebounceMs, remainingMaxWait);
    const desiredDueAt = currentNow + delay;
    if (this.timer !== null && this.timerDueAtMs !== null && this.timerDueAtMs <= desiredDueAt) {
      return;
    }
    this.armTimer(session.id, desiredDueAt, delay);
  }

  private armTimer(expectedSessionId: number, dueAtMs: number, delayMs: number): void {
    this.clearTimer();
    if (delayMs <= 0) {
      this.triggerFlush(expectedSessionId);
      return;
    }
    this.timerDueAtMs = dueAtMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerDueAtMs = null;
      this.triggerFlush(expectedSessionId);
    }, delayMs);
  }

  private triggerFlush(expectedSessionId: number): void {
    const session = this.activeSession;
    if (!session || session.id !== expectedSessionId) return;
    if (!session.dirty && session.persistedCount > 0) return;
    if (this.inFlightSessionId === session.id) return;

    const snapshot = session.exportSnapshot({ ...session.mediaStates });
    const portableProject = session.portableProject;
    const prevDirtySince = session.dirtySinceMs ?? this.now();
    session.dirty = false;
    session.dirtySinceMs = null;
    this.inFlightSessionId = session.id;

    const run = async () => {
      let persistedOk = false;
      try {
        const res = await this.persist(portableProject, snapshot, session.context);
        session.receipt = res ?? { ok: true };
        persistedOk = session.receipt.ok;
        if (persistedOk && this.activeSession && this.activeSession.id === expectedSessionId) {
          this.activeSession.persistedCount += 1;
        }
      } catch (error) {
        session.receipt = { ok: false, error: String(error) };
        persistedOk = false;
      } finally {
        if (this.inFlightSessionId === expectedSessionId) {
          this.inFlightSessionId = null;
        }
        if (this.activeSession && this.activeSession.id === expectedSessionId) {
          if (!persistedOk) {
            // Never mark ok:false / thrown writes as persisted; keep dirty and retry on next bounded interval
            this.activeSession.dirty = true;
            if (this.activeSession.dirtySinceMs === null) {
              this.activeSession.dirtySinceMs = prevDirtySince;
            }
            this.armTimer(expectedSessionId, this.now() + this.mediaIntervalMs, this.mediaIntervalMs);
          } else if (this.activeSession.dirty) {
            this.schedule('media');
          }
        }
      }
    };

    const chained = this.inFlightPromise ? this.inFlightPromise.then(run, run) : run();
    const pending = chained.finally(() => {
      if (this.inFlightPromise === pending) {
        this.inFlightPromise = null;
      }
    });
    this.inFlightPromise = pending;
  }
}
