import { contextBridge, ipcRenderer } from 'electron';
import type { RehearsalBridge, TrialView } from '../shared/rehearsal.js';

// 独立命名空间。预加载仅导入类型，沙箱内无需加载任何本地模块。
const rehearsal: RehearsalBridge = {
  open: (project, filePath) => ipcRenderer.invoke('rehearsal:open', project, filePath),
  read: () => ipcRenderer.invoke('rehearsal:read'),
  watch: fn => {
    const receive = (_: Electron.IpcRendererEvent, view: TrialView) => fn(view);
    ipcRenderer.on('rehearsal:view', receive);
    return () => ipcRenderer.removeListener('rehearsal:view', receive);
  },
  act: (epoch, action) => ipcRenderer.invoke('rehearsal:act', epoch, action),
  catalog: permission => ipcRenderer.invoke('rehearsal:catalog', permission),
  material: epoch => ipcRenderer.invoke('rehearsal:material', epoch),
};
contextBridge.exposeInMainWorld('deckstageRehearsal', rehearsal);
