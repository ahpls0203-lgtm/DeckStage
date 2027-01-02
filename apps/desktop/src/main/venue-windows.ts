import { BrowserWindow, dialog, screen } from 'electron';
import type { PlaybackCommand, StagePlaybackState } from '@deckstage/playback';
import type { WindowRole } from '../shared/ipc.js';
import { describeOutput, hasPrivateScreen, insideDisplay, outputKey, type OutputAction, type OutputInfo } from '../shared/output.js';

interface Host {
  icon: string;
  preload: string;
  offline: boolean;
  load: (window: BrowserWindow, role: WindowRole) => void;
  state: () => StagePlaybackState;
  send: (command: PlaybackCommand) => void;
  rebind: (oldSender: Electron.WebContents, newSender: Electron.WebContents) => void;
  closing: () => boolean;
  end: () => void;
  warn: () => void;
}
const valid = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed() && !w.webContents.isDestroyed();

// 只装在当前观众窗实例上。原生静音只有一个布尔值，保护期间重复写入 true 也必须单独记住。
// 外部调用仍用原入口，保护持有原生写入函数。两种要求都解除后才允许出声。
function protectAudio(contents: Electron.WebContents) {
  const write = contents.setAudioMuted.bind(contents);
  let independent = contents.isAudioMuted();
  let guarded = true;
  const apply = () => {
    const mute = guarded || independent;
    if (contents.isAudioMuted() !== mute) write(mute);
  };
  apply();
  contents.setAudioMuted = muted => {
    independent = muted;
    apply();
  };
  return (active: boolean) => {
    guarded = active;
    apply();
  };
}

const detail: Record<NonNullable<OutputInfo['reason']>, string> = {
  layout: '屏幕连接已改变，请重新确认画面与声音。',
  sound: '声音输出已改变，请检查系统的输出设备。',
  renderer: '放映画面已中断，请核对恢复位置和声音。',
  selection: '请选定观众屏并核对画面与声音。',
};

// 监听属于整轮放映。控制窗销毁和观众进程更换都不释放播放会话。
export class VenueWindows {
  audience!: BrowserWindow;
  presenter: BrowserWindow | null = null;
  private curtain: BrowserWindow | null = null;
  private primary = screen.getPrimaryDisplay();
  private target = this.primary;
  private revision = 1;
  private reason?: OutputInfo['reason'];
  private checking = false;
  private pattern = false;
  private disposed = false;
  private settle?: ReturnType<typeof setTimeout>;
  private hung?: ReturnType<typeof setTimeout>;
  private mounted = false;
  private readonly audioGuards = new WeakMap<Electron.WebContents, (active: boolean) => void>();
  private deviceProbe?: { token: number; deadline: ReturnType<typeof setTimeout> };
  private rebuilding = false;
  private replaced = false;
  private retryRequired = false;
  private presenterReplaced = false;
  private confirmingEnd = false;
  private rescueOn?: BrowserWindow;
  private readonly options: Electron.WebPreferences;

  constructor(private readonly host: Host, selected?: number) {
    this.options = { preload: host.preload, contextIsolation: true, nodeIntegration: false,
      sandbox: true, backgroundThrottling: false };
    const displays = screen.getAllDisplays();
    const choices = hasPrivateScreen(this.primary, displays) ? displays.filter(d => d.id !== this.primary.id) : [];
    const match = choices.find(d => d.id === selected);
    this.target = match ?? choices[0] ?? this.primary;
    if ((selected !== undefined && !match && selected !== this.primary.id) || (!match && choices.length > 1)) {
      this.reason = 'selection';
      this.checking = true;
      host.send({ type: 'stage-protect', reason: detail.selection, black: true });
    }
    this.audience = this.makeAudience();
    if (choices.length) this.makePresenter();
    screen.on('display-removed', this.removed);
    screen.on('display-added', this.change);
    screen.on('display-metrics-changed', this.change);
  }

  get dual() { return valid(this.presenter); }
  get blocked() { return !!this.reason || !!this.settle || this.pattern || this.rebuilding; }
  get operator() { return valid(this.presenter) ? this.presenter : this.audience; }

