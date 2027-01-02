# 会场试映样张

这是纯合成示意稿。交付时只取整个 `show/`，其余生成工具留在工程目录。
源稿在 `show/sources/会场试映.pptx`，含 18 页主流程和末尾两页弹窗素材。
热区、延时和循环由 `show/manifest.json` 保存。单独导入 PPTX 只会得到 20 页素材。

## 现场观察

- 从第 15 页「返场就座」翻到第 16 页「入场指引」。右上角有大页码，视频每秒对应一个轻音。
- 点左侧「查看入场指引」。左下「门厅签到」先出现，约两秒后右下出现「会场入座」。
- 定格时观察秒数、进度点及声音。黑屏后撤黑应保持定格，按继续再复播。
- 在空间总览临时查看第 6 页「分组研讨」。选中时大屏仍应停在第 16 页，点送到大屏才切换。
- 向前翻到第 7 页「交流发言」、第 8 页「茶歇安排」，点返回原现场，核对第 16 页、双窗和原来的声画位置。

## 重新生成

在仓库根目录依照锁文件安装依赖并运行 `pnpm build`。样张生成需要 Python 3、Pillow、FFmpeg 和 ffprobe。
将 `NOTO_SC` 设为本机 Noto Sans SC Regular 的字体绝对路径。输出目录必须尚未存在。
以下命令只在隔离资料区运行。请将 `DS_VERIFY_DIR` 指定为现有的仓外取证目录。

```sh
node scripts/e2e/venue-sample/build.mjs "$DS_VERIFY_DIR/试映样稿"
export DS_VERIFY_DIST="$PWD/apps/desktop/dist"
export DS_VENUE_SAMPLE="$DS_VERIFY_DIR/试映样稿/show"
NODE_OPTIONS="--require=$PWD/scripts/fidelity/hidden.cjs" node scripts/offline/venue-sample.test.mjs
```

生成时通过项目的导入器、结构校验、离线快速检查和原流完整性核对。回归脚本在 Mac 上运行，
隐藏窗口、模拟双屏、强制进程静音，以真实播放记录与画面层分别验证应急交接。它无法替代真实设备听辨与观察。
