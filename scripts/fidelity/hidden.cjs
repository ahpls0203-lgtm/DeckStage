// 只给本仓隔离测试加外壳。原入口、断言、构建件、GPU 和色彩选项均保持原样。
const fs = require('node:fs');
const path = require('node:path');
const entry = path.resolve(__dirname, '../p0/isolated.cjs');

function protect() {
  const dir = fs.realpathSync(process.cwd());
  if (dir !== process.env.DS_CASE || !fs.existsSync(path.join(dir, '.ds-p0-test'))) {
    throw Error('只允许在一次性测试资料区运行');
  }
  const electron = require('electron');
  const { app, BrowserWindow } = electron;
  const out = path.join(dir,'windows-' + process.pid + '.jsonl');
  const note = item => fs.appendFileSync(out, JSON.stringify({time:Date.now(), ...item}) + '\n');
  if (!app.commandLine.hasSwitch('mute-audio')) throw Error('须开启测试进程静音');
  const HiddenWindow = new Proxy(BrowserWindow, {
    construct(Target, [opts]) {
      const options = { ...opts, show: false, focusable: false, fullscreen: false };
      const size = process.env.DS_CAPTURE_GRID;
      if (!opts.fullscreen && opts.title?.startsWith('DeckStage') && size === '1600x960') {
        Object.assign(options, { width: 1600, height: 960, useContentSize: true });
      }
      if (opts.fullscreen && size && size !== '1600x960') {
        if (!/^(1920x1080|640x360)$/.test(size)) throw Error('未登记网格');
        [options.width, options.height] = size.split('x').map(Number);
        options.useContentSize = true;
      }
      const win = new Target(options);
      note({event:'create', id:win.id, visible:win.isVisible(), focused:win.isFocused(), requested:[opts.width,opts.height],
        fullscreen:!!opts.fullscreen, grid:win.getContentSize(), muted:app.commandLine.hasSwitch('mute-audio')});
      if (win.isVisible()) { win.hide(); app.exit(81); }
      return win;
    },
  });
  app.on('browser-window-created', (_, win) => {
    const id = win.id;
    const state = event => {
      const item = { event, id:win.id, visible:win.isVisible(), focused:win.isFocused(),
        grid:win.getContentSize(), muted:app.commandLine.hasSwitch('mute-audio') };
      note(item);
      if (item.visible || item.focused || !item.muted) { win.hide(); app.exit(83); }
    };
    win.on('focus', () => { note({event:'unexpected-focus',id:win.id}); win.hide(); app.exit(85); });
    win.on('show', () => {
      win.hide();
      note({event:'unexpected-show',id:win.id});
      app.exit(82);
    });
    win.webContents.on('did-finish-load',()=>state('loaded'));
    win.webContents.on('media-started-playing',()=>state('playing'));
    win.on('close',()=>state('closing'));
    win.on('closed',()=>note({event:'closed',id}));
    state('creating');
  });
  const api = Object.create(electron, { BrowserWindow: { value: HiddenWindow } });
  const modules = require('node:module');
  const load = modules._load;
  modules._load = function (name, ...args) {
    if (name === 'electron') return api;
    return load.call(this, name, ...args);
  };
  if (require('electron').BrowserWindow !== HiddenWindow) throw Error('隐藏窗口外壳未生效');
}

if (process.versions.electron && process.type === 'browser' && process.env.DS_CASE) {
  try {
    protect();
    if (process.argv.includes(__filename)) require(entry);
  } catch (e) {
    console.error(e);
    require('electron').app.exit(84);
  }
} else if (!process.versions.electron && process.env.DS_VERIFY_DIR && process.env.DS_VERIFY_DIST) {
  // Playwright 会清除 Electron 子进程的 NODE_OPTIONS，显式用外壳串联原始隔离入口。
  const { _electron } = require('playwright-core');
  const launch = _electron.launch.bind(_electron);
  _electron.launch = options => {
    if (options.args?.[0] !== entry || !options.env?.DS_CASE) throw Error('仅支持项目隔离入口');
    return launch({ ...options, args: [__filename, ...options.args.slice(1)] });
  };
}
