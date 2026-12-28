# D08 改窗原画门禁

这是原 66 项画质门禁的补充。保留两个入口、两种色彩、每种三轮冷进程、1.6.6 与受测版。校验器从实际像素计算差异，产品输出没有预填答案。

## 采集

本机 Mac 的 Electron 33.4.11 以 2560×1440、DPR 1、硬件合成为基线。使用项目 Node、Playwright、Python 3.11+ 和 Pillow。脚本复用隐藏、禁聚焦、静音和本地隔离入口。和项目原门禁一样，采样进程的 sRGB 组仅在启动时设色彩。系统设置不变。

采集前自动用同一解释器先跑 Pillow 无损读写和逐通道比较。保留 `-I -B`。隔离环境没有 Pillow 时仅从当前账户标准用户站点加载 PIL 包，不将整个用户目录加到导入路径。可单独验证启动和异常处理，以下两条命令不会启动 Electron。

```sh
python3 -I -B scripts/resize-fidelity/check.py --preflight
python3 -I -B scripts/resize-fidelity/test_gate.py -v
```

从主仓根执行。四个参数均使用仓外绝对路径。旧版和受测版是各自的隔离构建 dist。原件目录取项目档案中已锁定的六页稿同版输入，内含 `publish/show/manifest.json`、清单引用的 `publish/show/sources/*.pptx` 和 `source/source.png`。脚本对照既有散列、包内原字节及 1.6.6 入口和渲染器。输出父目录应已存在，可用空间要覆盖同机独立配置、临时解压和位图。测试素材用同卷原生 clonefile，失败即停。

```sh
python3 -I -B scripts/resize-fidelity/run.py \
  --old "$OLD_DIST" --current "$CURRENT_DIST" \
  --fixture "$FIXTURE" --out "$EVIDENCE"
```

本机监护在指定输出父目录下新建 `ds-storage-*.noindex/resize-*`。`CAPTURE_DIR` 仍指内层 `resize-*`。采集不完整时保留原现场。回读不启动产品，也不改采集目录，可将输出重定向到另一个新文件。

```sh
python3 -I -B scripts/resize-fidelity/check.py "$CAPTURE_DIR"
```

## 本机储存约定

日常回归沿用原入口。macOS 在项目资料内由 `DS_VERIFY_DIR` 或 `--out` 指定输出父目录。每轮开始要求内盘实际可用 ≥20 GiB，运行低于 15 GiB 停本轮，不读滚动账或叠加峰值预扣。用 `python3 -I -B scripts/storage/run.py --ci` 可同样监护构建、类型和单测。

每轮单独创建空目录，复用只读依赖，真稿使用独立克隆。子进程退出、报告及 SHA-256 回读后，同轮清退临时输入、profile 和逐帧图。失败最小样本放本轮根下 `failure-sample`，异常中断或未取得报告的失败保留现场。以下旧储存专项规则不适用于日常测试。

### 不启动产品的储存独验

由 00 冻结并核对 `scripts/storage/run.py` 的 `storage_signature()`。版号取 `scripts/storage/{run.py,lifecycle.py,session.cjs,probe.mjs}`、`scripts/fidelity/clone.py`、`scripts/p0/source.py` 的仓内路径到原字节 SHA256 映射，按键排序、紧凑 UTF-8 JSON 再取 SHA256。08 在项目资料 `储存治理-20261226/08-专项/生命周期独验` 下用完整版号新建一级目录 `$VERSION`，首建遇同名即停。正式用 `$VERSION/verify/run-N`，所有 `--self` 用 `$VERSION/self/run-N`，N 为不带前导零的正整数。版目录、分组和每次使用的轮次目录由本人预建为 0700，拒绝重定向。工程小样仅在 `储存治理-20261226/01-工程/生命周期/工程自检` 下用同样的版号和 `self/run-N` 结构。

版目录只在本版滚动更新 `.deckstage-verify-v1.json` 和 `.deckstage-self-v1.json`，分账共锁。换轮次或中断再进沿用同版同组的账。公共目录只加互斥锁，不查旧账。新版本从包含既有留存的项目实测量起算。如改用 `DS_STORAGE_BASELINE`，专项只接收当前分组下的 `baseline.json`。

