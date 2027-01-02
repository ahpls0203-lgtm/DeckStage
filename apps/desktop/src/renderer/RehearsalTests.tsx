import React, { useMemo, useState } from 'react';
import { Check, ChevronRight, Film, Layers, Play, Search, Volume2, VolumeX } from 'lucide-react';
import { suggestions, type TrialRoute } from '../shared/rehearsal-plan.js';
import type { CheckStatus, TrialAction, TrialCatalog, TrialConsole, TrialSample, TrialTask } from '../shared/rehearsal.js';

export type Results = Record<string, { status: CheckStatus; sample?: TrialSample }>;
export const resultKey = (task: TrialTask, route: TrialRoute) => task + '/' + route.id;

export function readyToConfirm(task: TrialTask, route: TrialRoute, sample?: TrialSample): boolean {
  if (!sample?.reached || sample.error) return false;
  const media = route.tracks.every((track, index) => {
    const seen = sample.tracks.find(t => t.index === index);
    return seen && !seen.error && seen.progressed && (!track.video ||
      (seen.firstFrameMs !== undefined && (seen.frames ?? 0) > (seen.dropped ?? 0)));
  });
  if (!media) return false;
  return task === 'load' || (sample.cut === true && sample.tracks.some(t => t.audible));
}

export function taskStatus(task: TrialTask, catalog: TrialCatalog | null, results: Results): CheckStatus {
  if (!catalog) return '未测';
  if (catalog.errors.length) return '阻断';
  const items = Object.entries(results).filter(([id]) => id.startsWith(task + '/')).map(([, value]) => value);
  if (items.some(item => item.status === '阻断')) return '阻断';
  const recommended = suggestions(catalog.routes, task);
  if (items.some(item => item.status === '提醒')) return '提醒';
  if (!items.length || recommended.some(r => results[resultKey(task, r)]?.status !== '通过')) return '未测';
  return items.every(item => item.status === '通过') ? '通过' : '未测';
}

function RouteName({ route }: { route: TrialRoute }) {
  return <>
    <strong>第 {route.page} 页 · {route.title || '未命名页面'}</strong>
    <small>{route.path.join(' → ') || '主页面'}</small>
  </>;
}

function MediaTable({ route, sample }: { route: TrialRoute; sample?: TrialSample }) {
  return <div className="rh-tracks">
    {route.tracks.map((track, index) => {
      const seen = sample?.tracks.find(t => t.index === index);
      const first = seen?.firstFrameMs;
      const Icon = track.muted || !track.volume ? VolumeX : Volume2;
      return <div key={index}>
        <Icon size={16} aria-label={track.muted ? '静音' : '音量'}/>
        <div>
          <div>{track.label}</div>
          <small>{track.muted ? '原稿静音' : '音量 ' + Math.round(track.volume * 100) + '%'}
            {' · '}{seen?.error || (seen?.progressed ? '已播放' : '未测')}
            {track.video && <> · 首帧 {first === undefined ? '未测' : first + ' ms'}
              {' · '}{seen?.frames === undefined ? '帧数未测' : seen.frames + ' 帧，丢 ' + seen.dropped + ' 帧'}</>}
          </small>
        </div>
      </div>;
    })}
  </div>;
}

