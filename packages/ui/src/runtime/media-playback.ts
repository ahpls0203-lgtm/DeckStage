import type { MediaPlaybackRecoveryState } from '@deckstage/project';

interface StartingClip {
  ready: Promise<boolean>;
  release: (success: boolean) => void;
  active: () => boolean;
  media: HTMLMediaElement;
  origin: number;
  clock: AbortController;
  waitForClock: (wait: boolean) => void;
}

const audible = (m: HTMLMediaElement) => !m.muted && m.volume > 0;
const startTimeoutMs = 12000;

// Chromium 在静音和开声时可能使用不同的输出时钟。仅跟随同批有声路，
// 各自扣掉起点，保留原稿裁剪和先前停播形成的时差。
function followClock(lead: StartingClip, clip: StartingClip): void {
  const source = lead.media, m = clip.media;
  const { signal } = clip.clock;
  const stop = () => clip.clock.abort();
  let applied = 1;
  const valid = () => lead.active() && clip.active() && !source.paused && audible(source) && !audible(m) &&
    source.playbackRate === 1 && m.playbackRate === applied;
  const buffered = () => source.readyState >= 3 && m.readyState >= 3;
  const drift = () => (m.currentTime - clip.origin) - (source.currentTime - lead.origin);
  const began = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const catchUpRate = 1.25;
  // 组内临时静音已解除，此时的作者静音与原有保调设置决定能否接管。
  let allowPitch = m.muted && m.defaultPlaybackRate === 1 && m.preservesPitch === true;
  let ownsPitch = false;
  const setPitch = (preserve: boolean) => {
    // 旧播放器可能没有可写的保调开关，仍可按原生速率跟随。
    try { return Reflect.set(m, 'preservesPitch', preserve) && m.preservesPitch === preserve; }
    catch { return false; }
  };
  const adjust = (rate: number) => {
    // 外部恢复保调后，本批不再抢回。
    if (ownsPitch && m.preservesPitch !== false) ownsPitch = allowPitch = false;
    if (ownsPitch && (rate === 1 || m.playbackRate !== applied || m.defaultPlaybackRate !== 1 || !m.muted)) {
      if (!m.preservesPitch && !setPitch(true)) console.warn('静音跟随结束，未能恢复音高保持');
      ownsPitch = false;
    }
    // 仅撤销本次写入的速度，外部接管后不覆盖。
    if (m.playbackRate === applied && applied !== rate) {
      // 静音轨短时追赶无需保调缓冲。只接管自己能恢复的默认配置。
      if (rate === catchUpRate && allowPitch && !ownsPitch) {
        ownsPitch = m.muted && m.defaultPlaybackRate === 1 && m.preservesPitch && setPitch(false);
        if (!ownsPitch) allowPitch = false;
      }
      m.playbackRate = rate;
      applied = m.playbackRate;
    }
  };
  const hold = () => {
    if (applied === 0 || m.paused) return;
    // 零速只冻结原生时钟，不改播停意图。自定义默认速率或不支持零速的
    // 播放器继续使用原来的暂停和恢复，不能把不兼容的速率留给用户。
    if (m.defaultPlaybackRate === 1) {
      try {
        adjust(0);
        if (applied === 0) return;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotSupportedError')) throw error;
      }
    }
    adjust(1);
    clip.waitForClock(true);
  };
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    adjust(1);
    // 同一轮保护会依次撤销所有成员，给仍在等候的静音路留出撤销机会。
    queueMicrotask(() => clip.waitForClock(false));
  }, { once: true });
  lead.clock.signal.addEventListener('abort', stop, { signal });
  for (const media of [source, m]) {
    for (const event of ['seeking','ended','error','emptied']) media.addEventListener(event, stop, { signal });
  }

  // 用原生进度事件收敛长期漂移，不反复寻址或常驻逐帧计时。
  // 20 ms 才开始修正，回到 8 ms 内即还原，避免调度噪声来回触发变速。
  const sync = () => {
    if (!valid() || m.paused) return stop();
    const delta = drift();
    const settled = Math.abs(delta) <= (applied === 1 ? .020 : .008);
    adjust(settled || !buffered() ? 1 : delta > 0 ? .96 : 1.04);
  };
  const start = () => {
    if (!valid() || (m.paused && applied !== 1)) return stop();
    const elapsed = source.currentTime - lead.origin;
    if (elapsed >= 0 && elapsed < .32 && performance.now() - began < 1500) {
      const delta = drift();
      // 设备打开慢、明显抢跑时仍原地短等。30 fps 一帧以内的时钟波动
      // 只让静音路连续减速，沿用 18 ms 介入、5 ms 退出，避免反复停播和重启。
      if (delta > 1 / 30) {
        hold();
      } else if (delta < .005) {
        clip.waitForClock(false);
        // 首帧就绪后静音路仍可能短暂停滞。沿用 20/8 ms 滞回，
        // 仅在首段缓冲充足时加速追齐，320 ms 后交回常规校准。
        const behind = delta < (applied > 1 ? -.008 : -.020);
        adjust(behind && !m.paused && buffered() ? catchUpRate : 1);
      } else if (!m.paused && applied !== 0) {
        adjust((applied < 1 || delta > .018) && buffered() ? .96 : 1);
      }
      timer = setTimeout(start, 8);
      return;
    }
    if (applied === 0) adjust(1);
    clip.waitForClock(false);
    for (const media of [source, m]) {
      for (const event of ['pause','volumechange','ratechange','waiting']) media.addEventListener(event, sync, { signal });
    }
    source.addEventListener('timeupdate', sync, { signal });
    sync();
  };
  start();
}

