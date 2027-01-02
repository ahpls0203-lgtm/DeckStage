import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check, ChevronRight, CircleCheck, FileCheck2, Keyboard, Layers, Monitor, MonitorCheck,
  RotateCcw, Square, Volume2, X,
} from 'lucide-react';
import { deckStageIconForTheme } from '@deckstage/ui';
import type { CheckStatus, TrialAction, TrialCatalog, TrialConsole, TrialView } from '../shared/rehearsal.js';
import { OutputPattern } from './OutputCheck.js';
import { RehearsalOutput } from './RehearsalOutput.js';
import { RehearsalPen } from './RehearsalPen.js';
import { RehearsalTests, taskStatus, type Results } from './RehearsalTests.js';
import './rehearsal.css';

const panels = {
  screen: { label: '认屏', icon: MonitorCheck },
  pen: { label: '试笔', icon: Keyboard },
  sound: { label: '听音', icon: Volume2 },
  load: { label: '试重页', icon: Layers },
};
type Panel = keyof typeof panels;
type Act = (action: TrialAction) => void;
const bridge = () => window.deckstageRehearsal;

function Screens({ view, act }: { view: TrialConsole; act: Act }) {
  const [choice, select] = useState(view.target);
  const options = view.displays.filter(d => view.dual ? !d.primary : d.primary);
  const target = options.find(d => d.id === choice) ?? options[0];
  const sent = view.mode === 'pattern' && view.target === target?.id;
  const positions = view.displays.map(d => ({ ...d, w: d.width / d.scale, h: d.height / d.scale }));
  const minX = Math.min(...positions.map(d => d.x)), minY = Math.min(...positions.map(d => d.y));
  const width = Math.max(...positions.map(d => d.x + d.w)) - minX;
  const height = Math.max(...positions.map(d => d.y + d.h)) - minY;
  const scale = Math.min(428 / width, 212 / height);
  return <div className="rh-split">
    <section className="rh-panel rh-map">
      <h3>屏幕位置</h3>
      <svg width="100%" viewBox="0 0 460 244" aria-hidden>
        {positions.map(d => {
          const x = (d.x - minX - width / 2) * scale + 230;
          const y = (d.y - minY - height / 2) * scale + 122;
          const w = d.w * scale, h = d.h * scale;
          return <g key={d.id} data-target={d.id === target?.id} transform={'translate(' + x + ',' + y + ')'}>
            <rect x={4} y={4} width={Math.max(0, w - 8)} height={Math.max(0, h - 8)} rx={7}/>
            <text x={w / 2} y={h / 2} fontSize={Math.min(18, w / 5, h / 3)}>
              {d.primary ? '主屏' : '扩展屏 ' + (options.findIndex(item => item.id === d.id) + 1)}
            </text>
          </g>;
        })}
      </svg>
      <p>核对测试图的四边是否完整、圆形有无变形、灰阶和小字是否清晰。</p>
    </section>
    <section className="rh-panel">
      <h3>{view.dual ? '选择会场屏幕' : '仅本机测试'}</h3>
      <div className="rh-screens" role="group" aria-label="可用屏幕">
        {view.displays.map(display => {
          const index = options.findIndex(item => item.id === display.id);
          return <label key={display.id} data-selected={display.id === target?.id}>
            <Monitor size={19} aria-hidden/>
            <span>
              <strong>{display.primary ? '主屏' : '扩展屏 ' + (index + 1)}</strong>
              <small>{display.width} × {display.height} · {Math.round(display.scale * 100)}%
                {display.hz ? ' · ' + Number(display.hz.toFixed(2)) + ' Hz' : ' · 刷新率未知'}</small>
              <small>位置 ({display.x}, {display.y})</small>
            </span>
            {view.dual && !display.primary && <input type="radio" name="screen" checked={display.id === target?.id}
              onChange={() => { if (view.mode === 'pattern') act({ type: 'stop' }); select(display.id); }}/>}
          </label>;
        })}
      </div>
      {!view.dual && <p>未识别到独立扩展屏。请在系统中启用扩展显示，再核实会场屏幕。按 Esc 或点击可收起测试图。</p>}
      {sent && view.dual && <p>请核实系统已扩展显示，测试图只出现在会场屏幕上。</p>}
      {view.verified && target?.id === view.target && <p className="rh-ok">
        <CircleCheck size={16} aria-hidden/>已确认扩展显示，测试间隙大屏保持黑色。
      </p>}
      <div className="rh-actions">
        {sent && view.dual ? <button className="ds-btn ds-btn-primary" disabled={!view.painted}
          onClick={() => act({ type: 'confirm' })}>
          <Check size={16} aria-hidden/>确认扩展显示
        </button> : <button className={'ds-btn' + (view.verified ? '' : ' ds-btn-primary')} disabled={!target}
          onClick={() => act({ type: 'identify', display: target.id })}>
          <MonitorCheck size={16} aria-hidden/>{view.dual ? '发送测试图' : '本机查看测试图'}
        </button>}
      </div>
    </section>
  </div>;
}

