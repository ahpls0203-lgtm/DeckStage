import { OutputCheck, OutputPattern, SafeConsole, useAudienceDevices } from './OutputCheck.js';
import type { OutputInfo } from '../shared/output.js';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  applySourceUpdatePlan,
  commitHistory,
  createEmptyProject,
  createHistory,
  redoHistory,
  undoHistory,
  type DeckProject,
  type HistoryState,
  type SlideScene,
  type SourceRevision,
  type SourceUpdatePlan,
} from '@deckstage/project';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';
import { AudienceStage, PresenterView, StageErrorBoundary, StudioWorkbench } from '@deckstage/ui';
import type {
  DeckStageBridge,
  ProjectBinding,
  ProjectLibraryEntry,
  RecoveryCursor,
  RecoveryCandidate,
  RecoveryInfo,
  WindowRole,
} from '../shared/ipc.js';
import { ProjectLibraryView } from './ProjectLibraryView.js';

declare global {
  interface Window {
    deckstage?: DeckStageBridge;
  }
}

interface PendingSourceUpdate {
  base: DeckProject;
  sourceId: string;
  fileName: string;
  newSource: SourceRevision;
  newScenes: SlideScene[];
  newCss?: string;
  plan: SourceUpdatePlan;
}

interface EditorSession {
  id: string;
  key: string;
  binding?: ProjectBinding;
  confirmed: DeckProject | null;
  draft?: DeckProject;
  cursor?: RecoveryCursor;
  original?: RecoveryCursor;
  pending?: DeckProject;
  writes: Promise<void>;
}

function editor(project: DeckProject, binding?: ProjectBinding, recovery?: RecoveryCandidate): EditorSession {
  const prior = recovery?.source === 'edit' ? recovery.cursor : undefined;
  const reusable = prior && prior.key !== 'root' && prior.key !== 'legacy' ? prior : undefined;
  return {
    id: crypto.randomUUID(), key: reusable?.key ?? crypto.randomUUID(),
    binding, confirmed: recovery ? null : project, draft: prior ? project : undefined,
    cursor: reusable, original: reusable ? undefined : prior, writes: Promise.resolve(),
  };
}

function creationKey(cursor: RecoveryCursor) {
  return ['legacy', 'root'].includes(cursor.key) ? cursor.key + '/' + cursor.generation : cursor.key;
}

async function clearDraft(session: EditorSession) {
  for (const field of ['cursor', 'original'] as const) {
    const saved = session[field];
    if (saved) await window.deckstage!.clearRecovery('edit', saved);
    session[field] = undefined;
  }
  session.draft = undefined;
  session.key = crypto.randomUUID();
}

async function persistDraft(session: EditorSession, target: DeckProject) {
  const bridge = window.deckstage!;
  if (session.confirmed === target) {
    if (session.cursor) await clearDraft(session);
    return;
  }
  if (session.draft === target) return;
  const main = target.homeSceneId ?? target.mainOrder[0] ?? null;
  const prev = session.draft;
  const context = { key: session.key, binding: session.binding, cursor: session.cursor };
  const delta = prev && session.cursor && prev.sources === target.sources &&
    prev.scenes === target.scenes && prev.sourceStyles === target.sourceStyles;
  let result;
  if (delta) {
    const { sources, scenes, sourceStyles, ...patch } = target;
    result = await bridge.saveRecoveryDelta(patch, main, context);
  }
  if (!result || result.needFull) result = await bridge.saveRecoverySnapshot(target, main, context);
  if (!result.ok || !result.cursor) throw Error(result.error ?? '写入草稿失败');
  session.cursor = result.cursor;
  session.draft = target;
  if (session.original) {
    await bridge.clearRecovery('edit', session.original);
    session.original = undefined;
  }
}

