import React, { useMemo, useState } from 'react';
declare const __DECKSTAGE_BUILD_STAMP__: string | undefined;
import {
  Clock,
  Copy,
  FolderOpen,
  Layers,
  Moon,
  Play,
  Plus,
  Search,
  Sparkles,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { SlideRenderer, deckStageIcon } from '@deckstage/ui';
import type { ProjectLibraryEntry, RecoveryCandidate, RecoveryInfo } from '../shared/ipc.js';

export interface ProjectLibraryViewProps {
  theme: 'light' | 'dark';
  entries: ProjectLibraryEntry[];
  loading: boolean;
  recoveryPrompt: RecoveryInfo | null;
  onToggleTheme: () => void;
  onCreateNewFromPptx: () => void;
  onCreateBlank: () => void;
  onOpenLocalProject: () => void;
  onOpenLibraryEntry: (id: string) => void;
  onDuplicateLibraryEntry: (id: string) => void;
  onDeleteLibraryEntry: (id: string) => void;
  onResumeEditDraft: (candidate: RecoveryCandidate) => void;
  onResumeLiveShow: (candidate: RecoveryCandidate, pauseOnRestore: boolean) => void;
  onDiscardRecovery: (item: RecoveryCandidate) => void;
  notice?: string | null;
  onSaveRecoveryAsProject?: (candidate: RecoveryCandidate) => void;
  onDropFiles?: (files: File[]) => void;
}

function getBucketLabel(iso: string): '今天' | '最近 7 天' | '更早' {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '更早';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startOfToday) return '今天';
  if (ts >= startOfToday - 6 * 24 * 60 * 60 * 1000) return '最近 7 天';
  return '更早';
}

function getCandidatePreviewScene(candidate: RecoveryCandidate | null | undefined) {
  const p = candidate?.project;
  if (!p) return null;
  const targetId =
    (candidate?.lastMainSceneId && p.scenes[candidate.lastMainSceneId] ? candidate.lastMainSceneId : null) ??
    p.homeSceneId ??
    p.mainOrder[0] ??
    Object.keys(p.scenes)[0] ??
    null;
  return targetId ? p.scenes[targetId] ?? null : null;
}