  info(): OutputInfo {
    const primary = screen.getPrimaryDisplay();
    const all = screen.getAllDisplays();
    const choices = hasPrivateScreen(primary, all) ? all : [primary];
    return {
      revision: this.revision, selected: this.target.id, dual: this.dual,
      screens: choices.map(d => describeOutput(d, primary)),
      verified: !this.blocked, checking: this.checking, pattern: this.pattern, reason: this.reason,
      shielded: valid(this.curtain),
    };
  }

  private notify() {
    const info = this.info();
    for (const w of [this.audience, this.presenter]) {
      if (valid(w)) w.webContents.send('deckstage:output-change', info);
    }
  }

  private guard(w: BrowserWindow) {
    w.webContents.setIgnoreMenuShortcuts(true);
    w.removeMenu();
    w.on('blur', () => {
      if (!this.disposed && (w === this.audience || w === this.presenter)) this.host.send({type: 'stage-cancel-queue'});
    });
    w.on('close', e => {
      if (this.disposed || this.host.closing()) return;
      e.preventDefault();
      this.requestEnd();
    });
  }

  requestEnd() {
    if (this.retryRequired && !this.dual) return void this.confirmEmergencyEnd();
    const owner = this.operator;
    if (!valid(owner)) return;
    this.closeCheck();
    owner.webContents.send('deckstage:request-end');
  }

  private makeAudience(): BrowserWindow {
    const w = new BrowserWindow({
      icon: this.host.icon, ...this.target.bounds, fullscreen: true, frame: false,
      backgroundColor: '#000000', autoHideMenuBar: true, webPreferences: this.options,
    });
    this.guard(w);
    this.audioGuards.set(w.webContents, protectAudio(w.webContents));
    this.mounted = false;
    const alive = () => !this.disposed && this.audience === w;
    w.webContents.on('render-process-gone', () => { if (alive()) this.rebuild(); });
    w.webContents.on('did-fail-load', (_event, code, _message, _url, main) => {
      if (main && code !== -3 && alive()) this.rebuild();
    });
    w.on('unresponsive', () => {
      if (!alive() || this.hung) return;
      this.shield();
      this.protect('renderer');
      this.hung = setTimeout(() => {
        this.hung = undefined;
        if (alive()) this.rebuild();
      }, 6500);
    });
    w.on('responsive', () => {
      if (!alive() || !this.hung) return;
      clearTimeout(this.hung);
      this.hung = undefined;
      this.requestCover();
    });
    // 系统全屏过渡可能晚于首次画面回执。尺寸真正落位后再请求一轮。
    const moved = () => { if (alive() && valid(this.curtain) && !this.settle && !this.hung) this.requestCover(); };
    w.on('enter-full-screen', moved);
    w.on('resize', moved);
    w.on('move', moved);
    this.host.load(w, this.host.offline ? 'show-offline' : 'audience');
    return w;
  }

  private makePresenter() {
    const {x, y, width, height} = this.primary.workArea;
    const dx = width >= 1008 ? 24 : 0, dy = height >= 688 ? 24 : 0;
    const w = new BrowserWindow({
      icon: this.host.icon, x: x + dx, y: y + dy, width: Math.min(1360, width - dx * 2),
      height: Math.min(860, height - dy * 2), minWidth: Math.min(960, width),
      minHeight: Math.min(640, height), title: 'DeckStage · 放映控制', backgroundColor: '#08090a',
      autoHideMenuBar: true, webPreferences: this.options, show: false,
    });
    this.presenter = w;
    this.guard(w);
    w.webContents.setAudioMuted(true);
    const inBounds = () => this.safePair() && insideDisplay(w.getContentBounds(), this.primary.bounds);
    // 操作员可以在本机移动窗口，但不能拖到大屏。系统强制重排也要重新核实。
    const restrict = (event: Electron.Event, rect: Electron.Rectangle) => {
      if (!insideDisplay(rect, this.primary.bounds)) event.preventDefault();
    };
    const check = () => {
      if (this.presenter === w && valid(w) && w.isVisible() && !inBounds()) this.layoutLost();
    };
    w.on('will-move', restrict);
    w.on('will-resize', restrict);
    w.on('move', check);
    w.on('resize', check);
    w.once('ready-to-show', () => {
      if (this.presenter !== w || !valid(w) || !w.isFocusable()) return;
      if (inBounds()) w.show();
      else {
        // 系统无法把窗口放在本机时，不在同一布局上循环重建。
        this.dropPresenter();
        this.protect('layout');
      }
    });
    const failed = () => {
      if (this.disposed || w !== this.presenter) return;
      this.dropPresenter();
      this.protect('renderer');
      if (!this.presenterReplaced && this.safePair()) {
        this.presenterReplaced = true;
        this.makePresenter();
      } else if (this.retryRequired) this.showRescue();
      this.notify();
    };
    w.webContents.on('render-process-gone', failed);
    w.webContents.on('did-fail-load', (_e, code, _message, _url, main) => {
      if (main && code !== -3) failed();
    });
    this.host.load(w, 'presenter');
  }

