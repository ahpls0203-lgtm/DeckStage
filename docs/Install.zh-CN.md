# DeckStage 1.7.0-rc.3｜Windows x64 安装和使用

[Windows x64 安装版](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.7.0-rc.3/DeckStage-1.7.0-rc.3-win-x64-Setup.exe) · [Windows x64 便携版](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.7.0-rc.3/DeckStage-1.7.0-rc.3-win.zip) · [完整校验清单](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.7.0-rc.3/SHA256SUMS.txt)

DeckStage 将不同 PPTX 的页面放入一条放映主线。需要补充材料时，点画面里的热区展开一组窗口，再关窗回到主线。建议从一份非敏感的练习稿开始。

## 下载与验证

[Code signing policy](CODE_SIGNING.md) · [隐私政策 / Privacy policy](PRIVACY.md)

请从 https://github.com/ahpls0203-lgtm/DeckStage/releases/tag/v1.7.0-rc.3 下载。当前是候选版。建议使用 Windows 11 x64。两个包内容相同，选一个即可。

- 日常使用选 DeckStage-1.7.0-rc.3-win-x64-Setup.exe，可选择安装目录并建立快捷方式。
- 临时试用选 DeckStage-1.7.0-rc.3-win.zip，便携包也会在用户配置目录中保存偏好和缓存。
- Studio.png 是工作台导入测试文稿的截图。Show.png 是导出的轻稿示例。截图使用同版渲染器在 Mac 上采集，Windows 的标题栏和字体显示可能不同。
- SHA256SUMS.txt 是校验清单。Third-Party-Notices.txt 收录软件许可和第三方声明。Source code 供开发者使用。

在下载目录打开 PowerShell，只运行与你下载包对应的一行。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\DeckStage-1.7.0-rc.3-win-x64-Setup.exe'
Get-FileHash -Algorithm SHA256 -LiteralPath '.\DeckStage-1.7.0-rc.3-win.zip'
```

将 Hash 栏的完整 64 位十六进制值与 SHA256SUMS.txt 中同名文件逐位核对，大小写不影响结果。摘要只用于核对文件内容，不能证明发布者身份。两个 Windows 包都没有 Authenticode 发布者签名。若来源、摘要或安全警告有疑问，请停止安装。不要关闭 Defender、SmartScreen 或组织策略。

## 安装和启动

1. 退出旧版，备份工程文件、源 PPTX 和外部媒体。首次试用建议另建空目录，使用练习稿副本。
2. 安装版双击 Setup.exe，按向导完成安装，从开始菜单启动。便携版右键 ZIP 选“全部提取”，选择有写入权限的新目录，打开其中的 DeckStage.exe。保留同目录的 resources、locales、DLL 和其他文件。
3. 首次启动进入项目库。选择“导入 PPTX 新建项目”，或进“空白工作台”后点“导入 PPT”。等待缩略图和主画布出现。缺字体时，先核对替代提示，再检查标题换行和文字边界。
4. 常规导入使用内置解析器，无需启动 PowerPoint。兼容视频正常播放无需额外安装 FFmpeg。只有按需优化、部分旧工程验证等流程会调用外部 ffmpeg 和 ffprobe。请从可信渠道安装并加入 PATH，重启工作台。用 `Get-Command ffmpeg,ffprobe` 检查。没有工具时先保留原件，不必强行转码。

## 做一次完整的互动演示

1. 选择主稿页，点击“弹窗热区”，拖出触发区域并确认。再画出弹窗显示区，选一张页面作为弹窗内容。
2. 左侧“添加 PPT”可加入第二份文稿。“批量添加”按点击次序加入多页，Shift 可连选。“同时保留在主流程中”决定该页是否还在主线播放。Ctrl+Z 可以撤销刚才的整批操作。
3. 打开“关系树”核对主页面、热区、方框窗口与圆圈内页。先“保存”或“另存为新副本”，再从当前页放映，点击热区。
4. 左侧方框控制同组窗口，点当前方框可固定，再点解除。右侧圆圈控制窗内页面。点击 × 返回主线。方向键或 PageUp、PageDown 翻页，H 提示热区，Esc 退出全屏。
5. 双屏彩排时先在 Windows 显示设置中选择扩展桌面，再接入放映，核对观众屏、演讲者屏和实际音频输出。视频页面提前预播。首次打开大文件可能需要等待。
6. “发布”时，无视频且符合体积限制的稿件可导出轻稿单 HTML。带视频请用网页 ZIP，完整解压并保留目录结构，打开“开始放映.html”。浏览器需要手动允许全屏时，再点“进入全屏”。换一台机器，断开源稿，逐项试播后再上台。

桌面完整离线目录可能包含原稿、备注、隐藏页或未使用素材。对外发出前检查目录及音视频元数据。网页中的素材也可能被单独提取。

## 排障、升级与卸载

- 提示缺文件时检查是否在 ZIP 内直接双击，重新完整解压到新目录。不要从第三方 DLL 网站下载补丁。
- 视频没有声音时检查源文件、页面静音状态、应用音量和系统输出设备。首帧等待时先观察加载提示。需要转码时只生成副本，确认画面和声音后再选用。
- 保留旧版与原工程备份，新版先用“另存为”验证。安装版可从 Windows 设置的“应用 → 已安装的应用”卸载。便携版退出后移除解压目录，务必先移走存放在该目录下的个人工程。
- 本版已核对安装包与便携包的主程序、应用载荷和导入工作进程。Windows 11 安装卸载、Edge、物理双屏、原生 PowerPoint 对照和外放效果仍需实机确认。

## 更新说明

1.7.0-rc.3 保留方框正放，只有缺口沿四边顺时针移动。固定时暂停，解除后续走。右侧圆圈仍独立控制内页。延续跨文稿编排、关系树、视频预热、加载提示与离线网页导出功能。

## 界面预览

![导入演示文稿](Studio.png)

[网页放映效果](https://github.com/ahpls0203-lgtm/DeckStage/releases/download/v1.7.0-rc.3/Show.png)

## 本版安装包 SHA-256

- `DeckStage-1.7.0-rc.3-win-x64-Setup.exe`

  `8bc2e1cd9f9ddc1325ae9b64a09294446ad824ec2609964d4e914fde5467810d`

- `DeckStage-1.7.0-rc.3-win.zip`

  `a6e2d6ab5dc036f8a0a28abcdaaabcb8fba9124b82d39c5770519fddcc107fed`
