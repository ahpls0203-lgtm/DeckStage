import { PresenterConfirmation, usePlaybackKeys } from '@deckstage/ui';
import type { StagePlaybackState, PlaybackCommand } from '@deckstage/playback';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Monitor, MonitorCheck, Volume2 } from 'lucide-react';
import { audioRouteKey, type OutputInfo } from '../shared/output.js';
import './output-check.css';

// 屏幕尚未核准时，只显示没有稿件内容的确认与退出入口。
export function SafeConsole({ state, dispatch, verify, exit }: {
  state: StagePlaybackState;
  dispatch: (cmd: PlaybackCommand) => void;
  verify: () => void;
  exit: () => void;
}) {
  const [ending, setEnding] = useState(false);
  const request = () => setEnding(true);
  const cancel = () => setEnding(false);
  usePlaybackKeys(state, dispatch, request, false, { modal: ending, onDismiss: cancel });
  useEffect(() => {
    window.addEventListener('deckstage-request-end', request);
    return () => window.removeEventListener('deckstage-request-end', request);
  }, []);
  return (
    <main className="ds-safe-console" data-testid="safe-console">
      <button type="button" className="ds-btn ds-btn-primary" onClick={verify}>核对输出</button>
      <button type="button" className="ds-btn" onClick={request}>结束放映</button>
      {ending && <PresenterConfirmation action="end" cancel={cancel} confirm={exit}/>}
    </main>
  );
}

export function OutputPattern() {
  return (
    <div className="ds-output-pattern" data-testid="output-pattern" aria-label="屏幕测试图">
      <span className="ds-output-cross" />
      <span className="ds-output-circle" />
      <div className="ds-output-center">
        <strong>DeckStage</strong>
        <span>会场屏幕测试</span>
        <small>四边完整 · 圆形无变形 · 文字清晰</small>
        <div className="ds-output-scale">
          {Array.from({ length: 12 }, (_, i) => <i key={i} style={{ background: 'hsl(0 0% ' + i * 100 / 11 + '%)' }}/>)}
        </div>
      </div>
    </div>
  );
}

const prompts = {
  layout: '屏幕连接已改变。重新认屏后，手动撤黑并继续。',
  sound: '声音输出已改变。请在系统中确认声音送往会场音响。',
  renderer: '画面已受保护。请重新核对输出后再继续。',
  selection: '确认画面出现在目标屏幕，声音送往正确的设备。',
};

export function OutputCheck({ info }: { info: OutputInfo }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(info.selected);
  const [audio, setAudio] = useState(false);
  const single = !info.dual;
  const choices = info.screens.filter(d => single ? d.id === info.selected : !d.primary);
  const chosen = choices.find(d => d.id === selected) ?? choices[0];
  const checked = (info.pattern && chosen?.id === info.selected) || info.reason === 'sound' || info.verified;
  const needsTest = !checked || chosen?.id !== info.selected;
  const issue = info.reason && prompts[info.reason];
  const send = (type: 'cancel' | 'confirm') => {
    void window.deckstage?.outputAction({type, revision: info.revision});
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} data-output-check="" className={'ds-output-check' + (single ? ' ground' : '')}
      aria-labelledby="output-heading" onCancel={e => { e.preventDefault(); send('cancel'); }}>
      <h2 id="output-heading"><MonitorCheck size={20} aria-hidden/>核对屏幕与声音</h2>
      <p>{issue || '发送测试图会暂时黑屏并静音，完成后需手动继续。'}</p>
      {choices.map(d => <label className="ds-output-row" key={d.id}>
        {choices.length > 1 && <input name="screen" type="radio" checked={chosen?.id === d.id}
          onChange={() => {setSelected(d.id); setAudio(false);}} />}
        <Monitor size={18} aria-hidden/>
        <span>{d.primary ? '单屏' : '扩展屏'} · {d.width} × {d.height} · {Math.round(d.scale*100)}%
          {d.hz ? ' · ' + Math.round(d.hz) + ' Hz' : ''}
          {choices.length > 1 && <small>位置 {d.x}, {d.y}</small>}</span>
      </label>)}
      <footer>
        <button type="button" className="ds-btn" disabled={!chosen || info.shielded}
          onClick={() => { if (chosen) void window.deckstage?.outputAction({
            type:'identify', displayId: chosen.id, revision:info.revision,
          }); }}>发送测试图</button>
        {!info.verified && <label className="ds-output-sound">
          <input type="checkbox" checked={audio} disabled={needsTest} onChange={e => setAudio(e.target.checked)}/>
          <Volume2 size={15} aria-hidden/>已核实声音输出
        </label>}
      </footer>
      <div className="ds-output-actions">
        {info.verified && <button type="button" className="ds-btn" onClick={() => {
          void window.deckstage?.sendPlaybackCommand({type:'stage-black'});
          send('cancel');
        }}>黑屏</button>}
        <button type="button" className="ds-btn" autoFocus onClick={() => send('cancel')}>{info.verified ? '关闭' : '稍后核对'}</button>
        {!info.verified && <button type="button" className="ds-btn ds-btn-primary" disabled={needsTest || !audio}
          onClick={() => send('confirm')}><Check size={15} aria-hidden/>确认输出</button>}
      </div>
    </dialog>
  );
}

export function useAudienceDevices(active: boolean, output?: OutputInfo, live?: StagePlaybackState['live']) {
  const revision = output?.shielded ? output.revision : undefined;
  const {epoch, instanceId, mode} = live ?? {};
  // 操作系统报告恢复响应时，旧像素仍可能在屏上。只对本轮全黑且已布局的视口回执。
  useEffect(() => {
    if (!active || revision === undefined || mode !== 'black' || epoch === undefined || !instanceId) return;
    let frame: number;
    const covered = () => {
      const rect = document.querySelector('[data-stage-black]')?.getBoundingClientRect();
      return rect && innerWidth > 0 && innerHeight > 0 && rect.left <= 0 && rect.top <= 0 &&
        rect.right >= innerWidth && rect.bottom >= innerHeight;
    };
    frame = requestAnimationFrame(() => {
      if (!covered()) return;
      frame = requestAnimationFrame(() => {
        if (covered()) void window.deckstage?.outputAction({type:'covered', revision, epoch, instanceId});
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, revision, mode, epoch, instanceId]);

  useEffect(() => {
    if (!active || !window.deckstage) return;
    const bridge = window.deckstage;
    const devices = navigator.mediaDevices;
    let outputs: string | undefined;
    let disposed = false, sample = 0;
    const scan = async (changed: boolean) => {
      const id = ++sample;
      const previous = outputs;
      // 枚举可耗时甚至无返回，先在主进程止音。没有可比端点时直接进入人工复核。
      if (changed) void bridge.outputAction(previous ? {type:'device-probe', token:id} : {type:'device-change'});
      let value: string | undefined;
      try {
        if (devices) value = audioRouteKey(await devices.enumerateDevices());
      } catch { /* 拒绝或没有权限均不能证明端点稳定。 */ }
      if (disposed || id !== sample) return;
      if (changed && previous) void bridge.outputAction(value === previous
        ? {type:'device-stable',token:id} : {type:'device-change'});
      outputs = value;
    };
    const deviceChange = () => { void scan(true); };
    void scan(false);
    devices?.addEventListener('devicechange', deviceChange);
    let second: number | undefined;
    const frame = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => { if (!disposed) void bridge.outputAction({type:'mounted'}); });
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      if (second !== undefined) cancelAnimationFrame(second);
      devices?.removeEventListener('devicechange', deviceChange);
    };
  }, [active]);
}