正式只读输入目录提供已锁定的 0400 `six.pptx` 和 `video.mp4`。沿用已批准的独立只读基准，若在独验区内则只允许 `$VERSION/inputs`。由 00 提供已封存的六页属性摘要 `$ATTR`，缺失或非 64 位小写十六进制时建批前即拒绝。按授权逐轮将 N 设为 1、2、3，记录新批号和退出码。

```sh
DS_VERIFY_INPUTS="$READ_ONLY" DS_VERIFY_DIR="$VERSION/verify/run-$N" \
  DS_STORAGE_DECK_ATTR_SHA256="$ATTR" DS_STORAGE_BASE_BYTES="$MEASURED" \
  node scripts/storage/probe.mjs normal
```

每轮读取全长稿与视频，复核 8 个媒体部件，实际提取视频和图片。应有 2 个受控进程、4 个独立采样时点、1 个改写探针。正常退出 3 个临时输入、2 个媒体缓存和 2 个实际消费的 V8 缓存。保留原基准、改写探针、逐时点文件、未登记哨件和凭据。预算为 3072 MiB 增量、1024 MiB 备退，再留 25% 共 5 GiB，另守 20 GiB。独验挂账与产品分开。

小样仅限本次获准工程自检区或独验区，独立记账，不能折抵正式三轮。用 `DS_VERIFY_DIR="$VERSION/self/run-$N" node scripts/storage/probe.mjs "$CASE" --self`。可选 `planned`、`partial`、`seal`、`reopen`、`reopen-unset`、`reopen-deny`、`reopen-swap`、`reopen-freeze`、`reopen-failure`、`busy`、`unknown`、`link`、`swap`、`redirect`、`pool`、`pending`、`failure`、`signal`、`interrupt`、`orphan`、`freeze`、`low`、`pressure`。低空间只注入预检和运行计量，不填盘。`unsealed` 在子进程已退、尚未回收时强停本批监护，随后以 `normal --self` 核对重入。所有异常按原现场复核。

`cohort --self` 用 21 个真实受控子进程和 9 次计划强停复核结算，预期 18 件原位保护、12 件正常解压流实际退出。它只验证储存路径，不替代产品的 20 个场景。`planned-early`、`planned-legacy`、`planned-wrong`、`planned-missing`、`planned-failure`、`planned-freeze`、`planned-interrupt` 分别覆盖提前登记、已废弃的处置请求、错号、漏登记、整轮失败、冻结和中断。均应非零退出且无一件提前处置。

## 判定

- 1920→2560→1920、2560→1920→2560、2560→2240→2560 均为原生内容宽度，高宽比 9/16。每次改窗对产品和裸图分别立即取图、175 ms、650 ms、720 ms 请求重绘、820 ms 再取。记录真实发起和返回时间。所有回调原样保留，缺回调直接拦截。
- 按同色同网格同相位配对，实物按完整 BGRA 比对。差异点、原来正确的新增点、误差变大点、恢复点分别核算。旧版的已知错误单列。几何、首取、合成、晚取和同相直显各自可以触发阻断。
- 裸图另有六个冷进程。上一帧用纯色和渐变，原图用 HTML 和 SVG，次轮交换顺序，整窗连续两取。对照自身不唯一时单独阻断，不能从中挑一个最像产品的结果。所有帧按原始摘要无损去重，时间与成员保留。
- 读 `report.json` 的 `flags`、`phases`、`comparisons`、`variants`、`controls`。两版同相参照不同时保留阻断，`scores` 为空，计入 `unpaired`。原始时序在每例 `timing.json` 和 `run.tap`。同一问题可同时命中多项，不能把计数相加当失败用例数。
- 校验退出 0 为通过，1 为实测阻断，2 为缺测或证据无效，3 为校验工具故障。采集异常、缺结果和任意非零均不得放行。补算只读原证，保留原有报告或空文件。
- DOM 的帧前回调、屏幕合成订阅、主动截图和实体显示是不同信号。隐窗不能证明第一物理显示帧、真实 DPI、Windows 或原生 PowerPoint 画质。任何工程结果均需另经独立质检。
