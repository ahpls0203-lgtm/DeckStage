import { afterEach, expect, it, vi } from 'vitest';
import '../apps/desktop/src/preload/index.js';

const bridge = vi.hoisted(() => ({ contextBridge: { exposeInMainWorld: vi.fn() }, ipcRenderer: { invoke: vi.fn() } }));
vi.mock('../apps/desktop/node_modules/electron/index.js', () => bridge);
afterEach(() => { vi.unstubAllGlobals(); });

it('仅为可见工作台首场的可发声媒体做准备，设备查询不影响放映和取消', () => {
  const api = bridge.contextBridge.exposeInMainWorld.mock.calls.find(([key]) => key === 'deckstage')![1];
  const request = Promise.resolve({ ok: false, dualScreen: false });
  bridge.ipcRenderer.invoke.mockReturnValue(request);
  const scan = vi.fn(() => new Promise(() => {}));
  const doc = { visibilityState: 'hidden', readyState: 'complete', defaultView: {} };
  vi.stubGlobal('document', doc).stubGlobal('location', { search: '?role=studio' });
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: scan } });
  const slot = { assetId: 'clip', slotId: 'item', kind: 'video', partPath: 'a.mp4', autoPlay: true, muted: false, volume: 1 };
  const scene = { sourceId: 'ppt', mediaSlots: [slot], mediaSound: { item: { volume: 1 } } };
  const asset = { assetId: 'clip', partPath: slot.partPath, uncompressedSize: 10, mimeType: 'video/mp4' };
  const project = { homeSceneId: 'main', scenes: { main: scene }, sources: { ppt: { originalPath: 'a.pptx', assets: { clip: asset } } } };
  const start = () => expect(api.startPresentation(project)).toBe(request);
  start();
  doc.visibilityState = 'visible';
  scene.mediaSound.item.volume = 0;
  start();
  scene.mediaSound.item.volume = 1;
  api.startPresentation(project, null, { currentMainSceneId: 'main' });
  expect(scan).not.toHaveBeenCalled();
  start();
  expect(api.cancelPresentationStart('stop')).toBe(request);
  expect(bridge.ipcRenderer.invoke).toHaveBeenLastCalledWith('deckstage:cancel-start', 'stop');
  scan.mockRejectedValueOnce(Error('拒绝')).mockImplementationOnce(() => { throw Error('关闭'); });
  start(); start();
  vi.stubGlobal('navigator', {});
  start();
  expect(scan).toHaveBeenCalledTimes(3);
});
