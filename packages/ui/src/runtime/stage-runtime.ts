import type { StagePlaybackState, StageSample } from '@deckstage/playback';
import type { AnimationRecoveryState, DeckProject, MediaPlaybackRecoveryState, SlideScene } from '@deckstage/project';
import { MediaStartGroup, type MediaPlayback } from './media-playback.js';
import type { SlideAnimationSession } from './slide-animation-session.js';

export interface RenderedLayer {
  scene: SlideScene;
  layerKey: string;
  runId: string;
  shadow: ShadowRoot;
  controls: Map<HTMLMediaElement, MediaPlayback>;
  animation: SlideAnimationSession | null;
  fontsReady: Promise<boolean>;
}

export function popupLayer(instance: string, item: string, page?: string): string {
  const key = `${instance}:${item}`;
  return page === undefined ? key : `${key}:page:${encodeURIComponent(page)}`;
}

// 操作端按公开页序、弹窗、内页和原稿图元定位，错误文案不暴露实例标识与本地路径。
export function stageLocation(project: DeckProject, state: StagePlaybackState, layer: string, slotId?: string): string {
  const main = state.currentMainSceneId;
  const ordinal = main ? project.mainOrder.indexOf(main) : -1;
  let location = ordinal < 0 ? '当前页' : `第 ${ordinal + 1} 页`;
  let scene = main ? project.scenes[main] : undefined;
  if (layer !== 'main') {
    for (const group of state.activeGroups) {
      for (const item of group.items) {
        const page = item.pages[item.activePageIndex];
        if (popupLayer(group.runtimeInstanceId, item.itemId, item.pages.length > 1 ? page?.pageId : undefined) !== layer) continue;
        scene = project.scenes[page?.sceneId ?? item.sceneId];
        location += ` · 弹窗 ${item.index + 1}`;
        if (item.pages.length > 1) location += ` · 内页 ${item.activePageIndex + 1}`;
      }
    }
  }
  const slot = scene?.mediaSlots.find(media => media.slotId === slotId);
  if (!slot || !scene) return location;
  const role = slot.layer === 'master' ? '母版' : slot.layer === 'layout' ? '版式' : '';
  const kind = slot.kind === 'audio' ? '音频' : '视频';
  const name = slot.layer === 'slide' && scene.elementAnchors?.find(e => e.elementId === slot.objectId)?.name;
  const number = slot.objectId ?? String(scene.mediaSlots.indexOf(slot) + 1);
  return `${location} · ${role}${kind}图元 ${number}${name ? ' 「' + name + '」' : ''}`;
}

export class StageLayerError extends Error {
  constructor(readonly layerKey: string, message: string, readonly slotId?: string) {
    super(message);
  }
}

export function requiredLayers(project: DeckProject, state: StagePlaybackState): Map<string, string> {
  const main = state.currentMainSceneId;
  if (!main || !project.scenes[main]) throw Error('主页面未挂载');
  const keys = new Map([[`main:${main}`, main]]);
  for (const group of state.activeGroups) {
    for (const item of group.items) {
      if (item.status !== 'visible') continue;
      const page = item.pages[item.activePageIndex];
      const scene = page?.sceneId ?? item.sceneId;
      if (!project.scenes[scene] || !project.popupGroups[group.groupId]) throw Error('弹窗页面不可用');
      const layer = popupLayer(group.runtimeInstanceId, item.itemId, item.pages.length > 1 ? page?.pageId : undefined);
      keys.set(`${layer}:${scene}`, item.mediaRunId);
    }
  }
  return keys;
}

export function matchesPosition(actual: MediaPlaybackRecoveryState, expected: MediaPlaybackRecoveryState): boolean {
  return Math.abs(actual.currentTime * 1000 - expected.currentTime * 1000) <= 50 &&
    actual.paused === expected.paused && actual.ended === expected.ended &&
    (['mediaRunId', 'muted', 'volume', 'directlyControlled', 'trimInMs', 'trimOutMs'] as const)
      .every(key => expected[key] === undefined || actual[key] === expected[key]);
}

function matchesAnimation(actual: AnimationRecoveryState, expected: AnimationRecoveryState): boolean {
  const sameClock = (a: number | null, b: number | null) =>
    a === b || (a !== null && b !== null && Math.abs(a - b) < .001);
  return actual.step === expected.step && sameClock(actual.elapsedMs, expected.elapsedMs) &&
    sameClock(actual.lastMainMediaAgoMs, expected.lastMainMediaAgoMs) &&
    actual.triggers.length === expected.triggers.length && actual.triggers.every((branch, i) => {
      const other = expected.triggers[i];
      return branch.index === other.index && branch.step === other.step && sameClock(branch.elapsedMs, other.elapsedMs);
    }) && actual.doneCommands.length === expected.doneCommands.length &&
    actual.doneCommands.every((command,i) => command === expected.doneCommands[i]);
}

