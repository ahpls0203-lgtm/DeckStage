import React, { useLayoutEffect, useRef } from 'react';
import {
  buildShadowStripCss,
  embeddedFaces,
  computeFitLayout,
  type AnimationRecoveryState,
  type FitMode,
  type MediaPlaybackRecoveryState,
  matchMediaInstance,
  mediaObject,
  type MediaObject,
  type MediaSlotRef,
  type SlideScene,
} from '@deckstage/project';
import { drawDirectPictures } from '../runtime/direct-picture.js';
import { layoutText } from '@deckstage/pptx/runtime';
import { useIsPresent } from 'motion/react';
import type { StageRuntime } from '../runtime/stage-runtime.js';
import { MediaPlayback } from '../runtime/media-playback.js';
import {
  SlideAnimationSession,
  type SlideTimingData,
} from '../runtime/slide-animation-session.js';

export interface SlideRendererProps {
  scene: SlideScene;
  sharedCss?: string;
  width: number;
  height: number;
  fitMode?: FitMode;
  mode: 'thumbnail' | 'editor' | 'live';
  videosPaused?: boolean;
  playEndMode?: 'hold' | 'loop';
  plateMode?: 'keep' | 'strip';
  stripCss?: string;
  transparentHost?: boolean;
  mediaLayerKey?: string;
  mediaRunId?: string;
  stageRuntime?: StageRuntime;
  restoredAnimationStates?: Record<string, AnimationRecoveryState>;
  restoredMediaStates?: Record<string, MediaPlaybackRecoveryState>;
  onMediaStateReport?: (mediaKey: string, state: MediaPlaybackRecoveryState) => void;
  onMediaEnded?: (mediaSlotId: string) => void;
  onMediaFailed?: (mediaSlotId: string, recovered: boolean) => void;
  className?: string;
}

export function buildStableMediaKey(layerKey: string, sceneId: string, slotId: string): string {
  return `${layerKey}:${sceneId}:${slotId}`;
}

export function resolveRestoredMediaState(
  restoredMediaStates: Record<string, MediaPlaybackRecoveryState> | undefined,
  layerKey: string,
  sceneId: string,
  slotId: string
): MediaPlaybackRecoveryState | undefined {
  if (!restoredMediaStates) return undefined;
  return (
    restoredMediaStates[buildStableMediaKey(layerKey, sceneId, slotId)] ??
    restoredMediaStates[`${layerKey}:${slotId}`] ??
    (layerKey === 'main' ? restoredMediaStates[slotId] : undefined)
  );
}

export { computeSafeSeekTarget } from '../runtime/media-playback.js';

/**
 * Safely destroy a Chromium/WebKit HTMLVideoElement hardware decoder session.
 * Never pool detached <video> elements; always clear src + call load().
 */
function releaseVideoElement(video: HTMLMediaElement): void {
  try {
    video.muted = true;
    video.pause();
    const src = video.src;
    video.removeAttribute('src');
    while (video.firstChild) video.removeChild(video.firstChild);
    // 空字符串可能让浏览器再次请求当前文档，移除全部源后直接释放解码器。
    video.load();
    if (src.startsWith('blob:')) {
      URL.revokeObjectURL(src);
    }
  } catch {
    // ignore teardown errors
  }
}

// 动画时钟启动前完成逐个实例的绑定和初始声音设置，任何歧义均保持暂停且静音。
function bindMedia(elements: HTMLMediaElement[], scene: SlideScene, held: boolean, runtime?: StageRuntime) {
  const refs = elements.map(m => {
    const owner = m.closest<HTMLElement>('.pp-media[data-spid]');
    return mediaObject(owner?.dataset.layer ?? '', owner?.dataset.spid ?? '', m.localName,
      m.getAttribute('src') ?? '', scene);
  });
  const valid = refs.filter((r): r is MediaObject => !!r);
  const slots = new Map<HTMLMediaElement, MediaSlotRef>();
  const controls = new Map<HTMLMediaElement, MediaPlayback>();
  const mediaBySpid = new Map<string, MediaPlayback>();
  elements.forEach((m, index) => {
    m.autoplay = false;
    const ref = refs[index];
    const slot = ref && matchMediaInstance(scene, valid, ref);
    if (!slot) {
      m.muted = true;
      m.pause();
      return;
    }
    m.dataset.mediaSlotId = slot.slotId;
    slots.set(m, slot);
    const control = new MediaPlayback(m, slot.autoPlay, held, runtime?.starts);
    control.setAudio(slot.muted, slot.volume);
    controls.set(m, control);
    if (ref.layer === 'slide') mediaBySpid.set(ref.objectId, control);
  });
  return { slots, controls, mediaBySpid };
}

