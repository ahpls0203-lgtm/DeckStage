import path from 'node:path';
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import type { LocalAssetServer } from '@deckstage/assets';
import { DeckProjectSchema, getPopupItemPages, type DeckProject } from '@deckstage/project';
import { describeOutput, hasPrivateScreen, insideDisplay, outputKey } from '../shared/output.js';
import { trialRoutes, type TrialRoute } from '../shared/rehearsal-plan.js';
import type { RehearsalRole, TrialAction, TrialCatalog, TrialConsole, TrialMaterial, TrialView } from '../shared/rehearsal.js';
import { fileStamp, inspectDelivery } from './delivery.js';
import { probeFonts } from './font-probe.js';
import { dehydrateMediaUrls, rehydrateMediaUrls } from './publisher.js';

interface Host {
  assetServer: LocalAssetServer;
  appIcon: string;
  getPreloadPath(): string;
  loadWindowContent(win: BrowserWindow, role: RehearsalRole): void;
  detectGpuHardwareCompositing(): boolean;
  studio(): BrowserWindow | null;
  busy(): boolean;
}

const alive = (win?: BrowserWindow | null): win is BrowserWindow => !!win && !win.isDestroyed();
// 每轮只交给观众端选中的主页面和对应联动所需的内页，避免反复跨进程序列化整份原稿。
function sampleProject(project: DeckProject, route: TrialRoute): DeckProject {
  const scenes: DeckProject['scenes'] = {}, hotspots: DeckProject['hotspots'] = {};
  const sourceStyles: Record<string, string> = {}, popupGroups: DeckProject['popupGroups'] = {};
  const ids = new Set([route.sceneId]);
  for (const { hotspotId } of route.steps) {
    const hs = project.hotspots[hotspotId];
    if (hs.action.type !== 'popup-group') continue;
    hotspots[hotspotId] = hs;
    const group = project.popupGroups[hs.action.groupId];
    popupGroups[group.groupId] = group;
    for (const item of group.items) for (const page of getPopupItemPages(item)) ids.add(page.sceneId);
  }
  for (const id of ids) {
    const scene = project.scenes[id];
    if (!scene) continue;
    scenes[id] = { ...scene, diagnostics: [], thumbnailDataUrl: undefined };
    const css = project.sourceStyles?.[scene.sourceId];
    if (css) sourceStyles[scene.sourceId] = css;
  }
  return { ...project, sources: {}, sourceStyles, scenes, hotspots, popupGroups, homeSceneId: route.sceneId,
    mainOrder: [route.sceneId], recoverySnapshot: undefined };
}

class Rehearsal {
  private console?: BrowserWindow;
  private output?: BrowserWindow;
  private mapping = '';
  private controller?: AbortController;
  private timer?: NodeJS.Timeout;
  private stamps?: NodeJS.Timeout;
  private catalog?: TrialCatalog;
  private checked?: DeckProject;
  private pins: ReadonlyMap<string, string> = new Map();
  private ended = false;
  private view: TrialConsole;

  constructor(private host: Host, private project: DeckProject, private baseDir: string | undefined,
    offline: boolean, private retire: () => void) {
    this.view = { role: 'rehearsal', serial: 0, epoch: 0, permission: 0, catalogVersion: 0, audioVersion: 0,
      mode: 'idle', penPage: 2, painted: false, theme: project.theme, offline, displays: [], target: -1,
      dual: false, verified: false, check: 'checking' };
  }

  launch() {
    this.host.studio()?.hide();
    screen.on('display-added', this.realign);
    screen.on('display-removed', this.realign);
    screen.on('display-metrics-changed', this.realign);
    this.realign();
    void this.inspect();
  }

