import React from 'react';
import type { DeckProject } from '@deckstage/project';
import type { PickingSlideState } from './types.js';
import type { WorkbenchStore } from './workbench-store.js';

type Batch = NonNullable<PickingSlideState['batch']>;

// 同栏按当前可见顺序，跨栏按主流程和素材稿标签顺序。向前圈选时保持从起点到终点的方向。
export function selectPage(batch: Batch, id: string, tab: string, shift: boolean, visible: string[], p: DeckProject, search: string): Batch {
  const { ids, anchor } = batch;
  if (shift && anchor) {
    let range = visible.map(id => ({ tab, id }));
    if (anchor.tab !== tab) {
      const sources = Object.keys(p.sources), main = new Set(p.mainOrder);
      const scenes = Object.values(p.scenes);
      const matches = (key: string) => p.scenes[key]?.title.toLowerCase().includes(search.trim().toLowerCase());
      const pool = scenes.filter(s => !main.has(s.sceneId) && (s.sourceId === sources[0] || s.clonedFromSceneId));
      range = [...p.mainOrder, ...pool.map(s => s.sceneId)].filter(matches).map(id => ({tab:'main', id}));
      for (const key of sources.slice(1)) {
        const pages = scenes.filter(s => s.sourceId === key && !s.clonedFromSceneId && matches(s.sceneId));
        pages.sort((a,b) => a.identity.originalSlideNumber - b.identity.originalSlideNumber);
        range.push(...pages.map(s => ({ tab:key, id:s.sceneId })));
      }
    }
    const a = range.findIndex(r => r.tab === anchor.tab && r.id === anchor.id);
    const b = range.findIndex(r => r.tab === tab && r.id === id);
    if (a >= 0 && b >= 0 && a !== b) {
      const added = a < b ? range.slice(a,b+1) : range.slice(b,a+1).reverse();
      return { ids: [...new Set([...ids,...added.map(r => r.id)])], anchor };
    }
  }
  return ids.includes(id) ? { ids:ids.filter(k => k !== id) } : { ids:[...ids,id], anchor:{tab,id} };
}

export function BatchPages({pick,store,commit}: {
  pick: PickingSlideState; store: WorkbenchStore; commit: (first: string, ids: string[]) => void;
}) {
  const ids = pick.batch?.ids;
  if (!ids) return <button type="button" className="ds-btn" onClick={() =>
    store.setState({pickingSlideForItem:{ ...pick, batch:{ids:[]} }})}>批量添加</button>;
  return <>
    <span className="ds-batch-hint">Shift 连选 · 再点取消 · 可换稿</span>
    <div className="ds-batch-actions">
      <button type="button" className="ds-btn" onClick={() => store.setState({pickingSlideForItem:null})}>取消</button>
      <button type="button" className="ds-btn ds-btn-primary" disabled={!ids.length}
        onClick={() => commit(ids[0],ids)}>确认添加 {ids.length} 页</button>
    </div>
  </>;
}