  private dropPresenter() {
    const w = this.presenter;
    this.presenter = null;
    if (valid(w)) { w.hide(); w.destroy(); }
  }

  private shield() {
    this.muteAudience();
    if (valid(this.curtain)) { this.curtain.setBounds(this.target.bounds); return; }
    // 独立空窗口不依赖已经失效的舞台进程，也不加载任何稿件或桌面像素。
    this.curtain = new BrowserWindow({
      ...this.target.bounds, frame: false, show: false, focusable: false,
      backgroundColor: '#000000', skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.curtain.setIgnoreMouseEvents(true);
    if (valid(this.audience) && this.audience.isVisible()) this.curtain.showInactive();
  }

  private requestCover() {
    this.revision++;
    this.notify();
  }

  private acceptCover(ack: Extract<OutputAction, {type:'covered'}>) {
    const live = this.host.state().live;
    if (!valid(this.curtain) || this.retryRequired || this.hung || this.settle || !this.mounted ||
        ack.revision !== this.revision || live?.mode !== 'black' ||
        ack.epoch !== live.epoch || ack.instanceId !== live.instanceId) return;
    if (this.dual ? !this.safePair() : !screen.getAllDisplays().some(d => outputKey(d) === outputKey(this.target))) {
      this.layoutLost();
      return;
    }
    // 全屏切换是异步的。物理可见窗口未覆齐目标时，在下一次落位事件重新核对。
    if (this.audience.isVisible() && !insideDisplay(this.target.bounds, this.audience.getContentBounds())) return;
    this.rebuilding = false;
    this.lowerShield();
    this.notify();
  }

  private lowerShield() {
    if (valid(this.curtain)) this.curtain.destroy();
    this.curtain = null;
    this.rescueOn = undefined;
  }

  // 二次故障时不再自动重启。没有操作窗时，独立黑幕仍可以重试和确认结束。
  // 这里只装入固定的无脚本页面，既无 preload，也不装入原稿、路径或其他应用数据。
  private showRescue() {
    const w = this.curtain;
    if (!valid(w) || this.dual || !this.retryRequired) return;
    const buttons = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>body{margin:0;background:black;color:white;font:15px system-ui;display:flex;gap:12px;
      align-items:center;justify-content:center}a{color:white;padding:12px 20px;border-radius:9px;
      text-decoration:none;background:#22252b}a:first-child{background:#215acd}a:focus{outline:2px solid white}</style>
      <a target="_blank" href="about:blank?retry">重试恢复</a><a target="_blank" href="about:blank?end">结束放映</a>`;
    if (this.rescueOn !== w) {
      this.rescueOn = w;
      // Chromium 对 about:blank 的同窗跳转不一定发出 will-navigate。
      // 所有新窗请求一律拒绝，只有两个固定动作可交回本轮黑幕，取消后按钮仍可使用。
      w.webContents.setWindowOpenHandler(({url}) => {
        setImmediate(() => {
          if (this.disposed || this.curtain !== w || !this.retryRequired || this.dual) return;
          if (url === 'about:blank?retry') this.rebuild(true);
          if (url === 'about:blank?end') this.requestEnd();
        });
        return { action: 'deny' };
      });
      w.webContents.on('before-input-event', (event, key) => {
        if (key.type === 'keyDown' && key.control && key.shift && key.key.toLowerCase() === 'q') {
          event.preventDefault();
          this.requestEnd();
        }
      });
      w.on('close', event => { event.preventDefault(); this.requestEnd(); });
    }
    w.setIgnoreMouseEvents(false);
    if (w.isVisible()) w.setFocusable(true);
    void w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(buttons));
  }

  private async confirmEmergencyEnd() {
    const w = this.curtain;
    if (!valid(w) || this.confirmingEnd) return;
    this.confirmingEnd = true;
    try {
      const result = await dialog.showMessageBox(w, {type:'question', message:'结束放映？',
        buttons:['取消','确认结束'], cancelId:0, defaultId:0, noLink:true});
      if (result.response === 1 && this.retryRequired && !this.dual && this.curtain === w) this.host.end();
    } finally {
      this.confirmingEnd = false;
    }
  }

  private rebuild(manual = false) {
    if (this.disposed) return;
    clearTimeout(this.hung);
    this.hung = undefined;
    this.shield();
    this.protect('renderer', true);
    this.cancelDeviceProbe();
    this.rebuilding = true;
    this.mounted = false;
    this.retryRequired = this.replaced && !manual;
    if (this.retryRequired) {
      this.showRescue();
      this.notify();
      return;
    }
    this.replaced = true;
    if (manual && valid(this.curtain)) {
      this.curtain.setIgnoreMouseEvents(true);
      void this.curtain.loadURL('data:text/html,<body style=background:black>');
    }
    const old = this.audience;
    const sender = old.webContents;
    this.audience = this.makeAudience();
    this.host.rebind(sender, this.audience.webContents);
    if (valid(old)) old.destroy();
    this.notify();
  }

  muteAudience() {
    if (valid(this.audience)) this.audioGuards.get(this.audience.webContents)?.(true);
  }

  sync(state: StagePlaybackState) {
    if (!valid(this.audience)) return;
    const live = state.live;
    const mute = !this.mounted || this.blocked || !!this.deviceProbe || state.awaitingRecoveryResume ||
      !!live && (live.mode !== 'live' || !!live.pending || !!live.fault);
    this.audioGuards.get(this.audience.webContents)?.(mute);
  }

  private protect(reason: NonNullable<OutputInfo['reason']>, rendererLost = false) {
    this.muteAudience();
    this.revision++;
    this.checking = false;
    this.pattern = false;
    this.reason = reason;
    this.host.send({type:'stage-protect', reason:detail[reason], black: reason !== 'sound', rendererLost});
    this.notify();
  }

  private safePair() {
    const all = screen.getAllDisplays();
    return hasPrivateScreen(this.primary, all) && this.primary.id !== this.target.id &&
      all.some(d => outputKey(d) === outputKey(this.target)) &&
      outputKey(screen.getPrimaryDisplay()) === outputKey(this.primary);
  }

  private move(d: Electron.Display) {
    this.target = d;
    if (valid(this.curtain)) this.curtain.setBounds(d.bounds);
    if (!valid(this.audience)) return;
    this.audience.setBounds(d.bounds);
    if (this.audience.isFocusable() && !this.audience.isFullScreen()) this.audience.setFullScreen(true);
  }

  private removed = (_event: Electron.Event, display: Electron.Display) => {
    if (display.id === this.target.id || display.id === this.primary.id) this.layoutLost();
    else this.change();
  };

  private change = () => {
    if (this.disposed) return;
    if (this.settle) return this.reschedule();
    if (this.dual && this.safePair()) {
      this.notify();
      return;
    }
    const screens = screen.getAllDisplays();
    if (!this.dual && !hasPrivateScreen(this.primary, screens) &&
        outputKey(this.primary) === outputKey(screen.getPrimaryDisplay()) && this.target.id === this.primary.id) return;
    this.layoutLost();
  };

  private layoutLost() {
    if (this.disposed) return;
    // 必须先撤掉私密窗口，再移动观众画面。事件合并只用于恢复，不延迟保护。
    this.dropPresenter();
    this.shield();
    this.protect('layout');
    this.primary = screen.getPrimaryDisplay();
    this.move(this.primary);
    this.reschedule();
  }

  private reschedule() {
    clearTimeout(this.settle);
    this.settle = setTimeout(() => {
      this.settle = undefined;
      if (this.disposed) return;
      this.primary = screen.getPrimaryDisplay();
      const screens = screen.getAllDisplays();
      const candidate = hasPrivateScreen(this.primary, screens) && screens.find(d => d.id !== this.primary.id);
      this.move(candidate || this.primary);
      if (candidate) this.makePresenter();
      else if (this.retryRequired) this.showRescue();
      this.revision++;
      this.notify();
    }, 350);
  }

  closeCheck() {
    if (!this.checking && !this.pattern) return;
    this.checking = this.pattern = false;
    ++this.revision;
    this.notify();
  }

  private needsProtection() {
    return this.reason === 'layout' || this.reason === 'selection' || this.reason === 'renderer';
  }

  private cancelDeviceProbe() {
    clearTimeout(this.deviceProbe?.deadline);
    this.deviceProbe = undefined;
  }

  private deviceChanged = () => {
    this.cancelDeviceProbe();
    if (!this.needsProtection()) this.protect('sound');
    else {
      // 重新接线期间发生的第二次变更必须废弃上次已勾选的声音确认。
      this.revision++;
      this.notify();
    }
  };

  action(sender: Electron.WebContents, action: OutputAction) {
    if (this.disposed || !action) return;
    if (valid(this.audience) && this.audience.webContents === sender) {
      if (action.type === 'device-change') return this.deviceChanged();
      if (action.type === 'device-probe') {
        this.muteAudience();
        // 连续抖动不推迟第一次通知的截止时间。超时后，旧查询再返回也不能解除保护。
        if (this.deviceProbe) this.deviceProbe.token = action.token;
        else this.deviceProbe = {token:action.token, deadline:setTimeout(this.deviceChanged, 1000)};
        return;
      }
      if (action.type === 'device-stable') {
        if (!this.deviceProbe || this.deviceProbe.token !== action.token) return;
        this.cancelDeviceProbe();
        this.sync(this.host.state());
        return;
      }
      if (action.type === 'covered') return this.acceptCover(action);
      if (action.type === 'render-failed') {
        this.rebuild();
        return;
      }
      if (action.type === 'mounted') {
        if (this.retryRequired) return;
        if (this.mounted) return;
        this.mounted = true;
        if (valid(this.curtain)) this.requestCover();
        else this.rebuilding = false;
        this.sync(this.host.state());
        this.notify();
        return;
      }
    }
    if (!valid(this.operator) || sender !== this.operator.webContents ||
        !('revision' in action) || action.revision !== this.revision || this.settle) return;
    if (this.dual && !this.safePair()) { this.layoutLost(); return; }
    if (this.rebuilding && action.type === 'inspect') {
      if (this.retryRequired) this.rebuild(true);
      return;
    }
    switch (action.type) {
      case 'inspect':
        this.checking = true;
        break;
      case 'cancel':
        this.pattern = false;
        this.checking = false;
        break;
      case 'identify': {
        if (!this.checking || this.rebuilding || valid(this.curtain)) return;
        const display = screen.getAllDisplays().find(d => d.id === action.displayId);
        if (!display || (this.dual ? display.id === this.primary.id : display.id !== this.target.id)) return;
        this.protect('selection');
        this.checking = true;
        this.pattern = true;
        this.move(display);
        break;
      }
      case 'confirm': {
        if (!this.checking || !this.mounted || this.rebuilding || this.hung || valid(this.curtain) || this.deviceProbe) return;
        if (this.needsProtection() && !this.pattern) return;
        const previous = this.reason;
        this.reason = undefined;
        this.replaced = this.presenterReplaced = false;
        this.pattern = this.checking = false;
        // 只解除硬件核验。现场仍处于黑屏或定格，不能代为复播。
        if (previous && this.host.state().live?.fault === detail[previous]) {
          this.host.send({type: 'stage-clear-fault'});
        }
        this.host.warn();
        break;
      }
    }
    this.revision++;
    this.sync(this.host.state());
    this.notify();
  }

  dispose() {
    this.disposed = true;
    this.cancelDeviceProbe();
    screen.off('display-removed', this.removed);
    screen.off('display-added', this.change);
    screen.off('display-metrics-changed', this.change);
    clearTimeout(this.settle);
    clearTimeout(this.hung);
    this.dropPresenter();
    if (valid(this.audience)) {
      this.muteAudience();
      this.audience.destroy();
    }
    this.lowerShield();
  }
}
