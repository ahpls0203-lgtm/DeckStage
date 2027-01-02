import { registerRehearsal } from './rehearsal.js';
import { StandaloneRecovery } from './standalone-recovery.js';
import { VenueWindows } from './venue-windows.js';
import type { OutputAction } from '../shared/output.js';
import { confirmFonts, probeFonts } from './font-probe.js';
import fs from 'node:fs';
import { fileDigest, hasSourceEvidence, inspectDelivery, requireDelivery } from './delivery.js';
import { watchPresentationMedia } from './live-media.js';
import { randomUUID } from 'node:crypto';
import { assertBinding, readProjectFile, saveProjectFile } from './project-file.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen } from 'electron';
import { LocalAssetServer, MediaToolQueue, rebuildSourceIndex, quickFileHash } from '@deckstage/assets';
import { importPptxFile, type ImportPptxResult } from '@deckstage/pptx';
import { PlaybackEngine, type PlaybackCommand, type StagePlaybackState } from '@deckstage/playback';
import {
  DeckProjectSchema,
  buildSourceUpdatePlan,
  type DeckProject,
  type SourceRevision,
  type MediaPlaybackRecoveryState,
} from '@deckstage/project';
import {
  dehydrateMediaUrls,
  publishLightSingleHtml,
  publishWebBundle,
  publishOfflineBundleDir,
  rehydrateMediaUrls,
} from './publisher.js';
import { RecoveryStore } from './recovery-store.js';
import { LiveRecoveryCoordinator } from './live-recovery-coordinator.js';
import { LibraryStore } from './library-store.js';
import type {
  PresentationBootstrap,
  ProjectBinding,
  RecoveryContext,
  RecoveryCursor,
  RecoveryProjectPatch,
  WindowRole,
} from '../shared/ipc.js';

let assetServer: LocalAssetServer;
let pendingSource: { owner: number; source: SourceRevision } | undefined;
function releasePreview() {
  pendingSource = undefined;
  assetServer.setPreview();
}
let mediaQueue: MediaToolQueue;

let studioWin: BrowserWindow | null = null;
let venue: VenueWindows | undefined;
let rehearsal: ReturnType<typeof registerRehearsal> | undefined;
let standalone: StandaloneRecovery | undefined;
let stopping: Promise<import('../shared/ipc.js').RecoveryReceipt> | undefined;
let recordWarning = '';

// Authoritative presentation runtime state in Main process (syncs Audience + Presenter)
let activePresentationProject: DeckProject | null = null;
let stopMediaWatch: (() => void) | undefined;
let mediaWarning = '';
let supplyWarning = '';
let stageWarning = '';
let lastStartupCheckMs: number | undefined;
type MediaEvent = Extract<PlaybackCommand, { type: 'media-ended' | 'media-failed' | 'media-recovered' }>;
const playbackIssues = new Map<string, MediaEvent>();

// 只认当前观众页、当前实例和当前内页。过期事件不得撤销新错误或在讲者端留下旧提示。
function playingScene(event: MediaEvent) {
  const state = latestPlaybackState;
  if (!state || !activePresentationProject) return;
  if (event.runtimeInstanceId === 'main') {
    if (event.mediaRunId === state.currentMainSceneId && event.pageTransitionKey === state.mainTransitionKey) {
      return activePresentationProject.scenes[event.mediaRunId];
    }
    return;
  }
  const group = state.activeGroups.find(g => !g.closing && g.runtimeInstanceId === event.runtimeInstanceId);
  const item = group?.items.find(i => i.itemId === event.itemId && i.status === 'visible');
  if (item && item.mediaRunId === event.mediaRunId && item.pageTransitionKey === event.pageTransitionKey) {
    return activePresentationProject.scenes[item.sceneId];
  }
}

function notifyMediaIssues() {
  const messages = new Set<string>();
  if (supplyWarning) messages.add(supplyWarning);
  if (stageWarning) messages.add(stageWarning);
  if (recordWarning) messages.add(recordWarning);
  for (const [key, event] of playbackIssues) {
    const scene = playingScene(event);
    const slot = scene?.mediaSlots.find(s => s.slotId === event.mediaSlotId);
    if (!scene || !slot) {
      playbackIssues.delete(key);
      continue;
    }
    messages.add('第 ' + scene.identity.originalSlideNumber + ' 页「' + scene.title + '」图元 ' +
      (slot.objectId ?? slot.slotId) + ' 无法播放，请检查 ' + slot.partPath + '。');
  }
  const next = [...messages].join('\n');
  if (mediaWarning === next) return;
  mediaWarning = next;
  const operator = venue?.presenter;
  if (operator && !operator.isDestroyed()) operator.webContents.send('deckstage:media-warning', next);
}
let checkingStandalone = false;
let pendingStart: { controller: AbortController; id?: string; owner?: Electron.WebContents } | undefined;

function cancelPendingStart() {
  pendingStart?.controller.abort();
  pendingStart = undefined;
}
let activeEngine: PlaybackEngine | null = null;
let latestPlaybackState: StagePlaybackState | null = null;
let currentPenTool: 'none' | 'laser' | 'pen' = 'none';
let isOfflineShowMode = false;

const windowRoleMap = new WeakMap<Electron.WebContents, WindowRole>();

const appIcon = path.resolve(__dirname, '../brand/deckstage.png');

function getPreloadPath(): string {
  return path.resolve(__dirname, '../preload/index.cjs');
}

function getRendererEntry(): { isDev: boolean; target: string } {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    return { isDev: true, target: devUrl };
  }
  return { isDev: false, target: path.resolve(__dirname, '../renderer/index.html') };
}

let recoveryStore: RecoveryStore | null = null;
let libraryStore: LibraryStore | null = null;

function getRecoveryStore(): RecoveryStore {
  if (!recoveryStore) {
    recoveryStore = new RecoveryStore(app.getPath('userData'));
  }
  return recoveryStore;
}

function getLibraryStore(): LibraryStore {
  if (!libraryStore) {
    libraryStore = new LibraryStore(app.getPath('userData'));
  }
  return libraryStore;
}

function getPrefsFilePath(): string {
  return path.join(app.getPath('userData'), 'deckstage-prefs.json');
}

let currentThemePref: 'light' | 'dark' = 'light';

