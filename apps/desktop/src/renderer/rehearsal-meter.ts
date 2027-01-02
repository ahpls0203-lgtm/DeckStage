import { popupLayer } from '../../../../packages/ui/src/runtime/stage-runtime.js';
import type { StagePlaybackState } from '@deckstage/playback';
import type { TrialRoute } from '../shared/rehearsal-plan.js';
import type { TrackSample, TrialSample } from '../shared/rehearsal.js';

type Reading = {
  sample: TrackSample;
  node: HTMLMediaElement;
  cancel?: () => void;
};

// 仅观察正在放映的 Shadow DOM，不另开解码器。出场窗口、主页面和重复用到同一视频的图元分别记账。
export class TrialMeter {
  private readings = new Map<number, Reading>();
  private presented = new Set<string>();
  private start = performance.now();
  private reached = false;
  private error?: string;

  constructor(private route: TrialRoute) {}

  private observe(index: number, node: HTMLMediaElement) {
    const track = this.route.tracks[index];
    const previous = this.readings.get(index);
    let entry: Reading;
    if (!previous || previous.node !== node) {
      previous?.cancel?.();
      entry = { node, sample: { index, progressed: false, audible: false, muted: node.muted, volume: node.volume } };
      this.readings.set(index, entry);
      if (node instanceof HTMLVideoElement && node.requestVideoFrameCallback) {
        const start = performance.now();
        const frame = node.requestVideoFrameCallback(now => {
          if (node.isConnected) entry.sample.firstFrameMs = Math.max(0, Math.round(now - start));
        });
        entry.cancel = () => node.cancelVideoFrameCallback(frame);
      }
    } else entry = previous;
    const sample = entry.sample;
    if (node.error) sample.error = '媒体解码失败';
    if (node instanceof HTMLVideoElement && node.getVideoPlaybackQuality) {
      const quality = node.getVideoPlaybackQuality();
      sample.frames = quality.totalVideoFrames;
      sample.dropped = quality.droppedVideoFrames;
    }
    // played 只计实际播放过的区间，不能拿裁剪入点、seeked 或 play() 成功当作已播放。
    if (node.played.length && node.played.end(0) > node.played.start(0)) {
      sample.progressed = true;
      if (!node.paused && !node.seeking) {
        sample.muted = node.muted;
        sample.volume = node.volume;
        const bytes = (node as HTMLMediaElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount;
        if (!node.muted && node.volume > 0 && (bytes === undefined || bytes > 0)) sample.audible = true;
        if ((track.muted && !node.muted) || Math.abs(track.volume - node.volume) > 0.000001) {
          sample.error = '静音或音量与稿件不符';
        }
      }
    }
    if (sample.error) this.error = track.label + ' · ' + sample.error;
  }

  scan(root: HTMLElement, state: StagePlaybackState, routeReady: boolean, silentId: string): TrialSample {
    const layers = new Map<string, { sceneId: string; itemId?: string; hotspotId?: string }>();
    layers.set('main', { sceneId: state.currentMainSceneId ?? '' });
    for (const group of state.activeGroups) {
      if (group.closing) continue;
      for (const item of group.items) {
        if (item.status !== 'visible') continue;
        const page = item.pages.length > 1 ? item.pages[item.activePageIndex]?.pageId : undefined;
        layers.set(popupLayer(group.runtimeInstanceId, item.itemId, page),
          { sceneId: item.sceneId, itemId: item.itemId, hotspotId: group.hotspotId });
      }
    }
    const active = root.querySelector('[data-stage-view="active"]') ?? root;
    let main = false, sounding = false;
    const hosts = active.querySelectorAll<HTMLElement>('[data-layer-key][data-layer-scene-id]');
    for (const host of hosts) {
      const shadow = host.shadowRoot;
      if (!shadow || host.closest('[data-slide-slot="outgoing"]') || !shadow.querySelector('.pp-slide')) continue;
      const key = host.dataset.layerKey ?? 'main';
      const layer = layers.get(key);
      if (!layer || (host.dataset.layerSceneId && host.dataset.layerSceneId !== layer.sceneId)) continue;
      if (key === 'main') main = true;
      else this.presented.add(JSON.stringify([layer.hotspotId, layer.itemId]));
      for (const node of shadow.querySelectorAll<HTMLMediaElement>('video,audio')) {
        if (!node.paused && !node.muted && node.volume > 0) sounding = true;
        const index = this.route.tracks.findIndex(track => track.sceneId === layer.sceneId &&
          track.slotId === node.dataset.mediaSlotId && track.hotspotId === layer.hotspotId && track.itemId === layer.itemId);
        if (index >= 0) this.observe(index, node);
      }
    }
    const closed = !state.activeGroups.length;
    if (main && routeReady && this.presented.size >= this.route.windows) this.reached = true;
    return {
      elapsedMs: Math.round(performance.now() - this.start), reached: this.reached,
      windows: this.presented.size, tracks: Array.from(this.readings.values(), reading => ({ ...reading.sample })),
      cut: main && closed && state.currentMainSceneId === silentId && !state.live?.pending && !sounding,
      closed, error: this.error || state.live?.fault,
    };
  }

  release() {
    for (const entry of this.readings.values()) entry.cancel?.();
    this.readings.clear();
  }
}
