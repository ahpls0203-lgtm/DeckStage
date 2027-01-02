import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { PlaybackCommand, StagePlaybackState, StageSample } from '@deckstage/playback';
import type { DeckProject } from '@deckstage/project';
import { nextPaint, requiredLayers, StageLayerError, stageLocation, type StageRuntime } from '../runtime/stage-runtime.js';

interface StageReportProps {
  active: boolean;
  samplePeriodically: boolean;
  project: DeckProject;
  state: StagePlaybackState;
  runtime: StageRuntime;
  surface: RefObject<HTMLElement>;
  ink: RefObject<HTMLCanvasElement>;
  dispatch: (cmd: PlaybackCommand) => void;
  reveal: () => void;
  rebuild?: () => void;
  failure: (reason: string) => void;
}

export function useStageReports(options: StageReportProps) {
  const latest = useRef(options);
  latest.current = options;
  const { state, project, runtime, active, ink, surface } = options;
  const live = active ? state.live : undefined;
  const drawing = useRef({ dirty: false, saved: '', serial: 0, ready: Promise.resolve(true) });
  const written = useRef('');
  const held = useRef<StageSample>();
  const reasonFor = (error: unknown) => error instanceof StageLayerError
    ? stageLocation(project, state, error.layerKey, error.slotId) + ' · ' + error.message
    : error instanceof Error ? error.message : '观众画面核准失败';

  useLayoutEffect(() => {
    const canvas = ink.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const saved = state.restoredInk || '';
    const record = drawing.current = { dirty: false, saved, serial: 0, ready: Promise.resolve(true) };
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    if (!saved) return;
    if (!ctx || !saved.startsWith('data:image/png;base64,')) {
      record.ready = Promise.resolve(false);
      return;
    }
    const image = new Image();
    image.src = saved;
    record.ready = image.decode().then(() => {
      if (drawing.current !== record || !canvas.isConnected) return false;
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return true;
    }, () => false);
  }, [state.currentMainSceneId, state.mainTransitionKey]);

  // 只在笔迹真正变化后编码一次。切页用空值明确清掉上一页的记录。
  const readInk = () => {
    const record = drawing.current;
    if (record.dirty && ink.current) {
      record.saved = ink.current.toDataURL('image/png');
      if (!record.saved.startsWith('data:image/png;base64,')) throw Error('批注未能保存');
      record.dirty = false;
    }
    return record.saved;
  };

  useLayoutEffect(() => {
    if (!live || !live.pending) return;
    const { pending, epoch, instanceId } = live;
    const controller = new AbortController();
    const { signal } = controller;
    let finished = false;
    const reject = (reason: string) => {
      if (finished || signal.aborted) return;
      controller.abort();
      if (pending === 'returning' && latest.current.rebuild) latest.current.rebuild();
      else latest.current.failure(reason);
    };
    // 超时只能判失败，绝不能当成已出画。
    const timeout = window.setTimeout(() => reject('观众画面或媒体帧未能及时核准'), 12000);
    const prepare = async () => {
      runtime.silence();
      const required = requiredLayers(project, state);
      const target = pending === 'returning' || pending === 'restoring'
        ? { mediaStates: state.restoredMediaStates ?? {}, animationStates: state.restoredAnimationStates ?? {} }
        : pending === 'resume' ? held.current : undefined;
      const [sample, inkReady] = await Promise.all([runtime.verify(required, signal, target), drawing.current.ready]);
      signal.throwIfAborted();
      if (!inkReady) throw Error('批注未能恢复');
      sample.ink = readInk();
      if (pending !== 'capture') {
        // 准备区验过后才揭示目标。转场仍在运行时不提交稳定位置。
        flushSync(latest.current.reveal);
        await nextPaint(signal);
        while (surface.current?.querySelector('[data-slide-slot="outgoing"]')) await nextPaint(signal);
        await nextPaint(signal);
        const stage = surface.current;
        if (!stage?.isConnected || !stage.clientWidth || !stage.clientHeight || !runtime.sample(required, true)) {
          throw Error('观众画面未完成呈现');
        }
      }
      signal.throwIfAborted();
      finished = true;
      window.clearTimeout(timeout);
      latest.current.dispatch({ type: pending === 'capture' ? 'stage-captured' : 'stage-ready',
        epoch, instanceId, ...sample });
    };
    void prepare().catch(error => reject(reasonFor(error)));
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [runtime, live?.epoch, live?.pending, live?.instanceId, state.mainTransitionKey]);

  // 周期样本只反映完整、仍在台上的实例。连续写盘沿用原节奏，离开时另走同步采集。
  useLayoutEffect(() => {
    if (!options.samplePeriodically || !live || live.pending || live.closingForNavigation || live.fault) return;
    const { epoch, instanceId } = live;
    let alive = true;
    let busy = false;
    let lastInk = -1;
    const publish = async () => {
      if (busy || !alive || !surface.current || surface.current.querySelector('[data-slide-slot="outgoing"]')) return;
      busy = true;
      try {
        const current = latest.current.state;
        if (current.activeGroups.some(group => group.closing || group.items.some(it => it.status === 'exiting'))) return;
        const required = requiredLayers(project, current);
        const sample = runtime.sample(required, live.mode !== 'live');
        if (!sample || !await drawing.current.ready || !alive) return;
        if (live.mode !== 'live') held.current ??= sample;
        else held.current = undefined;
        const serial = drawing.current.serial;
        const signature = JSON.stringify([epoch, current.mainTransitionKey, sample, serial]);
        if (written.current === signature) return;
        if (serial !== lastInk) sample.ink = readInk();
        lastInk = serial;
        written.current = signature;
        latest.current.dispatch({ type: 'stage-sample', epoch, instanceId, ...sample });
      } catch (error) {
        if (alive) latest.current.failure(reasonFor(error));
      } finally {
        busy = false;
      }
    };
    void publish();
    const timer = window.setInterval(publish, 1500);
    return () => { alive = false; window.clearInterval(timer); };
  }, [runtime, live?.epoch, live?.pending, live?.instanceId, live?.mode, live?.fault,
    live?.closingForNavigation, state.mainTransitionKey, options.samplePeriodically]);

  return () => {
    drawing.current.dirty = true;
    drawing.current.serial++;
  };
}
