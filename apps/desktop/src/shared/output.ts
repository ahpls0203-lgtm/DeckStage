// 窗口重建后仅凭本次枚举结果认屏，系统分配的 id 不能跨接线保存。
export interface OutputDisplay {
  id: number;
  primary: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  hz?: number;
}
export interface OutputInfo {
  revision: number;
  screens: OutputDisplay[];
  selected: number;
  dual: boolean;
  verified: boolean;
  checking: boolean;
  pattern: boolean;
  shielded?: boolean;
  reason?: 'layout' | 'sound' | 'renderer' | 'selection';
}
export type OutputAction =
  | { type: 'inspect' | 'cancel' | 'confirm'; revision: number }
  | { type: 'identify'; displayId: number; revision: number }
  | { type: 'device-change' | 'render-failed' | 'mounted' }
  | { type: 'device-probe' | 'device-stable'; token: number }
  | { type: 'covered'; revision: number; epoch: number; instanceId: string };

// 只在观众进程内比对，不通过 IPC 或存档传递声卡信息。枚举中的首个输出为默认端点。
// 无权限时的空结果、匿名 default 及无法关联到实体输出的别名都不能作为“未变化”的证据。
export function audioRouteKey(devices: ReadonlyArray<Pick<MediaDeviceInfo, 'deviceId'|'groupId'|'kind'|'label'>>) {
  const outputs = devices.filter(d => d.kind === 'audiooutput');
  const first = outputs[0];
  if (!first?.deviceId) return;
  const physical = outputs.filter(d => d.deviceId && !['default','communications'].includes(d.deviceId));
  const endpoint = first.deviceId === 'default'
    ? physical.filter(d => first.groupId && d.groupId === first.groupId)
    : physical.filter(d => d.deviceId === first.deviceId);
  if (endpoint.length !== 1 || outputs.some(d => !d.deviceId)) return;
  return JSON.stringify([endpoint[0].deviceId, outputs.map(d => JSON.stringify([d.deviceId, d.groupId, d.label])).sort()]);
}

export function describeOutput(d: Electron.Display, primary: Electron.Display): OutputDisplay {
  return {
    id: d.id, primary: d.id === primary.id, x: d.bounds.x, y: d.bounds.y,
    width: Math.round(d.bounds.width * d.scaleFactor),
    height: Math.round(d.bounds.height * d.scaleFactor),
    scale: d.scaleFactor, hz: d.displayFrequency > 0 ? d.displayFrequency : undefined,
  };
}
export function separateDisplays(a: Electron.Display, b: Electron.Display): boolean {
  const p = a.bounds, q = b.bounds;
  return a.id !== b.id && [p.width, p.height, q.width, q.height].every(n => Number.isFinite(n) && n > 0)
    && (q.x >= p.x + p.width || p.x >= q.x + q.width || q.y >= p.y + p.height || p.y >= q.y + q.height);
}

export function insideDisplay(bounds: Electron.Rectangle, screen: Electron.Rectangle) {
  return bounds.width > 0 && bounds.height > 0 && bounds.x >= screen.x && bounds.y >= screen.y &&
    bounds.x + bounds.width <= screen.x + screen.width && bounds.y + bounds.height <= screen.y + screen.height;
}

// 存在重叠或重复标识时，即使另一块屏看起来独立也不能暴露操作界面。
export function hasPrivateScreen(primary: Electron.Display, screens: Electron.Display[]) {
  // Electron 将暂时未取得编号和统一桌面分别标为 -1 和 -10，不能用来认定独立的操作屏。
  return screens.length > 1 && screens.some(d => outputKey(d) === outputKey(primary))
    && screens.every(d => Number.isSafeInteger(d.id) && d.id !== -1 && d.id !== -10 &&
      Number.isFinite(d.bounds.x) && Number.isFinite(d.bounds.y) && Number.isFinite(d.scaleFactor) && d.scaleFactor > 0)
    && screens.every((d, i) => screens.slice(0, i).every(prev => separateDisplays(prev, d)));
}
export function outputKey(d: Electron.Display) {
  const { x, y, width, height } = d.bounds;
  return [d.id, x, y, width, height, d.scaleFactor, d.rotation, d.displayFrequency].join('/');
}
