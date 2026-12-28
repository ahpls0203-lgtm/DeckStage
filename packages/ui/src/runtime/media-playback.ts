// 每个实际元素各持有一份状态。同一素材的多个窗口、内页和图元不可共享播放意图。
export class MediaPlayback {
  onFailure?: () => void;
  onPlayIntent?: (active: boolean) => void;
  private pendingPlay = false;
  private pendingSeek: { time: number; initial: boolean } | null = null;
  private restored = false;
  private directlyControlled = false;
  private cut = false;
  private authoredMute = false;
  private trimStart = 0;

  get trimmed(): boolean {
    return this.cut;
  }

  setAudio(muted: boolean, volume: number): void {
    this.authoredMute = muted;
    this.media.muted = this.cut || muted;
    this.media.volume = volume;
  }

  // PPTX 保存尾部要剪掉的时长，工程保存绝对出点。两者都有效时取更早的一项。
  trim(start: number, outMs: number | undefined, tailMs: number, complete: () => void): () => void {
    this.trimStart = start;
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
      if (m.loop && !m.paused && start < m.duration && m.currentTime + .001 < start) {
        m.muted = this.cut = true;
        m.currentTime = start;
        return;
      }
      if (this.cut && (!m.paused || m.currentTime <= start) &&
          m.currentTime < (trimEndpoint(m.duration, outMs, tailMs) ?? Infinity)) {
        this.cut = false;
        m.muted = this.authoredMute;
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
    private held: boolean
  ) {}

  get waitingForSeek(): boolean {
    return this.pendingSeek !== null;
  }

  initialize(seek: number, resume: boolean, restored: boolean, finishedTrim = false): void {
    this.restored = restored;
    // 恢复至裁剪终点时保持静音及完成态，下一次手动重播从作者入点开始。
    if (finishedTrim) this.media.muted = this.cut = true;
    this.pendingPlay = resume;
    if (seek > 0) this.pendingSeek = { time: seek, initial: true };
    this.apply();
  }

  // 寻址和下层暂停可同时存在。元数据晚到时只兑现仍有效的意图。
  apply = (): void => {
    const m = this.media;
    // playFrom 要先等元数据才能定位。此时命令已生效，但原生 play 事件还没到。
    this.onPlayIntent?.(!this.held && (this.pendingPlay || !m.paused));
    if (this.pendingSeek !== null) {
      if (m.readyState < 1) return;
      const target = this.pendingSeek;
      this.pendingSeek = null;
      try {
        m.currentTime = target.initial ? computeSafeSeekTarget(target.time, m.duration) : target.time;
      } catch (error) {
        this.pendingPlay = false;
        this.onFailure?.();
        console.warn('媒体定位失败，保留暂停', m.dataset.mediaSlotId, error);
      }
    }
    if (!this.pendingPlay || this.held || !m.isConnected) return;
    this.pendingPlay = false;
    if (!m.paused) return;
    if (this.cut && !m.seeking) m.currentTime = this.trimStart;
    m.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        this.onFailure?.();
        console.warn('媒体启动失败，保留原声音设置', m.dataset.mediaSlotId, error);
      }
    });
  };

  setHeld(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    if (held) {
      this.onPlayIntent?.(false);
      if (!this.media.paused) {
        this.pendingPlay = !this.media.ended;
        this.media.pause();
      }
    } else if (!this.media.ended) {
      this.apply();
    }
  }

  command(raw: string, origin: 'initial' | 'automatic' | 'interactive' | 'direct'): void {
    const m = this.media;
    if (this.held || !m.isConnected) return;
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
    if (name === 'playFrom' || name === 'seek' || name === 'stop') {
      this.pendingSeek = { time: name === 'stop' ? this.trimStart : Math.max(this.trimStart, parseFloat(argument) || 0), initial: false };
    }
    if (pause || (toggle && (!m.paused || this.pendingPlay))) {
      this.pendingPlay = false;
      m.pause();
    } else if (start || toggle) {
      this.pendingPlay = true;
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
