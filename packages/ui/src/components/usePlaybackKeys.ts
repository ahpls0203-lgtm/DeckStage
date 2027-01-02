import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';

interface LocalLayers {
  /** 按一次只收起最上层本机界面。输入框会先独立失焦。 */
  onDismiss?: () => void;
  modal?: boolean;
}

interface PlaybackInput extends LocalLayers {
  state: StagePlaybackState;
  dispatch: (cmd: PlaybackCommand) => void;
  requestEnd?: () => void;
}

// 按钮和键盘共用许可。引擎还会在处理命令时重新核验。
export function stageControls({ live, awaitingRecoveryResume: recovery }: StagePlaybackState) {
  const black = live?.mode === 'black';
  const held = live?.mode === 'hold' || recovery;
  const ready = !live?.pending && !live?.closingForNavigation && !live?.fault;
  const canSend = !black && !recovery && !live?.fault && (!live?.pending || live.pending === 'navigate');
  const canNavigate = canSend && !held;
  return {
    black,
    held,
    canNavigate,
    canSend,
    canInteract: canNavigate && ready,
    canReturn: !!live?.returnSceneId && !recovery && ready,
    holdAction: black ? undefined : !held || live?.pending === 'resume' ? 'stage-hold'
      : !ready ? undefined : recovery ? 'resume-from-recovery' : 'stage-resume',
    blackAction: !black ? 'stage-black' : ready ? 'stage-unblack' : undefined,
  } as const;
}

const keyId = (event: KeyboardEvent) => event.code || event.key.toLowerCase();

// 窗口自行维护按下记录。翻页排队只在引擎内发生，收窗和回执期间仍传递独立按键。
export function bindPlaybackKeys(current: () => PlaybackInput) {
  const pressed = new Set<string>();
  let composing = false;
  const start = () => { composing = true; };
  const end = () => { composing = false; };
  const release = (event: KeyboardEvent) => pressed.delete(keyId(event));
  const reset = () => {
    pressed.clear();
    composing = false;
    current().dispatch({ type: 'stage-cancel-queue' });
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 ||
        !document.hasFocus() || document.querySelector('[data-output-check], [data-rehearsal-modal]')) return;
    const { state, dispatch, requestEnd, onDismiss, modal } = current();
    const key = event.key.toLowerCase();
    const target = event.target instanceof HTMLElement ? event.target : null;
    const editing = target?.isContentEditable || target?.matches('input,textarea,select,[role="textbox"]');
    const firstPress = () => {
      const id = keyId(event);
      if (event.repeat || pressed.has(id)) return false;
      pressed.add(id);
      return true;
    };

    const once = () => {
      event.preventDefault();
      return firstPress();
    };
    // 普通按钮保留原生激活，但按住不能连续点击。放行、送出和返回必须明确操作。
    if (!editing && (key === ' ' || key === 'enter')) {
      if (target?.closest('[data-stage-explicit]') || (target?.closest('button') && !firstPress())) {
        event.preventDefault();
      }
      return;
    }
    if (key === 'q' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && requestEnd) {
      if (once() && !modal) requestEnd();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;

    const controls = stageControls(state);
    if (key === 'escape') {
      if (!once()) return;
      if (editing && target) target.blur();
      else if (onDismiss) onDismiss();
      else if (!modal && controls.canInteract) {
        const top = [...state.activeGroups].reverse().find(group => !group.closing);
        if (top) dispatch({ type: 'close-group', runtimeInstanceId: top.runtimeInstanceId });
      }
      return;
    }
    if (modal) return;
    const page = key === 'pagedown' || key === 'pageup';
    if (editing && !page) return;
    const arrow = ['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key);
    if (arrow && target?.closest('[data-playback-list], [role="listbox"]')) return;
    if (page || arrow) {
      if (once() && controls.canNavigate) {
        const next = key === 'pagedown' || key === 'arrowdown' || key === 'arrowright';
        dispatch({ type: next ? 'nav-next' : 'nav-prev' });
      }
      return;
    }

    if (key === 'h' && once() && controls.canInteract) dispatch({ type: 'toggle-audience-hints' });
    if (key === 'b' && once() && controls.blackAction) dispatch({ type: controls.blackAction });
    if (key === 'f' && once() && controls.holdAction && !state.awaitingRecoveryResume) {
      dispatch({ type: controls.holdAction });
    }
  };

  window.addEventListener('keydown', keydown);
  window.addEventListener('keyup', release, true);
  window.addEventListener('blur', reset);
  window.addEventListener('compositionstart', start, true);
  window.addEventListener('compositionend', end, true);
  return () => {
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('keyup', release, true);
    window.removeEventListener('blur', reset);
    window.removeEventListener('compositionstart', start, true);
    window.removeEventListener('compositionend', end, true);
  };
}

export function usePlaybackKeys(state: StagePlaybackState, dispatch: PlaybackInput['dispatch'],
  requestEnd?: () => void, disabled = false, layers?: LocalLayers) {
  const current = useRef<PlaybackInput>({ state, dispatch, requestEnd, ...layers });
  useLayoutEffect(() => { current.current = { state, dispatch, requestEnd, ...layers }; });
  useEffect(() => {
    if (!disabled) return bindPlaybackKeys(() => current.current);
  }, [disabled]);
}
