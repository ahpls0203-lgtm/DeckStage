import React, { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, RefreshCw, X } from 'lucide-react';
import { buildSourceUpdatePlan, type DeckProject, type NormalizedRect, type SlideScene,
  type SourceUpdateChoices, type SourceUpdatePlan } from '@deckstage/project';
import { SlideRenderer } from './SlideRenderer.js';

interface Props {
  project: DeckProject;
  preview: { fileName: string; plan: SourceUpdatePlan; newScenes: SlideScene[]; newCss?: string };
  onDismiss: () => void;
  onApply: (plan: SourceUpdatePlan) => Promise<void>;
}

function Thumbnail({ scene, css, rect }: { scene?: SlideScene; css?: string; rect?: NormalizedRect }) {
  if (!scene) return <span>保留原页</span>;
  const width = 192, height = Math.round(width * scene.height / scene.width);
  return <div style={{ position: 'relative', width, height, overflow: 'hidden', borderRadius: 6 }}>
    <SlideRenderer scene={scene} sharedCss={css} width={width} height={height} mode="thumbnail" videosPaused />
    {rect && <div style={{ position: 'absolute', left: width * rect.x, top: height * rect.y,
      width: width * rect.width, height: height * rect.height, outline: '2px solid var(--series-5)' }} />}
  </div>;
}