/**
 * Isolated Shadow DOM renderer for a PPTX2HTML SlideScene.
 * - Keeps slide CSS 100% isolated from Studio UI
 * - Renders crisp DOM/SVG vector graphics at native DPR
 * - In 'thumbnail' mode strips <video> elements so sidebar never allocates GPU decoders
 * - In 'live' mode runs SlideAnimationSession (authentic PowerPoint slide timing:
 *   hidden entrance states, auto chains, onClick steps, triggers, media commands, loop/hold),
 *   exact media-slot binding, trim start/end, lower-video pause/resume, and strict decoder teardown
 */
export const SlideRenderer: React.FC<SlideRendererProps> = React.memo(
  ({
    scene,
    sharedCss,
    width,
    height,
    fitMode = 'contain',
    mode,
    videosPaused: pauseRequested = false,
    playEndMode = 'hold',
    plateMode = 'keep',
    stripCss,
    transparentHost = false,
    mediaLayerKey = 'main',
    mediaRunId = scene.sceneId,
    stageRuntime,
    restoredAnimationStates,
    restoredMediaStates,
    onMediaStateReport,
    onMediaEnded,
    onMediaFailed,
    className,
  }) => {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const shadowRef = useRef<ShadowRoot | null>(null);
    const mediaElsRef = useRef<HTMLMediaElement[]>([]);
    const present = useIsPresent();
    const videosPaused = pauseRequested || !present;
    const controlsRef = useRef<Map<HTMLMediaElement, MediaPlayback>>(new Map());
    const animSessionRef = useRef<SlideAnimationSession | null>(null);
    const onMediaEndedRef = useRef(onMediaEnded);
    onMediaEndedRef.current = present ? onMediaEnded : undefined;
    const onMediaFailedRef = useRef(onMediaFailed);
    onMediaFailedRef.current = present ? onMediaFailed : undefined;
    const onMediaStateReportRef = useRef(onMediaStateReport);
    onMediaStateReportRef.current = present ? onMediaStateReport : undefined;
    const restoredMediaStatesRef = useRef(restoredMediaStates);
    restoredMediaStatesRef.current = restoredMediaStates;
    const videosPausedRef = useRef(videosPaused);
    videosPausedRef.current = videosPaused;

    const layout = computeFitLayout(width, height, scene.width, scene.height, fitMode);

    // Mount isolated Shadow DOM content when scene or mode changes
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (!host) return;
      if (!shadowRef.current) {
        shadowRef.current = host.attachShadow({ mode: 'open' });
      }
      const shadow = shadowRef.current;

      // Strip videos in thumbnail mode so left rail / presenter preview never allocate decoders,
      // while preserving poster images when available so video slides don't turn into black boxes.
      // 仅原播放器有权启动媒体。模板先移除自动播放，避免节点接入文档时抢先解码出声。
      let html = scene.html.replace(/<(video|audio)\b[^>]*>/gi, tag =>
        tag.replace(/\sautoplay(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, ''));
      if (mode === 'thumbnail') {
        html = html.replace(/<video\b([^>]*)>[\s\S]*?<\/video>/gi, (_full, attrs: string) => {
          const posterMatch = attrs.match(/\bposter=["']([^"']+)["']/i);
          if (posterMatch?.[1]) {
            return `<img class="ds-vid-poster-img" src="${posterMatch[1]}" alt="" />`;
          }
          return '<div class="ds-vid-thumb-badge">▶ 视频</div>';
        });
      }

      if (mode === 'thumbnail') {
        html = html.replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, '');
      }

      const effectiveStripCss =
        plateMode === 'strip' ? (stripCss ?? buildShadowStripCss(scene.plate)) : '';
      const effectiveCss = scene.css || sharedCss || '';

      shadow.innerHTML = `
        <style>
          :host { display: block; width: ${scene.width}px; height: ${scene.height}px; overflow: hidden; }
          ${effectiveCss}
          .pp-slide {
            position: relative !important;
            display: block !important;
            width: ${scene.width}px !important;
            height: ${scene.height}px !important;
            margin: 0 !important;
            overflow: hidden !important;
            transform: none !important;
            -webkit-font-smoothing: antialiased;
            text-rendering: geometricPrecision;
          }
          :host([data-frozen]) *, :host([data-frozen]) *::before, :host([data-frozen]) *::after {
            animation-play-state: paused !important;
          }
          .pp-media-btn {
            display: none !important;
            opacity: 0 !important;
            pointer-events: none !important;
          }
          .ds-vid-poster-img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
          }
          img {
            image-rendering: high-quality;
            image-rendering: -webkit-optimize-contrast;
          }
          video {
            object-fit: cover;
            background: #000;
          }
          .ds-video-loading {
            position:absolute; inset:auto 50% 12%; transform:translateX(50%); right:50%; left:auto;
            padding:6px 12px; border-radius:15px; background:rgba(12,18,30,.8); color:#f8fafc;
            font:13px/1.4 system-ui,sans-serif; white-space:nowrap; pointer-events:none; z-index:3;
          }
          .ds-vid-thumb-badge {
            width: 100%;
            height: 100%;
            display: flex;
            align-items: center;
            justify-content: center;
            background: rgba(15, 23, 42, 0.72);
            color: #F3F4F6;
            font-size: 28px;
            font-weight: 600;
          }
          ${effectiveStripCss}
        </style>
        ${html}
      `;

      const slideEl = shadow.querySelector('.pp-slide') as HTMLElement | null;
      const mediaEls = Array.from(shadow.querySelectorAll('video,audio')) as HTMLMediaElement[];
      const binding = mode === 'live' ? bindMedia(mediaEls, scene, videosPaused, stageRuntime) : undefined;
      mediaElsRef.current = mediaEls;
      controlsRef.current = binding?.controls ?? new Map();

      const cleanups: Array<() => void> = [];
      let fontsReady = Promise.resolve(true);

      // Shadow DOM 的 @font-face 不能保证进入文档字体集。同名字族用本页独立别名，避免串稿。
      if (slideEl && effectiveCss.includes('@font-face')) {
        const faces = embeddedFaces(effectiveCss);
        const loaded: FontFace[] = [];
        const names = new Map<string, string>();
        for (const f of faces) {
          const key = f.family.toLowerCase();
          const alias = names.get(key) ?? 'DeckStage-' + crypto.randomUUID();
          names.set(key, alias);
          const font = new FontFace(alias, 'url(' + f.data + ')', { weight: f.weight, style: f.style });
          document.fonts.add(font);
          loaded.push(font);
        }
        for (const span of slideEl.querySelectorAll<HTMLElement>('[style*="font-family"]')) {
          const stack = span.style.fontFamily;
          if (!stack) continue;
          span.style.fontFamily = stack.split(',').map(name => {
            const replacement = names.get(name.trim().replace(/^['"]|['"]$/g, '').toLowerCase());
            return replacement ? replacement + ',' + name : name;
          }).join(',');
        }
        let disposed = false;
        fontsReady = Promise.allSettled(loaded.map(f => f.load())).then(results => {
          if (!disposed && slideEl.isConnected) layoutText(slideEl);
          return results.every(result => result.status === 'fulfilled');
        }).catch(() => false);
        cleanups.push(() => {
          disposed = true;
          loaded.forEach(font => document.fonts.delete(font));
        });
      }

      // Run PresentationML animation clock in 'live' mode; text layout in all modes
      let animSession: SlideAnimationSession | null = null;
      if (slideEl) {
        const timing = (scene.playerSlideData as { timing?: SlideTimingData } | undefined)?.timing;
        drawDirectPictures(slideEl, timing);
        if (mode === 'live' && timing) {
          animSession = new SlideAnimationSession(slideEl, timing, scene.width, scene.height, {
            loopAuto: playEndMode === 'loop',
            paused: videosPaused,
            restored: restoredAnimationStates?.[`${mediaLayerKey}:${scene.sceneId}`],
            mediaBySpid: binding?.mediaBySpid,
          });
          animSessionRef.current = animSession;
        } else {
          try {
            layoutText(slideEl);
          } catch {
            // ignore layout errors
          }
        }
        if (binding) {
          const onSlideClick = (e: MouseEvent) => {
            const el = e.target;
            if (e.defaultPrevented || !(el instanceof Element) || videosPausedRef.current) return;
            if (el.closest('a[href], [data-slide], [data-href], [data-jump], [data-show]')) return;
            const owner = el.closest('.pp-media');
            if (!animSession?.handleTrigger(el)) {
              if (!owner) {
                animSession?.advance();
                return;
              }
              // 与原生播放器一致，音频图标、视频海报和按钮均归属于同一实际元素。
              const media = owner.querySelector<HTMLMediaElement>(':scope > video, :scope > audio');
              if (media) binding.controls.get(media)?.command('togglePause', 'direct');
            }
            e.preventDefault();
            e.stopPropagation();
          };
          slideEl.addEventListener('click', onSlideClick);
          cleanups.push(() => slideEl.removeEventListener('click', onSlideClick));
        }
      }

      if (mode === 'live') {
        mediaEls.forEach(m => {
          const slot = binding?.slots.get(m);
          const control = binding?.controls.get(m);
          if (!slot || !control) return;
          const slotId = slot.slotId;
          const mediaKey = buildStableMediaKey(mediaLayerKey, scene.sceneId, slotId);
          m.dataset.mediaStateKey = mediaKey;
          const restored = resolveRestoredMediaState(
            restoredMediaStatesRef.current,
            mediaLayerKey,
            scene.sceneId,
            slotId
          );

          if (m instanceof HTMLVideoElement) {
            m.playsInline = true;
          }
          m.preload = 'auto';
          if (slot.loop || playEndMode === 'loop') {
            m.loop = true;
          }
          const trimStartSec = Math.max(0, Number(m.dataset.trimStart) || 0, slot.trimInMs || 0) / 1000;
          const tailMs = Number(m.dataset.trimEnd) || 0;
          const initialSeekSec = Math.max(trimStartSec, restored?.currentTime || 0);

          const timingControlled = slot.layer === 'slide' && animSession?.isMediaControlledByTiming(slot.objectId);
          const shouldAutoResume =
            restored !== undefined
              ? !restored.paused && !restored.ended
              : !timingControlled && slot.autoPlay;

          if (m instanceof HTMLVideoElement && m.parentElement) {
            const host = m.parentElement;
            const label = document.createElement('span');
            label.className = 'ds-video-loading';
            label.setAttribute('role','status');
            label.textContent = '视频加载中…';
            let timer: number | undefined;
            const clear = () => { window.clearTimeout(timer); timer = undefined; label.remove(); };
            const wait = () => {
              if (timer !== undefined || label.isConnected || m.readyState >= 2 || m.error || videosPausedRef.current) return;
              timer = window.setTimeout(() => {
                if (m.readyState < 2 && !m.error && !videosPausedRef.current && host.isConnected) host.append(label);
                timer = undefined;
              }, 350);
            };
            const ready = ['loadeddata','playing','canplay','pause','error','ended','emptied','abort'];
            for (const name of ready) m.addEventListener(name, clear);
            m.addEventListener('play',wait);
            control.onPlayIntent = active => active ? wait() : clear();
            cleanups.push(() => {
              control.onPlayIntent = undefined;
              clear();
              for (const name of ready) m.removeEventListener(name, clear);
              m.removeEventListener('play',wait);
            });
          }
          m.addEventListener('loadedmetadata', control.apply);
          cleanups.push(() => m.removeEventListener('loadedmetadata', control.apply));

          // 只从仍挂载的实际视频接收完成与失败。原稿剪去的尾长和工程绝对出点分开。
          const liveMedia = () => m.isConnected &&
            controlsRef.current.get(m) === control && !videosPausedRef.current;
          let finished = false;
          let hasFailed = false;
          const failed = (event?: Event) => {
            if ((event && (!event.isTrusted || !m.error)) || !liveMedia() || hasFailed) return;
            control.onPlayIntent?.(false);
            hasFailed = true;
            onMediaFailedRef.current?.(slotId, false);
          };
          const playing = (event: Event) => {
            if (!event.isTrusted || !liveMedia() || m.paused || m.error) return;
            finished = false;
            if (hasFailed) onMediaFailedRef.current?.(slotId, true);
            hasFailed = false;
          };
          const complete = () => {
            if (!(m instanceof HTMLVideoElement) || finished || !liveMedia() || m.loop || m.error || m.seeking) return;
            finished = true;
            onMediaEndedRef.current?.(slotId);
          };
          control.onFailure = failed;
          m.addEventListener('playing', playing);
          m.addEventListener('error', failed);
          cleanups.push(() => {
            control.onFailure = undefined;
            m.removeEventListener('playing', playing);
            m.removeEventListener('error', failed);
          });

          if (slot.trimOutMs !== undefined || tailMs > 0 || trimStartSec > 0) {
            cleanups.push(control.trim(trimStartSec, slot.trimOutMs, tailMs, complete));
          }

          let lastReportedAt = 0;
          const reportState = (force: boolean) => {
            if (!onMediaStateReportRef.current || !liveMedia() || m.error || m.seeking) return;
            // Do not overwrite restored timecode with 0 while waiting for initial metadata seek
            if (control.waitingForSeek) return;
            const now = Date.now();
            if (!force && now - lastReportedAt < 350) return;
            lastReportedAt = now;
            onMediaStateReportRef.current(mediaKey, control.snapshot(mediaRunId));
          };

          const onTimeReport = () => reportState(false);
          const onForceReport = () => reportState(true);
          m.addEventListener('timeupdate', onTimeReport);
          m.addEventListener('play', onForceReport);
          m.addEventListener('pause', onForceReport);
          m.addEventListener('seeked', onForceReport);
          cleanups.push(() => {
            m.removeEventListener('timeupdate', onTimeReport);
            m.removeEventListener('play', onForceReport);
            m.removeEventListener('pause', onForceReport);
            m.removeEventListener('seeked', onForceReport);
          });

          const handleEnded = (event: Event) => {
            if (!event.isTrusted || !m.ended || videosPausedRef.current) return;
            reportState(true);
            complete();
          };
          m.addEventListener('ended', handleEnded);
          cleanups.push(() => m.removeEventListener('ended', handleEnded));

          // 新快照由动画命令记录去重。旧快照缺动画信息时继续屏蔽初始自动链。
          control.initialize(initialSeekSec, shouldAutoResume, !!restored && !restoredAnimationStates,
            !!restored?.ended && (slot.trimOutMs !== undefined || tailMs > 0 || trimStartSec > 0), restored);
        });
      } else if (mode === 'editor') {
        mediaEls.forEach((m) => {
          m.preload = 'metadata';
          m.pause();
        });
      }

      if (stageRuntime && binding) {
        cleanups.push(stageRuntime.register({
          scene, layerKey: mediaLayerKey, runId: mediaRunId, shadow,
          controls: binding.controls, animation: animSession, fontsReady,
        }));
      }
      return () => {
        animSession?.destroy();
        for (const control of controlsRef.current.values()) control.destroy();
        animSessionRef.current = null;
        for (const fn of cleanups) fn();
        for (const m of mediaEls) {
          releaseVideoElement(m);
        }
        controlsRef.current.clear();
        mediaElsRef.current = [];
      };
    }, [scene.sceneId, scene.html, scene.css, sharedCss, scene.width, scene.height, mode, playEndMode, plateMode, stripCss, mediaLayerKey, mediaRunId, stageRuntime]);

    // 仅更新控制值时不重建媒体元素或重置进度。
    useLayoutEffect(() => {
      if (mode !== 'live') return;
      for (const m of mediaElsRef.current) {
        const slot = scene.mediaSlots.find(s => s.slotId === m.dataset.mediaSlotId);
        if (slot) {
          controlsRef.current.get(m)?.setAudio(slot.muted, slot.volume);
        } else {
          m.muted = true;
          m.pause();
        }
      }
    }, [scene.mediaSlots, mode]);

    // 新页首次绘制前冻结旧页。只恢复原本正在播放的实例，保留作者暂停与点击触发状态。
    useLayoutEffect(() => {
      if (mode !== 'live') return;
      animSessionRef.current?.setPaused(videosPaused);

      for (const control of controlsRef.current.values()) control.setHeld(videosPaused);
    }, [videosPaused, mode]);

    return (
      <div
        className={className}
        style={{
          position: 'relative',
          width,
          height,
          overflow: 'hidden',
          background: mode === 'live' && !transparentHost && plateMode !== 'strip' ? '#000000' : 'transparent',
        }}
      >
        <div
          ref={hostRef}
          data-layer-scene-id={scene.sceneId}
          data-layer-key={mediaLayerKey}
          data-frozen={videosPaused || undefined}
          style={{
            position: 'absolute',
            left: layout.contentRect.x,
            top: layout.contentRect.y,
            width: scene.width,
            height: scene.height,
            transformOrigin: '0 0',
            transform: `scale(${layout.scaleX}, ${layout.scaleY})`,
            willChange: 'auto',
          }}
        />
      </div>
    );
  }
);

SlideRenderer.displayName = 'SlideRenderer';