// 同一轮启动的媒体共用放行时刻。任一路拒播时，其余路均不得出声。
export class MediaStartGroup {
  private waiting: Array<{
    available: () => boolean;
    launch: () => void;
    fail: () => void;
    detach: () => void;
  }> = [];

  // 一次挂载的自动播放实例先完成元数据、裁剪定位和首帧加载，不能让先解码的路抢跑。
  prepare(m: HTMLMediaElement, available: () => boolean, launch: () => void, fail: () => void): () => void {
    const batch = this.waiting;
    let cancelled = false;
    const events = ['loadeddata', 'canplay', 'seeked', 'error'];
    let timeout: ReturnType<typeof setTimeout>;
    const check = () => {
      if (this.waiting === batch || !batch.length) return;
      if (!batch.every(item => item.available())) return;
      const starts = batch.splice(0);
      for (const item of starts) item.detach();
      for (const item of starts) item.launch();
    };
    const detach = () => {
      clearTimeout(timeout);
      for (const name of events) m.removeEventListener(name, check);
    };
    batch.push({
      available: () => cancelled || available(),
      launch: () => { if (!cancelled) launch(); },
      fail: () => { if (!cancelled && !available()) fail(); },
      detach,
    });
    for (const name of events) m.addEventListener(name, check);
    if (batch.length === 1) {
      timeout = setTimeout(() => {
        const waiting = batch.splice(0);
        for (const item of waiting) item.detach();
        for (const item of waiting) item.fail();
      }, startTimeoutMs);
      queueMicrotask(() => {
        this.waiting = [];
        check();
      });
    }
    return () => { cancelled = true; check(); };
  }

  private batch: { current: () => boolean; start: (grouped: boolean) => StartingClip }[] = [];

  // 页面与弹窗共享同一批次。到本轮操作完成才知道仍要播放的实例数，不能以页面槽位数推断。
  join(current: () => boolean, start: (grouped: boolean) => StartingClip): void {
    this.batch.push({ current, start });
    if (this.batch.length > 1) return;
    queueMicrotask(() => {
      const commands = this.batch;
      this.batch = [];
      const active = commands.filter(command => command.current());
      const clips = active.map(command => command.start(active.length > 1));
      if (clips.length < 2) return;
      void Promise.all(clips.map(item => item.ready)).then(results => {
        const success = results.every(Boolean);
        for (const item of clips) item.release(success);
        if (!success) return;
        const lead = clips.find(c => c.active() && audible(c.media));
        if (lead) for (const clip of clips) {
          if (clip.active() && !audible(clip.media)) followClock(lead, clip);
        }
      });
    });
  }
}

// 每个实际元素各持有一份状态。同一素材的多个窗口、内页和图元不可共享播放意图。
export class MediaPlayback {
  onFailure?: () => void;
  onPlayIntent?: (active: boolean) => void;
  private pendingPlay = false;
  private pendingSeek: { time: number; initial: boolean } | null = null;
  private restored = false;
  private exactSeek = false;
  private directlyControlled = false;
  private cut = false;
  private authoredMute = false;
  private trimStart = 0;
  private trimOutMs?: number;
  private tailMs = 0;
  private terminal = false;
  private revision = 0;
  private waitingForGroup = false;
  private startFrozen = false;
  private stopped = false;
  private clockWaiting = false;
  private clock?: AbortController;
  private cancelPreparation?: () => void;

