# DeckStage

[Windows x64 安装版](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.8.0-rc.1/DeckStage-1.8.0-rc.1-win-x64-Setup.exe) · [Windows x64 便携版](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.8.0-rc.1/DeckStage-1.8.0-rc.1-win.zip) · [图文安装与使用教程](docs/Install.zh-CN.md) · [更新说明](https://github.com/ahpls0203-lgtm/DeckStage/releases/tag/v1.8.0-rc.1) · [SHA-256](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.8.0-rc.1/SHA256SUMS.txt)

Windows x64 会场预发布版，仅供练习稿测试。安装包和便携包均未签名。建议先用练习稿彩排。

[Code signing policy](docs/CODE_SIGNING.md) · [隐私政策 / Privacy policy](docs/PRIVACY.md) · [Windows 自动构建](https://github.com/ahpls0203-lgtm/DeckStage/actions/workflows/windows.yml)

DeckStage is an offline presentation studio and player for Windows. Combine slides from multiple PPTX files, open supporting slides from hotspots and return to the main presentation without losing your place.

![工作台导入合成演示稿](docs/Studio.png)

[查看会前彩排截图](docs/Rehearsal.png)

**PPTX 多层演示工作台与离线播放器 · 1.8.0-rc.1**

把多份 PowerPoint 文稿中的页面放进同一场演示。主线按顺序播放，需要补充材料时点击热点展开子页，讲完关闭弹窗，继续原来的页面。演讲者和观众可以使用不同窗口。

## 用一份文稿试试

1. 导入一份 `.pptx`，选定主线页面。可以再导入另一份文稿，从不同来源批量选择页面。
2. 在页面上添加热点，指定要展开的页面和显示区域，预览打开、关闭及返回主线的过程。
3. 检查音视频播放、字体替换和页面切换。按需要选择离线目录或网页导出，断开原稿后在目标机器试播。

完整目录可能包含原始 PPT、隐藏页、备注和未使用素材。分享前请检查导出内容。带媒体的演示应按导出说明一起移动相关文件。网页版本可能需要本地 HTTP 服务及用户手动允许全屏。

## 从源码运行

准备 Node.js 22+ 和 pnpm 9.15.4。首次安装需要获取 Electron 运行时。以下命令在仓库根目录执行。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @deckstage/desktop start
```

| 命令 | 用途 |
| --- | --- |
| `pnpm typecheck` | 检查工作区类型 |
| `pnpm test` | 运行 Vitest 套件，部分媒体校验依赖本机 ffprobe |
| `pnpm package:win` | 构建 Windows x64 安装包与压缩包 |
| `pnpm package:mac` | 构建 Apple Silicon 本地应用目录 |

项目不附带 FFmpeg。需要媒体探测或相关验证时，请先确保系统可以找到所需工具。完整实稿回归需要单独准备匹配的本地测试材料。未设置 `DS_SIX_PPTX` 时，部分大文件检查会跳过；`DS_VERIFY_INPUTS` 等集成测试输入也不随仓库发布。

## 仓库结构

- `apps/desktop` 包含 Electron 主进程、演示窗口和发布工具。
- `packages/pptx` 和 `packages/assets` 负责解析、媒体索引及读取。
- `packages/project`、`packages/playback` 和 `packages/ui` 负责工程模型、播放逻辑和编辑界面。
- `tests` 与 `scripts` 包含单元测试、离线验证和工程检查。

## 当前版本

新增会前彩排、翻页笔检查、定格与黑屏、临时查看和返回原现场。放映中可检查输出设备变化，独立包支持异常中断后尝试恢复。

本版仅供受控试用。一次耐久测试中重新打开三路视频后出现暂停，恰逢音频输出变化，未能确认原因。后续复测未复现同一异常。请使用练习稿，在目标设备上检查声音和画面。Windows 11 安装卸载、Edge、原生 PowerPoint 对照、物理双屏、翻页笔和外放效果仍待实测。

第三方 [PPTX2HTML](https://github.com/g21589/PPTX2HTML) 的解析代码和合成动画测试样本保留其 [MIT 许可](packages/pptx/vendor/pptx2html/LICENSE)。本仓库不包含演示原稿、用户工程、导出成品或安装包。

## 许可证

Copyright © 2026 ahpls0203-lgtm。本仓库自有代码仅按 [GNU GPL 第 3 版](LICENSE) 授权（SPDX-License-Identifier: `GPL-3.0-only`），不含后续版本。软件按现状提供，不附带担保。第三方依赖及商标的权利归各自权利人。
