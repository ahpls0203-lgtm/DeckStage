import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PlaybackCommand, RuntimeGroupInstance, StagePlaybackState } from '@deckstage/playback';
import { bindPlaybackKeys, stageControls } from '../packages/ui/src/components/usePlaybackKeys.js';

class FocusTarget {
  constructor(public kind = '') {}
  matches() { return this.kind === 'input'; }
  closest(selector: string) { return this.kind && selector.includes(this.kind) ? this : null; }
  blur = vi.fn();
}

describe('会场按键只由收到事件的窗口分派一次', () => {
  let state: StagePlaybackState;
  let target: FocusTarget;
  let stop: () => void;
  let focused: boolean;
  let externalModal: boolean;
  let modal: boolean;
  let dismiss: (() => void) | undefined;
  const requestEnd = vi.fn();
  const commands: PlaybackCommand[] = [];
  const types = () => commands.map(command => command.type);
  const group = (id: string, closing = false) => ({ runtimeInstanceId: id, closing }) as RuntimeGroupInstance;
  const key = (key: string, options = {}, type = 'keydown') => {
    const event = Object.assign(new Event(type, { cancelable: true }), { key, ...options });
    Object.defineProperty(event, 'target', { value: target });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const tap = (code: string, options = {}) => {
    const consumed = key(code, options);
    key(code, options, 'keyup');
    return consumed;
  };

  beforeEach(() => {
    focused = true;
    externalModal = modal = false;
    dismiss = undefined;
    commands.length = 0;
    requestEnd.mockClear();
    target = new FocusTarget();
    state = { activeGroups: [], awaitingRecoveryResume: false } as unknown as StagePlaybackState;
    vi.stubGlobal('HTMLElement', FocusTarget);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', { hasFocus: () => focused, querySelector: () => externalModal });
    stop = bindPlaybackKeys(() => ({ state, requestEnd, onDismiss: dismiss, modal, dispatch: cmd => commands.push(cmd) }));
  });
  afterEach(() => { stop(); vi.unstubAllGlobals(); });

  test('三组翻页键、按住和快速松手；普通转场仍允许独立翻页', () => {
    for (const pair of [['ArrowLeft', 'ArrowRight'], ['ArrowUp', 'ArrowDown'], ['PageUp', 'PageDown']]) {
      expect(pair.map(code => tap(code))).toEqual([true, true]);
    }
    expect(types()).toEqual(Array(3).fill(['nav-prev', 'nav-next']).flat());
    commands.length = 0;
    key('PageDown');
    state.live = { mode: 'live', pending: 'navigate', epoch: 2, instanceId: 'new' };
    key('PageDown', { repeat: true });
    tap('PageDown');
    tap('PageDown');
    expect(types()).toEqual(['nav-next', 'nav-next']);
    target = new FocusTarget('button');
    expect(key('Enter')).toBe(false);
    expect(tap('Enter')).toBe(true);
    expect(tap('Enter')).toBe(false);
  });

  test('搜索字符、光标与候选留在本机，翻页键继续投向大屏', () => {
    target = new FocusTarget('input');
    for (const code of ['ArrowLeft', 'ArrowDown', 'f', 'B', 'h', ' ', 'Enter']) expect(tap(code)).toBe(false);
    expect(tap('PageDown')).toBe(true);
    target = new FocusTarget('data-playback-list');
    expect(tap('ArrowRight')).toBe(false);
    expect(tap('PageUp')).toBe(true);
    window.dispatchEvent(new Event('compositionstart'));
    tap('Escape'); tap('PageDown');
    window.dispatchEvent(new Event('compositionend'));
    tap('PageUp', { isComposing: true });
    tap('PageUp', { keyCode: 229 });
    expect(types()).toEqual(['nav-next', 'nav-prev']);
  });

  test('Esc 一次只退一层，长按和根层均不退出；显式结束组合键只请求一次确认', () => {
    state.activeGroups = [group('outer'), group('inner'), group('exiting', true)];
    target = new FocusTarget('input');
    const closeOverview = vi.fn();
    dismiss = closeOverview;
    key('Escape');
    expect(target.blur).toHaveBeenCalledOnce();
    target = new FocusTarget();
    tap('Escape');
    expect(closeOverview).not.toHaveBeenCalled();
    tap('Escape');
    expect(closeOverview).toHaveBeenCalledOnce();
    dismiss = undefined;
    tap('Escape');
    state.activeGroups = [];
    tap('Escape');
    expect(commands).toEqual([{ type: 'close-group', runtimeInstanceId: 'inner' }]);
    expect(requestEnd).not.toHaveBeenCalled();
    tap('Q', { ctrlKey: true, shiftKey: true });
    modal = true;
    dismiss = closeOverview;
    tap('Q', { ctrlKey: true, shiftKey: true });
    tap('PageDown'); tap('f'); tap('Escape');
    expect(requestEnd).toHaveBeenCalledOnce();
    expect(closeOverview).toHaveBeenCalledTimes(2);
    expect(commands).toHaveLength(1);
  });

  test('保护不漏操作，黑屏只能撤至定格，恢复不能由键盘放行', () => {
    state.activeGroups = [group('open')];
    tap('h'); tap('f');
    state.live = { mode: 'hold', epoch: 1, instanceId: 'one', returnSceneId: 'home' };
    for (const code of ['Escape', 'PageDown', 'ArrowRight', 'h', 'Enter', ' ']) tap(code);
    expect(stageControls(state)).toMatchObject({ canSend: true, canReturn: true });
    tap('b');
    state.live.mode = 'black';
    expect(stageControls(state)).toMatchObject({ canSend: false, canReturn: true });
    tap('f'); tap('PageUp'); tap('b');
    state.live.mode = 'hold';
    tap('f');
    state.live.fault = '音频设备变化';
    tap('f');
    state.live.mode = 'black';
    tap('b');
    state.live.mode = 'hold';
    state.live.fault = undefined;
    state.awaitingRecoveryResume = true;
    target = new FocusTarget('data-stage-explicit');
    for (const code of ['Enter', ' ', 'f', 'PageDown']) expect(tap(code)).toBe(true);
    expect(types()).toEqual(['toggle-audience-hints', 'stage-hold', 'stage-black', 'stage-unblack', 'stage-resume']);
    expect(stageControls(state).holdAction).toBe('resume-from-recovery');
  });

  test('失焦清队列，其他软件、模态、系统组合键和已消费按键不穿透', () => {
    key('PageDown');
    focused = false;
    window.dispatchEvent(new Event('blur'));
    tap('f'); tap('PageDown');
    focused = true;
    externalModal = true;
    tap('PageUp'); tap('Escape'); tap('h');
    externalModal = false;
    for (const mod of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) tap('PageUp', { [mod]: true });
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'PageDown' });
    event.preventDefault();
    window.dispatchEvent(event);
    tap('PageDown');
    stop();
    tap('ArrowRight');
    expect(types()).toEqual(['nav-next', 'stage-cancel-queue', 'nav-next']);
  });
});