// 直接使用视频元素提交给合成器的帧，不抓桌面、不拷贝像素。
class VideoFrameEvidence {
  private token?: number;
  private presented?: number;
  private disposed = false;

  constructor(private readonly video: HTMLVideoElement) {
    this.watch();
    video.addEventListener('emptied', this.invalidate);
    video.addEventListener('seeking', this.invalidate);
  }

  private invalidate = () => { this.presented = undefined; };

  private watch(): void {
    if (this.disposed || typeof this.video.requestVideoFrameCallback !== 'function') return;
    this.token = this.video.requestVideoFrameCallback((_, frame) => {
      this.presented = frame.mediaTime;
      this.watch();
    });
  }

  valid(): boolean {
    const v = this.video;
    if (v.videoWidth <= 0 || v.videoHeight <= 0) return false;
    if (this.presented !== undefined && Math.abs(this.presented - v.currentTime) <= .05) return true;
    // 预加载的暂停帧可能早于回调绑定，核验该元素当前解码帧的时间戳。
    if (typeof VideoFrame !== 'undefined') {
      try {
        const frame = new VideoFrame(v);
        const at = frame.timestamp / 1e6;
        const until = at + (frame.duration ?? 0) / 1e6;
        frame.close();
        // 低帧率素材的一帧可覆盖多个刷新周期。此处只认实际帧区间，恢复时码另验。
        return Math.abs(at - v.currentTime) <= .05 || (at <= v.currentTime && v.currentTime <= until + .000001);
      } catch {
        // 跨域媒体不能读取 VideoFrame，继续等待合成器回执。
      }
    }
    if (typeof v.requestVideoFrameCallback === 'function') return false;
    const quality = v.getVideoPlaybackQuality?.();
    return !!quality && quality.totalVideoFrames > quality.droppedVideoFrames;
  }

  destroy(): void {
    this.disposed = true;
    if (this.token !== undefined) this.video.cancelVideoFrameCallback(this.token);
    this.video.removeEventListener('emptied', this.invalidate);
    this.video.removeEventListener('seeking', this.invalidate);
  }
}

export function nextPaint(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const frame = requestAnimationFrame(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
    function abort() {
      cancelAnimationFrame(frame);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

// Chromium 对同一时码可能只派发 seeked 而沿用旧帧。先定位相邻的 1 ms，
// 再回到精确时码。两个事件都不能代替后续的实际帧核验。
async function refreshFrame(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  const target = video.currentTime;
  const seek = (time: number) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      video.removeEventListener('seeked', success);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
    };
    const success = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(signal.reason ?? Error('定位失败')); };
    video.addEventListener('seeked', success);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', fail, { once: true });
    try { video.currentTime = time; } catch { fail(); }
  });
  await seek(target + .001 < video.duration ? target + .001 : Math.max(0, target - .001));
  await nextPaint(signal);
  await seek(target);
}

// 一份现场只有一套注册表。保活的主线和参考页不共享媒体、计时、错误或回执。
export class StageRuntime {
  readonly starts = new MediaStartGroup();
  private layers = new Map<string, RenderedLayer>();
  private evidence = new WeakMap<HTMLVideoElement, VideoFrameEvidence>();
  private generation = 0;

  register(layer: RenderedLayer): () => void {
    const key = `${layer.layerKey}:${layer.scene.sceneId}`;
    this.layers.set(key, layer);
    this.generation++;
    const frames: VideoFrameEvidence[] = [];
    for (const m of layer.controls.keys()) {
      if (!(m instanceof HTMLVideoElement)) continue;
      const frame = new VideoFrameEvidence(m);
      this.evidence.set(m, frame);
      frames.push(frame);
    }
    return () => {
      this.generation++;
      if (this.layers.get(key) === layer) this.layers.delete(key);
      for (const frame of frames) frame.destroy();
    };
  }

  silence(): void {
    const now = performance.now();
    for (const layer of this.layers.values()) {
      for (const player of layer.controls.values()) player.setHeld(true);
      layer.animation?.setPaused(true, now);
    }
  }

