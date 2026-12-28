import React, { useMemo, useState } from 'react';
import { getPopupItemPages, type DeckProject, type Hotspot } from '@deckstage/project';
import { ChevronDown, ChevronRight, Circle, Square, Crosshair, FileText } from 'lucide-react';
import type { WorkbenchStore } from './workbench-store.js';
import { useWorkbenchSelector } from './workbench-store.js';

export function RelationshipTree({project,store}: {project:DeckProject;store:WorkbenchStore}) {
  const s = useWorkbenchSelector(store, state => state);
  const [expanded,setExpanded] = useState<Record<string,boolean>>({});
  const byHost = useMemo(() => {
    const index = new Map<string,Hotspot[]>();
    for (const h of Object.values(project.hotspots)) {
      if (h.autoPopupNavGroupId) continue;
      const list = index.get(h.hostSceneId) ?? [];
      list.push(h);
      index.set(h.hostSceneId,list);
    }
    return index;
  },[project.hotspots]);
  const jump = (activeSceneId:string, selectedHotspotId:string|null=null, selectedItemId:string|null=null, index?:number) => {
    store.setState({ activeSceneId,selectedHotspotId,selectedItemId,editingVerticesItemId:null,
      pickingSlideForItem:null, tool:{kind:'idle'},breadcrumbStack:[],
      previewPageIndexByItem: selectedItemId && index !== undefined
        ? { ...s.previewPageIndexByItem,[selectedItemId]:index } : s.previewPageIndexByItem });
  };
  const branch = (key:string, level:number, label:string, active:boolean, click:()=>void, children?:()=>React.ReactNode) => {
    const open = expanded[key] ?? (level > 1 || active);
    const Icon = [FileText,Crosshair,Square,Circle][level-1];
    return <li key={key} data-level={level}>
      <div className="ds-tree-row" data-active={active}>
        {children ? <button type="button" aria-expanded={open} aria-label={open?'收起':'展开'}
          onClick={() => setExpanded(prev => ({...prev,[key]:!open}))}>
          {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button> : <span/>}
        <button type="button" title={label} aria-pressed={active} onClick={() => {
          click();
          if (children) setExpanded(prev=>({...prev,[key]:true}));
        }}><Icon size={13} fill={active && level>=3 ? 'currentColor':'none'}/><span>{label}</span></button>
      </div>
      {open && children && <ul>{children()}</ul>}
    </li>;
  };
  return <nav aria-label="页面关系树" className="ds-left-scroll ds-relations">
    <ul>{project.mainOrder.map((sceneId,i) => {
      const host = s.activeSceneId === sceneId;
      const hotspots = byHost.get(sceneId) ?? [];
      return branch('s:'+sceneId,1,(i+1)+' · '+project.scenes[sceneId].title,host,()=>jump(sceneId),
        hotspots.length ? ()=>hotspots.map((h,j)=>{
          const selected = host && s.selectedHotspotId === h.hotspotId;
          const g = h.action.type==='popup-group' ? project.popupGroups[h.action.groupId] : undefined;
          return branch('h:'+h.hotspotId,2,h.label || g?.name || '热区 '+(j+1),selected,()=>jump(sceneId,h.hotspotId),
            g?.items.length ? ()=>g.items.map((it,n)=>{
              const pages = getPopupItemPages(it);
              const current = selected && (s.selectedItemId ? s.selectedItemId===it.itemId : !n);
              const idx = Math.min(s.previewPageIndexByItem[it.itemId]??0,pages.length-1);
              return branch('w:'+g.groupId+':'+it.itemId,3,'窗口 '+(n+1)+' · '+(it.label || '待选页'),current,
                ()=>jump(sceneId,h.hotspotId,it.itemId),pages.length ? ()=>pages.map((pg,k)=>
                  branch(pg.pageId,4,(k+1)+' · '+(pg.label || project.scenes[pg.sceneId]?.title || '内页'),current && k===idx,
                    ()=>jump(sceneId,h.hotspotId,it.itemId,k))) : undefined);
            }) : undefined);
        }) : undefined);
    })}</ul>
  </nav>;
}