  private createWindow(role: RehearsalRole, bounds: Electron.Rectangle) {
    const external = role === 'rehearsal-output';
    const window = new BrowserWindow({
      ...bounds, show: false, frame: false, movable: false, resizable: false, maximizable: false,
      fullscreenable: false, minimizable: false, hasShadow: false, skipTaskbar: external, focusable: !external,
      backgroundColor: '#000000', autoHideMenuBar: true, icon: this.host.appIcon, title: 'DeckStage · 会前彩排',
      webPreferences: { preload: this.host.getPreloadPath(), sandbox: true, contextIsolation: true,
        nodeIntegration: false, backgroundThrottling: false },
    });
    window.webContents.setAudioMuted(true);
    if (external) window.setAlwaysOnTop(true, 'screen-saver');
    window.setBounds(bounds);
    const current = () => (external ? this.output : this.console) === window && !this.ended;
    window.on('close', event => {
      if (!current()) return;
      event.preventDefault();
      if (this.view.mode !== 'idle') this.stop();
      this.view.closeRequested = (this.view.closeRequested ?? 0) + 1;
      this.publish();
    });
    const failed = () => {
      if (!current()) return;
      if (!external) return this.finish();
      this.secure('测试画面已中断。请重新发送测试图。');
      this.output = undefined;
      if (alive(window)) window.destroy();
      this.presentConsole();
    };
    window.webContents.on('render-process-gone', failed);
    window.webContents.on('did-fail-load', (_e, _code, _reason, _url, main) => { if (main) failed(); });
    window.on('closed', failed);
    window.on('move', () => {
      if (!current() || this.correctBounds()) return;
      this.secure('窗口位置已改变。请重新认屏。');
      this.realign();
    });
    window.once('ready-to-show', () => {
      if (!current()) return;
      if (external) window.showInactive();
      else window.show();
    });
    if (external) this.output = window;
    else this.console = window;
    this.host.loadWindowContent(window, role);
    return window;
  }

  private presentConsole() {
    const primary = screen.getPrimaryDisplay();
    // 单屏认屏要能看见屏幕的真实四边。扩展模式下控制窗也固定在主屏，不能拖到会场。
    this.createWindow('rehearsal', this.view.dual ? primary.workArea : primary.bounds);
  }

  private correctBounds() {
    const primary = screen.getPrimaryDisplay();
    if (alive(this.console) && !insideDisplay(this.console.getBounds(), primary.bounds)) return false;
    if (!alive(this.output)) return true;
    const target = screen.getAllDisplays().find(d => d.id === this.view.target);
    if (!target) return false;
    const rect = this.output.getBounds();
    return (['x', 'y', 'width', 'height'] as const).every(k => Math.abs(rect[k] - target.bounds[k]) <= 1);
  }

  private safe() {
    const primary = screen.getPrimaryDisplay(), all = screen.getAllDisplays();
    const target = all.find(d => d.id === this.view.target && d.id !== primary.id);
    return alive(this.console) && alive(this.output) && target && hasPrivateScreen(primary, all)
      && this.mapping === outputKey(primary) + ':' + outputKey(target) && this.correctBounds();
  }

  private secure(notice: string) {
    if (alive(this.output)) this.output.webContents.setAudioMuted(true);
    if (alive(this.console)) this.console.hide();
    const previous = this.console;
    this.console = undefined;
    if (alive(previous)) previous.destroy();
    this.view.verified = false;
    this.view.permission++;
    this.view.audioVersion++;
    this.view.latest = undefined;
    this.view.closeRequested = undefined;
    this.stop(notice);
  }

  private realign = () => {
    if (this.ended) return;
    const primary = screen.getPrimaryDisplay(), displays = screen.getAllDisplays();
    const dual = hasPrivateScreen(primary, displays);
    const external = displays.filter(d => d.id !== primary.id);
    const target = dual ? external.find(d => d.id === this.view.target) ?? external[0] : primary;
    const key = outputKey(primary) + ':' + outputKey(target);
    this.view.displays = displays.map(d => describeOutput(d, primary));
    if (key === this.mapping && this.correctBounds() && alive(this.console)) return this.publish();
    this.secure(this.mapping ? '屏幕连接已改变。请重新认屏。' : '');
    this.mapping = key;
    this.view.dual = dual;
    this.view.target = target.id;
    const old = this.output;
    this.output = undefined;
    if (dual) this.createWindow('rehearsal-output', target.bounds);
    this.presentConsole();
    if (alive(old)) old.destroy();
  };

  private teardownCheck() {
    this.controller?.abort();
    clearInterval(this.stamps);
    this.catalog = this.checked = undefined;
    this.pins = new Map();
    this.view.latest = undefined;
    this.view.catalogVersion++;
  }

  private block(errors: string[]) {
    this.teardownCheck();
    this.view.check = 'blocked';
    this.catalog = { routes: [], errors, warnings: [], fontCheck: false };
    this.stop('原稿检查未通过，已停止真稿试播。');
  }

  private async unchanged() {
    // 抽验后用户可能长时间停留在试笔页。每次开播重新核对全部已检文件的身份。
    const matches = await Promise.all(Array.from(this.pins, async ([file, stamp]) =>
      (await fileStamp(file).catch(() => '')) === stamp));
    return matches.every(Boolean);
  }

