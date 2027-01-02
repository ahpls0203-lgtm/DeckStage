import React, { useEffect, useRef, useState } from 'react';
import { Check, Circle, RotateCcw, Search } from 'lucide-react';
import { createEmptyProject, SlideSceneSchema } from '@deckstage/project';
import { PlaybackEngine, type PlaybackCommand } from '@deckstage/playback';
import { usePlaybackKeys } from '@deckstage/ui';
import { PenPage } from './RehearsalOutput.js';

const pages = ['起点', '中间', '终点'];
const steps = [
  '向前翻一页', '向后翻一页', '按住翻页键再松开，只翻一页',
  '从首页快速前进两次，到第 3 页', '搜索中按方向键，页码不变', '搜索中按 PageUp 或 PageDown 翻页',
];

function trialDeck() {
  const deck = createEmptyProject('翻页测试');
  deck.mainOrder = pages.map((title, i) => {
    const sceneId = 'pen-' + i;
    deck.scenes[sceneId] = SlideSceneSchema.parse({
      sceneId, sourceId: 'pen', title, width: 1280, height: 720, html: '',
      identity: { contentHash: sceneId, originalSlideNumber: i + 1 },
    });
    return sceneId;
  });
  deck.homeSceneId = deck.mainOrder[1];
  return deck;
}

const penDeck = trialDeck();
const currentPage = (engine: PlaybackEngine) => penDeck.mainOrder.indexOf(engine.getState().currentMainSceneId ?? '') + 1;
const navigation = /^(PageUp|PageDown|ArrowLeft|ArrowRight|ArrowUp|ArrowDown)$/;
type Press = { key: string; down: number; editing: boolean; from: number; to?: number; repeated?: boolean };

interface PenProps {
  verified: boolean; onPage: (page: number) => void; onReset: () => void;
  onStop: () => void; onPass: () => void; onExit: () => void;
}

export function RehearsalPen(props: PenProps) {
  const [engine, setEngine] = useState<PlaybackEngine>();
  useEffect(() => {
    const instance = new PlaybackEngine(penDeck);
    setEngine(instance);
    return () => instance.destroy();
  }, []);
  return engine ? <PenTest {...props} engine={engine}/> : null;
}