export const ProjectLibraryView: React.FC<ProjectLibraryViewProps> = ({
  theme,
  entries,
  loading,
  recoveryPrompt,
  onToggleTheme,
  onCreateNewFromPptx,
  onCreateBlank,
  onOpenLocalProject,
  onOpenLibraryEntry,
  onDuplicateLibraryEntry,
  onDeleteLibraryEntry,
  onResumeEditDraft,
  onResumeLiveShow,
  onDiscardRecovery,
  notice,
  onSaveRecoveryAsProject,
  onDropFiles,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, searchQuery]);

  const groupedEntries = useMemo(() => {
    const groups: Record<'今天' | '最近 7 天' | '更早', ProjectLibraryEntry[]> = {
      '今天': [],
      '最近 7 天': [],
      '更早': [],
    };
    for (const item of filteredEntries) {
      groups[getBucketLabel(item.updatedAt)].push(item);
    }
    return groups;
  }, [filteredEntries]);

  const candidates = recoveryPrompt?.candidates ?? [recoveryPrompt?.liveShow, recoveryPrompt?.editDraft]
    .filter((item): item is RecoveryCandidate => Boolean(item));
  const hasAnyRecovery = candidates.length > 0;

  return (
    <div
      className="ds-studio-shell"
      data-theme={theme}
      onDragOver={(e) => {
        if (onDropFiles && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (!fileDragActive) setFileDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setFileDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setFileDragActive(false);
        if (!onDropFiles) return;
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length > 0) onDropFiles(files);
      }}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        background: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
        overflow: 'hidden',
        outline: fileDragActive ? '2px dashed var(--accent-primary)' : undefined,
        outlineOffset: -2,
      }}
    >
      {/* Topbar */}
      <header className="ds-topbar" style={{ justifyContent: 'space-between', padding: '0 24px' }}>
        <div className="ds-topbar-brand">
          <img src={deckStageIcon} width={25} height={25} alt="" />
          <span style={{ fontSize: 15, fontWeight: 700, letterSpacing: '-0.02em' }}>DeckStage</span>
          <span
            style={{
              fontSize: 11.5,
              color: 'var(--text-tertiary)',
              padding: '2px 8px',
              borderRadius: 999,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-hairline)',
              marginLeft: 4,
            }}
          >
            项目库
          </span>
          <span
            style={{
              fontSize: 10.5,
              color: 'var(--text-tertiary)',
              fontFamily: 'var(--font-mono)',
              opacity: 0.78,
              marginLeft: 6,
            }}
          >
            {typeof __DECKSTAGE_BUILD_STAMP__ !== 'undefined' ? __DECKSTAGE_BUILD_STAMP__ : 'v1.7.0-rc.3'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ position: 'relative', width: 240 }}>
            <Search
              size={13}
              style={{
                position: 'absolute',
                left: 10,
                top: '50%',
                transform: 'translateY(-50%)',
                color: 'var(--text-tertiary)',
              }}
            />
            <input
              className="ds-input"
              style={{ width: '100%', paddingLeft: 30, height: 32 }}
              placeholder="搜索已保存的项目…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="ds-btn ds-btn-ghost ds-btn-icon"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换浅色瓷白主题' : '切换黑曜石深色主题'}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      {/* Main Scrollable Content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '28px 36px 48px' }}>
        <div style={{ maxWidth: 1180, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 28 }}>
          {notice && <div className="ds-surface" role="status" style={{ padding: 12 }}>{notice}</div>}
          {recoveryPrompt?.warnings?.map(warning => (
            <div role="alert" key={warning} style={{ overflowWrap: 'anywhere', color: 'var(--series-6)' }}>
              {warning}
            </div>
          ))}
          {/* New Project Hero Strip */}
          <section
            className="ds-surface"
            style={{
              padding: '22px 26px',
              borderRadius: 16,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 20,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em' }}>
                新建或继续你的空间分层演示
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                导入 PowerPoint 文稿开始编排热区与多层弹窗，或从下方项目库继续编辑。
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="ds-btn ds-btn-primary" style={{ height: 36, padding: '0 16px' }} onClick={onCreateNewFromPptx}>
                <Upload size={15} /> 导入 PPTX 新建项目
              </button>
              <button type="button" className="ds-btn" style={{ height: 36, padding: '0 14px' }} onClick={onOpenLocalProject}>
                <FolderOpen size={15} /> 打开本地工程
              </button>
              <button type="button" className="ds-btn ds-btn-ghost" style={{ height: 36, padding: '0 12px' }} onClick={onCreateBlank}>
                <Plus size={15} /> 空白工作台
              </button>
            </div>
          </section>

          {/* Independent Crash-Recovery Section: Live Presentation Snapshot + Edit Draft */}
          {hasAnyRecovery && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--series-5)' }}>
                <Sparkles size={14} /> 待恢复记录（放映现场与编辑草稿独立保存，互不覆盖）
              </div>

              {candidates.filter(item => item.source === 'live').map(liveCandidate => {
                const livePreviewScene = getCandidatePreviewScene(liveCandidate);
                return (
                <div
                  key={liveCandidate.cursor?.key ?? liveCandidate.projectId}
                  className="ds-surface"
                  style={{
                    padding: 14,
                    borderRadius: 14,
                    borderColor: 'var(--accent-primary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 16,
                    flexWrap: 'wrap',
                  }}
                >
                  <div
                    style={{
                      width: 192,
                      aspectRatio: '16 / 9',
                      borderRadius: 8,
                      overflow: 'hidden',
                      background: '#000',
                      flexShrink: 0,
                      border: '1px solid var(--border-hairline)',
                    }}
                  >
                    {livePreviewScene ? (
                      <SlideRenderer
                        scene={livePreviewScene}
                        sharedCss={liveCandidate.project.sourceStyles?.[livePreviewScene.sourceId]}
                        width={192}
                        height={108}
                        mode="thumbnail"
                      />
                    ) : (
                      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-tertiary)', fontSize: 11 }}>
                        无封面预览
                      </div>
                    )}
                  </div>

                  <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: 'var(--accent-primary-soft)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        放映现场快照
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{liveCandidate.projectName}</span>
                      <span style={{ fontSize: 12, overflowWrap: "anywhere" }}>{liveCandidate.binding?.filePath ?? "保存为独立副本"}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      现场页面：{liveCandidate.lastMainSceneTitle || liveCandidate.lastMainSceneId || '首页'}
                      {liveCandidate.playbackSnapshot?.activeGroups?.length
                        ? ` · 含 ${liveCandidate.playbackSnapshot.activeGroups.length} 组活动弹窗`
                        : ''}
                      {' · '}保存时间：{new Date(liveCandidate.savedAt).toLocaleString('zh-CN')}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="ds-btn" onClick={() => onDiscardRecovery(liveCandidate)}>
                      忽略现场
                    </button>
                    <button
                      type="button"
                      className="ds-btn"
                      onClick={() => onResumeLiveShow(liveCandidate, false)}
                      title="恢复后立即播放音视频与自动计时"
                    >
                      <Play size={13} /> 直接续播
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-btn-primary"
                      onClick={() => onResumeLiveShow(liveCandidate, true)}
                      title="默认安全模式：先停在保存位置，待讲者点击「继续」再恢复声音与调度"
                    >
                      恢复现场（暂停待继续）
                    </button>
                  </div>
                </div>
                );
              })}

              {candidates.filter(item => item.source === 'edit').map(editCandidate => {
                const editPreviewScene = getCandidatePreviewScene(editCandidate);
                return (
                <div
                  key={editCandidate.cursor?.key ?? editCandidate.projectId}
                  className="ds-surface"
                  style={{
                    padding: 14,
                    borderRadius: 14,
                    borderColor: 'var(--series-5)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 16,
                    flexWrap: 'wrap',
                  }}
                >
                  <div
                    style={{
                      width: 192,
                      aspectRatio: '16 / 9',
                      borderRadius: 8,
                      overflow: 'hidden',
                      background: '#000',
                      flexShrink: 0,
                      border: '1px solid var(--border-hairline)',
                    }}
                  >
                    {editPreviewScene ? (
                      <SlideRenderer
                        scene={editPreviewScene}
                        sharedCss={editCandidate.project.sourceStyles?.[editPreviewScene.sourceId]}
                        width={192}
                        height={108}
                        mode="thumbnail"
                      />
                    ) : (
                      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-tertiary)', fontSize: 11 }}>
                        无封面预览
                      </div>
                    )}
                  </div>

                  <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: 'rgba(245, 158, 11, 0.14)',
                          color: 'var(--series-5)',
                        }}
                      >
                        未保存编辑草稿
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 600 }}>{editCandidate.projectName}</span>
                      <span style={{ fontSize: 12, overflowWrap: "anywhere" }}>{editCandidate.binding?.filePath ?? "保存为独立副本"}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      编辑页面：{editCandidate.lastMainSceneTitle || editCandidate.lastMainSceneId || '首页'} · 共 {editCandidate.slideCount} 页 · 保存时间：
                      {new Date(editCandidate.savedAt).toLocaleString('zh-CN')}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="ds-btn" onClick={() => onDiscardRecovery(editCandidate)}>
                      忽略草稿
                    </button>
                    {onSaveRecoveryAsProject && (
                      <button type="button" className="ds-btn" onClick={() => onSaveRecoveryAsProject(editCandidate)}>
                        保存为正式项目
                      </button>
                    )}
                    <button type="button" className="ds-btn ds-btn-primary" onClick={() => onResumeEditDraft(editCandidate)}>
                      恢复继续编辑
                    </button>
                  </div>
                </div>
                );
              })}
            </section>
          )}

          {/* Saved Projects Grouped by Time */}
          {loading ? (
            <div style={{ padding: '48px 0', textAlign: 'center', color: 'var(--text-tertiary)', fontSize: 13 }}>
              正在读取项目库…
            </div>
          ) : filteredEntries.length === 0 ? (
            <div
              className="ds-surface"
              style={{
                padding: '52px 24px',
                borderRadius: 16,
                textAlign: 'center',
                color: 'var(--text-tertiary)',
                fontSize: 13,
              }}
            >
              {searchQuery.trim()
                ? '没有找到匹配的项目'
                : '项目库暂无已保存的项目。点击上方「导入 PPTX 新建项目」或保存当前工程后将自动收录于此。'}
            </div>
          ) : (
            (['今天', '最近 7 天', '更早'] as const).map((bucket) => {
              const list = groupedEntries[bucket];
              if (list.length === 0) return null;
              return (
                <section key={bucket} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
                    <Clock size={13} /> {bucket}
                    <span className="tabular-nums" style={{ opacity: 0.65, fontSize: 11.5 }}>
                      ({list.length})
                    </span>
                  </div>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                      gap: 16,
                    }}
                  >
                    {list.map((item) => (
                      <div
                        key={item.id}
                        className="ds-surface"
                        onClick={() => onOpenLibraryEntry(item.id)}
                        style={{
                          borderRadius: 12,
                          overflow: 'hidden',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          transition: 'border-color 140ms ease, transform 140ms ease',
                        }}
                      >
                        <div
                          data-testid="library-card-cover"
                          data-cover-status={item.coverStatus ?? (item.firstScene ? 'ready' : 'placeholder')}
                          data-source-status={item.sourceStatus ?? 'ok'}
                          style={{
                            width: '100%',
                            aspectRatio: '16 / 9',
                            background: item.firstScene ? '#000' : 'var(--bg-elevated)',
                            borderBottom: '1px solid var(--border-hairline)',
                            overflow: 'hidden',
                            position: 'relative',
                          }}
                        >
                          {item.firstScene && item.coverStatus !== 'placeholder' ? (
                            <SlideRenderer
                              scene={item.firstScene}
                              sharedCss={item.firstSceneCss}
                              width={280}
                              height={158}
                              mode="thumbnail"
                            />
                          ) : (
                            <div
                              data-testid="library-cover-placeholder"
                              style={{
                                width: '100%',
                                height: '100%',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 6,
                                color: 'var(--text-tertiary)',
                                fontSize: 12,
                              }}
                            >
                              <Layers size={20} style={{ opacity: 0.5 }} />
                              <span>
                                {item.sourceStatus === 'missing'
                                  ? '原稿已断开 · 暂无封面缓存'
                                  : '暂无封面预览'}
                              </span>
                            </div>
                          )}

                          {item.sourceStatus === 'missing' && (
                            <span
                              data-testid="library-source-badge-missing"
                              title={
                                item.missingSourceNames?.length
                                  ? `缺少原稿：${item.missingSourceNames.join('、')}`
                                  : '关联 PPTX 原稿已断开'
                              }
                              style={{
                                position: 'absolute',
                                top: 8,
                                right: 8,
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: 'rgba(220, 38, 38, 0.88)',
                                color: '#FFFFFF',
                                boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                              }}
                            >
                              原稿已断开
                            </span>
                          )}
                          {item.sourceStatus === 'moved' && (
                            <span
                              data-testid="library-source-badge-moved"
                              title="原 PPTX 已移动，已从同目录自动重新定位"
                              style={{
                                position: 'absolute',
                                top: 8,
                                right: 8,
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: 'rgba(217, 119, 6, 0.9)',
                                color: '#FFFFFF',
                                boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                              }}
                            >
                              原稿已移动
                            </span>
                          )}
                        </div>

                        <div style={{ padding: '11px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div
                            style={{
                              fontSize: 14,
                              fontWeight: 600,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={item.name}
                          >
                            {item.name}
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 11.5,
                              color: 'var(--text-tertiary)',
                            }}
                          >
                            <span className="tabular-nums">
                              主流程 {item.mainSlideCount} 页 · 共 {item.slideCount} 页
                            </span>
                            <span className="tabular-nums">
                              {new Date(item.updatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}
                            </span>
                          </div>

                          <div
                            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingTop: 2 }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className="ds-btn ds-btn-primary"
                              style={{ height: 26, fontSize: 11.5, flex: 1, justifyContent: 'center' }}
                              onClick={() => onOpenLibraryEntry(item.id)}
                            >
                              进入编辑
                            </button>
                            <button
                              type="button"
                              className="ds-btn ds-btn-ghost ds-btn-icon"
                              style={{ width: 26, height: 26 }}
                              title="复制项目"
                              onClick={() => onDuplicateLibraryEntry(item.id)}
                            >
                              <Copy size={13} />
                            </button>
                            {confirmDeleteId === item.id ? (
                              <button
                                type="button"
                                className="ds-btn ds-btn-danger"
                                style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  onDeleteLibraryEntry(item.id);
                                }}
                              >
                                确认删除
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ds-btn ds-btn-ghost ds-btn-icon ds-btn-danger"
                                style={{ width: 26, height: 26 }}
                                title="删除项目"
                                onClick={() => setConfirmDeleteId(item.id)}
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