  private async inspect() {
    this.teardownCheck();
    const { signal } = this.controller = new AbortController();
    this.view.check = 'checking';
    this.publish();
    try {
      const project = DeckProjectSchema.parse(dehydrateMediaUrls({ ...this.project, recoverySnapshot: undefined }));
      const report = await inspectDelivery(project, {
        mode: 'full', offline: this.view.offline, baseDir: this.baseDir, fontProbe: probeFonts, signal,
        onCheckedFiles: pins => { if (!signal.aborted) this.pins = pins; },
      });
      if (signal.aborted) return;
      const errors = report.diagnostics.filter(d => d.severity === 'error').map(d => d.message);
      if (errors.length) return this.block(errors);
      const checked = { ...project, sources: report.sources };
      const server = this.host.assetServer;
      for (const source of Object.values(checked.sources)) server.registerAssets(source.originalPath, source.assets);
      this.checked = rehydrateMediaUrls(checked, id => server.getMediaUrl(id));
      this.catalog = { routes: trialRoutes(this.checked), errors: [],
        warnings: report.diagnostics.filter(d => d.severity === 'warning').map(d => d.message),
        fontCheck: report.diagnostics.some(d => ['FONT_SUBSTITUTION', 'MISSING_FONTS'].includes(d.code)) };
      this.view.check = 'ready';
      this.view.catalogVersion++;
      this.publish();
      let running = false;
      this.stamps = setInterval(async () => {
        if (running) return;
        running = true;
        const stable = await this.unchanged();
        running = false;
        if (!signal.aborted && !stable) this.block(['供稿或优化副本已更换。请核对文件后重新检查。']);
      }, 1000);
    } catch (error) {
      if (!signal.aborted) this.block([error instanceof Error ? error.message : '无法核对原稿，请重新检查。']);
    }
  }

  private publicView(): TrialView {
    const { serial, epoch, mode, control, penPage } = this.view;
    return { role: 'rehearsal-output', serial, epoch, mode, penPage, control };
  }

  private publish(includeStage = false) {
    if (this.ended) return;
    this.view.serial++;
    if (alive(this.console)) this.console.webContents.send('rehearsal:view', this.view);
    if (includeStage && alive(this.output)) this.output.webContents.send('rehearsal:view', this.publicView());
  }

  private switchMode(mode: TrialConsole['mode'], notice?: string, routeId?: string) {
    clearTimeout(this.timer);
    if (alive(this.output)) this.output.webContents.setAudioMuted(mode !== 'sound');
    const view = this.view;
    view.epoch++;
    view.mode = mode;
    view.control = undefined;
    view.routeId = routeId;
    view.notice = notice;
    view.painted = false;
    view.penPage = 2;
    if (routeId) {
      view.sampleKey = mode + '/' + routeId;
      view.latest = undefined;
      // 只限制试播时长，绝不根据等待时间判定通过。
      this.timer = setTimeout(() => this.stop('本轮短播已结束，可沿原路径重测。'), 30000);
    }
    this.publish(true);
  }

  private stop(notice?: string) { this.switchMode('idle', notice); }

  private senderRole(sender: Electron.WebContents) {
    if (!this.ended && alive(this.console) && sender === this.console.webContents) return 'rehearsal';
    if (!this.ended && alive(this.output) && sender === this.output.webContents) return 'rehearsal-output';
  }

  read(sender: Electron.WebContents): TrialView | undefined {
    const role = this.senderRole(sender);
    if (role === 'rehearsal') return this.view;
    if (role === 'rehearsal-output') return this.publicView();
  }

  getCatalog(sender: Electron.WebContents, permission: number) {
    if (this.senderRole(sender) !== 'rehearsal' || !this.safe() || !this.view.verified ||
      permission !== this.view.permission) return null;
    return this.catalog ?? null;
  }

  material(sender: Electron.WebContents, epoch: number): TrialMaterial | null {
    const view = this.view;
    if (this.senderRole(sender) !== 'rehearsal-output' || !this.safe() || !view.verified ||
      epoch !== view.epoch || !this.checked) return null;
    const route = this.catalog?.routes.find(r => r.id === view.routeId);
    if (!route) return null;
    return { project: sampleProject(this.checked, route), route, gpu: this.host.detectGpuHardwareCompositing() };
  }