  get trimmed(): boolean {
    return this.cut;
  }

  setAudio(muted: boolean, volume: number): void {
    // volumechange 是异步事件，写入静音或零音量之前先同步归还跟随设置。
    const crossesZero = (this.media.volume === 0) !== (volume === 0);
    if (this.authoredMute !== muted || (!muted && crossesZero)) this.clock?.abort();
    this.authoredMute = muted;
    this.updateMute();
    this.media.volume = volume;
  }

  private updateMute(): void {
    this.media.muted = this.stopped || this.held || this.cut || this.waitingForGroup || this.authoredMute;
  }

  snapshot(mediaRunId?: string): MediaPlaybackRecoveryState {
    const m = this.media;
    const end = trimEndpoint(m.duration, this.trimOutMs, this.tailMs);
    const ended = this.terminal || m.ended || (this.cut && !m.loop);
    return {
      currentTime: this.pendingSeek?.time ?? m.currentTime,
      paused: ended || (m.paused && !this.pendingPlay && !this.clockWaiting),
      ended,
      muted: this.authoredMute,
      volume: m.volume,
      trimInMs: this.trimStart * 1000,
      ...(end === undefined ? {} : { trimOutMs: end * 1000 }),
      mediaRunId,
      directlyControlled: this.directlyControlled,
    };
  }

  // PPTX 保存尾部要剪掉的时长，工程保存绝对出点。两者都有效时取更早的一项。
  trim(start: number, outMs: number | undefined, tailMs: number, complete: () => void): () => void {
    this.trimStart = start;
    this.trimOutMs = outMs;
    this.tailMs = tailMs;
    const m = this.media;
    const video = m instanceof HTMLVideoElement && typeof m.requestVideoFrameCallback === 'function' ? m : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;
    let closed = false;
    const cancel = () => {
      clearTimeout(timer);
      if (frame !== undefined) video?.cancelVideoFrameCallback(frame);
      frame = undefined;
    };
    const schedule = () => {
      cancel();
      if (closed || this.held || m.paused || m.seeking || m.ended || m.error || !m.isConnected || m.readyState < 1) return;
      // 仅设入点的循环也必须回到入点，不能让原生循环播出被剪掉的开头。
      const end = trimEndpoint(m.duration, outMs, tailMs) ??
        (m.loop && start > 0 && Number.isFinite(m.duration) ? m.duration : undefined);
      if (end === undefined) return;
      const left = (end - m.currentTime) * 1000;
      // 以媒体时钟为准，预留半个常见刷新周期，停顿、变速和寻址后均重新核算。
      if (left <= 7) {
        m.muted = true;
        this.cut = true;
        if (m.loop && end > start) {
          m.currentTime = start;
        } else {
          m.pause();
          if (end > start) complete();
          else this.onFailure?.();
        }
        return;
      }
      timer = setTimeout(schedule, Math.max(1, Math.min(1000, (left - 6) / (m.playbackRate || 1))));
      if (video) frame = video.requestVideoFrameCallback(schedule);
    };
    const afterSeek = () => {
      if (closed || this.stopped) return;
      if (m.loop && !m.paused && start < m.duration && m.currentTime + .001 < start) {
        m.muted = this.cut = true;
        m.currentTime = start;
        return;
      }
      if (this.cut && (!m.paused || m.currentTime <= start) &&
          m.currentTime < (trimEndpoint(m.duration, outMs, tailMs) ?? Infinity)) {
        this.cut = false;
        this.updateMute();
      }
      schedule();
    };
    const events = ['loadedmetadata', 'durationchange', 'play', 'playing', 'ratechange', 'seeking', 'pause', 'ended'];
    for (const event of events) m.addEventListener(event, schedule);
    m.addEventListener('seeked', afterSeek);
    schedule();
    return () => {
      closed = true;
      cancel();
      for (const event of events) m.removeEventListener(event, schedule);
      m.removeEventListener('seeked', afterSeek);
    };
  }

  constructor(
    private readonly media: HTMLMediaElement,
    private readonly autoPlay: boolean,
    private held: boolean,
    private readonly group?: MediaStartGroup,
  ) {}

  get waitingForSeek(): boolean {
    return this.pendingSeek !== null;
  }

