import { afterEach, describe, expect, it, vi } from 'vitest';
import { VenueWindows } from '../apps/desktop/src/main/venue-windows.js';
import type { StagePlaybackState } from '@deckstage/playback';

// 独立验证消息交错，实际窗口、断电与崩溃另由 Electron 真稿测试覆盖。
vi.mock('../apps/desktop/node_modules/electron/index.js', async () => {
  const { EventEmitter } = await import('node:events');
  const screen = {id:1,bounds:{x:0,y:0,width:1280,height:720},scaleFactor:1,rotation:0,displayFrequency:60};
  class Window extends EventEmitter {
    disposed = false;
    muted = false;
    webContents = Object.assign(new EventEmitter(), {
      setAudioMuted: (v:boolean) => { this.muted = v; }, isAudioMuted: () => this.muted,
      isDestroyed: () => this.disposed, setIgnoreMenuShortcuts: vi.fn(), send: vi.fn(),
    });
    isVisible() { return true; }
    getContentBounds() { return screen.bounds; }
    isDestroyed() { return this.disposed; }
    destroy() { this.disposed = true; }
    removeMenu() {}
    setIgnoreMouseEvents() {}
    showInactive() {}
    setBounds() {}
  }
  return { BrowserWindow:Window, dialog:{}, screen:Object.assign(new EventEmitter(), {
    getPrimaryDisplay:()=>screen, getAllDisplays:()=>[screen],
  }) };
});

function liveShow() {
  const state:StagePlaybackState = {live:{mode:'live',epoch:1,instanceId:'main'}} as StagePlaybackState;
  const show = new VenueWindows({
    icon:'',preload:'',offline:false,closing:()=>false,load:vi.fn(),end:vi.fn(),warn:vi.fn(),rebind:vi.fn(),
    state:()=>state,send:command=>{
      if (command.type !== 'stage-protect') return;
      state.live = {instanceId:'main',epoch:state.live!.epoch+1,mode:command.black?'black':'hold',fault:command.reason};
    },
  });
  const sender = show.audience.webContents;
  show.action(sender,{type:'mounted'});
  return {show, sender, state};
}

describe('遮挡及音频核实期间的乱序消息',()=>{
  afterEach(()=>vi.useRealTimers());
  it('保护中追加静音不得被继续清除，保护中请求放音不得抢先解除',()=>{
    const {show,sender,state} = liveShow();
    show.muteAudience();
    sender.setAudioMuted(true);
    show.sync(state);
    expect(sender.isAudioMuted()).toBe(true);
    show.muteAudience();
    sender.setAudioMuted(false);
    expect(sender.isAudioMuted()).toBe(true);
    show.sync(state);
    expect(sender.isAudioMuted()).toBe(false);
    show.dispose();
  });

  it('已有的外部静音跨过正常广播、紧急保护与设备复核，解除后仍可正常保护和恢复',()=>{
    const {show,sender,state} = liveShow();
    sender.setAudioMuted(true);
    show.sync(state);
    expect(sender.isAudioMuted()).toBe(true);
    show.muteAudience();
    show.action(sender,{type:'device-probe',token:1});
    show.action(sender,{type:'device-stable',token:1});
    expect(sender.isAudioMuted()).toBe(true);
    sender.setAudioMuted(false);
    show.muteAudience();
    show.muteAudience();
    expect(sender.isAudioMuted()).toBe(true);
    show.sync(state);
    expect(sender.isAudioMuted()).toBe(false);
    show.dispose();
  });

  it('系统恢复响应不能撤去原生黑幕，只有本代本实例的全屏黑画面回执可撤',()=>{
    const {show,sender,state} = liveShow();
    show.audience.emit('unresponsive');
    const stale = show.info().revision;
    show.audience.emit('responsive');
    const revision = show.info().revision;
    const ack = {type:'covered',revision,epoch:state.live!.epoch,instanceId:'main'} as const;
    expect(show.info().shielded).toBe(true);
    show.action(sender,{...ack,revision:stale});
    show.action(sender,{...ack,epoch:1});
    show.action(sender,{...ack,instanceId:'obsolete'});
    expect(show.info().shielded).toBe(true);
    show.action(sender,ack);
    expect(show.info().shielded).toBe(false);
    expect(state.live?.mode).toBe('black');
    expect(sender.isAudioMuted()).toBe(true);
    show.dispose();
  });

  it('收到声音设备变化时先止音，只有最后一次确认相同的端点才允许自行复音',()=>{
    vi.useFakeTimers();
    const {show,sender,state} = liveShow();
    expect(sender.isAudioMuted()).toBe(false);
    show.action(sender,{type:'device-probe',token:1});
    show.sync(state);
    expect(sender.isAudioMuted()).toBe(true);
    show.action(sender,{type:'device-probe',token:2});
    show.action(sender,{type:'device-stable',token:1});
    expect(sender.isAudioMuted()).toBe(true);
    show.action(sender,{type:'device-stable',token:2});
    expect(sender.isAudioMuted()).toBe(false);
    show.action(sender,{type:'device-probe',token:3});
    vi.advanceTimersByTime(1100);
    show.action(sender,{type:'device-stable',token:3});
    expect(show.info().reason).toBe('sound');
    expect(state.live?.mode).toBe('hold');
    expect(sender.isAudioMuted()).toBe(true);
    show.dispose();
  });
});
