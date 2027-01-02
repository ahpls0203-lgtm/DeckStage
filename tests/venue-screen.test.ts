import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeckProject } from '@deckstage/project';
import type { StagePlaybackState } from '@deckstage/playback';
import { MediaPlayback, MediaStartGroup } from '../packages/ui/src/runtime/media-playback.js';
import { SlideAnimationSession } from '../packages/ui/src/runtime/slide-animation-session.js';
import { matchesPosition, popupLayer, requiredLayers, stageLocation } from '../packages/ui/src/runtime/stage-runtime.js';

class Clip extends EventTarget {
  muted = false;
  volume = 1;
  paused = true;
  ended = false;
  currentTime = 0;
  playbackRate = 1;
  duration = 9;
  readyState = 3;
  isConnected = true;
  play = vi.fn(() => { this.paused = false; return Promise.resolve(); });
  pause = vi.fn(() => { this.paused = true; });
  controller(group?: MediaStartGroup, held = false) {
    return new MediaPlayback(this as unknown as HTMLMediaElement, true, held, group);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('会场逐路播放', () => {
  it('冻结保留真实播停、手动接管与原静音，已结束实例不会重启', () => {
    const clip = new Clip();
    const player = clip.controller();
    player.setAudio(false, .35);
    player.initialize(2.5, true, false);
    player.setHeld(true);
    expect([clip.muted, clip.paused]).toEqual([true, true]);
    expect(player.snapshot('run')).toMatchObject({ paused: false, muted: false, volume: .35, mediaRunId: 'run' });
    player.setHeld(false);
    player.command('pause', 'direct');
    player.setHeld(true);
    const saved = player.snapshot();
    const restored = new Clip();
    const copy = restored.controller(undefined, true);
    copy.initialize(saved.currentTime, false, false, false, saved);
    copy.setHeld(false);
    copy.command('play', 'automatic');
    expect(restored.play).not.toHaveBeenCalled();
    copy.command('play', 'direct');
    expect(restored.play).toHaveBeenCalledOnce();
    const ended = new Clip();
    const terminal = ended.controller(undefined, true);
    terminal.setAudio(true, .8);
    terminal.initialize(9, false, false, false, { currentTime: 9, paused: true, ended: true });
    terminal.setHeld(false);
    expect(terminal.snapshot()).toMatchObject({ ended: true, paused: true, muted: true, currentTime: 9 });
    expect(ended.play).not.toHaveBeenCalled();
  });

  it.each([false, true])('冻结先停钟并同步静音，暂停异常 %s 也不能漏声', broken => {
    const clip = new Clip(), player = clip.controller();
    player.initialize(0,true,false);
    clip.pause.mockImplementation(() => {
      expect(clip.muted).toBe(false);
      if (broken) throw Error('暂停异常');
      clip.paused = true;
    });
    if (broken) expect(() => player.setHeld(true)).toThrow('暂停异常');
    else player.setHeld(true);
    expect(clip.muted).toBe(true);
    expect(player.snapshot()).toMatchObject({paused:false,muted:false});
  });

  it('单路启动保留首个播放调用的作者音量，取消的成员不加入同步组', async () => {
    for (const action of ['autoplay','resume','manual','cancel-peer']) {
      const group = new MediaStartGroup();
      const voice = new Clip();
      const player = voice.controller(group, action === 'resume');
      const first: number[] = [];
      voice.play.mockImplementation(() => {
        first.push(voice.muted ? 0 : voice.volume);
        voice.paused = false;
        return Promise.resolve();
      });
      player.setAudio(false, .56);
      player.initialize(0,action !== 'manual',false);
      if (action === 'manual') player.command('play','direct');
      if (action === 'resume') player.setHeld(false);
      if (action === 'cancel-peer') {
        const retired = new Clip().controller(group);
        retired.initialize(0,true,false);
        retired.destroy();
      }
      await new Promise(ok => setTimeout(ok,0));
      expect(first,action).toEqual([.56]);
      player.destroy();
    }
  });

  it.each(['ready','toggle','hold','destroy'])('时间树冷启动等齐首帧且只兑现有效命令 %s', async action => {
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
    const group = new MediaStartGroup();
    const cold = Object.assign(new Clip(), {defaultPlaybackRate:1,readyState:0});
    const warm = Object.assign(new Clip(), {defaultPlaybackRate:1,volume:0});
    const calls: unknown[] = [];
    const players = [cold,warm].map(m => {
      const p = m.controller(group);
      m.play.mockImplementation(async () => {
        calls.push([m.muted,m.volume,m.playbackRate]);
        m.paused = false;
      });
      p.initialize(0,false,false);
      for (let i=0;i<2;i++) p.command('play','initial');
      return p;
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([]);
    if (action === 'toggle') players.forEach(p => p.command('togglePause','direct'));
    if (action === 'hold') players.forEach(p => p.setHeld(true));
    if (action === 'destroy') players.forEach(p => p.destroy());
    cold.readyState = 3;
    cold.dispatchEvent(new Event('loadeddata'));
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(action === 'ready' ? [[false,1,0],[false,0,0]] : []);
    players.forEach(p => p.destroy());
  });

  it('同批先等慢路，单路启动失败时其余路不得解除静音', async () => {
    const group = new MediaStartGroup();
    const first = new Clip(), last = new Clip();
    last.readyState = 1;
    last.play.mockRejectedValueOnce(Error('拒绝播放'));
    const a = first.controller(group), b = last.controller(group);
    const failed = vi.fn();
    b.onFailure = failed;
    a.initialize(0, true, false);
    b.initialize(0, true, false);
    await Promise.resolve();
    expect(first.play).not.toHaveBeenCalled();
    last.readyState = 3;
    last.dispatchEvent(new Event('loadeddata'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(first.play).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledOnce();
    expect(first.muted).toBe(true);
  });

  it.each(['ready','denied','timeout','hold','pause','destroy','unsupported'])(
    '同批有声路等待放行时保全开头和播停意图 %s', async action => {
      vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
      const group = new MediaStartGroup();
      const first = Object.assign(new Clip(), {defaultPlaybackRate:1});
      const last = Object.assign(new Clip(), {defaultPlaybackRate:1});
      const a = first.controller(group), b = last.controller(group);
      const failed = b.onFailure = vi.fn();
      const initial: unknown[] = [];
      first.play.mockImplementation(() => {
        initial.push(first.muted, first.volume, first.playbackRate);
        first.paused = false;
        return Promise.resolve();
      });
      if (action === 'unsupported') Object.defineProperty(first,'playbackRate',{writable:false});
      let release!: () => void;
      last.play.mockImplementation(() => new Promise<void>((yes,no) => {
        release = () => {
          if (action === 'denied') return no(Error('拒播'));
          last.paused = false;
          yes();
        };
      }));
      a.setAudio(false,.6);
      a.initialize(0,true,false);
      b.initialize(0,true,false);
      await vi.advanceTimersByTimeAsync(1);
      expect(initial).toEqual(action === 'unsupported' ? [true,.6,1] : [false,.6,0]);
      expect(a.snapshot()).toMatchObject({paused:false, muted:false, volume:.6});
      if (action === 'hold') a.setHeld(true);
      if (action === 'pause') a.command('pause','direct');
      if (action === 'destroy') a.destroy();
      if (action === 'timeout') await vi.advanceTimersByTimeAsync(12000);
      else release();
      await vi.advanceTimersByTimeAsync(1);
      const denied = action === 'denied' || action === 'timeout';
      expect(failed).toHaveBeenCalledTimes(denied ? 1 : 0);
      expect([first.playbackRate,last.playbackRate,last.muted,last.paused]).toEqual([1,1,action === 'timeout',denied]);
      if (denied) expect(a.snapshot().paused).toBe(false);
      const held = action === 'hold' || action === 'destroy';
      expect([first.muted, first.paused]).toEqual([denied || held, denied || held || action === 'pause']);
      expect(first.play).toHaveBeenCalledOnce();
      a.destroy();
      b.destroy();
    });

  it('启动时静音轨领先不足一帧，跟随校准不重复触发播放', async () => {
    vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
    const group = new MediaStartGroup(), voice = new Clip(), quiet = new Clip();
    const a = voice.controller(group), b = quiet.controller(group);
    b.setAudio(true,0);
    a.initialize(0,true,false);
    b.initialize(0,true,false);
    await vi.advanceTimersByTimeAsync(1);
    // 断源实播记录的两对时码。
    for (const [lead, follower, rate] of [[.025333,.045362,.96],[.041333,.045572,1]]) {
      voice.currentTime = lead;
      quiet.currentTime = follower;
      await vi.advanceTimersByTimeAsync(10);
      expect([voice.playbackRate, quiet.playbackRate, quiet.paused]).toEqual([1,rate,false]);
    }
    // 比较实播中先同步、后滞后的时码，检查缓冲和追齐后的速率。
    for (const [lead, follower, ready, rate] of [[.08,.05,2,1],[.11,.053,3,1.25],[.27,.255,3,1.25],[.31,.305,3,1]]) {
      voice.currentTime = lead;
      quiet.currentTime = follower;
      quiet.readyState = ready;
      await vi.advanceTimersByTimeAsync(10);
      expect([voice.playbackRate, quiet.playbackRate, quiet.currentTime, quiet.paused]).toEqual([1,rate,follower,false]);
    }
    expect(quiet.play).toHaveBeenCalledOnce();
    a.destroy();
    b.destroy();
  });

  it.each(['unmute','hold','seek','rate','pitch','disabled','readonly','default','volume','waiting','catchup','loop','destroy'])(
    '静音路追赶时按原设置接管和归还保调 %s', async action => {
      vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
      const group = new MediaStartGroup();
      const voice = Object.assign(new Clip(), {defaultPlaybackRate:1,preservesPitch:true});
      const quiet = Object.assign(new Clip(), {defaultPlaybackRate:action === 'default' ? .8 : 1,preservesPitch:action !== 'disabled'});
      if (action === 'readonly') Object.defineProperty(quiet,'preservesPitch',{writable:false});
      const a = voice.controller(group), b = quiet.controller(group);
      b.setAudio(action !== 'volume',action === 'volume' ? 0 : .75);
      a.initialize(0,true,false);
      b.initialize(0,true,false);
      await vi.advanceTimersByTimeAsync(1);
      voice.currentTime = .06;
      await vi.advanceTimersByTimeAsync(10);
      expect([voice.playbackRate,voice.preservesPitch,quiet.preservesPitch]).toEqual([1,true,['readonly','default','volume'].includes(action)]);
      if (action === 'rate') quiet.playbackRate = .8;
      else if (action === 'hold') b.setHeld(true);
      else if (action === 'seek') b.command('seek(0)','interactive');
      else if (action === 'waiting') quiet.readyState = 2;
      else if (action === 'catchup') quiet.currentTime = .06;
      else if (action === 'loop') quiet.dispatchEvent(new Event('seeking'));
      else if (action === 'destroy') b.destroy();
      else if (action === 'pitch') quiet.preservesPitch = true;
      else {
        b.setAudio(false,.75);
        expect([quiet.playbackRate,quiet.preservesPitch]).toEqual([1,action !== 'disabled']);
      }
      await vi.advanceTimersByTimeAsync(10);
      expect([quiet.playbackRate,quiet.preservesPitch]).toEqual([action === 'rate' ? .8 : action === 'pitch' ? 1.25 : 1,action !== 'disabled']);
      expect(quiet.play).toHaveBeenCalledOnce();
      a.destroy();
      b.destroy();
    });

  it.each(['catchup','pause','hold','seek','unmute','destroy','lead','loop','ended','rate'])(
    '静音轨零速短等期间 %s 保留正确速率且不重发播放', async action => {
      vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
      const group = new MediaStartGroup(), voice = new Clip(), quiet = Object.assign(new Clip(), {defaultPlaybackRate:1});
      const a = voice.controller(group), b = quiet.controller(group);
      b.setAudio(false,0);
      a.initialize(0,true,false);
      b.initialize(0,true,false);
      await vi.advanceTimersByTimeAsync(1);
      quiet.currentTime = .09;
      await vi.advanceTimersByTimeAsync(10);
      expect([voice.playbackRate, quiet.playbackRate, quiet.paused, b.snapshot().paused]).toEqual([1,0,false,false]);
      if (action === 'pause') b.command('pause','direct');
      if (action === 'hold') b.setHeld(true);
      if (action === 'seek') b.command('seek(2)','interactive');
      if (action === 'unmute') b.setAudio(false,.5);
      if (action === 'destroy') b.destroy();
      if (action === 'lead') a.command('pause','direct');
      if (action === 'loop') quiet.dispatchEvent(new Event('seeking'));
      if (action === 'ended') quiet.dispatchEvent(new Event('ended'));
      if (action === 'rate') quiet.playbackRate = .8;
      voice.currentTime = .09;
      await vi.advanceTimersByTimeAsync(20);
      expect(quiet.playbackRate).toBe(action === 'rate' ? .8 : 1);
      expect(quiet.play).toHaveBeenCalledOnce();
      a.destroy();
      b.destroy();
    });

  it('静音实例只在同批开声时短等，定格、手动暂停或拆组都不会被同步回调重启', async () => {
    vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
    const group = new MediaStartGroup();
    const voice = new Clip(), quiet = new Clip();
    const a = voice.controller(group), b = quiet.controller(group);
    a.setAudio(false,.7);
    b.setAudio(true,.3);
    a.initialize(0,true,false);
    b.initialize(0,true,false);
    await vi.advanceTimersByTimeAsync(1);
    quiet.currentTime = .035;
    await vi.advanceTimersByTimeAsync(10);
    expect(quiet.paused).toBe(true);
    expect(b.snapshot()).toMatchObject({paused:false,ended:false,muted:true,directlyControlled:false});
    voice.currentTime = .036;
    await vi.advanceTimersByTimeAsync(10);
    expect(quiet.paused).toBe(false);
    quiet.currentTime = .1;
    await vi.advanceTimersByTimeAsync(10);
    expect(quiet.paused).toBe(true);
    b.setHeld(true);
    expect(b.snapshot().paused).toBe(false);
    voice.currentTime = .12;
    await vi.advanceTimersByTimeAsync(20);
    expect(quiet.paused).toBe(true);
    b.setHeld(false);
    b.command('pause','direct');
    a.destroy();
    await vi.advanceTimersByTimeAsync(2000);
    expect(quiet.paused).toBe(true);
    expect(b.snapshot()).toMatchObject({paused:true,ended:false,directlyControlled:true});
    b.destroy();
  });

  it('越过首段后按各路入点增量纠偏，只调同批静音路，误差收敛后还原', async () => {
    vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
    const group = new MediaStartGroup();
    const clips = [new Clip(), new Clip(), new Clip(), new Clip()];
    const players = clips.map(c => c.controller(group));
    players.forEach((player, i) => {
      player.setAudio(i === 2, i === 3 ? 0 : .6);
      player.initialize(i, true, false);
    });
    await vi.advanceTimersByTimeAsync(1);
    clips.forEach((c, i) => { c.currentTime = 1 + i; });
    await vi.advanceTimersByTimeAsync(10);
    const tick = () => clips[0].dispatchEvent(new Event('timeupdate'));
    tick();
    expect(clips.map(c => c.playbackRate)).toEqual([1,1,1,1]);
    clips.forEach((c, i) => { c.currentTime = [2,2.93,3.93,5.07][i]; });
    tick();
    expect(clips.map(c => c.currentTime)).toEqual([2,2.93,3.93,5.07]);
    expect(clips.map(c => c.playbackRate)).toEqual([1,1,1.04,.96]);
    expect(clips.every(c => !c.paused)).toBe(true);
    clips.forEach((c, i) => { c.currentTime = [3,4,4.995,6.005][i]; });
    tick();
    expect(clips.map(c => c.playbackRate)).toEqual([1,1,1,1]);
    players.forEach(player => player.destroy());
  });

  it.each(['pause','seek','hold','unmute','destroy','lead','loop'])('校准期间 %s 立即恢复正常速度，旧时钟不再介入', async action => {
    vi.useFakeTimers({toFake: ['setTimeout','clearTimeout']});
    const group = new MediaStartGroup();
    const voice = new Clip(), quiet = new Clip();
    const a = voice.controller(group), b = quiet.controller(group);
    b.setAudio(true,.3);
    a.initialize(0,true,false);
    b.initialize(0,true,false);
    await vi.advanceTimersByTimeAsync(1);
    voice.currentTime = 1;
    quiet.currentTime = .93;
    await vi.advanceTimersByTimeAsync(10);
    voice.dispatchEvent(new Event('timeupdate'));
    expect(quiet.playbackRate).toBeGreaterThan(1);
    if (action === 'pause') b.command('pause','direct');
    if (action === 'seek') b.command('seek(2)','interactive');
    if (action === 'hold') b.setHeld(true);
    if (action === 'unmute') b.setAudio(false,.3);
    if (action === 'destroy') b.destroy();
    if (action === 'lead') a.command('pause','direct');
    if (action === 'loop') quiet.dispatchEvent(new Event('seeking'));
    expect(quiet.playbackRate).toBe(1);
    if (action === 'hold') b.setHeld(false);
    if (action === 'pause') b.command('play','direct');
    await vi.advanceTimersByTimeAsync(30);
    voice.currentTime = 3;
    voice.dispatchEvent(new Event('timeupdate'));
    expect(quiet.playbackRate).toBe(1);
    a.destroy();
    b.destroy();
  });

  it('旧播放器在保护后迟到的拒播回调不污染新现场', async () => {
    const clip = new Clip();
    let reject!: (e: Error) => void;
    clip.play.mockImplementationOnce(() => new Promise<void>((_, no) => { reject = no; }));
    const player = clip.controller();
    player.onFailure = vi.fn();
    player.initialize(0, true, false);
    player.destroy();
    reject(Error('已失效'));
    await Promise.resolve();
    expect(player.onFailure).not.toHaveBeenCalled();
    expect(clip.muted).toBe(true);
  });

  it('同素材也按窗口、内页和播放批次区分，超时码或错误音量拒绝接回', () => {
    const project = {
      mainOrder: ['source'], popupGroups: { g: {} },
      scenes: { source: {}, pop: { mediaSlots: [{ slotId:'clip', objectId:'shape', kind:'video', layer:'slide' }],
        elementAnchors: [{elementId:'shape',name:'片段'}] } },
    } as unknown as DeckProject;
    const state = {currentMainSceneId:'source',activeGroups:[{groupId:'g',runtimeInstanceId:'instance',items:[
      {itemId:'card',index:1,pages:[{pageId:'first'},{pageId:'other:page',sceneId:'pop'}],activePageIndex:1,
        status:'visible',mediaRunId:'batch'},
    ]}]} as unknown as StagePlaybackState;
    const layer = popupLayer('instance','card','other:page');
    expect(requiredLayers(project,state).get(layer+':pop')).toBe('batch');
    expect(stageLocation(project,state,layer,'clip')).toBe('第 1 页 · 弹窗 2 · 内页 2 · 视频图元 shape 「片段」');
    const saved = { currentTime: 1, paused: true, ended: false, volume: .35, mediaRunId: 'batch' };
    expect(matchesPosition(saved, saved)).toBe(true);
    expect(matchesPosition({...saved,currentTime:1.051},saved)).toBe(false);
    expect(matchesPosition({...saved,volume:0},saved)).toBe(false);
    expect(matchesPosition({...saved,mediaRunId:'old'},saved)).toBe(false);
  });
});

it('延时与并行分支在恢复后使用各自时钟，旧动画命令仅执行一次', () => {
  let now = 100;
  let frame: FrameRequestCallback;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const command = vi.fn();
  const player = { command } as unknown as MediaPlayback;
  const timing = {
    main: [{ auto:true, delay:100, behaviours:[{type:'cmd',spid:'clip',keys:[],cmd:'play',begin:0,dur:500}] }],
    triggers: [{spid:'button',steps:[{delay:300,behaviours:[{type:'cmd',spid:'clip',keys:[],cmd:'pause',begin:0,dur:5}]}]}],
  };
  const base = {} as HTMLElement;
  const mediaBySpid = new Map([['clip', player]]);
  const session = new SlideAnimationSession(base,timing,640,360,{ mediaBySpid });
  session.handleTrigger({closest:()=>({getAttribute:()=> 'button'})} as unknown as Element);
  expect(session.snapshot().elapsedMs).toBe(-100);
  now = 220;
  frame!(now);
  expect(command.mock.calls).toEqual([['play','initial']]);
  session.setPaused(true);
  const frozen = session.snapshot();
  expect(frozen.triggers).toEqual([{index:0,step:0,elapsedMs:-180}]);
  now = 30000;
  expect(session.snapshot()).toEqual(frozen);
  session.destroy();
  const copy = new SlideAnimationSession(base,timing,640,360,{ mediaBySpid, paused:true, restored:frozen });
  expect(copy.snapshot()).toEqual(frozen);
  now += 1000;
  copy.setPaused(false);
  now += 179;
  frame!(now);
  expect(command).toHaveBeenCalledOnce();
  now++;
  frame!(now);
  expect(command.mock.calls).toEqual([['play','initial'],['pause','interactive']]);
  copy.destroy();
});
