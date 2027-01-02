import './rehearsal.js';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DeckStageBridge } from '../shared/ipc.js';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';

const api: DeckStageBridge = {
  getWindowBootstrap: () => ipcRenderer.invoke('deckstage:get-bootstrap'),
  outputAction: action => ipcRenderer.invoke('deckstage:output', action),
  onOutputChange: cb => {
    const handler = (_e: Electron.IpcRendererEvent, state: Parameters<typeof cb>[0]) => cb(state);
    ipcRenderer.on('deckstage:output-change', handler);
    return () => ipcRenderer.removeListener('deckstage:output-change', handler);
  },
  onRequestEnd: cb => {
    const handler = () => cb();
    ipcRenderer.on('deckstage:request-end', handler);
    return () => ipcRenderer.removeListener('deckstage:request-end', handler);
  },
  setThemePreference: (theme: 'light' | 'dark') =>
    ipcRenderer.invoke('deckstage:set-theme-preference', theme),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  importPptxDialog: () => ipcRenderer.invoke('deckstage:import-pptx-dialog'),
  importPptxPath: (filePath: string) => ipcRenderer.invoke('deckstage:import-pptx-path', filePath),
  finishSourceUpdate: (revisionId, confirm, retained) =>
    ipcRenderer.invoke('deckstage:finish-source-update', revisionId, confirm, retained),
  prepareSourceUpdate: (project, sourceId) =>
    ipcRenderer.invoke('deckstage:prepare-source-update', project, sourceId),
  openProjectDialog: () => ipcRenderer.invoke('deckstage:open-project-dialog'),
  saveProject: (project, filePath, binding) => ipcRenderer.invoke('deckstage:save-project', project, filePath, binding),
  listLibraryProjects: () => ipcRenderer.invoke('deckstage:list-library-projects'),
  saveProjectToLibrary: (project, existingId, binding, creationKey) =>
    ipcRenderer.invoke('deckstage:save-project-to-library', project, existingId, binding, creationKey),
  openLibraryProject: (id) => ipcRenderer.invoke('deckstage:open-library-project', id),
  duplicateLibraryProject: (id) => ipcRenderer.invoke('deckstage:duplicate-library-project', id),
  deleteLibraryProject: (id) => ipcRenderer.invoke('deckstage:delete-library-project', id),
  onRequestClose: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('deckstage:request-close', handler);
    return () => ipcRenderer.removeListener('deckstage:request-close', handler);
  },
  confirmClose: (action: 'quit' | 'cancel') =>
    ipcRenderer.invoke('deckstage:confirm-close', action),
  saveRecoverySnapshot: (project, lastMainSceneId, context) =>
    ipcRenderer.invoke('deckstage:save-recovery', project, lastMainSceneId, context),
  saveRecoveryDelta: (patch, lastMainSceneId, context) =>
    ipcRenderer.invoke('deckstage:save-recovery-delta', patch, lastMainSceneId, context),
  checkRecovery: () => ipcRenderer.invoke('deckstage:check-recovery'),
  clearRecovery: (scope, cursor) => ipcRenderer.invoke('deckstage:clear-recovery', scope, cursor),
  optimizeVideo: (project, assetId) =>
    ipcRenderer.invoke('deckstage:optimize-video', project, assetId),
  inspectDelivery: (project) => ipcRenderer.invoke('deckstage:inspect-delivery', project),
  publishOfflineBundle: (project) => ipcRenderer.invoke('deckstage:publish-offline-bundle', project),
  publishLightHtml: (project) => ipcRenderer.invoke('deckstage:publish-light-html', project),
  publishWebBundle: (project, format) => ipcRenderer.invoke('deckstage:publish-web', project, format),
  startPresentation: (project, startSceneId, restoreSnapshot, pauseOnRestore, context, requestId) => {
    const request = ipcRenderer.invoke('deckstage:start-presentation', project, startSceneId, restoreSnapshot,
      pauseOnRestore, context, requestId);
    try {
      // 工作台转隐前并行唤起声音服务。恢复现场须等人工放行，不在这里预取。
      if (restoreSnapshot || document.visibilityState !== 'visible' || document.readyState === 'loading' ||
          !document.defaultView || new URLSearchParams(location.search).get('role') !== 'studio') return request;
      const id = startSceneId ?? project.homeSceneId ?? project.mainOrder[0];
      const scene = project.scenes[id];
      const source = scene && project.sources[scene.sourceId];
      if (source?.originalPath && scene.mediaSlots.some(slot => {
        const sound = scene.mediaSound?.[slot.slotId];
        const asset = source.assets[slot.assetId];
        return slot.autoPlay && !(sound?.muted ?? slot.muted) && (sound?.volume ?? slot.volume) > 0 &&
          asset?.assetId === slot.assetId && asset.partPath === slot.partPath && asset.uncompressedSize > 0 &&
          asset.mimeType.startsWith(slot.kind + '/') && (!slot.codecWarning || asset.optimizedFilePath) &&
          asset.optimizedProof?.audioTracks !== 0;
      })) {
        // 不读取设备详情，不等待返回。观众窗仍独立检查当前输出和设备变化。
        void navigator.mediaDevices?.enumerateDevices?.().catch(() => undefined);
      }
    } catch { /* 页面关闭或系统拒绝时，沿用已发出的放映请求及其取消路径。 */ }
    return request;
  },
  cancelPresentationStart: requestId => ipcRenderer.invoke('deckstage:cancel-start', requestId),
  onRecoveryError: cb => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => cb(message);
    ipcRenderer.on('deckstage:recovery-error', handler);
    return () => ipcRenderer.removeListener('deckstage:recovery-error', handler);
  },
  stopPresentation: () => ipcRenderer.invoke('deckstage:stop-presentation'),
  sendPlaybackCommand: (cmd: PlaybackCommand) =>
    ipcRenderer.invoke('deckstage:playback-command', cmd),
  reportMediaStates: (states) => ipcRenderer.send('deckstage:report-media-states', states),
  setPenTool: (tool: 'none' | 'laser' | 'pen') => ipcRenderer.invoke('deckstage:set-pen-tool', tool),
  onMediaWarning: cb => {
    const handler = (_event: Electron.IpcRendererEvent, message: string) => cb(message);
    ipcRenderer.on('deckstage:media-warning', handler);
    return () => ipcRenderer.removeListener('deckstage:media-warning', handler);
  },
  onPlaybackState: (cb: (state: StagePlaybackState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: StagePlaybackState) => cb(state);
    ipcRenderer.on('deckstage:playback-state', handler);
    return () => ipcRenderer.removeListener('deckstage:playback-state', handler);
  },
  onPenToolChange: (cb: (tool: 'none' | 'laser' | 'pen') => void) => {
    const handler = (_event: Electron.IpcRendererEvent, tool: 'none' | 'laser' | 'pen') => cb(tool);
    ipcRenderer.on('deckstage:pen-tool', handler);
    return () => ipcRenderer.removeListener('deckstage:pen-tool', handler);
  },
  onImportProgress: (cb: (progress: { stage: string; pct: number }) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      progress: { stage: string; pct: number }
    ) => cb(progress);
    ipcRenderer.on('deckstage:import-progress', handler);
    return () => ipcRenderer.removeListener('deckstage:import-progress', handler);
  },
};

contextBridge.exposeInMainWorld('deckstage', api);