export const App: React.FC = () => {
  const [role, setRole] = useState<WindowRole>('studio');
  const [bootstrapped, setBootstrapped] = useState(false);
  const [output, setOutput] = useState<OutputInfo>();
  const [mediaWarning, setMediaWarning] = useState('');
  const [checkingPresentation, setCheckingPresentation] = useState(false);

  // Studio view mode: launches directly into Project Library
  const [viewMode, setViewMode] = useState<'library' | 'studio'>('library');
  const [libraryEntries, setLibraryEntries] = useState<ProjectLibraryEntry[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  // Studio state
  const [history, setHistory] = useState<HistoryState>(() =>
    createHistory(createEmptyProject('未命名演示'))
  );
  const [session, setSession] = useState(() => editor(history.present));
  const sessionRef = useRef(session);
  const starting = useRef<{ id: string; project: DeckProject; session: typeof session } | null>(null);
  const [operation, setOperation] = useState<'idle' | 'saving' | 'error'>('idle');
  const dirty = history.present !== session.confirmed;
  const saveStatus = operation === 'idle' ? (dirty ? 'unsaved' : 'saved') : operation;
  const [importProgress, setImportProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishStatus, setPublishStatus] = useState<string | undefined>(undefined);
  const [noticeBanner, setNoticeBanner] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<PendingSourceUpdate | null>(null);
  const updateBusy = useRef(false);
  const updateSerial = useRef(0);
  const dismissUpdate = useCallback(() => {
    updateSerial.current++;
    if (pendingUpdate) void window.deckstage?.finishSourceUpdate(pendingUpdate.newSource.revisionId, false);
    setPendingUpdate(null);
  }, [pendingUpdate]);
  const [recoveryPrompt, setRecoveryPrompt] = useState<RecoveryInfo | null>(null);
  const [lastImportedSourceId, setLastImportedSourceId] = useState<string | null>(null);

  // Audience / Presenter synced state
  const [liveProject, setLiveProject] = useState<DeckProject | null>(null);
  const [liveState, setLiveState] = useState<StagePlaybackState | null>(null);
  useAudienceDevices(bootstrapped && (role === 'audience' || role === 'show-offline'), output, liveState?.live);
  const [penTool, setPenTool] = useState<'none' | 'laser' | 'pen'>('none');
  const [gpuHardwareCompositing, setGpuHardwareCompositing] = useState(true);

  const project = history.present;
  const projectRef = useRef<DeckProject>(project);
  projectRef.current = project;
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activate = useCallback((next: DeckProject, binding?: ProjectBinding, recovery?: RecoveryCandidate) => {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    const loaded = editor(next, binding, recovery);
    sessionRef.current = loaded;
    projectRef.current = next;
    setSession(loaded);
    setHistory(createHistory(next));
    setOperation('idle');
    setLastImportedSourceId(null);
    setPublishStatus(undefined);
    setNoticeBanner(recovery && !binding ? '原工程归属无法确认，保存将创建独立副本' : null);
    setViewMode('studio');
  }, []);

  const refreshRecovery = useCallback(async () => {
    if (!window.deckstage) return;
    const rec = await window.deckstage.checkRecovery();
    setRecoveryPrompt(rec);
  }, []);

  const refreshLibrary = useCallback(async () => {
    if (!window.deckstage) return;
    setLibraryLoading(true);
    try {
      const list = await window.deckstage.listLibraryProjects();
      setLibraryEntries(list);
    } catch (error) {
      setNoticeBanner('项目库读取失败，已保护原索引：' + String(error));
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  // Keep document theme attribute + native OS titlebar + persisted preference synchronized
  useEffect(() => {
    const theme = role === 'studio' ? project.theme : liveProject?.theme ?? 'light';
    document.documentElement.setAttribute('data-theme', theme);
    if (bootstrapped && role === 'studio') {
      try {
        window.localStorage.setItem('deckstage:theme', theme);
      } catch {
        // ignore storage errors
      }
      void window.deckstage?.setThemePreference(theme);
    }
  }, [bootstrapped, role, project.theme, liveProject?.theme]);

  // Bootstrap from Electron Main process
  useEffect(() => {
    const bridge = window.deckstage;
    if (!bridge) {
      try {
        const saved = window.localStorage.getItem('deckstage:theme');
        if (saved === 'dark' || saved === 'light') {
          setHistory((prev) =>
            prev.present.theme === saved ? prev : { ...prev, present: { ...prev.present, theme: saved } }
          );
        }
      } catch {
        // ignore
      }
      setBootstrapped(true);
      return;
    }

    let unsubState: (() => void) | undefined;
    let unsubMedia: (() => void) | undefined;
    let unsubPen: (() => void) | undefined;
    let unsubProgress: (() => void) | undefined;
    let unsubClose: (() => void) | undefined;
    let unsubRecovery: (() => void) | undefined;

    // 先订阅再读取初始状态，避免切屏时读到过时的 bootstrap 覆盖最新回执。
    let canceled = false;
    const isShow = ['audience','show-offline','presenter'].includes(new URLSearchParams(location.search).get('role') ?? '');
    const update = (value: StagePlaybackState) => setLiveState(old => old && old.version > value.version ? old : value);
    const updateOutput = (value: OutputInfo) => setOutput(old => old && old.revision > value.revision ? old : value);
    const unsubOutput = isShow ? bridge.onOutputChange(updateOutput) : undefined;
    const unsubEnd = isShow ? bridge.onRequestEnd(() => {
      window.dispatchEvent(new Event('deckstage-request-end'));
    }) : undefined;
    if (isShow) unsubState = bridge.onPlaybackState(update);
    void bridge.getWindowBootstrap().then(async (boot) => {
      if (canceled) return;
      setRole(boot.role);
      if (boot.output) updateOutput(boot.output);
      setGpuHardwareCompositing(boot.gpuHardwareCompositing ?? true);
      if (boot.role !== 'studio') {
        setMediaWarning(boot.mediaWarning ?? '');
        unsubMedia = bridge.onMediaWarning(setMediaWarning);
        setLiveProject(boot.project);
        if (boot.state) update(boot.state);
        setPenTool(boot.penTool);
        if (!unsubState) unsubState = bridge.onPlaybackState(update);
        unsubPen = bridge.onPenToolChange((t) => setPenTool(t));
      } else {
        const preferred = boot.preferredTheme ?? 'light';
        setHistory((prev) =>
          Object.keys(prev.present.scenes).length === 0 && prev.present.theme !== preferred
            ? { ...prev, present: { ...prev.present, theme: preferred } }
            : prev
        );
        unsubProgress = bridge.onImportProgress((prog) => {
          setImportProgress(prog.pct >= 100 ? null : prog);
        });
        unsubRecovery = bridge.onRecoveryError(setNoticeBanner);
        unsubClose = bridge.onRequestClose(() => {
          setCloseError(null);
          setCloseConfirmOpen(true);
        });
        await refreshRecovery();
        await refreshLibrary();
      }
      setBootstrapped(true);
    });

    return () => {
      canceled = true;
      unsubOutput?.();
      unsubEnd?.();
      unsubState?.();
      unsubMedia?.();
      unsubPen?.();
      unsubProgress?.();
      unsubClose?.();
      unsubRecovery?.();
    };
  }, [refreshLibrary, refreshRecovery]);

  // Allow Escape key to cancel exit confirmation modal cleanly
  useEffect(() => {
    if (!closeConfirmOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setCloseError(null);
        setCloseConfirmOpen(false);
        void window.deckstage?.confirmClose('cancel');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeConfirmOpen]);

  const syncRecoverySnapshot = useCallback((owner: EditorSession, target: DeckProject) => {
    const write = owner.writes.then(() => persistDraft(owner, target));
    owner.writes = write.catch(() => undefined);
    return write;
  }, []);

  // 只为真正变动的文档排队。回到已保存版本时仅收回本会话自己的草稿。
  useEffect(() => {
    if (role !== 'studio' || viewMode !== 'studio' || !window.deckstage || operation === 'saving') return;
    if (!dirty && !session.cursor) return;
    const run = () => {
      if (sessionRef.current !== session || session.pending) return;
      void syncRecoverySnapshot(session, project).catch(error => {
        if (sessionRef.current === session) setNoticeBanner('自动保存失败：' + String(error));
      });
    };
    autosaveTimerRef.current = setTimeout(run, dirty ? 2500 : 0);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, [role, viewMode, project, session, dirty, operation, syncRecoverySnapshot]);

  const preserveBeforeSwitch = useCallback(async (owner: EditorSession, target: DeckProject) => {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    try {
      if (owner.pending && owner.pending !== target) {
        setNoticeBanner('保存期间出现新编辑，请在写入完成后再切换');
        return false;
      }
      if (!owner.pending) await syncRecoverySnapshot(owner, target);
      return sessionRef.current === owner && projectRef.current === target;
    } catch (error) {
      setNoticeBanner('草稿未能保留，已停止切换：' + String(error));
      return false;
    }
  }, [syncRecoverySnapshot]);

  const commitProject = useCallback((next: DeckProject, label: string) => {
    setHistory(prev => commitHistory(prev, next, label));
    setOperation(prev => prev === 'error' ? 'idle' : prev);
  }, []);

  const mergeImportedPptx = useCallback(
    (source: SourceRevision, scenes: SlideScene[], css?: string) => {
      const curSnapshot = projectRef.current;
      const isFirstImportNow = Object.keys(curSnapshot.scenes).length === 0;
      const sourceWithRole: SourceRevision = {
        ...source,
        role: isFirstImportNow ? 'primary' : 'material',
      };

      const nextScenesSnapshot = { ...curSnapshot.scenes };
      const addedIdsSnapshot: string[] = [];
      for (const sc of scenes) {
        nextScenesSnapshot[sc.sceneId] = sc;
        addedIdsSnapshot.push(sc.sceneId);
      }
      const nextMainOrderSnapshot = isFirstImportNow ? [...addedIdsSnapshot] : curSnapshot.mainOrder;
      const nextStylesSnapshot = css
        ? { ...(curSnapshot.sourceStyles ?? {}), [sourceWithRole.sourceId]: css }
        : curSnapshot.sourceStyles;
      projectRef.current = {
        ...curSnapshot,
        sources: { ...curSnapshot.sources, [sourceWithRole.sourceId]: sourceWithRole },
        scenes: nextScenesSnapshot,
        sourceStyles: nextStylesSnapshot,
        mainOrder: nextMainOrderSnapshot,
      };

      setHistory((prev) => {
        const cur = prev.present;
        const isFirstImport = Object.keys(cur.scenes).length === 0;
        const nextScenes = { ...cur.scenes };
        const addedIds: string[] = [];
        for (const sc of scenes) {
          nextScenes[sc.sceneId] = sc;
          addedIds.push(sc.sceneId);
        }
        const nextMainOrder = isFirstImport ? [...addedIds] : cur.mainOrder;
        const nextProject: DeckProject = {
          ...cur,
          name:
            cur.name === '未命名演示'
              ? source.fileName.replace(/\.pptx$/i, '')
              : cur.name,
          sources: {
            ...cur.sources,
            [source.sourceId]: { ...source, role: isFirstImport ? 'primary' : 'material' },
          },
          scenes: nextScenes,
          sourceStyles: css
            ? { ...(cur.sourceStyles ?? {}), [source.sourceId]: css }
            : cur.sourceStyles,
          mainOrder: nextMainOrder,
          homeSceneId: cur.homeSceneId ?? (isFirstImport ? nextMainOrder[0] ?? null : null),
          updatedAt: new Date().toISOString(),
        };
        return commitHistory(prev, nextProject, `导入 ${source.fileName}`);
      });

      if (!isFirstImportNow) {
        setLastImportedSourceId(source.sourceId);
        setNoticeBanner(`已添加素材 PPT「${source.fileName}」（${scenes.length} 页），已切换至素材标签页`);
      } else {
        setLastImportedSourceId(source.sourceId);
        setNoticeBanner(`已导入主稿「${source.fileName}」（${scenes.length} 页）`);
      }
      setOperation(prev => prev === 'error' ? 'idle' : prev);
    },
    []
  );

  const handleCreateBlank = useCallback(() => {
    activate({ ...createEmptyProject('未命名演示'), theme: project.theme });
  }, [activate, project.theme]);

  const handleImportPptx = useCallback(async (fresh = false) => {
    if (!window.deckstage) return;
    const owner = sessionRef.current;
    const res = await window.deckstage.importPptxDialog();
    if (sessionRef.current !== owner) return;
    setImportProgress(null);
    if (res.canceled) return;
    if (res.error) {
      setNoticeBanner('导入失败：' + res.error);
      return;
    }
    if (res.source && res.scenes) {
      if (fresh) handleCreateBlank();
      mergeImportedPptx(res.source, res.scenes, res.css);
    }
  }, [handleCreateBlank, mergeImportedPptx]);

  const handleImportPptxPath = useCallback(
    async (filePath: string) => {
      if (!window.deckstage) return;
      const owner = sessionRef.current;
      const res = await window.deckstage.importPptxPath(filePath);
      if (sessionRef.current !== owner) return;
      setImportProgress(null);
      if (res.error) {
        setNoticeBanner(`导入失败：${res.error}`);
        return;
      }
      if (res.source && res.scenes) {
        mergeImportedPptx(res.source, res.scenes, res.css);
      }
    },
    [mergeImportedPptx]
  );

  const handleDropFiles = useCallback(
    async (files: File[]) => {
      const bridge = window.deckstage;
      if (!bridge) return;
      const pptxPaths: string[] = [];
      let skippedCount = 0;
      for (const file of files) {
        const resolved = bridge.getPathForFile(file);
        if (resolved && resolved.toLowerCase().endsWith('.pptx')) {
          pptxPaths.push(resolved);
        } else {
          skippedCount += 1;
        }
      }
      if (pptxPaths.length === 0) {
        setNoticeBanner('仅支持拖入 .pptx 文稿文件');
        return;
      }
      const owner = sessionRef.current;
      if (viewMode === 'library') {
        // 先解析主稿，成功后与空历史一起切换，避免导入期间保存出空白工程。
        const imported = await bridge.importPptxPath(pptxPaths.shift()!);
        if (sessionRef.current !== owner) return;
        setImportProgress(null);
        if (!imported.source || !imported.scenes) {
          setNoticeBanner('导入失败：' + (imported.error ?? '无法读取主稿'));
          return;
        }
        handleCreateBlank();
        mergeImportedPptx(imported.source, imported.scenes, imported.css);
      }
      const active = sessionRef.current;
      for (const fp of pptxPaths) {
        await handleImportPptxPath(fp);
        if (sessionRef.current !== active) return;
      }
      if (skippedCount > 0) {
        setNoticeBanner(`已导入 ${files.length - skippedCount} 个 PPTX，忽略了 ${skippedCount} 个非 PPTX 文件`);
      }
    },
    [handleImportPptxPath, viewMode, handleCreateBlank, mergeImportedPptx]
  );

  const handleUpdateSourcePptx = useCallback(
    async (sourceId: string) => {
      const bridge = window.deckstage;
      if (!bridge || updateBusy.current || pendingUpdate) return;
      const serial = ++updateSerial.current;
      updateBusy.current = true;
      try {
        const res = await bridge.prepareSourceUpdate(project, sourceId);
        if (projectRef.current !== project || serial !== updateSerial.current) {
          if (res.newSource) await bridge.finishSourceUpdate(res.newSource.revisionId, false);
          return;
        }
        if (res.error) setNoticeBanner(res.error);
        if (res.canceled || !res.plan || !res.newSource || !res.newScenes) return;
        setPendingUpdate({ base: project, sourceId, fileName: res.fileName ?? res.newSource.fileName,
          newSource: res.newSource, newScenes: res.newScenes, newCss: res.newCss, plan: res.plan });
      } catch (error) {
        if (projectRef.current === project) setNoticeBanner(String(error));
      } finally {
        updateBusy.current = false;
        setImportProgress(null);
      }
    }, [project, pendingUpdate]
  );

  useEffect(() => {
    if (pendingUpdate && pendingUpdate.base !== project) dismissUpdate();
  }, [project, pendingUpdate, dismissUpdate]);

  const handleApplySourceUpdate = useCallback(async (plan: SourceUpdatePlan) => {
    const bridge = window.deckstage;
    if (!pendingUpdate || !bridge || updateBusy.current || pendingUpdate.base !== projectRef.current) return;
    const serial = updateSerial.current;
    updateBusy.current = true;
    try {
      const { newSource, newScenes, newCss, fileName } = pendingUpdate;
      const updated = applySourceUpdatePlan(project, newSource, newScenes, plan, newCss);
      const retained = Object.values(updated.sources).find(s => !project.sources[s.sourceId]);
      const result = await bridge.finishSourceUpdate(newSource.revisionId, true, retained);
      if (projectRef.current !== project || serial !== updateSerial.current) return;
      if (!result.ok) throw Error(result.error ?? '无法确认新版源稿');
      setHistory(prev => prev.present === project ? commitHistory(prev, updated, '更新源 PPT：' + fileName) : prev);
      setPendingUpdate(null);
      setNoticeBanner(plan.summary.hotspotsNeedConfirm ? '仍有热区需要处理，请在发布前重新绑定。' : null);
    } catch (error) {
      if (projectRef.current === project && serial === updateSerial.current) {
        dismissUpdate();
        setNoticeBanner('未应用更新，保留原工程。' + String(error));
      }
    } finally {
      updateBusy.current = false;
    }
  }, [pendingUpdate, project, dismissUpdate]);

  const handleOpenProject = useCallback(async (id?: string) => {
    const bridge = window.deckstage;
    if (!bridge) return;
    const owner = sessionRef.current;
    const prior = projectRef.current;
    const res = id ? await bridge.openLibraryProject(id) : await bridge.openProjectDialog();
    if (res.canceled || owner !== sessionRef.current || prior !== projectRef.current) return;
    if (res.error || !res.project || !res.binding) {
      setNoticeBanner(res.error ?? '打开项目失败');
      return;
    }
    if (viewMode === 'studio' && !(await preserveBeforeSwitch(owner, prior))) return;
    activate(res.project, res.binding);
    if (res.missingSources?.length) {
      const names = res.missingSources.map(m => m.fileName).join('、');
      setNoticeBanner('未找到源 PPT：' + names + '。请将其放到工程同目录或点击「热更新」重新关联');
    }
  }, [viewMode, preserveBeforeSwitch, activate]);

  const handleSaveProject = useCallback(async (copy = false) => {
    const bridge = window.deckstage;
    const owner = sessionRef.current;
    const target = projectRef.current;
    if (!bridge || owner.pending) return false;
    owner.pending = target;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    setOperation('saving');
    let failed = false;
    try {
      // 手存与自动保存共享顺序。新建库项先保留可供崩溃重试的草稿标识。
      if (copy) {
        // 恢复目录不可写时仍允许用户另选一处安全导出当前内容。
        await owner.writes;
      } else if (owner.confirmed !== target || !owner.binding) {
        await syncRecoverySnapshot(owner, target);
      } else {
        await owner.writes;
      }
      const binding = owner.binding;
      let saved: ProjectBinding | undefined;
      if (copy || (binding && !binding.libraryId)) {
        const result = await bridge.saveProject(target, copy ? null : binding?.filePath, copy ? undefined : binding);
        if (result.canceled) return false;
        if (result.error) throw Error(result.error);
        saved = result.binding;
      } else {
        const draft = owner.cursor ?? owner.original;
        const result = await bridge.saveProjectToLibrary(
          target, binding?.libraryId, binding, draft ? creationKey(draft) : owner.key
        );
        if (result.error) throw Error(result.error);
        saved = result.binding;
      }
      if (!saved || saved.projectId !== target.projectId) throw Error('保存回执与当前项目不符');
      owner.binding = saved;
      owner.confirmed = target;
      // 只收回本次保存对应的草稿。迟到回执不能修改新编辑会话。
      if (owner.draft === target || (copy && owner.draft)) await clearDraft(owner);
      if (sessionRef.current !== owner) return false;
      if (projectRef.current !== target) {
        await syncRecoverySnapshot(owner, projectRef.current);
        return false;
      }
      setNoticeBanner(copy ? '已另存为新副本：' + saved.filePath : null);
      return true;
    } catch (error) {
      failed = true;
      if (sessionRef.current === owner) {
        setNoticeBanner((owner.confirmed === target && owner.binding ? '请核对已存工程与草稿：' : '保存失败：') +
          String(error) + '。可在更多文件操作中另存新副本');
      }
      return false;
    } finally {
      owner.pending = undefined;
      if (sessionRef.current === owner) setOperation(failed ? 'error' : 'idle');
    }
  }, [syncRecoverySnapshot]);

  const discard = useCallback(async (item: RecoveryCandidate) => {
    try {
      if (!item.cursor) throw Error('恢复记录标识缺失');
      await window.deckstage!.clearRecovery(item.source, item.cursor);
    } catch (error) {
      setNoticeBanner('恢复记录未清除：' + String(error));
    } finally {
      await refreshRecovery();
    }
  }, [refreshRecovery]);

  const handleSaveRecoveryAsProject = useCallback(async (item: RecoveryCandidate) => {
    if (!window.deckstage || !item.cursor) return;
    const saved = await window.deckstage.saveProjectToLibrary(
      item.project, null, undefined, creationKey(item.cursor)
    );
    if (!saved.entry) {
      setNoticeBanner('草稿转存失败：' + saved.error);
      return;
    }
    setNoticeBanner('已将草稿保存为「' + saved.entry.name + '」');
    await discard(item);
    await refreshLibrary();
  }, [discard, refreshLibrary]);

  const handleOptimizeVideo = useCallback(
    async (assetId: string) => {
      if (!window.deckstage) return;
      setPublishing(true);
      setPublishStatus('正在生成同分辨率 H.264 副本，保留原声轨…');
      const res = await window.deckstage.optimizeVideo(project, assetId)
        .catch((error: Error) => ({ ok:false, error:/ENOENT/.test(error.message)
          ? '请安装含 ffmpeg 和 ffprobe 的 FFmpeg，配置 PATH 后重启。兼容素材的原生放映和网页导出不受影响。'
          : error.message } as Awaited<ReturnType<typeof window.deckstage.optimizeVideo>>))
        .finally(() => setPublishing(false));
      if (projectRef.current !== project) return;
      if (res.ok && res.optimizedPath && res.optimizedSha256) {
        if (!window.confirm('已生成同分辨率 H.264 副本。视频经过重新编码，画面可能有差异。是否选用此副本进行下次放映和发布？取消将保留当前设置。')) {
          setPublishStatus('未切换播放源，副本保存在 ' + res.optimizedPath);
          return;
        }
        const nextSources = { ...project.sources };
        for (const [sid, src] of Object.entries(nextSources)) {
          if (src.assets[assetId]) {
            nextSources[sid] = {
              ...src,
              assets: {
                ...src.assets,
                [assetId]: { ...src.assets[assetId], optimizedFilePath: res.optimizedPath, optimizedSha256: res.optimizedSha256,
                  optimizedSize: res.optimizedSize, optimizedQuickHash: res.optimizedQuickHash, optimizedProof: res.optimizedProof },
              },
            };
          }
        }
        const nextScenes = { ...project.scenes };
        for (const [scId, sc] of Object.entries(nextScenes)) {
          if (sc.mediaSlots.some((m) => m.assetId === assetId)) {
            nextScenes[scId] = {
              ...sc,
              mediaSlots: sc.mediaSlots.map((m) =>
                m.assetId === assetId ? { ...m, codecWarning: undefined } : m
              ),
            };
          }
        }
        commitProject({ ...project, sources: nextSources, scenes: nextScenes }, '按需优化视频');
        setPublishStatus('已选用副本，下次放映和发布时生效。原稿保持不变。');
      } else {
        setPublishStatus(`优化失败：${res.error ?? '未知错误'}`);
      }
    },
    [project, commitProject]
  );

  const handlePublishOfflineBundle = useCallback(async () => {
    if (!window.deckstage) return;
    setPublishing(true);
    setPublishStatus('正在打包离线演示目录与素材…');
    const res = await window.deckstage.publishOfflineBundle(project);
    setPublishing(false);
    if (res.canceled) {
      setPublishStatus(undefined);
    } else if (res.error) {
      setPublishStatus(`导出失败：${res.error}`);
    } else {
      setPublishStatus(`${res.summary} → ${res.outputPath}`);
    }
  }, [project]);

  const handlePublishWeb = useCallback(async (format:'html'|'directory'|'zip') => {
    if (!window.deckstage) return;
    setPublishing(true);
    setPublishStatus('正在核对可见页与原始素材，生成离线网页…');
    try {
      const res = format === 'html' ? await window.deckstage.publishLightHtml(project)
        : await window.deckstage.publishWebBundle(project,format);
      setPublishStatus(res.canceled ? undefined : res.error ? `导出失败：${res.error}` : `${res.summary} → ${res.outputPath}`);
    } catch (err) {
      setPublishStatus('网页导出失败，'+String(err));
    } finally { setPublishing(false); }
  }, [project]);

  const cancelStart = useCallback(() => {
    const request = starting.current;
    if (!request) return;
    starting.current = null;
    setCheckingPresentation(false);
    void window.deckstage?.cancelPresentationStart(request.id);
  }, []);

  useLayoutEffect(() => {
    const request = starting.current;
    if (request && (request.project !== project || request.session !== session || viewMode !== 'studio')) cancelStart();
  }, [project, session, viewMode, cancelStart]);

  const requestPresentation = useCallback(
    async (target: DeckProject, startSceneId?: string, resume?: RecoveryCandidate, pause?: boolean) => {
      if (!window.deckstage || starting.current) return;
      const request = { id: crypto.randomUUID(), project: target, session: sessionRef.current };
      starting.current = request;
      setCheckingPresentation(true);
      const prior = resume?.cursor;
      const binding = resume ? resume.binding : request.session.binding;
      const context = prior && !['legacy', 'root'].includes(prior.key)
        ? { key: prior.key, cursor: prior, binding }
        : { key: crypto.randomUUID(), binding };
      try {
        await window.deckstage.startPresentation(
          target, resume ? null : startSceneId ?? target.homeSceneId ?? target.mainOrder[0] ?? null,
          resume?.playbackSnapshot ?? null, resume ? pause : false, context, request.id
        );
      } catch (error) {
        if (starting.current === request) setNoticeBanner((resume ? '现场未恢复。' : '无法放映。') + String(error));
      } finally {
        if (starting.current === request) {
          starting.current = null;
          setCheckingPresentation(false);
        }
      }
    },
    []
  );

  if (!bootstrapped) {
    if (/[?&]role=(audience|show-offline|presenter)(&|$)/.test(location.search))
      return <div style={{position:'fixed', inset:0, background:'#000'}} />;
    return (
      <div
        className="ds-canvas"
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-secondary)',
          fontSize: 14,
        }}
      >
        正在初始化 DeckStage…
      </div>
    );
  }

  if (role === 'offline-check') {
    return (
      <main style={{ padding: 24, fontSize: 14, lineHeight: 1.6 }}>
        <strong>正在核对离线包</strong>
        <p>正在检查原稿、媒体索引和字体。</p>
        <button type="button" className="ds-btn" onClick={() => void window.deckstage?.cancelPresentationStart('offline')}>
          取消检查并退出
        </button>
      </main>
    );
  }

  if (role === 'audience' || role === 'show-offline' || role === 'presenter') {
    if (!liveProject || !liveState || !output)
      return <div style={{position:'fixed', inset:0, background:'#000'}} />;
    const presenter = role === 'presenter';
    const {live} = liveState;
    const dispatch = (cmd: PlaybackCommand) => {
      // 由创建此回调的现场提供标识，旧回调绝不借用新代次。
      const id = live ? {epoch:live.epoch, instanceId:live.instanceId} : {};
      void window.deckstage?.sendPlaybackCommand({...id, ...cmd});
    };
    const verify = () => void window.deckstage?.outputAction({type:'inspect', revision:output.revision});
    const exit = () => void window.deckstage?.stopPresentation();
    const owner = presenter || !output.dual;
    const privateScreen = output.verified || output.reason === 'sound';
    return <>
      {presenter ? privateScreen ? (
        <StageErrorBoundary label="放映控制" resetKey={liveState.currentMainSceneId ?? 'presenter'}>
          <PresenterView project={liveProject} state={liveState} penTool={penTool}
            onChangePenTool={tool => {setPenTool(tool); void window.deckstage?.setPenTool(tool);}}
            dispatch={dispatch} onExit={exit} onVerifyOutput={verify} mediaWarning={mediaWarning}/>
        </StageErrorBoundary>
      ) : (
        <SafeConsole state={liveState} dispatch={dispatch} verify={verify} exit={exit}/>
      ) : (
        <StageErrorBoundary publicOutput label="观众端舞台" resetKey={live?.instanceId ?? 'stage'}
          onStageFailure={() => { void window.deckstage?.outputAction({type:'render-failed'}); }}>
          <AudienceStage project={liveProject} state={liveState} penTool={penTool}
            gpuHardwareCompositing={gpuHardwareCompositing} dispatch={dispatch}
            onReportMediaStates={states => window.deckstage?.reportMediaStates(states)}
            onVerifyOutput={owner ? verify : undefined} onConfirmEnd={owner ? exit : undefined} />
          {output.pattern && <OutputPattern/>}
        </StageErrorBoundary>
      )}
      {owner && output.checking && <OutputCheck key={output.revision} info={output}/>}
    </>;
  }

  const exitModal = closeConfirmOpen ? (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        background: 'rgba(5, 5, 7, 0.72)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        className="ds-surface"
        data-theme={project.theme}
        style={{
          width: 420,
          padding: 22,
          borderRadius: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 600 }}>确认退出 DeckStage？</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          {viewMode === 'studio' && (dirty || Object.keys(project.scenes).length > 0)
            ? dirty || saveStatus !== 'saved'
              ? `当前项目「${project.name}」有未保存的编辑，是否保存后再退出？`
              : `当前项目「${project.name}」已保存，确认退出软件？`
            : '确认退出 DeckStage 项目库？'}
        </div>
        {closeError && (
          <div style={{ fontSize: 12, color: 'var(--series-6)', lineHeight: 1.5 }}>
            {closeError}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ds-btn"
            onClick={() => {
              setCloseError(null);
              setCloseConfirmOpen(false);
              void window.deckstage?.confirmClose('cancel');
            }}
          >
            取消
          </button>
          {viewMode === 'studio' && (dirty || Object.keys(project.scenes).length > 0) && (
            <button
              type="button"
              className="ds-btn ds-btn-primary"
              onClick={async () => {
                setCloseError(null);
                const ok = await handleSaveProject();
                if (!ok) {
                  setCloseError('保存未完成或已取消，已留在软件中');
                  return;
                }
                setCloseConfirmOpen(false);
                await window.deckstage?.confirmClose('quit');
              }}
            >
              退出并保存当前编辑
            </button>
          )}
          <button
            type="button"
            className={
              viewMode === 'studio' && (dirty || Object.keys(project.scenes).length > 0)
                ? 'ds-btn ds-btn-danger'
                : 'ds-btn ds-btn-primary'
            }
            onClick={() => {
              setCloseError(null);
              setCloseConfirmOpen(false);
              void window.deckstage?.confirmClose('quit');
            }}
          >
            直接退出
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // Project Library Launch View
  if (viewMode === 'library') {
    return (
      <>
        <ProjectLibraryView
          theme={project.theme}
          entries={libraryEntries}
          loading={libraryLoading}
          recoveryPrompt={recoveryPrompt}
          notice={noticeBanner}
          onToggleTheme={() => setHistory(prev => ({
            ...prev, present: { ...prev.present, theme: prev.present.theme === 'dark' ? 'light' : 'dark' },
          }))}
          onCreateNewFromPptx={() => void handleImportPptx(true)}
          onCreateBlank={handleCreateBlank}
          onOpenLocalProject={() => void handleOpenProject()}
          onOpenLibraryEntry={(id) => void handleOpenProject(id)}
          onDuplicateLibraryEntry={(id) => {
            void window.deckstage?.duplicateLibraryProject(id).then(result => {
              if (result.error) setNoticeBanner(result.error);
              return refreshLibrary();
            });
          }}
          onDeleteLibraryEntry={(id) => {
            void window.deckstage?.deleteLibraryProject(id).then(result => {
              if (result.error) setNoticeBanner(result.error);
              return refreshLibrary();
            });
          }}
          onResumeEditDraft={item => activate(item.project, item.binding, item)}
          onResumeLiveShow={(item, pause) => {
            if (!item.playbackSnapshot) return;
            activate(item.project, item.binding, item);
            void requestPresentation(item.project, undefined, item, pause);
          }}
          onSaveRecoveryAsProject={item => void handleSaveRecoveryAsProject(item)}
          onDiscardRecovery={item => void discard(item)}
          onDropFiles={(files) => void handleDropFiles(files)}
        />
        {exitModal}
      </>
    );
  }

  // Studio Workbench
  return (
    <>
      <StudioWorkbench
        key={session.id}
        onRehearsal={() => void window.deckstageRehearsal.open(project, session.binding?.filePath)
          .catch((error: unknown) => setNoticeBanner('未能进入彩排。' + String(error)))}
        project={project}
        saveStatus={saveStatus}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        importProgress={importProgress}
        publishing={publishing}
        publishStatus={publishStatus}
        updatePlan={pendingUpdate?.base === project ? pendingUpdate : null}
        onCommitProject={commitProject}
        onUndo={() => {
          setHistory(undoHistory);
          setOperation(prev => prev === 'error' ? 'idle' : prev);
        }}
        onRedo={() => {
          setHistory(redoHistory);
          setOperation(prev => prev === 'error' ? 'idle' : prev);
        }}
        onImportPptx={() => void handleImportPptx()}
        onImportPptxPath={(fp) => void handleImportPptxPath(fp)}
        onDropFiles={(files) => void handleDropFiles(files)}
        lastImportedSourceId={lastImportedSourceId}
        onConsumeLastImportedSource={() => setLastImportedSourceId(null)}
        noticeBanner={noticeBanner}
        onDismissNotice={() => setNoticeBanner(null)}
        onUpdateSourcePptx={(sid) => void handleUpdateSourcePptx(sid)}
        onApplySourceUpdate={handleApplySourceUpdate}
        onDismissSourceUpdate={dismissUpdate}
        onOpenProject={() => void handleOpenProject()}
        onSaveProject={() => void handleSaveProject()}
        onSaveCopy={() => void handleSaveProject(true)}
        onStartPresentation={(startId) => void requestPresentation(project, startId)}
        onReturnToLibrary={() => {
          cancelStart();
          void (async () => {
            if (!(await preserveBeforeSwitch(session, project))) return;
            setNoticeBanner(null);
            await Promise.all([refreshRecovery(), refreshLibrary()]);
            if (sessionRef.current === session && projectRef.current === project) {
              setViewMode('library');
            }
          })();
        }}
        onOptimizeVideo={(assetId) => void handleOptimizeVideo(assetId)}
        inspectDelivery={window.deckstage?.inspectDelivery}
        onPublishOfflineBundle={() => void handlePublishOfflineBundle()}
        onPublishLightHtml={() => void handlePublishWeb('html')}
        onPublishWebBundle={format => void handlePublishWeb(format)}
      />
      {checkingPresentation && (
        <div role="status" className="ds-elevated" style={{ position: 'fixed', top: 58, left: '50%',
          transform: 'translateX(-50%)', zIndex: 1000, display: 'flex', gap: 12, alignItems: 'center',
          padding: '10px 16px', borderRadius: 10, fontSize: 13 }}>
          正在核对原稿、媒体索引和字体…
          <button className="ds-btn" style={{ flexShrink: 0 }} type="button" onClick={cancelStart}>取消放映检查</button>
        </div>
      )}
      {exitModal}
    </>
  );
};
