// 只在自建资料区内加载原构建件。禁止占用默认用户目录或外部演示窗口。
const path = require('node:path');
const fs = require('node:fs');
const { app, dialog, session } = require('electron');
const dir = fs.realpathSync(process.cwd());
if (!fs.existsSync(path.join(dir, '.ds-p0-test')) || dir !== process.env.DS_CASE) {
  throw Error('需要隔离测试目录');
}
process.dsEvidence = require('../storage/session.cjs');
const profile = path.join(dir, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setPath('crashDumps', dir);
app.setAppLogsPath(path.join(dir, 'logs'));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.on('browser-window-created', (_, win) => {
  win.setFocusable(false);
  win.hide();
  win.webContents.setBackgroundThrottling(false);
});
app.whenReady().then(() => {
  // 仅本轮隐藏样张在独立包启动前模拟扩展屏。只改本进程枚举，不操作系统显示设置。
  if (fs.existsSync(path.join(dir, 'venue-sample-dual'))) {
    if (!dir.startsWith(process.env.DS_STORAGE_RUN + path.sep) || !app.commandLine.hasSwitch('mute-audio') ||
        !process.argv.includes(path.resolve(__dirname, '../fidelity/hidden.cjs'))) throw Error('需要受管隐藏样张');
    const { screen } = require('electron');
    const target = screen.getPrimaryDisplay();
    const left = rect => ({ ...rect, x: rect.x - target.bounds.width });
    const panel = { ...target, id: target.id + 1, bounds: left(target.bounds), workArea: left(target.workArea) };
    screen.getPrimaryDisplay = () => panel;
    screen.getAllDisplays = () => [panel, target];
  }
  session.defaultSession.webRequest.onBeforeRequest((req, done) => {
    const url = new URL(req.url);
    const allow = ['file:', 'data:', 'blob:', 'about:'].includes(url.protocol) ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1');
    done({ cancel: !allow });
  });
});
// 隔离测试不能弹出系统对话框。记录每次确认的真实文案，拒绝路径按场景单独验证。
dialog.showMessageBox = async (...args) => {
  const opts = args.at(-1);
  if (opts.title === '离线放映' && opts.message === '上次放映意外中断' &&
      fs.existsSync(path.join(dir,'recover-standalone'))) {
    fs.writeFileSync(path.join(dir,'offline-question.json'),JSON.stringify(opts),{flag:'wx'});
    return {response:opts.buttons.indexOf('恢复现场')};
  }
  if (opts.title !== '确认字体回退') throw Error('未登记的对话框');
  const response = fs.existsSync(path.join(dir,'accept-fonts')) ? 1 : 0;
  fs.appendFileSync(path.join(dir,'fonts.jsonl'), JSON.stringify({ ...opts, response }) + '\n');
  return { response };
};
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(dir, 'copy.deckstage') });
// 仅对本用例首次保存 A 的成功回执制造延迟，原换名照常执行。
if (fs.existsSync(path.join(dir, 'defer-ack'))) {
  const rename = fs.promises.rename;
  const pending = path.join(dir, 'pending');
  fs.promises.rename = async (from, to) => {
    const result = await rename(from, to);
    if (to === path.join(dir, 'A.deckstage') && !fs.existsSync(pending)) {
      fs.writeFileSync(pending, '');
      const start = Date.now();
      while (!fs.existsSync(path.join(dir, 'release-ack'))) {
        if (Date.now() - start > 10000) throw Error('测试等待释放回执超时');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      fs.writeFileSync(path.join(dir, 'ack-returned'), '');
    }
    return result;
  };
}
require(process.env.DS_ENTRY);
