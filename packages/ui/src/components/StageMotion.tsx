import React, { createContext, useContext, useLayoutEffect, useRef } from 'react';
import {
  motion, useAnimate, usePresence,
  type AnimationPlaybackControls, type MotionStyle,
} from 'motion/react';

export const StageMotionPhase = createContext<'play' | 'prepare' | 'hold' | 'settle'>('play');

export type StageTransition = {
  duration?: number;
  delay?: number;
  ease?: readonly [number, number, number, number];
};

export type StageTarget = {
  x?: number | string;
  y?: number | string;
  opacity?: number;
  scale?: number;
  filter?: string;
  clipPath?: string;
  transition?: StageTransition;
};

interface StageMotionProps {
  button?: boolean;
  className?: string;
  initial?: StageTarget | false;
  animate?: StageTarget;
  exit?: StageTarget;
  transition?: StageTransition;
  onAnimationComplete?: () => void;
  onClick?: () => void;
  title?: string;
  style?: MotionStyle;
  children?: React.ReactNode;
}

// 继续沿用 Motion 的补间和出入场语义。保留同一播放句柄，让 JS 动效和合成器动效都能停在当前帧。
export function StageMotion({ button, initial, animate, exit, transition, onAnimationComplete, ...props }: StageMotionProps) {
  const phase = useContext(StageMotionPhase);
  const [present, remove] = usePresence();
  const [scope, start] = useAnimate();
  const control = useRef<AnimationPlaybackControls>();
  const latest = useRef({ onAnimationComplete, remove });
  latest.current = { onAnimationComplete, remove };
  const { transition: override, ...target } = (!present && exit ? exit : animate) ?? {};
  const options = override ?? transition;
  const signature = JSON.stringify([present, target, options]);
  const first = useRef(true);
  const before = useRef(initial === false || phase === 'hold' || phase === 'settle' ? target : initial);

  useLayoutEffect(() => {
    if (phase === 'prepare') return;
    const skip = first.current && (initial === false || phase === 'hold' || phase === 'settle');
    first.current = false;
    const complete = () => {
      if (present) latest.current.onAnimationComplete?.();
      else latest.current.remove?.();
    };
    if (skip) {
      complete();
      return;
    }
    const playback = start(scope.current as HTMLElement, target, options);
    control.current = playback;
    if (phase === 'hold') playback.pause();
    if (phase === 'settle') playback.complete();
    void playback.then(() => {
      if (control.current !== playback) return;
      control.current = undefined;
      complete();
    });
    return () => {
      if (control.current === playback) {
        control.current = undefined;
        playback.stop();
      }
    };
  }, [signature, phase === 'prepare']);

  useLayoutEffect(() => {
    if (phase === 'hold') control.current?.pause();
    if (phase === 'play') control.current?.play();
    if (phase === 'settle') control.current?.complete();
  }, [phase]);

  return button
    ? <motion.button {...props} ref={scope} initial={before.current} type="button" />
    : <motion.div {...props} ref={scope} initial={before.current} />;
}
