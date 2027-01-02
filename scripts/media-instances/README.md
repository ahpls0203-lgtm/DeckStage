# 同源媒体的声音与实例验证

在 macOS 的 APFS 内置盘上使用同一干净提交的仓外构建。需已有项目依赖、Node、Python 3 和带 libx264、AAC 的本地 ffmpeg。测试只生成小稿，窗口从创建起隐藏并静音。不要直接启动单项脚本。

```sh
python3 -I -B scripts/media-instances/run.py \
  --dist "$BUILD/src/apps/desktop/dist" --legacy "$OLD_MUTED" --out "$EVIDENCE" --require-group-stop
```

会场版按[应急保护](../../docs/会场放映最终需求与实施方案.md#应急保护)加上 `--require-group-stop`。
两路的原声配置和拒播注入点均与旧版一致。一路拒播后，两路都须暂停并静音，观众端保持黑屏，现场记录故障并允许重试。
复测历史行为时去掉该参数，旧判据仍要求另一路继续播放。两种拒播判据互斥，回执须分列。

`OLD_MUTED` 指向修前留存的合并槽案例目录 `preview-muted-1`，含同次采集的 `project.deckstage`、`sound.pptx` 和 `voice.mp4`。旧稿只读，测试对副本重新绑定路径。三个路径都应在仓外，输出目录须已存在且可写。每次在新批 `ds-storage-*.noindex` 中创建独立的 `instances-*` 目录。预算、基线和中断重入见[本机储存约定](../resize-fidelity/README.md#本机储存约定)。保留 `inputs.json`、各组原始采样、事件与窗口日志、退出码和 `result.json`。非零退出、结果缺失或任何组未完成都不能放行。

- 同一素材供两个图元引用。按 PPTX 的时间树核对静音与音量，覆盖预览、放映和移走原稿后的离线包。每轮用同一原流直接播放取得独立对照，三轮分别校验。
- AudioWorklet 在每个媒体元素之后、外放静音之前读取 48 kHz 浮点数据，按实际接收时钟核对连续性和整段波形，包含 AAC 尾部。测试端仅为本机媒体读取启用匿名跨域，工作线程不写出声音。此证据不代表外放或设备混音。
- 对主稿、两窗和不同内页分别调整、保存、撤销、换绑、冷开，核对实收和不同进度的恢复。另查旧自动槽、歧义、拒播及热更时删除、换标识、丢标识、改号和重排。
- 可用 `python3 -I -B scripts/media-instances/check.py "$METER"` 只读重算单轮，`METER` 指向含 `run.tap` 的 `meter-1` 等目录。退出 1 表示实测失配，2 表示读取或对照无效。整套还会拦截预触发时钟缺口、跨轮对照变化、输入变化与窗口缺证。

### 历史工程的原始 JSON 路径

在仓库根目录运行下列补充检查。`BUILD` 使用本次隔离构建，`INPUTS` 为含已锁定 `six.pptx` 与 `broken.deckstage` 的仓外副本目录，`EVIDENCE` 为新建的仓外目录。由主仓入口建立储存监护，隔离构建的脚本继承同一批次。仅调用本地导入工作线程，无窗口。输入在新目录中使用 clonefile，按原 ZIP 核对每个对象的字节摘要，保留前一代原流未能确认的诊断。

```sh
DS_VERIFY_SOURCE="$BUILD/src" DS_VERIFY_DIST="$BUILD/src/apps/desktop/dist" \
  DS_VERIFY_INPUTS="$INPUTS" DS_VERIFY_DIR="$EVIDENCE" TMPDIR="$EVIDENCE" \
  node scripts/media-instances/history.mjs
```

覆盖直接更新、先克隆再更新、经冷开再克隆、历史副本作者设置和克隆隔离。重复槽或无法确认原流的显式设置必须拒绝。正控仅在独立副本中提供来自已知原包的原流摘要。保留原更新门禁的实窗、保存和脱源放映检查。