  private selected(required: Map<string, string>): RenderedLayer[] {
    return [...required].map(([key, run]) => {
      const layer = this.layers.get(key);
      if (!layer || !layer.shadow.host.isConnected || layer.runId !== run ||
          layer.scene.mediaSlots.length !== layer.controls.size ||
          layer.shadow.querySelectorAll('video,audio').length !== layer.controls.size) {
        throw new StageLayerError(layer?.layerKey ?? 'main', '画面未完整挂载，已保持暂停');
      }
      return layer;
    });
  }

  sample(required: Map<string, string>, frozen = false): StageSample | undefined {
    const result: StageSample = { mediaStates: {}, animationStates: {} };
    const now = performance.now();
    for (const layer of this.selected(required)) {
      const key = `${layer.layerKey}:${layer.scene.sceneId}`;
      if (layer.animation) result.animationStates[key] = layer.animation.snapshot(now);
      if (!layer.animation && (layer.scene.playerSlideData as { timing?: unknown })?.timing) {
        throw new StageLayerError(layer.layerKey, '动画未能恢复');
      }
      for (const [m, control] of layer.controls) {
        const id = m.dataset.mediaStateKey;
        if (!id || !m.isConnected || m.error || !Number.isFinite(m.currentTime)) {
          throw new StageLayerError(layer.layerKey, '媒体不可用', m.dataset.mediaSlotId);
        }
        if (control.waitingForSeek || m.seeking || m.readyState < 2) return;
        if (frozen && (!m.paused || !m.muted)) throw new StageLayerError(layer.layerKey, '尚未静音暂停', m.dataset.mediaSlotId);
        if (frozen && m instanceof HTMLVideoElement && !this.evidence.get(m)?.valid()) return;
        result.mediaStates[id] = control.snapshot(layer.runId);
      }
    }
    return result;
  }

  async verify(required: Map<string, string>, signal: AbortSignal, expected?: StageSample): Promise<StageSample> {
    const generation = this.generation;
    const layers = this.selected(required);
    await Promise.all(layers.map(async layer => {
      const images = layer.shadow.querySelectorAll<Element & { decode?: () => Promise<void> }>('img,svg image');
      if (!await layer.fontsReady) throw new StageLayerError(layer.layerKey, '内嵌字体载入失败');
      await Promise.all([...images].map(img => img.decode?.())).catch(() => {
        throw new StageLayerError(layer.layerKey, '画面图片解码失败');
      });
    }));
    const reseek = new Set<HTMLVideoElement>();
    let painted = false;
    for (;;) {
      signal.throwIfAborted();
      // 转场旧层卸载时重新核实前景身份，不沿用已替换实例的异步回执。
      if (this.generation !== generation && this.selected(required).some((layer, i) => layer !== layers[i])) {
        throw Error('目标实例已经更换');
      }
      // 连续停、续时，媒体时钟可能领先最后一帧。等合成器提交一帧后仍落后，
      // 只对这一条暂停的实例在原时码重新寻址，核验仍使用同一个误差上限。
      const refresh: Promise<void>[] = [];
      if (painted) for (const layer of layers) {
        for (const [m, control] of layer.controls) {
          if (!(m instanceof HTMLVideoElement) || reseek.has(m) || m.error || m.seeking ||
              !m.paused || m.readyState < 2 || control.waitingForSeek || this.evidence.get(m)?.valid()) continue;
          reseek.add(m);
          refresh.push(refreshFrame(m, signal).catch(() => {
            throw new StageLayerError(layer.layerKey, '重新定位失败', m.dataset.mediaSlotId);
          }));
        }
      }
      if (refresh.length) {
        await Promise.all(refresh);
        await nextPaint(signal);
        continue;
      }
      const result = this.sample(required, true);
      if (result) {
        for (const [key, actual] of Object.entries(result.animationStates)) {
          const target = expected?.animationStates[key];
          if (target && !matchesAnimation(actual, target)) throw Error('原现场动画步骤或并行分支不符');
        }
        for (const [key, actual] of Object.entries(result.mediaStates)) {
          const target = expected?.mediaStates[key];
          if (target && !matchesPosition(actual, target)) {
            const layer = layers.find(entry => [...entry.controls.keys()].some(m => m.dataset.mediaStateKey === key));
            const media = layer && [...layer.controls.keys()].find(m => m.dataset.mediaStateKey === key);
            throw new StageLayerError(layer?.layerKey ?? 'main', '时码或播放意图不符', media?.dataset.mediaSlotId);
          }
        }
        return result;
      }
      await nextPaint(signal);
      painted = true;
    }
  }
}
