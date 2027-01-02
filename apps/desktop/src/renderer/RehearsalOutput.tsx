import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SlideSceneSchema } from '@deckstage/project';
import { PlaybackEngine, type PlaybackCommand, type StagePlaybackState } from '@deckstage/playback';
import { AudienceStage } from '@deckstage/ui';
import { nextTrialAction } from '../shared/rehearsal-plan.js';
import type { TrialFrame, TrialMaterial, TrialSample } from '../shared/rehearsal.js';
import { OutputPattern } from './OutputCheck.js';
import { TrialMeter } from './rehearsal-meter.js';

export function PenPage({ page }: { page: number }) {
  return <div className="rh-pen-page" data-page={page}>
    <span>DeckStage · 翻页测试</span>
    <strong>{page}</strong>
    <div>{[1, 2, 3].map(index => <i key={index} data-selected={page === index} />)}</div>
  </div>;
}

function openTrial(material: TrialMaterial) {
  const { project, route } = material;
  let silentId = 'rehearsal-silence';
  while (project.scenes[silentId]) silentId += '-';
  const { width, height } = project.scenes[route.sceneId];
  const silent = SlideSceneSchema.parse({
    sceneId: silentId, sourceId: silentId, width, height, title: '停声测试',
    identity: { contentHash: silentId, originalSlideNumber: 1 },
    html: '<div class="pp-slide" style="background:#101825;display:grid;place-items:center;color:white;font:500 ' +
      Math.round(height / 16) + 'px system-ui">停声测试</div>',
  });
  const deck = { ...project, scenes: { ...project.scenes, [silentId]: silent }, mainOrder: [route.sceneId, silentId] };
  // 彩排只有此处持有一份临时引擎。原稿、正式放映的起点和恢复记录均不参与改写。
  const engine = new PlaybackEngine(deck, { requireStageAck: true });
  return { engine, deck, silentId, material };
}
type Session = ReturnType<typeof openTrial>;

function Stage({ session, frame }: { session: Session; frame: TrialFrame }) {
  const { engine, deck, silentId, material: { route, gpu } } = session;
  const { epoch, control } = frame;
  const root = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<StagePlaybackState>(() => engine.getState());
  const latest = useRef(state);
  const routed = useRef(false);
  const failure = useRef<string>();
  const dispatched = useRef<string>();
  const send = useCallback((sample: TrialSample) => {
    void window.deckstageRehearsal.act(epoch, { type: 'report', sample });
  }, [epoch]);
  useEffect(() => engine.subscribe(setState), [engine]);
  useLayoutEffect(() => { latest.current = state; }, [state]);

  const dispatch = useCallback((cmd: PlaybackCommand) => {
    if (cmd.type === 'media-failed') {
      const group = latest.current.activeGroups.find(g => g.runtimeInstanceId === cmd.runtimeInstanceId);
      const track = route.tracks.find(t => t.hotspotId === group?.hotspotId && t.slotId === cmd.mediaSlotId &&
        (group ? t.itemId === cmd.itemId : cmd.runtimeInstanceId === 'main'));
      failure.current = (track?.label ?? '当前页面') + ' · 媒体无法播放';
      send({ error: failure.current, elapsedMs: 0, reached: false, tracks: [], windows: 0 });
    }
    engine.dispatch(cmd);
  }, [engine, route, send]);

  useEffect(() => {
    if (failure.current || state.live?.fault) return;
    const raf = requestAnimationFrame(() => {
      if (control) {
        if (state.activeGroups.length) {
          if (!state.activeGroups.some(g => g.closing)) dispatch({ type: 'close-all' });
        } else if (control === 'cut' && state.currentMainSceneId !== silentId) {
          dispatch({ type: 'nav-goto', sceneId: silentId });
        }
        return;
      }
      if (routed.current) return;
      const next = nextTrialAction(route, state, deck);
      if (next === 'done') routed.current = true;
      else if (next !== 'wait') {
        const key = JSON.stringify(next);
        if (key === dispatched.current) return;
        dispatched.current = key;
        dispatch(next);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [control, state, deck, route, silentId, dispatch]);

  useEffect(() => {
    const meter = new TrialMeter(route);
    const node = root.current!;
    const sample = () => meter.scan(node, latest.current, routed.current, silentId);
    // 新开内页在首帧前登记。只有周期采样向主进程发送小型数据，不传图片、工程或逐帧消息。
    sample();
    const observer = new MutationObserver(() => { sample(); });
    observer.observe(node, { childList: true, subtree: true });
    const interval = window.setInterval(() => send(sample()), 250);
    return () => { observer.disconnect(); clearInterval(interval); meter.release(); };
  }, [route, send, silentId]);

  return <div ref={root} className="rh-public-stage">
    <AudienceStage embedded project={deck} state={state} gpuHardwareCompositing={gpu} dispatch={dispatch} />
  </div>;
}

function Playback({ frame }: { frame: TrialFrame }) {
  const [session, setSession] = useState<Session>();
  useEffect(() => {
    let closed = false;
    let current: Session | undefined;
    void window.deckstageRehearsal.material(frame.epoch).then(material => {
      if (closed) return;
      if (!material) throw Error();
      current = openTrial(material);
      setSession(current);
    }).catch(() => {
      if (!closed) void window.deckstageRehearsal.act(frame.epoch, {
        type: 'report', sample: { error: '无法载入本次试播，请重新认屏。', elapsedMs: 0,
          tracks: [], windows: 0, reached: false },
      });
    });
    return () => { closed = true; current?.engine.destroy(); };
  }, [frame.epoch]);
  return session ? <Stage session={session} frame={frame}/> : null;
}

// 观众端渲染异常只显示黑底，具体问题交由已验证的操作屏处理。
class SafeStage extends React.Component<{ epoch: number; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    void window.deckstageRehearsal.act(this.props.epoch, { type: 'report', sample: {
      elapsedMs: 0, tracks: [], windows: 0, reached: false, error: '试播画面异常，请核对这一页后重试。',
    } });
  }
  render() { return this.state.failed ? null : this.props.children; }
}

export function RehearsalOutput({ frame }: { frame: TrialFrame }) {
  const { epoch, mode } = frame;
  useEffect(() => {
    const devices = navigator.mediaDevices;
    const changed = () => { void window.deckstageRehearsal.act(epoch, { type: 'device' }); };
    devices?.addEventListener('devicechange', changed);
    return () => devices?.removeEventListener('devicechange', changed);
  }, [epoch]);

  useEffect(() => {
    // 等上轮舞台卸载和黑底合成，主进程才允许下一次主动试听解除窗口静音。
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => { void window.deckstageRehearsal.act(epoch, { type: 'painted' }); });
    });
    return () => cancelAnimationFrame(id);
  }, [epoch]);

  return <main className="rh-output" data-testid="rehearsal-output">
    {mode === 'pattern' && <OutputPattern/>}
    {mode === 'pen' && <PenPage page={frame.penPage}/>}
    {(mode === 'sound' || mode === 'load') && <SafeStage key={epoch} epoch={epoch}><Playback frame={frame}/></SafeStage>}
  </main>;
}