export function RehearsalTests({ task, catalog, view, results, setResult, act, toScreens }: {
  task: TrialTask; catalog: TrialCatalog | null; view: TrialConsole; results: Results;
  setResult: (key: string, status: CheckStatus) => void; act: (action: TrialAction) => void; toScreens: () => void;
}) {
  const [selected, choose] = useState('');
  const [query, setQuery] = useState('');
  const [acceptFonts, setAcceptFonts] = useState(false);
  const sound = task === 'sound';
  const recommended = useMemo(() => suggestions(catalog?.routes ?? [], task), [catalog, task]);
  const routes = useMemo(() => [
    ...recommended, ...(catalog?.routes ?? []).filter(r => !recommended.includes(r) && (!sound || r.tracks.length)),
  ], [catalog, recommended, sound]);
  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? routes.filter(r => [r.page, r.title, ...r.path].join(' ').toLocaleLowerCase().includes(term)) : routes;
  }, [query, routes]);
  const active = view.mode === task;
  const route = routes.find(r => r.id === (active ? view.routeId : selected)) ?? matches[0];
  if (!view.verified) return <div className="rh-panel rh-empty">
    <h3>先核实扩展屏</h3>
    <p>确认测试图只出现在会场屏幕后，才能查看彩排稿件、试听或试播。</p>
    <button className="ds-btn" onClick={toScreens}>去认屏<ChevronRight size={16} aria-hidden/></button>
  </div>;
  if (!catalog || view.check !== 'ready') return <div className="rh-panel rh-empty">
    <h3>{view.check === 'blocked' ? '原稿检查未通过' : '正在检查原稿、字体和媒体'}</h3>
    <p>{view.check === 'blocked' ? '请先查看检查结果，核对文件后再试。' : '可以先试笔，检查完成后再回来。'}</p>
  </div>;
  if (!routes.length) return <div className="rh-panel rh-empty">
    <h3>{sound ? '没有可试听的媒体' : '没有可试播的主页面'}</h3>
    <p>本项记为未测。请在编排时核对主流程及关联的热区。</p>
  </div>;
  const key = route && resultKey(task, route);
  const entry = results[key];
  const sample = active ? view.latest : entry?.sample;
  const approved = entry?.status === '通过';
  const ready = route && readyToConfirm(task, route, sample);
  return <div className="rh-split rh-media">
    <section className="rh-panel rh-choose">
      <label className="rh-filter">
        <Search size={16} aria-hidden/>
        <input className="ds-input" type="search" value={query} disabled={active} aria-label="搜索页码、标题或热区"
          placeholder="搜索页码、标题或热区" onChange={event => { setQuery(event.target.value); choose(''); }}/>
      </label>
      <small>{query ? '找到 ' + matches.length + ' 项' : recommended.length
        ? '优先测试前 ' + recommended.length + ' 项，也可手动选页' : '未命中推荐项，可手动选页'}</small>
      <div className="rh-candidates" role="group" aria-label={sound ? '试听页面' : '试播页面'}>
        {matches.map(row => {
          const status = results[resultKey(task, row)]?.status ?? '未测';
          return <button key={row.id} aria-pressed={route?.id === row.id} disabled={active}
            onClick={() => choose(row.id)}>
            <span><RouteName route={row}/></span>
            <span className="rh-status" data-status={status}>{status}</span>
          </button>;
        })}
        {!matches.length && <button onClick={() => setQuery('')}>没有匹配页面，清空搜索</button>}
      </div>
    </section>
    {route && <section className="rh-panel rh-detail">
      <div className="rh-route"><RouteName route={route}/></div>
      <div className="rh-facts">
        <Film size={15} aria-hidden/>{route.videos} 路视频
        <Layers size={15} aria-hidden/>{route.windows} 扇窗 · {route.glass} 扇磨砂
        {route.cues > 0 && <span>{route.cues} 处联动</span>}
      </div>
      <p>{sound ? '在会场音响前核对音量、静音和多路同播，再切页检查是否停声。'
        : '按原稿画质静音短播。核对首帧、同步、弹窗出场、收回和切页。'}</p>
      {catalog.fontCheck && !active && <label className="rh-consent">
        <input type="checkbox" checked={acceptFonts} onChange={e => setAcceptFonts(e.target.checked)}/>
        已核对字体回退，允许按当前字形试播
      </label>}
      <div className="rh-actions">
        {active ? <>
          {route.windows > 0 && <button className="ds-btn" disabled={!!view.control || !sample?.windows}
            onClick={() => act({ type: 'close' })}>收回弹窗</button>}
          <button className="ds-btn ds-btn-primary" disabled={view.control === 'cut' || !sample?.reached}
            onClick={() => act({ type: 'cut' })}>切到停声测试页</button>
        </> : <>
          <button className="ds-btn ds-btn-primary" data-testid="rehearsal-play"
            disabled={!view.painted || (sound && !route.audible) || (catalog.fontCheck && !acceptFonts)}
            onClick={() => {
              choose(route.id);
              setResult(key, '未测');
              act({ type: 'play', task, route: route.id, acceptFonts });
            }}>
            {sound ? <Volume2 size={16} aria-hidden/> : <Play size={15} aria-hidden/>}
            {sound ? '按原音量试听' : '静音试播到大屏'}
          </button>
          {sound && !route.audible && <small>此处全部静音，请换一页。</small>}
        </>}
      </div>
      {sample && <div className="rh-proof">
        <div className={sample.error ? 'rh-failure' : undefined} role={sample.error ? 'alert' : undefined}>
          {sample.error || ((sample.elapsedMs / 1000).toFixed(1) + ' 秒 · 已出场 ' + sample.windows +
          ' 扇窗' + (sample.cut ? ' · 已切页' : sample.closed && sample.windows ? ' · 已收回' : ''))}
        </div>
        {!sample.error && !ready && <small>
          {!sample.reached ? '等待所选页面和窗口出场。'
            : sound && !sample.cut ? '核对声音后切到停声测试页。'
            : '尚未取得全部实播数据，保留未测。'}
        </small>}
        <div className="rh-actions">
          <button className="ds-btn" disabled={!ready || approved}
            onClick={() => { setResult(key, '通过'); if (active) act({ type: 'stop' }); }}>
            <Check size={16} aria-hidden/>{approved ? '已核准' : sound ? '确认声音正常、切页已停声' : '确认画面正常'}
          </button>
          <button className="ds-btn" disabled={!!sample.error} onClick={() => {
            setResult(key, '阻断');
            if (active) act({ type: 'stop' });
          }}>发现异常</button>
        </div>
      </div>}
      <MediaTable route={route} sample={sample}/>
    </section>}
  </div>;
}
