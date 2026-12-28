import { useEffect } from 'react';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';

// 由实际接收按键的放映窗口分发一次，编辑器内嵌预览和搜索输入不接管按键。
export function usePlaybackKeys(state: StagePlaybackState, dispatch: (cmd: PlaybackCommand) => void,
  onEscapeAtRoot?: () => void, disabled = false) {
  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey ||
          (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches('input,textarea,select')))) return;
      if (state.awaitingRecoveryResume && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        dispatch({ type: 'resume-from-recovery' });
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault();
        dispatch({ type: 'nav-next' });
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault();
        dispatch({ type: 'nav-prev' });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        const hasOpen = state.activeGroups.some((g) => !g.closing);
        if (hasOpen) {
          const topmost = [...state.activeGroups].reverse().find((g) => !g.closing);
          if (topmost) dispatch({ type: 'close-group', runtimeInstanceId: topmost.runtimeInstanceId });
        } else {
          onEscapeAtRoot?.();
        }
      } else if (e.key === 'h' || e.key === 'H') {
        dispatch({ type: 'toggle-audience-hints' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dispatch, state.activeGroups, state.awaitingRecoveryResume, onEscapeAtRoot, disabled]);
}