export function SourceUpdateModal({ project, preview, onDismiss, onApply }: Props) {
  const { fileName, plan: initial, newScenes, newCss } = preview;
  const { sourceId } = initial;
  const source = project.sources[sourceId];
  const [choices, setChoices] = useState<SourceUpdateChoices>({ append: false });
  const [busy, setBusy] = useState(false);
  const plan = useMemo(() => buildSourceUpdatePlan(project, sourceId, newScenes, choices),
    [project, sourceId, newScenes, choices]);
  const { summary } = plan;
  const canAppend = source.role !== 'material' && project.mainOrder.some(id =>
    project.scenes[id]?.sourceId === sourceId && !project.scenes[id].clonedFromSceneId);
  const oldCss = project.sourceStyles?.[sourceId];
  const selected = (id: string) => plan.slideMatches.find(m => m.oldSceneId === id)?.newSlideIndex;
  const label = (s: SlideScene) => '第 ' + s.identity.originalSlideNumber + ' 页 · ' + s.title;
  const pending = plan.hotspotPreviews.filter(h => h.status === 'target-deleted' || h.status === 'needs-confirmation');
  const stats = [['匹配', summary.matched], ['新增', summary.added], ['移动', summary.moved],
    ['修改', summary.modified], ['删除', summary.deleted], ['待确认', summary.ambiguous]];
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) onDismiss(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ds-dialog-overlay" />
        <Dialog.Content className="ds-dialog-content ds-glass ds-source-update" aria-busy={busy}>
          <header>
            <Dialog.Title><RefreshCw size={16} /> 更新源 PPT 预览</Dialog.Title>
            <Dialog.Close asChild><button type="button" disabled={busy} aria-label="关闭预览"
              className="ds-btn ds-btn-ghost ds-btn-icon"><X size={16} /></button></Dialog.Close>
          </header>
          <Dialog.Description>{source.fileName}（{source.slideCount} 页） → {fileName}（{newScenes.length} 页）</Dialog.Description>
          <div className="ds-update-stats">{stats.map(([name, n]) =>
            <div key={name} className="ds-elevated">{name}<strong className="tabular-nums">{n}</strong></div>)}</div>
          <section>
            {Object.keys(plan.copies).length > 0 &&
              <p>检测到旧版重复追加的 {Object.keys(plan.copies).length} 页。保留独立副本并重新核对媒体。</p>}
            {initial.slideMatches.map((m, index) => {
              const old = project.scenes[m.oldSceneId];
              const current = plan.slideMatches[index];
              const j = current.newSlideIndex;
              const manual = m.confidence === 'ambiguous';
              const next = j === null ? undefined : newScenes[j];
              if (!manual && next && !current.modified && !current.moved) return null;
              return <article key={m.oldSceneId} className="ds-elevated">
                <b>{label(old)}</b>
                {manual ? <>
                  <label>确认匹配
                    <select aria-label={'确认匹配 ' + label(old)} value={choices.pages?.[old.sceneId] ?? ''}
                      onChange={e => {
                        const pages = { ...choices.pages };
                        if (!e.target.value) delete pages[old.sceneId];
                        else pages[old.sceneId] = e.target.value === 'keep' ? 'keep' : Number(e.target.value);
                        setChoices({ ...choices, pages, anchors: {} });
                      }}>
                      <option value="">请选择新版页面</option>
                      <option value="keep">保留独立旧页，不替换</option>
                      {m.candidateIndices.map(i => <option key={i} value={i}
                        disabled={plan.slideMatches.some(p => p.oldSceneId !== old.sceneId && p.newSlideIndex === i)}>
                        {label(newScenes[i])}</option>)}
                    </select>
                  </label>
                  <div className="ds-update-compare">
                    <Thumbnail scene={old} css={oldCss} />
                    <Thumbnail scene={next ?? (choices.pages?.[old.sceneId] === 'keep' ? undefined : newScenes[m.candidateIndices[0]])} css={newCss} />
                  </div>
                </> : next ? <span> → {label(next)} · {current.moved && '移动 '}{current.modified && '修改'}</span>
                : <span> · 新版已删除，保留原场景与路由</span>}
              </article>;
            })}
            {plan.addedSlideIndices.map(i => <article key={i}>新增 · {label(newScenes[i])}</article>)}
            {summary.added > 0 && (canAppend ?
              <label><input type="checkbox" checked={!!choices.append}
                onChange={e => setChoices({ ...choices, append: e.target.checked })} />
                将主稿新增的 {summary.added} 页追加到主流程末尾</label> : <p>新增页仅进入素材池。</p>)}
            <p>元素跟随成功 {summary.followedElements} 处，热区待确认 {pending.length} 处。</p>
            {plan.hotspotPreviews.map(h => {
              const hs = project.hotspots[h.hotspotId];
              const i = selected(h.hostSceneId);
              const slide = i == null ? undefined : newScenes[i];
              const original = project.scenes[h.hostSceneId];
              const choice = choices.anchors?.[h.hotspotId];
              if (!pending.includes(h) && choice === undefined) return null;
              const deleted = h.status === 'target-deleted' || choice === 'keep';
              return <article key={h.hotspotId} className="ds-elevated">
                <b>{hs.label || hs.hotspotId}</b> {h.reason}
                <div className="ds-update-compare">
                  <Thumbnail scene={original} css={project.sourceStyles?.[original.sourceId]} rect={h.oldRect} />
                  <Thumbnail scene={slide} css={newCss} rect={h.newRect} />
                </div>
                <select aria-label={'处理热区 ' + (hs.label || hs.hotspotId)} value={choice ?? ''}
                  onChange={e => {
                    const anchors = { ...choices.anchors };
                    const v = e.target.value;
                    if (!v) delete anchors[h.hotspotId];
                    else anchors[h.hotspotId] = v === 'fixed' || v === 'disable' || v === 'keep' ? v : Number(v);
                    setChoices({ ...choices, anchors });
                  }}>
                  <option value="">请选择处理方式</option>
                  {deleted ? <option value="keep">确认保留原路由和旧页</option> : <>
                    <option value="fixed">改用固定位置</option>
                    {slide?.elementAnchors.map((a, n) =>
                      <option key={n} value={n}>重新绑定 · {a.name || a.kind}（{a.elementId}）</option>)}
                  </>}
                  <option value="disable">暂时禁用</option>
                </select>
              </article>;
            })}
          </section>
          <footer>
            <span>保留主流程手排顺序和弹窗显示位置</span>
            <button type="button" className="ds-btn" disabled={busy} onClick={onDismiss}>取消</button>
            <button type="button" className="ds-btn ds-btn-primary"
              disabled={busy || summary.ambiguous > 0 || pending.length > 0}
              onClick={async () => {
                setBusy(true);
                try { await onApply(plan); } finally { setBusy(false); }
              }}><Check size={15} />{busy ? '正在核对源稿…' : '确认应用更新'}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