function loadThemePreference(): 'light' | 'dark' {
  try {
    const raw = fs.readFileSync(getPrefsFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as { theme?: string };
    if (parsed.theme === 'dark' || parsed.theme === 'light') {
      currentThemePref = parsed.theme;
      return parsed.theme;
    }
  } catch {
    // default to Porcelain light theme on first launch
  }
  currentThemePref = 'light';
  return 'light';
}

function applyNativeWindowTheme(theme: 'light' | 'dark'): void {
  currentThemePref = theme;
  nativeTheme.themeSource = theme;
  const bgColor = theme === 'dark' ? '#050507' : '#F7F7F8';
  if (studioWin && !studioWin.isDestroyed()) {
    studioWin.setBackgroundColor(bgColor);
  }
  const presenterWin = venue?.presenter;
  if (presenterWin && !presenterWin.isDestroyed()) {
    presenterWin.setBackgroundColor(bgColor);
  }
}

async function saveThemePreference(theme: 'light' | 'dark'): Promise<void> {
  applyNativeWindowTheme(theme);
  try {
    const p = getPrefsFilePath();
    const tmp = `${p}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ theme }, null, 2), 'utf8');
    await fsp.rename(tmp, p);
  } catch {
    // ignore pref write errors
  }
}

async function runPptxImportInWorker(
  filePath: string,
  sourceId: string | undefined,
  onProgress: (stage: string, pct: number) => void
): Promise<Pick<ImportPptxResult, 'source' | 'scenes' | 'css' | 'stats'>> {
  const packagedWorker = app.isPackaged
    ? path.join(process.resourcesPath, 'worker', 'import-worker.cjs')
    : '';
  const devWorker = path.resolve(__dirname, 'import-worker.cjs');
  const workerScript = packagedWorker && fs.existsSync(packagedWorker) ? packagedWorker : devWorker;
  const workerRes = !fs.existsSync(workerScript)
    ? await importPptxFile({ filePath, sourceId, onProgress })
    : await new Promise<Pick<ImportPptxResult, 'source' | 'scenes' | 'css' | 'stats'>>(
    (resolve, reject) => {
      const worker = new Worker(workerScript, {
        workerData: { filePath, sourceId },
      });
      let settled = false;
      worker.on('message', (msg: { type: string; stage?: string; pct?: number; result?: Pick<ImportPptxResult, 'source' | 'scenes' | 'css' | 'stats'>; error?: string }) => {
        if (msg.type === 'progress' && msg.stage !== undefined && msg.pct !== undefined) {
          onProgress(msg.stage, msg.pct);
        } else if (msg.type === 'done' && msg.result) {
          settled = true;
          resolve(msg.result);
        } else if (msg.type === 'error') {
          settled = true;
          reject(new Error(msg.error || '导入 PPTX 失败'));
        }
      });
      worker.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      worker.on('exit', (code) => {
        if (!settled && code !== 0) {
          settled = true;
          reject(new Error(`PPTX 导入工作线程异常退出 (code ${code})`));
        }
      });
    }
  );

  if (!sourceId) assetServer.registerAssets(filePath, workerRes.source.assets);
  const hydratedScenes = workerRes.scenes.map((sc) => ({
    ...sc,
    html: sc.html.replace(/deckstage-media:\/\/([^"'\s<>]+)/gi, (_m, encodedId: string) => {
      return assetServer.getMediaUrl(decodeURIComponent(encodedId));
    }),
  }));
  return {
    source: workerRes.source,
    scenes: hydratedScenes,
    css: workerRes.css,
    stats: workerRes.stats,
  };
}

function loadWindowContent(win: BrowserWindow, role: WindowRole): void {
  windowRoleMap.set(win.webContents, role);
  const entry = getRendererEntry();
  if (entry.isDev) {
    void win.loadURL(`${entry.target}?role=${role}`);
  } else {
    void win.loadFile(entry.target, { query: { role } });
  }
}

async function registerProjectAssets(
  project: DeckProject,
  baseDir?: string
): Promise<{
  project: DeckProject;
  missingSources: Array<{ sourceId: string; fileName: string; originalPath: string }>;
}> {
  const effectiveBaseDir = baseDir;
  const missingSources: Array<{ sourceId: string; fileName: string; originalPath: string }> = [];
  const nextSources: DeckProject['sources'] = { ...project.sources };
  for (const source of Object.values(project.sources)) {
    let src = source;
    let resolvedPptx =
      effectiveBaseDir && !path.isAbsolute(src.originalPath)
        ? path.resolve(effectiveBaseDir, src.originalPath)
        : src.originalPath;

    if (!fs.existsSync(resolvedPptx) && effectiveBaseDir) {
      const siblingCandidate = path.join(effectiveBaseDir, src.fileName);
      if (fs.existsSync(siblingCandidate)) {
        resolvedPptx = siblingCandidate;
      }
    }
    let available = fs.existsSync(resolvedPptx) && hasSourceEvidence(project, src);
    if (available && (src.packageHash || Object.keys(src.assets).length)) {
      try {
        // 旧格式只有条目 CRC。首次关联时逐流核验，补齐本次会话需要的摘要，不回写工程。
        // 新格式丢失凭据时已由 hasSourceEvidence 拦截，不能借旧稿兼容路径补签。
        const needsProof = !src.packageHash || Object.values(src.assets).some(asset => !asset.sha256);
        src = await rebuildSourceIndex(src, resolvedPptx, needsProof ? 'full' : 'quick');
      } catch {
        available = false;
      }
    }
    if (!available) {
      missingSources.push({
        sourceId: src.sourceId,
        fileName: src.fileName,
        originalPath: src.originalPath,
      });
    }

    const hydratedAssets: typeof src.assets = {};
    for (const [assetId, asset] of Object.entries(src.assets)) {
      const resolvedOpt =
        asset.optimizedFilePath && effectiveBaseDir && !path.isAbsolute(asset.optimizedFilePath)
          ? path.resolve(effectiveBaseDir, asset.optimizedFilePath)
          : asset.optimizedFilePath;
      hydratedAssets[assetId] = { ...asset, optimizedFilePath: resolvedOpt };
    }
    nextSources[src.sourceId] = {
      ...src,
      originalPath: resolvedPptx,
      assets: hydratedAssets,
    };
  }
  // 所有文件核对结束后再向本次进程注册，失效来源不能继续借用热缓存。
  const unavailable = new Set(missingSources.map(s => s.sourceId));
  for (const src of Object.values(nextSources)) {
    if (!unavailable.has(src.sourceId)) assetServer.registerAssets(src.originalPath, src.assets);
  }
  const updatedProject: DeckProject = { ...project, sources: nextSources };
  return {
    project: rehydrateMediaUrls(updatedProject, (assetId) => assetServer.getMediaUrl(assetId)),
    missingSources,
  };
}

const liveRecoveryCoordinator = new LiveRecoveryCoordinator({
  persist: async (portable, snapshot, context) => {
    const vault = standalone;
    if (vault) {
      const result = await vault.persist(snapshot);
      const warning = result.ok ? '' : (result.error || '无法更新现场记录，已保留上次完整现场。');
      if (standalone === vault && warning !== recordWarning) {
        recordWarning = warning;
        notifyMediaIssues();
      }
      return result;
    }
    const result = await getRecoveryStore().saveLiveSnapshot(portable, snapshot, context);
    if (context && result.ok) context.cursor = result.cursor;
    if (!result.ok && studioWin && !studioWin.isDestroyed()) {
      studioWin.webContents.send('deckstage:recovery-error',
        '「' + portable.name + '」现场保存失败，已保留上一次记录：' + result.error);
    }
    return result;
  },
  stateDebounceMs: 600,
  mediaIntervalMs: 1500,
  maxWaitMs: 1500,
});

function prewarmMainVideos(sceneId: string | null) {
  const p = activePresentationProject;
  if (!p || !sceneId) return;
  const i = p.mainOrder.indexOf(sceneId);
  const ids = i < 0 ? [sceneId] : [sceneId,p.mainOrder[i+1],p.mainOrder[i-1]];
  assetServer.prewarmVideos(ids.map(id => p.scenes[id]?.mediaSlots.filter(s => s.kind === 'video').map(s => s.assetId) ?? []));
}

function broadcastPlaybackState(state: StagePlaybackState): void {
  const audienceWin = venue?.audience, presenterWin = venue?.presenter;
  const previous = latestPlaybackState?.live;
  venue?.sync(state);
  if (latestPlaybackState?.currentMainSceneId !== state.currentMainSceneId) prewarmMainVideos(state.currentMainSceneId);
  latestPlaybackState = state;
  if (playbackIssues.size) notifyMediaIssues();
  if (audienceWin && !audienceWin.isDestroyed()) {
    audienceWin.webContents.send('deckstage:playback-state', state);
  }
  if (presenterWin && !presenterWin.isDestroyed()) {
    presenterWin.webContents.send('deckstage:playback-state', activeEngine?.getPresenterState() ?? state);
  }
  const cut = previous?.pending;
  // 定位、送出和返回只记录完成回执后的现场。保护动作仍先止音，不等待写盘。
  const committed = !!cut && !state.live?.pending && !state.live?.fault;
  const protectedNow = previous && previous.mode !== state.live?.mode && state.live?.mode !== 'live';
  liveRecoveryCoordinator.notifyPlaybackStateChanged(committed || !!protectedNow);
}

function broadcastPenTool(tool: 'none' | 'laser' | 'pen'): void {
  const audienceWin = venue?.audience, presenterWin = venue?.presenter;
  currentPenTool = tool;
  if (audienceWin && !audienceWin.isDestroyed()) {
    audienceWin.webContents.send('deckstage:pen-tool', tool);
  }
  if (presenterWin && !presenterWin.isDestroyed()) {
    presenterWin.webContents.send('deckstage:pen-tool', tool);
  }
}

/**
 * Destroy existing presentation windows & engine WITHOUT quitting the app.
 * Used before launching/relaunching a presentation session (critical for offline show mode!).
 */
function closePresentationWindowsOnly() {
  stopMediaWatch?.();
  stopMediaWatch = undefined;
  mediaWarning = stageWarning = supplyWarning = recordWarning = '';
  playbackIssues.clear();
  const receipt = liveRecoveryCoordinator.endSession();
  assetServer?.prewarmVideos([]);
  activeEngine?.destroy();
  activeEngine = null;
  latestPlaybackState = null;
  currentPenTool = 'none';

  const ending = venue;
  venue = undefined;
  ending?.dispose();
  activePresentationProject = null;
  return receipt;
}

/**
 * Explicitly stop the active presentation (and quit if launched in standalone offline show mode).
 */
function stopPresentationWindows(confirmed = false) {
  // 关闭最后一个原生窗时也会触发 window-all-closed，必须等本次写盘和清理做完才能退出。
  return stopping ??= Promise.resolve().then(() => finishPresentation(confirmed))
    .finally(() => { stopping = undefined; });
}

async function closeStandalone(vault = standalone) {
  if (!vault) return;
  try {
    await vault.close();
  } catch {
    // 占用标记可能已被移走。不能重试删除他人占用，也不能让末窗关闭后的退场中断。
    console.warn('未能释放本次离线放映的占用标记，已停止清理。');
  } finally {
    if (standalone === vault) standalone = undefined;
  }
}

async function finishPresentation(confirmed: boolean) {
  cancelPendingStart();
  const vault = standalone;
  const receipt = await closePresentationWindowsOnly();
  if (vault) {
    // 只有主动结束才作废这个包的记录。异常退出仅释放占用。
    if (confirmed) {
      const result = await vault.clear();
      if (!result.ok) {
        await dialog.showMessageBox({ type: 'warning', message: '放映已结束，未能清除这次记录。',
          detail: '下次打开时，请选择放弃并重新开始。', buttons: ['知道了'] });
      }
    }
    await closeStandalone(vault);
  } else if (confirmed && receipt.ok && receipt.cursor) {
    // 主动结束只清理这一次成功写完的现场，不碰草稿和其他场次。
    await getRecoveryStore().clearScope('live', receipt.cursor).catch(() => {
      studioWin?.webContents.send('deckstage:recovery-error', '现场已关闭，上次记录仍保留。');
    });
  }
  if (isOfflineShowMode) await quitAfterLastWindow();
  else if (!venue && !pendingStart && studioWin && !studioWin.isDestroyed() && studioWin.isFocusable()) studioWin.show();
  return receipt;
}

async function launchPresentationWindows(
  project: DeckProject,
  startSceneId?: string | null,
  restoreSnapshot?: import('@deckstage/project').RecoverySnapshot | null,
  pauseOnRestore?: boolean,
  context?: RecoveryContext,
  offlineBaseDir?: string,
  owner?: Electron.WebContents,
  id?: string,
  vault?: StandaloneRecovery
): Promise<{ ok: boolean; dualScreen: boolean }> {
  if (stopping || standalone || rehearsal?.active()) return { ok: false, dualScreen: false };
  cancelPendingStart();
  const request = { controller: new AbortController(), id, owner };
  pendingStart = request;
  const expired = () => pendingStart !== request || request.controller.signal.aborted || owner?.isDestroyed();
  const canceled = { ok: false, dualScreen: false };
  let pins: ReadonlyMap<string, string> = new Map();
  let checked: DeckProject;
  const start = performance.now();
  let checkMs = 0, dialogMs = 0;
  const ask = confirmFonts('放映', studioWin ?? undefined, !!offlineBaseDir);
  try {
    checked = await requireDelivery(DeckProjectSchema.parse(dehydrateMediaUrls(project)), {
      mode: 'quick', offline: !!offlineBaseDir, fontProbe: probeFonts, signal: request.controller.signal,
      confirmFonts: async warnings => {
        const opened = performance.now();
        try { return await ask(warnings); }
        finally { dialogMs += performance.now() - opened; }
      },
      onCheckedFiles: files => { pins = files; },
      baseDir: offlineBaseDir ?? (context?.binding ? path.dirname(context.binding.filePath) : undefined),
    });
    checkMs = performance.now() - start - dialogMs;
    // 必须在结束现场会话之前核对身份。等待旧场落盘时也可能收到更新的请求。
    if (expired()) return canceled;
    await closePresentationWindowsOnly();
    if (expired()) return canceled;
    if (vault) {
      const startup = await vault.start(async options => (await dialog.showMessageBox(options)).response);
      if (expired() || startup.cancelled) {
        await vault.close();
        return canceled;
      }
      restoreSnapshot = startup.snapshot;
      standalone = vault;
    }
  } catch (error) {
    if (expired()) return canceled;
    throw error;
  } finally {
    if (pendingStart === request) pendingStart = undefined;
  }
  lastStartupCheckMs = checkMs;
  for (const src of Object.values(checked.sources)) assetServer.registerAssets(src.originalPath, src.assets);
  activePresentationProject = rehydrateMediaUrls(checked, id => assetServer.getMediaUrl(id));
  const sessionEngine = new PlaybackEngine(activePresentationProject, {
    requireStageAck: true,
    onStateChange: (state) => broadcastPlaybackState(state),
  });
  activeEngine = sessionEngine;
  if (restoreSnapshot) {
    sessionEngine.dispatch({
      type: 'restore-snapshot',
      snapshot: restoreSnapshot,
      pauseOnRestore: true,
    });
  } else if (startSceneId && activePresentationProject.scenes[startSceneId]) {
    sessionEngine.dispatch({ type: 'nav-goto', sceneId: startSceneId });
  }
  latestPlaybackState = sessionEngine.getState();
  prewarmMainVideos(latestPlaybackState.currentMainSceneId);

  // 工作台和文件弹窗不能在断屏重排时顶到观众屏。
  if (studioWin && !studioWin.isDestroyed()) studioWin.hide();
  try {
    venue = new VenueWindows({
      icon: appIcon, preload: getPreloadPath(), offline: isOfflineShowMode,
      load: loadWindowContent, state: () => sessionEngine.getState(),
      send: command => { if (activeEngine === sessionEngine) sessionEngine.dispatch(command); },
      rebind: (before, after) => liveRecoveryCoordinator.replaceAudience(before, after),
      closing: () => isQuittingAfterLiveFlush,
      end: () => { if (activeEngine === sessionEngine) void stopPresentationWindows(true); },
      warn: () => { if (venue?.presenter) venue.presenter.webContents.send('deckstage:media-warning', mediaWarning); },
    });
  } catch (error) {
    await closePresentationWindowsOnly();
    await closeStandalone();
    studioWin?.show();
    throw error;
  }
  const dualScreen = venue.dual;
  const portableForSession = dehydrateMediaUrls(activePresentationProject);
  liveRecoveryCoordinator.beginSession({
    context: context ?? { key: randomUUID() },
    audienceSender: venue.audience.webContents,
    portableProject: portableForSession,
    exportSnapshot: (mediaStates) => sessionEngine.exportStableRecoverySnapshot(undefined, mediaStates),
    initialMediaStates: restoreSnapshot?.mediaStates,
  });

  stopMediaWatch = watchPresentationMedia(checked, pins, !!offlineBaseDir,
    src => assetServer.registerAssets(src.originalPath, src.assets), message => {
      if (activeEngine !== sessionEngine) return;
      supplyWarning = message;
      notifyMediaIssues();
      if (message && !venue?.blocked) {
        venue?.muteAudience();
        sessionEngine.dispatch({ type:'stage-protect', reason: '素材连接已中断，正在核对原文件。' });
      } else if (!message && latestPlaybackState?.live?.fault === '素材连接已中断，正在核对原文件。') {
        sessionEngine.dispatch({type: 'stage-clear-fault'});
      }
    });
  return { ok: true, dualScreen };
}

let allowStudioClose = false;

function createStudioWindow(): void {
  const initialTheme = loadThemePreference();
  const { width, height } = screen.getPrimaryDisplay().workArea;
  nativeTheme.themeSource = initialTheme;
  allowStudioClose = false;
  studioWin = new BrowserWindow({
    icon: appIcon,
    width: Math.min(1440, width),
    height: Math.min(900, height),
    minWidth: Math.min(960, width),
    minHeight: Math.min(640, height),
    backgroundColor: initialTheme === 'dark' ? '#050507' : '#F7F7F8',
    title: 'DeckStage — 空间分层 PPT 编排与离线放映平台',
    autoHideMenuBar: true,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  loadWindowContent(studioWin, 'studio');
  studioWin.on('close', (e) => {
    cancelPendingStart();
    if (!allowStudioClose && studioWin && !studioWin.isDestroyed()) {
      e.preventDefault();
      studioWin.webContents.send('deckstage:request-close');
    }
  });
  studioWin.on('closed', () => {
    cancelPendingStart();
    releasePreview();
    studioWin = null;
  });
}

function detectOfflineShowManifest(): { manifestPath: string; baseDir: string } | null {
  const runtime = path.dirname(process.execPath);
  // 离线启动器丢了清单也不能退入个人项目库或误开工作目录中的另一份稿件。
  if (path.basename(process.execPath).toLowerCase() === '开始放映.exe') {
    return { manifestPath: path.join(runtime, 'show', 'manifest.json'), baseDir: runtime };
  }
  const candidates = [runtime, process.cwd()];
  for (const dir of candidates) {
    const mp = path.join(dir, 'show', 'manifest.json');
    if (fs.existsSync(mp)) {
      return { manifestPath: mp, baseDir: dir };
    }
  }
  return null;
}

function detectGpuHardwareCompositing(): boolean {
  try {
    const status = app.getGPUFeatureStatus();
    const val = String(status?.gpu_compositing ?? '');
    if (val.startsWith('disabled') || val.startsWith('unavailable')) return false;
    return true;
  } catch {
    return true;
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('deckstage:get-bootstrap', (event): PresentationBootstrap => {
    const role = windowRoleMap.get(event.sender) ?? 'studio';
    return {
      role,
      startupCheckMs: role === 'studio' ? undefined : lastStartupCheckMs,
      output: role === 'studio' || role === 'offline-check' ? undefined : venue?.info(),
      mediaWarning: event.sender === venue?.presenter?.webContents ? mediaWarning : undefined,
      project: role === 'studio' ? null : activePresentationProject,
      state: role === 'studio' ? null : role === 'presenter' ? activeEngine?.getPresenterState() ?? null : latestPlaybackState,
      penTool: currentPenTool,
      isOfflineShowMode,
      gpuHardwareCompositing: detectGpuHardwareCompositing(),
      preferredTheme: currentThemePref,
    };
  });

  ipcMain.handle('deckstage:set-theme-preference', async (_event, theme: 'light' | 'dark') => {
    if (theme === 'dark' || theme === 'light') {
      await saveThemePreference(theme);
    }
  });

  const doImport = async (sender: Electron.WebContents, filePath: string) => {
    try {
      const res = await runPptxImportInWorker(filePath, undefined, (stage, pct) => {
        if (!sender.isDestroyed()) {
          sender.send('deckstage:import-progress', { stage, pct });
        }
      });
      return {
        source: res.source,
        scenes: res.scenes,
        css: res.css,
        stats: res.stats,
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };

  ipcMain.handle('deckstage:import-pptx-dialog', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const picked = await dialog.showOpenDialog(win ?? studioWin!, {
      title: '选择 PowerPoint 文稿 (.pptx)',
      properties: ['openFile'],
      filters: [{ name: 'PowerPoint 文稿', extensions: ['pptx'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { canceled: true };
    }
    return doImport(event.sender, picked.filePaths[0]);
  });

  ipcMain.handle('deckstage:import-pptx-path', async (event, filePath: string) => {
    return doImport(event.sender, filePath);
  });

  ipcMain.handle(
    'deckstage:prepare-source-update',
    async (event, project: DeckProject, sourceId: string) => {
      const picked = await dialog.showOpenDialog(studioWin!, {
        title: '选择新版 PowerPoint 文稿进行热更新',
        properties: ['openFile'],
        filters: [{ name: 'PowerPoint 文稿', extensions: ['pptx'] }],
      });
      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true };
      }
      try {
        const imported = await runPptxImportInWorker(picked.filePaths[0], sourceId, (stage, pct) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('deckstage:import-progress', { stage, pct });
          }
        });
        const prior = project.sources[sourceId];
        if (!prior || Object.values(prior.assets).some(a => !a.sha256)) {
          throw Error('旧源稿尚未核实，请先关联原件后重新打开工程。');
        }
        const plan = buildSourceUpdatePlan(project, sourceId, imported.scenes);
        if (event.sender.isDestroyed()) throw Error('编辑窗口已关闭');
        pendingSource = { owner: event.sender.id, source: imported.source };
        assetServer.setPreview(imported.source.originalPath, imported.source.assets);
        return {
          sourceId,
          fileName: imported.source.fileName,
          newSource: imported.source,
          newScenes: imported.scenes,
          newCss: imported.css,
          plan,
        };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  ipcMain.handle('deckstage:finish-source-update',
    async (event, revisionId: string, confirm: boolean, retained?: SourceRevision) => {
      const pending = pendingSource;
      if (!pending || event.sender.id !== pending.owner || pending.source.revisionId !== revisionId) {
        return { ok: false, error: '预览已失效，请重新选择源稿。' };
      }
      if (!confirm) {
        releasePreview();
        return { ok: true };
      }
      try {
        // 文件可能在弹窗期间被另存、替换。先核全量字节及两代偏移，再同步切换。
        const previous = retained ? await rebuildSourceIndex(retained) : undefined;
        const verified = await rebuildSourceIndex(pending.source);
        if (pendingSource !== pending || event.sender.isDestroyed()) throw Error('预览已取消或过期。');
        if (previous) assetServer.registerAssets(previous.originalPath, previous.assets);
        assetServer.registerAssets(verified.originalPath, verified.assets);
        releasePreview();
        return { ok: true };
      } catch (error) {
        if (pendingSource === pending) releasePreview();
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });

  ipcMain.handle('deckstage:open-project-dialog', async () => {
    const picked = await dialog.showOpenDialog(studioWin!, {
      title: '打开 DeckStage 工程',
      properties: ['openFile'],
      filters: [{ name: 'DeckStage 工程文件', extensions: ['deckstage', 'json'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { canceled: true };
    }
    try {
      const file = await fsp.realpath(picked.filePaths[0]);
      const library = getLibraryStore();
      // 从系统对话框选中库内工程时仍通过库事务提交，不能只替换单个文件。
      const owned = path.dirname(file) === library.getProjectsDir();
      const entry = owned ? (await library.readIndex()).find(row => row.filePath === file) : undefined;
      if (owned && !entry) throw Error('库内工程没有对应索引条目，请先检查项目库');
      const { project: parsed, binding } = entry
        ? await library.openProject(entry.id) : await readProjectFile(file);
      const { project: hydrated, missingSources } = await registerProjectAssets(parsed, path.dirname(binding.filePath));
      return { binding, filePath: binding.filePath, project: hydrated, missingSources };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    'deckstage:save-project',
    async (_event, project: DeckProject, existingPath?: string | null, binding?: ProjectBinding) => {
      let targetPath = existingPath ?? null;
      if (!targetPath) {
        const picked = await dialog.showSaveDialog(studioWin!, {
          title: '保存 DeckStage 工程',
          defaultPath: `${project.name || '未命名演示'}.deckstage`,
          filters: [{ name: 'DeckStage 工程文件', extensions: ['deckstage'] }],
        });
        if (picked.canceled || !picked.filePath) {
          return { canceled: true };
        }
        targetPath = picked.filePath;
      }

      try {
        if (await fsp.realpath(path.dirname(targetPath)) === getLibraryStore().getProjectsDir()) {
          throw Error('请在项目库外另存副本，库内工程须通过项目库保存');
        }
        const saved = await saveProjectFile(project, targetPath, binding);
        return { filePath: saved.filePath, binding: saved };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    }
  );

  ipcMain.handle(
    'deckstage:save-recovery',
    async (_event, project: DeckProject, lastMainSceneId: string | null, context?: RecoveryContext) => {
      const portable = dehydrateMediaUrls(project);
      return getRecoveryStore().saveBase(portable, lastMainSceneId, context);
    }
  );

  ipcMain.handle(
    'deckstage:save-recovery-delta',
    async (_event, patch: RecoveryProjectPatch, lastMainSceneId: string | null, context?: RecoveryContext) => {
      return getRecoveryStore().saveDelta(patch, lastMainSceneId, context);
    }
  );

  ipcMain.handle('deckstage:check-recovery', async () => {
    const res = await getRecoveryStore().checkRecovery();
    const warnings = res.warnings ?? [];
    const candidates = res.candidates ?? [];
    for (const candidate of candidates) {
      const binding = candidate.binding;
      if (binding) {
        try {
          if (binding.libraryId) {
            const { binding: current } = await getLibraryStore().openProject(binding.libraryId);
            if (current.filePath !== binding.filePath) throw Error('库条目已变化');
          }
          await assertBinding(binding, candidate.projectId, binding.filePath, binding.libraryId);
        } catch {
          candidate.binding = undefined;
          warnings.push('「' + candidate.projectName + '」的原工程已变化，只能另存新副本');
        }
      }
      candidate.project = (await registerProjectAssets(
        candidate.project, candidate.binding ? path.dirname(candidate.binding.filePath) : undefined
      )).project;
    }
    const primary = res.liveShow ?? res.editDraft;
    return { ...res, candidates, warnings, project: primary?.project };
  });

  ipcMain.handle('deckstage:clear-recovery', async (_event, scope: 'edit' | 'live', cursor: RecoveryCursor) => {
    if (!cursor || (scope !== 'edit' && scope !== 'live')) throw Error('请指定唯一恢复项');
    await getRecoveryStore().clearScope(scope, cursor);
  });

  ipcMain.handle('deckstage:confirm-close', async (_event, action: 'quit' | 'cancel') => {
    if (action === 'quit') {
      allowStudioClose = true;
      if (studioWin && !studioWin.isDestroyed()) {
        studioWin.close();
      }
    }
  });

  ipcMain.handle('deckstage:list-library-projects', async () => {
    return getLibraryStore().listProjects((sourcePath, assets, html) => {
      assetServer.registerAssets(sourcePath, assets);
      return html.replace(/deckstage-media:\/\/([^"'\s<>]+)/gi, (_m, encodedId: string) =>
        assetServer.getMediaUrl(decodeURIComponent(encodedId))
      );
    });
  });

  ipcMain.handle(
    'deckstage:save-project-to-library',
    async (_event, project: DeckProject, existingId?: string | null, binding?: ProjectBinding, creationKey?: string) => {
      return getLibraryStore().saveProject(project, existingId, binding, creationKey);
    }
  );

  ipcMain.handle('deckstage:open-library-project', async (_event, id: string) => {
    try {
      const { project: parsed, binding } = await getLibraryStore().openProject(id);
      const { project: hydrated, missingSources } = await registerProjectAssets(parsed, path.dirname(binding.filePath));
      return { id, binding, filePath: binding.filePath, project: hydrated, missingSources };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('deckstage:duplicate-library-project', async (_event, id: string) => {
    return getLibraryStore().duplicateProject(id);
  });

  ipcMain.handle('deckstage:delete-library-project', async (_event, id: string) => {
    return getLibraryStore().deleteProject(id);
  });

  ipcMain.handle('deckstage:optimize-video', async (_event, project: DeckProject, assetId: string) => {
    const reg = assetServer.getRegisteredAsset(assetId);
    const matches = Object.values(project.sources).filter(src => src.assets[assetId]);
    if (!reg || matches.length !== 1 || !reg.asset.mimeType.startsWith('video/') ||
        !reg.asset.sha256 || matches[0].assets[assetId].sha256 !== reg.asset.sha256) {
      return { ok: false, error: '无法唯一核实待优化的原视频，请重新打开工程。' };
    }
    try {
      const inputUrl = assetServer.getOriginalMediaUrl(assetId);
      const outPath = path.join(app.getPath('userData'), 'optimized', randomUUID() + '.mp4');
      const res = await mediaQueue.optimizeVideoForPlayback(
        inputUrl,
        outPath,
        reg.asset.uncompressedSize
      );
      const optimizedSha256 = await fileDigest(res.outputPath);
      const optimizedQuickHash = await quickFileHash(res.outputPath);
      if (assetServer.getRegisteredAsset(assetId) !== reg) {
        await fsp.rm(res.outputPath);
        throw Error('原视频已变化，请重新生成副本。');
      }
      const {width,height,audioTracks} = res.probe;
      return { ok: true, optimizedPath: res.outputPath, optimizedSha256, optimizedQuickHash, optimizedSize: res.optimizedSize,
        optimizedProof: {source:reg.asset.sha256,copy:optimizedSha256,width,height,audioTracks,videoCodec:'h264'} };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('deckstage:inspect-delivery', async (_event, project: DeckProject) => {
    const { sources: _sources, ...report } = await inspectDelivery(project, { fontProbe: probeFonts });
    return report;
  });

  ipcMain.handle('deckstage:publish-offline-bundle', async (_event, project: DeckProject) => {
    const picked = await dialog.showOpenDialog(studioWin!, {
      title: '选择输出位置（包含原 PPT、备注和未选素材，请先核对）',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { canceled: true };
    }
    try {
      const name = (project.name || 'DeckStage演示').replace(/[\\/:*?"<>|]/g, '_') + '-离线演示包';
      let targetDir = path.join(picked.filePaths[0], name);
      // 同一输出位置再次发布时选取新名称，不替换、枚举或清理上一版的内容。
      for (let n = 2; fs.existsSync(targetDir); n++) targetDir = path.join(picked.filePaths[0], name + '-' + n);
      const res = await publishOfflineBundleDir(project, targetDir, {
        execPath: process.execPath,
        isPackaged: app.isPackaged,
        fontProbe: probeFonts, confirmFonts: confirmFonts('导出', studioWin ?? undefined),
      });
      return { outputPath: res.outputDir, summary: res.summary };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('deckstage:publish-web', async (_event, project: DeckProject, format: 'directory'|'zip') => {
    try {
      const name = (project.name || 'DeckStage').replace(/[\\/:*?"<>|]/g, '_') + '-离线网页';
      let target: string;
      if (format === 'zip') {
        const picked = await dialog.showSaveDialog(studioWin!, {
          title: '导出离线网页 ZIP，接收方需完整解压',
          defaultPath: name+'.zip', filters: [{name:'离线网页 ZIP',extensions:['zip']}],
        });
        if (picked.canceled || !picked.filePath) return {canceled:true};
        target = picked.filePath;
      } else if (format === 'directory') {
        const picked = await dialog.showOpenDialog(studioWin!, {
          title: '选择离线网页目录的存放位置', properties: ['openDirectory','createDirectory'],
        });
        if (picked.canceled || !picked.filePaths.length) return {canceled:true};
        target = path.join(picked.filePaths[0],name);
        for (let n = 2; fs.existsSync(target); n++) target = path.join(picked.filePaths[0],name+'-'+n);
      } else throw Error('不支持的网页交付方式。');
      return await publishWebBundle(project,target,format,probeFonts,confirmFonts('导出', studioWin ?? undefined));
    } catch (error) {
      return {error:error instanceof Error ? error.message : String(error)};
    }
  });

  ipcMain.handle('deckstage:publish-light-html', async (_event, project: DeckProject) => {
    const picked = await dialog.showSaveDialog(studioWin!, {
      title: '导出轻单页 HTML',
      defaultPath: `${project.name || 'DeckStage演示'}.html`,
      filters: [{ name: 'HTML 单文件', extensions: ['html'] }],
    });
    if (picked.canceled || !picked.filePath) {
      return { canceled: true };
    }
    try {
      const res = await publishLightSingleHtml(project, picked.filePath, probeFonts, confirmFonts('导出', studioWin ?? undefined));
      return {
        outputPath: res.outputPath,
        summary: `已导出轻单页 HTML（${(res.sizeBytes / 1024).toFixed(1)} KB）。${res.summary}`,
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    'deckstage:start-presentation',
    async (
      event,
      project: DeckProject,
      startSceneId?: string | null,
      restoreSnapshot?: import('@deckstage/project').RecoverySnapshot | null,
      pauseOnRestore?: boolean,
      context?: RecoveryContext,
      id?: string
    ) => {
      if (event.sender !== studioWin?.webContents) return { ok: false, dualScreen: false };
      return launchPresentationWindows(project, startSceneId, restoreSnapshot, pauseOnRestore, context,
        undefined, event.sender, id);
    }
  );

  ipcMain.handle('deckstage:cancel-start', (event, id: string) => {
    if (checkingStandalone && windowRoleMap.get(event.sender) === 'offline-check') {
      cancelPendingStart();
      return;
    }
    if (pendingStart?.owner === event.sender && pendingStart.id === id) cancelPendingStart();
  });
  ipcMain.handle('deckstage:stop-presentation', event => {
    if (event.sender !== venue?.operator.webContents && event.sender !== studioWin?.webContents) return {ok:false};
    return stopPresentationWindows(event.sender === venue?.operator.webContents);
  });
  ipcMain.handle('deckstage:output', (event, action: OutputAction) => venue?.action(event.sender, action));

  ipcMain.handle('deckstage:playback-command', (event, cmd: PlaybackCommand) => {
    const audienceWin = venue?.audience;
    if (!venue || !activeEngine || !cmd || !audienceWin || audienceWin.isDestroyed()) return;
    const audience = event.sender === audienceWin.webContents;
    const presenter = event.sender === venue.presenter?.webContents;
    if (!audience && !presenter) return;
    const live = latestPlaybackState?.live;
    const report = ['stage-sample','stage-ready','stage-captured','stage-failed'].includes(cmd.type);
    if (report && (!audience || cmd.epoch !== live?.epoch || cmd.instanceId !== live?.instanceId)) return;
    if (['stage-protect','stage-clear-fault','restore-snapshot'].includes(cmd.type)) return;
    if ((cmd.type === 'stage-send' || cmd.type === 'stage-return') && !presenter) return;
    if (venue.blocked && !report && !['stage-black','stage-cancel-queue','media-failed','media-recovered'].includes(cmd.type)) return;
    if (supplyWarning && !report && !['stage-black','stage-hold','stage-cancel-queue','media-failed','media-recovered'].includes(cmd.type)) return;
    if (cmd.type === 'stage-black' || cmd.type === 'stage-hold') venue.muteAudience();
    if (cmd.type === 'stage-black') venue.closeCheck();
    if (cmd.type.startsWith('media-') && ((cmd.epoch !== undefined && cmd.epoch !== live?.epoch) ||
        (cmd.instanceId !== undefined && cmd.instanceId !== live?.instanceId))) return;
    if (cmd.type === 'stage-sample' || cmd.type === 'stage-captured' || cmd.type === 'stage-ready') {
      if (cmd.mediaStates) liveRecoveryCoordinator.reportMediaStates(event.sender, cmd.mediaStates);
    }
    if (cmd.type === 'media-ended' || cmd.type === 'media-failed' || cmd.type === 'media-recovered') {
      if (!audienceWin || audienceWin.isDestroyed() || event.sender !== audienceWin.webContents ||
        !cmd.mediaRunId || !Number.isInteger(cmd.pageTransitionKey)) return;
      if (cmd.type !== 'media-ended') {
        if (!playingScene(cmd)?.mediaSlots.some(s => s.slotId === cmd.mediaSlotId)) return;
        const key = JSON.stringify([cmd.runtimeInstanceId, cmd.itemId, cmd.mediaRunId, cmd.pageTransitionKey, cmd.mediaSlotId]);
        if (cmd.type === 'media-failed') playbackIssues.set(key, cmd);
        else playbackIssues.delete(key);
        notifyMediaIssues();
        if (cmd.type === 'media-failed' && live && !venue.blocked) {
          venue.muteAudience();
          activeEngine.dispatch({type:'stage-failed', epoch:live.epoch, instanceId:live.instanceId, reason:'媒体未就绪，请核对后重试。'});
        }
        if (cmd.runtimeInstanceId === 'main') return;
      }
    }
    activeEngine.dispatch(cmd);
    if (cmd.type === 'stage-failed' && latestPlaybackState?.live?.retryable) {
      stageWarning = latestPlaybackState.live.fault ?? '';
      notifyMediaIssues();
    }
    if (cmd.type === 'stage-ready' && live?.pending && !latestPlaybackState?.live?.fault) {
      stageWarning = '';
      playbackIssues.clear();
      notifyMediaIssues();
    }
    if ((cmd.type === 'stage-black' || cmd.type === 'stage-hold') && latestPlaybackState) venue.sync(latestPlaybackState);
  });

  ipcMain.on(
    'deckstage:report-media-states',
    (event, states: Record<string, MediaPlaybackRecoveryState>) => {
      liveRecoveryCoordinator.reportMediaStates(event.sender, states);
    }
  );

  ipcMain.handle('deckstage:set-pen-tool', async (event, tool: 'none' | 'laser' | 'pen') => {
    if (event.sender !== venue?.presenter?.webContents || venue.blocked ||
        latestPlaybackState?.live?.mode !== 'live' || latestPlaybackState.live.pending) return;
    broadcastPenTool(tool);
  });
}

async function bootstrap(): Promise<void> {
  const cacheDir = path.join(app.getPath('userData'), 'asset-cache');
  assetServer = new LocalAssetServer(cacheDir);
  await assetServer.start();
  mediaQueue = new MediaToolQueue(
    app.isPackaged ? path.join(process.resourcesPath, 'bin') : undefined
  );

  registerIpcHandlers();
  rehearsal = registerRehearsal({
    assetServer, appIcon, getPreloadPath, loadWindowContent, detectGpuHardwareCompositing,
    studio: () => studioWin,
    busy: () => !!(pendingStart || venue || activeEngine || stopping || standalone),
  });

  // Check if launched inside an Offline Show Bundle directory (show/manifest.json next to exe)
  const offlineManifest = detectOfflineShowManifest();
  let progress: BrowserWindow | undefined;
  if (offlineManifest) {
    // 独立包没有工作台。长检查只在主屏提示，未通过前不创建观众窗或现场恢复记录。
    const waiting = setTimeout(() => {
      if (!pendingStart) return;
      progress = new BrowserWindow({
        icon: appIcon,
        width: 490, height: 210, title: '离线包检查', autoHideMenuBar: true, resizable: false,
        webPreferences: { preload: getPreloadPath(), sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      progress.webContents.setAudioMuted(true);
      progress.on('close', event => {
        // 等待检查页和本次解压缓存退场，再随启动结果销毁窗口。
        event.preventDefault();
        cancelPendingStart();
      });
      loadWindowContent(progress, 'offline-check');
    }, 1200);
    try {
      const raw = await fsp.readFile(offlineManifest.manifestPath, 'utf8');
      const parsed = DeckProjectSchema.parse(JSON.parse(raw));
      isOfflineShowMode = true;
      if (process.argv.includes('--rehearsal')) {
        rehearsal.openOffline(parsed, offlineManifest.baseDir);
        return;
      }
      checkingStandalone = true;
      const result = await launchPresentationWindows(parsed, parsed.homeSceneId ?? parsed.mainOrder[0] ?? null,
        undefined, undefined, undefined, offlineManifest.baseDir, undefined, undefined,
        new StandaloneRecovery(app.getPath('userData'), offlineManifest.manifestPath, raw, parsed));
      checkingStandalone = false;
      if (progress && !progress.isDestroyed()) progress.destroy();
      if (!result.ok) app.quit();
      return;
    } catch {
      // 包可能在已接投影的单屏直接启动。公共错误只给无稿件信息的处理路径。
      clearTimeout(waiting);
      checkingStandalone = true;
      await closeStandalone();
      if (progress && !progress.isDestroyed()) progress.destroy();
      await dialog.showMessageBox({
        type: 'warning', title: '离线放映', message: '未能开始放映',
        detail: '请核对字体确认和演示包的完整性，必要时重新复制整包。', buttons: ['关闭'],
      });
      checkingStandalone = false;
      app.quit();
      return;
    } finally {
      checkingStandalone = false;
      clearTimeout(waiting);
    }
  }

  // 同一用户资料只允许一个编辑进程。独立离线放映在上方已单独启动。
  if (!app.requestSingleInstanceLock()) {
    await assetServer.stop();
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (venue || rehearsal?.active() || pendingStart || stopping) return;
    if (studioWin?.isMinimized()) studioWin.restore();
    studioWin?.focus();
  });
  createStudioWindow();
}

app.whenReady().then(() => {
  void bootstrap();
});

let isQuittingAfterLiveFlush = false;
let lastWindowQuit: 'idle' | 'draining' | 'ready' = 'idle';
app.on('before-quit', (event) => {
  if (lastWindowQuit === 'ready') return;
  // 用户再次请求退出时，不能越过本次现场写盘或媒体收尾。
  if (lastWindowQuit === 'draining' || (stopping && !studioWin)) {
    event.preventDefault();
    return;
  }
  if (venue && !stopping && !isQuittingAfterLiveFlush) {
    // 系统菜单发来的退出请求同样需要确认，取消不影响音视频或媒体巡检。
    event.preventDefault();
    venue.requestEnd();
    return;
  }
  cancelPendingStart();
  stopMediaWatch?.();
  if (checkingStandalone) {
    event.preventDefault();
    return;
  }
  if (isQuittingAfterLiveFlush) return;
  if (liveRecoveryCoordinator.getActiveSessionId() !== null) {
    event.preventDefault();
    isQuittingAfterLiveFlush = true;
    void liveRecoveryCoordinator.endSession().finally(async () => {
      await closeStandalone();
      app.quit();
    });
  }
});

async function quitAfterLastWindow({ closeSession = false } = {}) {
  if (lastWindowQuit !== 'idle') return;
  lastWindowQuit = 'draining';
  // 普通关窗仍由这里结束会话。已走放映结束流程的调用方已经完成保存和清档。
  if (closeSession) {
    await liveRecoveryCoordinator.endSession().finally(() => closeStandalone())
      .catch(error => console.error('退出时现场记录收尾异常', error));
  }
  try {
    await assetServer?.stop({ appExit: true });
  } catch (error) {
    console.error('退出时媒体服务收尾异常', error);
  }
  lastWindowQuit = 'ready';
  app.quit();
}

app.on('window-all-closed', () => {
  if (lastWindowQuit !== 'idle' || isQuittingAfterLiveFlush || rehearsal?.active()) return;
  if (stopping) {
    // 现场还在写盘时，工作台也可能已确认退出。末窗事件不会重发，只接续这一次收尾。
    if (isOfflineShowMode || studioWin || !allowStudioClose) return;
    allowStudioClose = false;
    const finish = () => {
      if (!studioWin && !venue && !pendingStart && !stopping && !rehearsal?.active() &&
          !isQuittingAfterLiveFlush && BrowserWindow.getAllWindows().length === 0) void quitAfterLastWindow();
    };
    void stopping.then(finish, finish);
    return;
  }
  if (checkingStandalone) {
    cancelPendingStart();
    return;
  }
  void quitAfterLastWindow({ closeSession: true });
});
