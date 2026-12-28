import React from 'react';
import { ChevronDown, ChevronRight, Clock, Play, Plus } from 'lucide-react';
import {
  MAX_POPUP_ITEMS_PER_GROUP,
  cueVideos, resolveVideoCue, videoCue, cueProblem,
  type DeckProject,
  type PopupItem,
} from '@deckstage/project';
import { CIRCLED_NUMS, SERIES_COLORS } from './types.js';
import { shallowEqualSlice, useWorkbenchSelector, type WorkbenchStore } from './workbench-store.js';

export interface StudioTimelineBarProps {
  project: DeckProject;
  store: WorkbenchStore;
  onUpdatePopupItem: (groupId: string, itemId: string, patch: Partial<PopupItem>, label: string) => void;
  onPreviewGroup: (groupId: string) => void;
  onRenderDiagnostic?: () => void;
}

export const StudioTimelineBar: React.FC<StudioTimelineBarProps> = React.memo(
  ({ project, store, onUpdatePopupItem, onPreviewGroup, onRenderDiagnostic }) => {
    onRenderDiagnostic?.();

    const slice = useWorkbenchSelector(
      store,
      (s) => ({
        selectedHotspotId: s.selectedHotspotId,
        selectedItemId: s.selectedItemId,
        timelineOpen: s.timelineOpen,
      }),
      shallowEqualSlice
    );

    const [choosing, setChoosing] = React.useState<PopupItem | null>(null);
    React.useEffect(() => setChoosing(null), [slice.selectedHotspotId, slice.timelineOpen]);
    const selectedHotspot = slice.selectedHotspotId ? project.hotspots[slice.selectedHotspotId] ?? null : null;
    const selectedGroup =
      selectedHotspot?.action.type === 'popup-group'
        ? project.popupGroups[selectedHotspot.action.groupId] ?? null
        : null;
    if (!selectedGroup) return null;

    const selectedItem =
      (slice.selectedItemId
        ? selectedGroup.items.find((i) => i.itemId === slice.selectedItemId)
        : null) ?? selectedGroup.items[0] ?? null;

    return (
      <div className="ds-bottom-timeline" data-testid="studio-bottom-timeline">
        <div
          style={{
            height: 36,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: slice.timelineOpen ? '1px solid var(--border-hairline)' : 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <button
              type="button"
              className="ds-btn ds-btn-ghost"
              style={{ height: 26, padding: '0 6px', fontSize: 12 }}
              onClick={() => store.setState((prev) => ({ timelineOpen: !prev.timelineOpen }))}
            >
              {slice.timelineOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <Clock size={13} /> 出场顺序（{selectedGroup.items.length} / 8）
            </button>
            <div style={{ display: 'flex', gap: 4 }}>
              {selectedGroup.items.map((it, idx) => (
                <button
                  key={it.itemId}
                  type="button"
                  className="ds-item-pill"
                  style={{
                    background: SERIES_COLORS[idx % SERIES_COLORS.length],
                    opacity: selectedItem?.itemId === it.itemId ? 1 : 0.55,
                    height: 22,
                    minWidth: 22,
                    fontSize: 11,
                  }}
                  onClick={() => store.setState({ selectedItemId: it.itemId })}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="ds-btn"
              style={{ height: 26, fontSize: 12 }}
              disabled={selectedGroup.items.length >= MAX_POPUP_ITEMS_PER_GROUP}
              onClick={() =>
                store.setState({
                  tool: {
                    kind: 'draw-display',
                    hotspotId: selectedGroup.hotspotId,
                    groupId: selectedGroup.groupId,
                  },
                })
              }
            >
              <Plus size={13} /> 新增弹窗项
            </button>
            <button
              type="button"
              className="ds-btn ds-btn-primary"
              style={{ height: 26, fontSize: 12 }}
              disabled={selectedGroup.items.every((i) => !i.sceneId)}
              onClick={() => onPreviewGroup(selectedGroup.groupId)}
            >
              <Play size={12} /> 预览本组
            </button>
          </div>
        </div>

        {slice.timelineOpen && (
          <div style={{ overflowY: 'auto', padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {selectedGroup.items.map((item, idx) => {
              const earlierItems = selectedGroup.items.slice(0, idx);
              const sc = item.sceneId ? project.scenes[item.sceneId] : null;
              const videos = cueVideos(project, selectedGroup, item);
              const bound = resolveVideoCue(project, selectedGroup, item);
              const choose = (video: typeof videos[number]) => {
                setChoosing(null);
                onUpdatePopupItem(selectedGroup.groupId, item.itemId, {
                  cue: videoCue({ ...item.cue, delayMs: 0 }, video),
                }, '选择播完出场的来源视频');
              };
              const selecting = choosing === item;
              const keyFor = (video: typeof videos[number]) =>
                JSON.stringify([video.source.itemId, video.page.pageId, video.scene.sceneId, video.slot.slotId]);
              return (
                <div
                  key={item.itemId}
                  className="ds-elevated"
                  onClick={() => store.setState({ selectedItemId: item.itemId })}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 12,
                    cursor: 'pointer',
                    flexWrap: 'wrap',
                    borderColor: selectedItem?.itemId === item.itemId ? 'var(--accent-primary)' : undefined,
                  }}
                >
                  <span
                    className="ds-item-pill"
                    style={{
                      background: SERIES_COLORS[idx % SERIES_COLORS.length],
                      height: 20,
                      minWidth: 20,
                      fontSize: 11,
                    }}
                  >
                    {idx + 1}
                  </span>
                  <span
                    style={{
                      width: 110,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontWeight: 500,
                    }}
                  >
                    {sc?.title || '未绑定'}
                  </span>

                  <select
                    className="ds-select"
                    style={{ height: 26, fontSize: 12 }}
                    aria-label={`窗口 ${idx + 1} 出场条件`}
                    value={selecting ? 'afterMediaEnd' : item.cue.type}
                    onChange={(e) => {
                      const nextType = e.target.value;
                      if (nextType === 'afterMediaEnd') {
                        if (videos.length === 1) choose(videos[0]);
                        else if (videos.length) setChoosing(item);
                        return;
                      }
                      setChoosing(null);
                      if (item.cue.type === nextType) return;
                      if (nextType !== 'immediate' && nextType !== 'afterDelay') return;
                      onUpdatePopupItem(selectedGroup.groupId, item.itemId, {
                        cue: {
                          ...item.cue, type: nextType,
                          delayMs: nextType === 'afterDelay' ? item.cue.delayMs || 3000 : 0,
                          sourceItemId: undefined, sourcePageId: undefined,
                          sourceSceneId: undefined, mediaSlotId: undefined,
                        },
                      }, '修改出场条件');
                    }}
                  >
                    <option value="immediate">同时出场</option>
                    <option value="afterDelay">延时出场</option>
                    {(earlierItems.length > 0 || item.cue.type === 'afterMediaEnd') && (
                      <option value="afterMediaEnd" disabled={!videos.length}>
                        {videos.length ? '视频播完后出场' : '视频播完后出场（前窗无可用视频）'}
                      </option>
                    )}
                  </select>

                  {item.cue.type === 'afterDelay' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        className="ds-input tabular-nums"
                        style={{ width: 64, height: 26, fontSize: 12 }}
                        value={(item.cue.delayMs / 1000).toFixed(1)}
                        onChange={(e) =>
                          onUpdatePopupItem(
                            selectedGroup.groupId,
                            item.itemId,
                            {
                              cue: {
                                ...item.cue,
                                delayMs: Math.max(0, Math.round(Number(e.target.value) * 1000)),
                              },
                            },
                            '修改延时秒数'
                          )
                        }
                      />
                      <span style={{ color: 'var(--text-tertiary)' }}>秒</span>
                    </div>
                  )}

                  {(item.cue.type === 'afterMediaEnd' || selecting) && (
                    <>
                      <select
                        className="ds-select"
                        style={{ height: 26, fontSize: 12, maxWidth: 320 }}
                        aria-label={`窗口 ${idx + 1} 来源视频`}
                        title={bound?.label ?? '请选择前窗内的具体视频'}
                        value={bound ? keyFor(bound) : ''}
                        disabled={!videos.length}
                        onChange={e => {
                          const video = videos.find(v => keyFor(v) === e.target.value);
                          if (video) choose(video);
                        }}
                      >
                        <option disabled value="">{selecting ? '选择来源视频后生效' : '请重新指定前窗视频'}</option>
                        {videos.map(v => <option key={keyFor(v)} value={keyFor(v)}>{v.label}</option>)}
                      </select>
                      {!bound && !selecting && <span role="alert">{cueProblem(item)}</span>}
                    </>
                  )}

                  {earlierItems.length > 0 && (
                    <select
                      className="ds-select"
                      style={{ height: 26, fontSize: 12, marginLeft: 'auto' }}
                      value={item.replaceItemIds[0] ?? ''}
                      onChange={(e) =>
                        onUpdatePopupItem(
                          selectedGroup.groupId,
                          item.itemId,
                          { replaceItemIds: e.target.value ? [e.target.value] : [] },
                          '设置替换旧窗口'
                        )
                      }
                    >
                      <option value="">保留既有窗口</option>
                      {earlierItems.map((ei, eIdx) => (
                        <option key={ei.itemId} value={ei.itemId}>
                          替换 {CIRCLED_NUMS[eIdx]}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);
StudioTimelineBar.displayName = 'StudioTimelineBar';
