# DeckStage 离线发行

适用于原生 Apple Silicon Mac。准备 Python 3.11 或更高版本、Node.js 22、项目指定的 pnpm 和 Xcode 命令行工具。依照锁文件预装依赖，包含配套的 Mac Electron 运行时。构建盘保留 30 GiB 以上可用空间，发行盘保留 40 GiB 以上。

请在干净仓库根目录运行。先将 `DS_CACHE` 指向可信的只读缓存根，将 `DS_OUT` 和 `DS_EVIDENCE` 分别指向两个已存在的仓外空闲目录。三处互不包含。缓存结构如下。

- `electron/electron-v33.4.11-win32-x64.zip` 的版本应与已安装 Electron 相同，工具将核对自带的校验表。
- `electron-builder/nsis/nsis-3.0.4.1/` 包含 `mac/makensis` 及 `elevate.exe`。
- `electron-builder/nsis/nsis-resources-3.4.1/plugins/` 包含 NSIS 原版插件。

```bash
commit=$(git rev-parse HEAD)
opts=(--cache "$DS_CACHE" --output "$DS_OUT" --evidence "$DS_EVIDENCE")
python3 -IB scripts/venue-release/package.py "$commit" "${opts[@]}" --check-tools
pnpm build
python3 -IB scripts/venue-release/package.py "$commit" "${opts[@]}" --check
python3 -IB -u scripts/venue-release/package.py "$commit" "${opts[@]}"
```

上面的命令按顺序执行，任一步失败都应先排查。前两次调用 Python 只读。已经从该提交执行过完整构建时可直接复用同一份 `apps/desktop/dist`，打包期间请勿并行重建。脚本不安装依赖、不启动产品、不发布，临时目录在退出时清理。

成品目录按版本及 Git 提交区分，保留 Windows x64 安装器、便携 ZIP、两包 SHA-256 及本机 ARM64 应用。证据目录内有命令日志和实物清单。两包逐项对照，安装器另含与缓存一致的 NSIS 辅助程序。复核范围包括双平台 ASAR、外置导入进程、Windows 图标及版本、归档摘要和 Mac 本机签名。

Windows 包未签名。Mac 仅有本机 ad-hoc 签名，未经公证。请另行核验 Windows 11 普通账户断网安装、启动与卸载，实测双屏换接、声音、翻页笔和重页耐久，并记录操作员验收。