function PenTest({ engine, verified, onPage, onReset, onStop, onPass, onExit }: PenProps & { engine: PlaybackEngine }) {
  const [state, setState] = useState(() => engine.getState());
  const [result, setResult] = useState('请在实际站位按翻页笔。');
  const [done, setDone] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const current = useRef<Press>();
  const quick = useRef<number>();
  const page = penDeck.mainOrder.indexOf(state.currentMainSceneId ?? '') + 1;
  const mark = (index: number) => setDone(prev => new Set(prev).add(index));

  // 按键只由正式放映共用的 hook 分派。这里记录本次按下、松开和引擎实际到达的页码。
  useEffect(() => {
    const pressed = new Map<string, Press>();
    let composing = false;
    const start = () => { composing = true; };
    const end = () => { composing = false; };
    const clear = () => { pressed.clear(); current.current = undefined; quick.current = undefined; composing = false; };
    const down = (event: KeyboardEvent) => {
      if (!navigation.test(event.key) || !document.hasFocus() || event.defaultPrevented || composing ||
        event.isComposing || event.keyCode === 229 || event.metaKey || event.altKey || event.shiftKey || event.ctrlKey ||
        document.querySelector('[data-rehearsal-modal]')) return;
      const id = event.code || event.key;
      const held = pressed.get(id);
      if (held || event.repeat) {
        if (held) {
          held.repeated = true;
          setResult(held.key + ' · 按住期间停在第 ' + currentPage(engine) + ' 页');
        }
        return;
      }
      const editing = event.target instanceof HTMLInputElement;
      const press = { key: event.key, down: performance.now(), editing, from: currentPage(engine) };
      pressed.set(id, press);
      current.current = press;
      if (editing && event.key.startsWith('Arrow')) {
        setResult(event.key + ' · 光标留在搜索框，第 ' + press.from + ' 页未变');
      }
    };
    const up = (event: KeyboardEvent) => {
      const id = event.code || event.key;
      const press = pressed.get(id);
      if (!press) return;
      pressed.delete(id);
      if (press.editing && press.key.startsWith('Arrow') && press.from === currentPage(engine)) mark(4);
      if (press.to && press.to !== press.from) {
        if ((press.repeated || performance.now() - press.down >= 500) && currentPage(engine) === press.to) mark(2);
        if (press.from === 1 && press.to === 2) quick.current = performance.now();
        else quick.current = undefined;
      }
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', clear);
    window.addEventListener('compositionstart', start);
    window.addEventListener('compositionend', end);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', clear);
      window.removeEventListener('compositionstart', start);
      window.removeEventListener('compositionend', end);
    };
  }, [engine]);

  const move = (cmd: PlaybackCommand) => {
    if (cmd.type !== 'nav-next' && cmd.type !== 'nav-prev') return;
    const press = current.current;
    if (!press) return;
    engine.dispatch(cmd);
    setState(engine.getState());
    const to = press.to = currentPage(engine);
    onPage(to);
    if (to !== press.from) {
      mark(to > press.from ? 0 : 1);
      if (press.editing && press.key.startsWith('Page')) mark(5);
      if (to === 3 && press.from === 2 && quick.current !== undefined && press.down - quick.current < 700) mark(3);
    }
    setResult(press.key + ' · ' + (press.from === to ? '已到' + (to === 1 ? '首页' : '末页')
      : '第 ' + press.from + ' 页 → 第 ' + to + ' 页'));
  };

  usePlaybackKeys(state, move, onExit, false, {
    onDismiss: () => searching ? setSearching(false) : onStop(),
  });
  return <div className="rh-split">
    <section className="rh-pen-demo">
      <PenPage page={page}/>
      <strong aria-live="polite" data-testid="pen-result">{result}</strong>
      <div className="rh-actions">
        <button className="ds-btn" onClick={() => {
          quick.current = undefined;
          // 默认起步页是中间页，快按测试明确跳到第一张。
          engine.dispatch({ type: 'nav-goto', sceneId: penDeck.mainOrder[0] });
          setState(engine.getState());
          setResult('已回首页，松开后再快速按两次前进。');
          onPage(1);
        }}>回到首页</button>
        {verified && <button className="ds-btn" aria-expanded={searching} onClick={() => setSearching(!searching)}>
          <Search size={16} aria-hidden/>{searching ? '收起搜索' : '打开搜索'}
        </button>}
      </div>
      {searching && verified && <label className="rh-search">
        搜索测试页
        <input className="ds-input" autoFocus placeholder="中间" value={query} onChange={e => setQuery(e.target.value)}/>
        <small>{pages.filter(name => name.includes(query.trim())).join(' · ') || '没有匹配的测试页'}</small>
      </label>}
    </section>
    <section className="rh-panel">
      <h3>在台上试笔</h3>
      <p>从第 2 页起步，按一次松一次。换笔后重测。</p>
      <ul className="rh-tests">
        {steps.map((step, index) => <li key={step} data-done={done.has(index)}>
          {done.has(index) ? <Check size={17} role="img" aria-label="已测"/> : <Circle size={17} role="img" aria-label="未测"/>}{step}
        </li>)}
      </ul>
      {!verified && <p>单屏仅试翻页，认屏后可试搜索。</p>}
      <div className="rh-actions">
        <button className="ds-btn" onClick={onReset}><RotateCcw size={15} aria-hidden/>换笔重测</button>
        <button className="ds-btn ds-btn-primary" disabled={!verified || done.size !== steps.length}
          onClick={onPass}>确认翻页正常</button>
      </div>
    </section>
  </div>;
}