  initialize(seek: number, resume: boolean, restored: boolean, finishedTrim = false,
    saved?: MediaPlaybackRecoveryState): void {
    this.restored = restored;
    this.exactSeek = Boolean(saved);
    this.terminal = Boolean(saved?.ended);
    this.directlyControlled = Boolean(saved?.directlyControlled);
    // 恢复至裁剪终点时保持静音及完成态，下一次手动重播从作者入点开始。
    if (finishedTrim) this.media.muted = this.cut = true;
    this.pendingPlay = resume;
    if (seek > 0) this.pendingSeek = { time: seek, initial: true };
    this.prepareStart();
    this.apply();
  }

  // 时间树的首批播放可能早于元数据。整批一起等首帧和裁剪定位，
  // 包括已就绪的同伴，避免先开声或在加载时重置临时停钟。
  private prepareStart(): void {
    const m = this.media;
    if (!this.group || !this.pendingPlay || this.held || !m.paused || this.cancelPreparation) return;
    this.cancelPreparation = this.group.prepare(m,
      () => !this.pendingSeek && !m.seeking && !m.error && m.readyState >= 2,
      () => { this.cancelPreparation = undefined; this.apply(); },
      () => this.onFailure?.());
  }

  // 寻址和下层暂停可同时存在。元数据晚到时只兑现仍有效的意图。
  apply = (): void => {
    if (this.stopped) return;
    const m = this.media;
    // playFrom 要先等元数据才能定位。此时命令已生效，但原生 play 事件还没到。
    this.onPlayIntent?.(!this.held && (this.pendingPlay || !m.paused));
    if (this.pendingSeek !== null) {
      if (m.readyState < 1) return;
      const target = this.pendingSeek;
      this.pendingSeek = null;
      try {
        m.currentTime = target.initial && !this.exactSeek
          ? computeSafeSeekTarget(target.time, m.duration) : target.time;
      } catch (error) {
        this.pendingPlay = false;
        this.onFailure?.();
        console.warn('媒体定位失败，保留暂停', m.dataset.mediaSlotId, error);
      }
    }
    if (!this.pendingPlay || this.held || this.cancelPreparation || !m.isConnected) return;
    if (!m.paused) {
      this.pendingPlay = false;
      return;
    }
    const ticket = ++this.revision;
    const current = () => ticket === this.revision && !this.stopped && !this.held && m.isConnected;
    if (this.group) {
      this.group.join(() => current() && this.pendingPlay && m.paused, grouped => this.start(current, grouped));
    } else this.start(current, false);
  };

  // Chromium 会在临时静音的 play 期间丢掉开头的音频样本。原速有声路
  // 先停住原生时钟，等整组确认后才从入点出声。旧播放器仍用静音保护。
  private freezeStart(): boolean {
    const m = this.media;
    // 零音量也要保留作者未静音的设置，等待期间调高音量仍不能提前出声。
    if (this.authoredMute || m.readyState < 1 || m.defaultPlaybackRate !== 1 || m.playbackRate !== 1) return false;
    try {
      m.playbackRate = 0;
      this.startFrozen = m.playbackRate === 0;
      if (!this.startFrozen) m.playbackRate = 1;
    } catch {
      return false;
    }
    return this.startFrozen;
  }

  private thawStart(): void {
    if (!this.startFrozen) return;
    this.startFrozen = false;
    if (this.media.playbackRate === 0) this.media.playbackRate = 1;
  }