  async act(sender: Electron.WebContents, epoch: number, action: TrialAction) {
    const role = this.senderRole(sender);
    const view = this.view;
    if (!role) return;
    if (action.type === 'device') {
      view.latest = undefined;
      view.audioVersion++;
      return this.stop('声音设备有变化。请核对系统输出并重新试听。');
    }
    if (epoch !== view.epoch) return;
    if (role === 'rehearsal-output') {
      if (!this.safe()) {
        if (view.verified) this.realign();
        else { view.notice = '无法确认测试窗位置。请核实显示设置并重新发送。'; this.publish(); }
        return;
      }
      if (action.type === 'painted') { view.painted = true; this.publish(); }
      if (action.type === 'report' && view.routeId && view.verified) {
        view.latest = action.sample;
        if (action.sample.error) return this.stop('试播遇到问题，已停止声音和画面。');
        this.publish();
      }
      return;
    }
    if (action.type === 'exit') return this.finish();
    if (action.type === 'stop') return this.stop();
    if (action.type === 'retry' && view.mode === 'idle') return this.inspect();
    if (action.type === 'identify') {
      if (view.dual) {
        const target = screen.getAllDisplays().find(d => d.id === action.display && d.id !== screen.getPrimaryDisplay().id);
        if (!target) return this.realign();
        if (target.id !== view.target || !alive(this.output) || !this.correctBounds()) {
          const previous = this.output;
          view.target = target.id;
          this.mapping = outputKey(screen.getPrimaryDisplay()) + ':' + outputKey(target);
          this.createWindow('rehearsal-output', target.bounds);
          if (alive(previous)) previous.destroy();
        }
      }
      view.verified = false;
      view.permission++;
      view.latest = undefined;
      return this.switchMode('pattern');
    }
    if (action.type === 'confirm' && view.mode === 'pattern' && view.painted && this.safe()) {
      view.verified = true;
      return this.stop();
    }
    if (action.type === 'pen') return this.switchMode('pen');
    if (action.type === 'page' && view.mode === 'pen' && [1, 2, 3].includes(action.page)) {
      view.penPage = action.page;
      return this.publish(true);
    }
    if (!view.verified || !this.checked || !this.catalog || !this.safe()) return;
    if (action.type === 'play' && view.mode === 'idle' && view.painted) {
      const route = this.catalog.routes.find(r => r.id === action.route);
      if (!route || (this.catalog.fontCheck && !action.acceptFonts) ||
        (action.task !== 'load' && !(action.task === 'sound' && route.audible))) return;
      const stable = await this.unchanged();
      if (epoch !== view.epoch || !this.safe() || this.ended || view.check !== 'ready') return;
      if (!stable) return this.block(['供稿已更换，请核对后重新检查。']);
      this.switchMode(action.task, undefined, route.id);
    }
    if ((action.type === 'close' || action.type === 'cut') && view.routeId && view.control !== 'cut') {
      view.control = action.type;
      this.publish(true);
    }
  }

  finish() {
    if (this.ended) return;
    this.ended = true;
    if (alive(this.output)) this.output.webContents.setAudioMuted(true);
    clearTimeout(this.timer);
    this.teardownCheck();
    screen.off('display-added', this.realign);
    screen.off('display-removed', this.realign);
    screen.off('display-metrics-changed', this.realign);
    for (const window of [this.console, this.output]) if (alive(window)) window.destroy();
    this.retire();
    if (this.view.offline) app.quit();
    else {
      const studio = this.host.studio();
      if (alive(studio)) { studio.show(); studio.focus(); }
    }
  }
}

export function registerRehearsal(host: Host) {
  let current: Rehearsal | undefined;
  const open = (project: DeckProject, baseDir: string | undefined, offline: boolean) => {
    if (current || host.busy()) throw Error('请先结束当前放映或彩排。');
    current = new Rehearsal(host, project, baseDir, offline, () => { current = undefined; });
    try { current.launch(); } catch (error) { current.finish(); throw error; }
  };
  ipcMain.handle('rehearsal:open', (event, project: DeckProject, filePath?: string) => {
    if (host.studio()?.webContents !== event.sender) throw Error('只能从工作台进入彩排。');
    open(project, filePath ? path.dirname(filePath) : undefined, false);
  });
  ipcMain.handle('rehearsal:read', event => current?.read(event.sender));
  ipcMain.handle('rehearsal:catalog', (event, permission) => current?.getCatalog(event.sender, permission) ?? null);
  ipcMain.handle('rehearsal:material', (event, epoch) => current?.material(event.sender, epoch) ?? null);
  ipcMain.handle('rehearsal:act', (event, epoch, action) => current?.act(event.sender, epoch, action));
  return { active: () => !!current, openOffline: (project: DeckProject, baseDir: string) => open(project, baseDir, true) };
}