function ExitDialog({ view, onCancel, onEnd }: { view: TrialConsole; onCancel: () => void; onEnd: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = modal.current!;
    node.showModal();
    node.querySelector('button')?.focus();
    return () => node.close();
  }, []);
  return <dialog className="rh-exit" ref={modal} data-rehearsal-modal="" aria-labelledby="rh-exit-title"
    onCancel={e => { e.preventDefault(); onCancel(); }}>
    <h2 id="rh-exit-title">退出彩排？</h2>
    <p>本轮测试结果会清空。正式放映仍从原定位置开始。</p>
    {!view.offline && !view.verified && <p>返回工作台前，请先遮挡或断开会场屏幕。</p>}
    <div className="rh-actions">
      <button className="ds-btn" onClick={onCancel}>取消</button>
      <button className="ds-btn ds-btn-primary" onClick={onEnd}>{view.offline ? '退出彩排' : '返回工作台'}</button>
    </div>
  </dialog>;
}

function Console({ view }: { view: TrialConsole }) {
  const [panel, setPanel] = useState<Panel>('screen');
  const [exit, setExit] = useState(false);
  const [penPassed, setPenPassed] = useState(false);
  const [catalog, setCatalog] = useState<TrialCatalog | null>(null);
  const [results, setResults] = useState<Results>({});
  const [failure, setFailure] = useState('');
  const act: Act = useCallback(action => {
    setFailure('');
    void bridge().act(view.epoch, action).catch(() => setFailure('操作未完成，请重新核对屏幕。'));
  }, [view.epoch]);
  const stop = useCallback(() => act({ type: 'stop' }), [act]);
  const askExit = useCallback(() => {
    if (view.mode !== 'idle') stop();
    setExit(true);
  }, [view.mode, stop]);
  const select = (id: Panel) => {
    if (id === panel && id !== 'pen') return;
    if (id === 'pen') {
      setPenPassed(false);
      act({ type: 'pen' });
    } else if (view.mode !== 'idle') stop();
    setPanel(id);
  };

  useLayoutEffect(() => { document.documentElement.dataset.theme = view.theme; }, [view.theme]);
  useEffect(() => {
    let canceled = false;
    setCatalog(null);
    setResults({});
    if (view.verified && view.check !== 'checking') {
      void bridge().catalog(view.permission).then(data => { if (!canceled) setCatalog(data); });
    }
    return () => { canceled = true; };
  }, [view.permission, view.verified, view.check, view.catalogVersion]);
  useEffect(() => { setPenPassed(false); }, [view.permission]);
  useEffect(() => {
    setResults(prior => Object.fromEntries(Object.entries(prior).filter(([k]) => !k.startsWith('sound/'))));
  }, [view.audioVersion]);
  useEffect(() => { if (view.closeRequested) setExit(true); }, [view.closeRequested]);
  useEffect(() => {
    if (view.mode === 'idle' && panel === 'pen') setPanel('screen');
  }, [view.mode, view.epoch]);
  useEffect(() => {
    const { latest, sampleKey } = view;
    if (!latest || !sampleKey || !view.verified) return;
    setResults(prior => ({ ...prior, [sampleKey]: {
      sample: latest, status: latest.error ? '阻断' : prior[sampleKey]?.status ?? '未测',
    } }));
  }, [view.latest, view.sampleKey, view.verified]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (exit || view.mode === 'pen' || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
        e.repeat || !document.hasFocus()) return;
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'q' && !e.altKey && !e.metaKey) {
        e.preventDefault();
        askExit();
      } else if (e.key === 'Escape' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        if (e.target instanceof HTMLInputElement) e.target.blur();
        else if (view.mode !== 'idle') stop();
        else if (panel !== 'screen') setPanel('screen');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exit, view.mode, stop, askExit, panel]);

  const statuses: Record<Panel, CheckStatus> = {
    screen: view.verified ? '通过' : '未测', pen: penPassed ? '通过' : '未测',
    sound: taskStatus('sound', catalog, results), load: taskStatus('load', catalog, results),
  };
  const diagnostics = view.verified ? catalog : null;
  const messages = diagnostics ? [...diagnostics.errors, ...diagnostics.warnings] : [];
  const playing = view.mode === 'sound' || view.mode === 'load';
  const notice = failure || view.notice;
  return <main className="rh-console" data-testid="rehearsal">
    <header className="rh-bar">
      <img src={deckStageIconForTheme(view.theme)} alt="" width={28} height={28}/>
      <h1>会前彩排</h1>
      <span className="rh-caption">按需检查，独立于正式放映</span>
      <span className="rh-spacer"/>
      {view.mode !== 'idle' && <button className="ds-btn rh-stop" onClick={stop}>
        <Square size={14} aria-hidden/>{playing ? '停止试播' : view.mode === 'pattern' ? '收起测试图' : '结束试笔'}
      </button>}
      <button className="ds-btn ds-btn-ghost" onClick={askExit}><X size={16} aria-hidden/>退出彩排</button>
    </header>
    <div className="rh-body">
      <nav aria-label="彩排项目">
        {(Object.keys(panels) as Panel[]).map(id => {
          const { icon: Icon, label } = panels[id];
          return <button key={id} aria-current={panel === id ? 'step' : undefined}
            onClick={() => select(id)} disabled={panel === id && id === 'pen'}>
            <Icon size={18} aria-hidden/>{label}<span className="rh-spacer"/>
            <span data-status={statuses[id]} className="rh-status">{statuses[id]}</span>
          </button>;
        })}
      </nav>
      <article key={panel}>
        <h2>{panels[panel].label}</h2>
        {notice && <p className="rh-notice" role="status">{notice}</p>}
        {panel === 'screen' && <Screens view={view} act={act}/>}
        {panel === 'pen' && view.mode === 'pen' && <RehearsalPen key={view.epoch} verified={view.verified}
          onPage={page => act({ type: 'page', page })} onReset={() => select('pen')} onStop={stop}
          onPass={() => { setPenPassed(true); stop(); }} onExit={askExit}/>}
        {(panel === 'load' || panel === 'sound') && <RehearsalTests task={panel} view={view}
          key={view.catalogVersion + '/' + view.permission} catalog={diagnostics} act={act} results={results}
          toScreens={() => select('screen')} setResult={(key, status) => setResults(prior => ({
            ...prior, [key]: { status, sample: status === '未测' ? undefined : prior[key]?.sample },
          }))}/>}
        {view.verified && <div className="rh-inspection">
          <details open={messages.length > 0} key={view.catalogVersion}>
            <summary>
              <FileCheck2 size={16} aria-hidden/>
              {view.check === 'checking' ? '正在检查文件摘要、字体和媒体…'
                : view.check === 'blocked' ? '阻断 · 原稿检查未通过'
                : messages.length ? '提醒 · ' + messages.length + ' 项需要核对' : '原稿检查通过'}
              <ChevronRight size={14} aria-hidden/>
            </summary>
            <p>已复用原稿摘要、字体和媒体首中尾抽检流程。抽检不代表现场实播结果。</p>
            {messages.map((message, i) => <p key={i}>{message}</p>)}
          </details>
          {view.check !== 'checking' && <button className="ds-btn" disabled={view.mode !== 'idle'}
            onClick={() => act({ type: 'retry' })}><RotateCcw size={15} aria-hidden/>重新检查</button>}
        </div>}
      </article>
    </div>
    {!view.dual && view.mode === 'pattern' && <div onClick={stop}><OutputPattern/></div>}
    {exit && <ExitDialog view={view} onCancel={() => setExit(false)} onEnd={() => act({ type: 'exit' })}/>}
  </main>;
}

export function RehearsalRoot() {
  const [view, setView] = useState<TrialView>();
  useEffect(() => {
    let closed = false;
    const update = (value: TrialView) => {
      if (!closed && value) setView(prior => !prior || value.serial > prior.serial ? value : prior);
    };
    const unsubscribe = bridge().watch(update);
    void bridge().read().then(update);
    return () => { closed = true; unsubscribe(); };
  }, []);
  if (!view) return <main className="rh-output"/>;
  return view.role === 'rehearsal' ? <Console view={view}/> : <RehearsalOutput frame={view}/>;
}
