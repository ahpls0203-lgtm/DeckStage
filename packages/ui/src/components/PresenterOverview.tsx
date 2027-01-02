import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MonitorUp, Search } from 'lucide-react';
import type { DeckProject, SlideScene } from '@deckstage/project';
import type { PresenterViewProps } from './PresenterView.js';
import { SlideRenderer } from './SlideRenderer.js';
import { stageControls } from './usePlaybackKeys.js';

interface OverviewProps extends Pick<PresenterViewProps, 'project' | 'state' | 'dispatch'> {
  query: string;
  setQuery: (value: string) => void;
  onClose: () => void;
}

// 总览卡片和待送预览共用静音缩略图。以实际容器宽度等比缩放，整页始终可见。
export function PresenterThumbnail({ scene, project }: { scene: SlideScene; project: DeckProject }) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setBox({ width, height }));
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={host} className="ds-overview-thumb" aria-hidden="true">
    {box.width > 0 && box.height > 0 && <SlideRenderer scene={scene} sharedCss={project.sourceStyles?.[scene.sourceId]}
      width={box.width} height={box.height} mode="thumbnail" />}
  </div>;
}

function moveFocus(event: React.KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey ||
      event.metaKey || event.shiftKey || !event.key.startsWith('Arrow')) return;
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const columns = buttons.filter(button => button.offsetTop === buttons[0].offsetTop).length;
  const delta = event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns
    : event.key === 'ArrowLeft' ? -1 : 1;
  buttons[index + delta]?.focus();
}

export function PresenterOverview({ project, state, dispatch, query, setQuery, onClose }: OverviewProps) {
  const { canNavigate, canSend, held, black } = stageControls(state);
  const [preview, setPreview] = useState(!canNavigate || !!state.live?.returnSceneId);
  const [selection, select] = useState<string>();
  const temporary = preview || !canNavigate;
  // 在总览中定格后，即使继续，也不把尚未确认的选页变成一次点击就跳转。
  useEffect(() => { if (!canNavigate) setPreview(true); }, [canNavigate]);
  const { pages, extras } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const main = new Set(project.mainOrder);
    const pages = project.mainOrder.map((id, index) => ({ scene: project.scenes[id], page: index + 1 }))
      .filter(({ scene, page }) => scene && (scene.title.toLowerCase().includes(q) || String(page) === q));
    const extras = Object.values(project.scenes)
      .filter(scene => !main.has(scene.sceneId) && scene.title.toLowerCase().includes(q));
    return { pages, extras };
  }, [project.scenes, project.mainOrder, query]);
  const selected = pages.find(({ scene }) => scene.sceneId === selection);
  const choose = (sceneId: string) => {
    if (temporary) select(sceneId);
    else {
      dispatch({ type: 'nav-goto', sceneId });
      onClose();
    }
  };
  const send = () => {
    if (!canSend || !selected) return;
    dispatch({ type: 'stage-send', sceneId: selected.scene.sceneId });
    onClose();
  };

  return <section className="ds-overview" aria-label="空间总览">
    <div className="ds-overview-tools">
      <div className="ds-segmented" role="group" aria-label="选页方式">
        <button type="button" className="ds-segmented-btn" data-active={!temporary} aria-pressed={!temporary}
          disabled={!canNavigate} onClick={() => { setPreview(false); select(undefined); }}>普通跳转</button>
        <button type="button" className="ds-segmented-btn" data-active={temporary} aria-pressed={temporary}
          onClick={() => setPreview(true)}>临时查看</button>
      </div>
      <label className="ds-overview-find">
        <Search size={16} aria-hidden="true" />
        <input className="ds-input" aria-label="搜索页面" placeholder="标题或页码" value={query}
          onChange={event => { setQuery(event.target.value); select(undefined); }} />
      </label>
    </div>
    <div className="ds-overview-body" data-preview={temporary}>
      <div className="ds-overview-list">
        <h2>主流程页面（{pages.length}）{!temporary && <span>点击页面立即跳转</span>}</h2>
        {!pages.length && <p>没有匹配的主流程页面。</p>}
        <div data-playback-list="" className="ds-overview-grid" onKeyDown={moveFocus}>
          {pages.map(({ scene, page }) => {
            const active = temporary && selection === scene.sceneId;
            const current = scene.sceneId === state.currentMainSceneId;
            return <button key={scene.sceneId} type="button" className="ds-surface ds-overview-tile"
              aria-current={current ? 'page' : undefined}
              aria-pressed={temporary ? active : undefined} title={scene.title}
              onClick={() => choose(scene.sceneId)}>
              <PresenterThumbnail scene={scene} project={project} />
              <div className="ds-overview-caption">
                <b className="tabular-nums">{String(page).padStart(2, '0')}</b>
                <span>{scene.title}</span>
                {current && <small>当前页</small>}
                {active && <Check size={16} aria-hidden="true" />}
              </div>
            </button>;
          })}
        </div>
        {extras.length > 0 && <>
          <h2>弹窗素材页（{extras.length}）<span>仅通过对应热区打开</span></h2>
          <div className="ds-overview-grid">
            {extras.map(scene => <div className="ds-elevated ds-overview-tile" key={scene.sceneId}>
              <PresenterThumbnail scene={scene} project={project} />
              <div className="ds-overview-caption"><span title={scene.title}>{scene.title}</span></div>
            </div>)}
          </div>
        </>}
      </div>
      {temporary && <aside className="ds-surface ds-overview-preview" aria-label="本机预览">
        {selected && <PresenterThumbnail scene={selected.scene} project={project} />}
        <div className="ds-overview-choice">
          {selected && <strong title={selected.scene.title}>预览第 {selected.page} 页 · {selected.scene.title}</strong>}
          <p>{black ? '撤黑后可送出静止画面。' : !canSend ? '请先完成恢复。' :
            !selected ? '选一页在本机预览，确认后再送出。' : held ? '送出后保持定格。' : '送出后可一键返回原现场。'}</p>
        </div>
        <button type="button" className="ds-btn ds-btn-primary" data-stage-explicit=""
          disabled={!selected || !canSend} onClick={send}><MonitorUp size={17} />送到大屏</button>
      </aside>}
    </div>
  </section>;
}