  private async requestPlay(current: () => boolean, grouped: boolean): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const play = this.media.play();
      if (grouped) {
        // 不支持零速结算的播放器也要在原有准备时限内退出保护等待。
        await Promise.race([play, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            // 超时仍可能收到迟到的播放回执，先断声、撤销播放再上报。
            if (current()) {
              this.waitingForGroup = true;
              this.updateMute();
              this.media.pause();
            }
            reject();
          }, startTimeoutMs);
        })]);
      } else await play;
      return true;
    } catch {
      // 主动暂停、切页和保护会先撤销本次凭据。其他拒绝（包括意外中断）都要上报。
      if (!current()) return true;
      this.onFailure?.();
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  private start(current: () => boolean, grouped: boolean): StartingClip {
    const m = this.media;
    this.clock?.abort();
    this.thawStart();
    const clock = this.clock = new AbortController();
    this.pendingPlay = false;
    if ((this.cut || this.terminal) && !m.seeking) m.currentTime = this.trimStart;
    this.terminal = false;
    this.clockWaiting = false;
    const origin = m.currentTime;
    this.waitingForGroup = grouped && !this.freezeStart();
    this.updateMute();
    const ready = this.requestPlay(current, grouped);
    return {
      ready, media: m, origin, clock,
      active: () => current() && !clock.signal.aborted && !m.ended && !m.error && !m.seeking && !this.cut,
      release: success => {
        if (!current()) return;
        // 被拒且仍暂停的路保留作者设置。其余有声路先静音、暂停再归还原速。
        this.waitingForGroup = !success && (this.waitingForGroup || !m.paused);
        this.updateMute();
        if (this.waitingForGroup && this.startFrozen && !m.paused) {
          this.clockWaiting = true;
          m.pause();
        }
        this.thawStart();
      },
      waitForClock: wait => {
        if (!current() || this.clockWaiting === wait) return;
        if (wait) {
          if (m.paused || (!m.muted && m.volume > 0)) return;
          this.clockWaiting = true;
          m.pause();
        } else {
          this.clockWaiting = false;
          if (m.paused && !m.ended) void m.play().catch(() => { if (current()) this.onFailure?.(); });
        }
      },
    };
  }

  setHeld(held: boolean): void {
    if (this.held === held || this.stopped) return;
    this.held = held;
    this.revision++;
    this.clock?.abort();
    this.waitingForGroup = false;
    if (held) {
      // 先切换静音会让 Chromium 丢弃暂停点附近的缓冲。先停钟，再在
      // 同一调用栈内静音，暂停异常也不允许越过保护边界出声。
      try {
        if (!this.media.paused || this.clockWaiting) {
          this.clockWaiting = false;
          this.pendingPlay = !this.media.ended && (!this.cut || this.media.loop);
          this.media.pause();
        }
      } finally {
        this.updateMute();
        this.thawStart();
      }
      this.cancelPreparation?.();
      this.cancelPreparation = undefined;
      this.onPlayIntent?.(false);
    } else {
      this.updateMute();
      if (!this.media.ended && !this.terminal) {
        this.prepareStart();
        this.apply();
      }
    }
  }

  destroy(): void {
    this.setHeld(true);
    this.stopped = true;
    this.revision++;
    this.updateMute();
  }

  command(raw: string, origin: 'initial' | 'automatic' | 'interactive' | 'direct'): void {
    const m = this.media;
    if (this.held || this.stopped || !m.isConnected) return;
    const match = /^(\w+)(?:\(([^)]*)\))?/.exec(raw);
    if (!match) return;
    const [, name, argument] = match;
    const start = name === 'play' || name === 'resume' || name === 'playFrom';
    const toggle = name === 'togglePause';
    const pause = name === 'pause' || name === 'stop';
    if (!start && !toggle && !pause && name !== 'seek') return;
    // 已恢复的状态优先于旧自动链。新指针、交互序列和新的单击步骤可再发命令。
    if (origin === 'initial' && this.restored) return;
    const automatic = origin === 'initial' || origin === 'automatic';
    if (automatic && (start || toggle) && (!this.autoPlay || this.directlyControlled)) return;
    // 推进原稿的单击步骤仍由原稿控制后续停、续。只有直接点媒体才接管该实例。
    if (!automatic && name !== 'seek') this.directlyControlled = origin === 'direct';
    if (this.clockWaiting || pause || toggle || name === 'seek' || name === 'playFrom') this.clock?.abort();
    if (this.clockWaiting) {
      this.clockWaiting = false;
      this.pendingPlay = true;
      this.revision++;
    }
    if (name === 'playFrom' || name === 'seek' || name === 'stop') {
      this.terminal = false;
      this.pendingSeek = { time: name === 'stop' ? this.trimStart : Math.max(this.trimStart, parseFloat(argument) || 0), initial: false };
    }
    if (pause || (toggle && (!m.paused || this.pendingPlay))) {
      this.cancelPreparation?.();
      this.cancelPreparation = undefined;
      this.pendingPlay = false;
      this.revision++;
      this.waitingForGroup = false;
      m.pause();
      this.thawStart();
      this.updateMute();
    } else if (start || toggle) {
      this.pendingPlay = true;
      if (automatic) this.prepareStart();
    }
    this.apply();
  }
}

export function computeSafeSeekTarget(savedTime: number, duration: number): number {
  if (!Number.isFinite(savedTime) || savedTime <= 0) return 0;
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(savedTime, Math.max(0, duration - 0.05));
  }
  return savedTime;
}

export function trimEndpoint(duration: number, outMs: number | undefined, tailMs: number): number | undefined {
  const out = outMs !== undefined && outMs > 0 ? outMs / 1000 : Infinity;
  const tail = tailMs > 0 && Number.isFinite(duration) ? duration - tailMs / 1000 : Infinity;
  const end = Math.min(out, tail);
  return Number.isFinite(end) && end < duration ? end : undefined;
}
