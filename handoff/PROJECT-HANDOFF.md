# Rainfall Studio 项目交接

## Windows preview.18 发布（2026-12-02）

发布范围、GitHub 更新资产和回退方式见 [preview.18 发布交接](2026-12-02-preview18-github-release.md)。

## 苏诺之音 WAV 恢复匹配误报与诊断（2026-12-02）

恢复 WAV 时原逻辑先同步读取作品行数量，未等待作品列表完成水合；并且即使回执已有稳定 providerId，仍要求 `.song-meta` 展示文本逐字相等，时间显示变化会导致误判。作品行没有可持久化标识时，执行回执会静默省略 `sunoRows`，到下载阶段才统一报“无法唯一确认”。现在按作品 ID 做精确 DOM 匹配并等待列表连续两次稳定（最长使用现有 control 等待预算）；创建时间只作为没有 providerId 时的回退标识。providerId 校验改为不含控制字符的有界不透明值。日志原因拆分为缺少回执标识、匹配数、作品行变化/不可见和 WAV 未归档，界面会指出 A/B 版和候选数；多匹配时仍停止，避免下载同名旧歌。旧执行缺失稳定标识时仍需用户先核对原作品，不能安全推断并自动补齐。

涉及 `src/main/suno-cn-browser-page.ts`、`src/main/plan-pule.ts`、`src/shared/plan-pule.ts`、`src/renderer/plan-execution-labels.ts`。仅做代码路径静态核对与差异检查；按本轮约定未添加/运行测试、类型检查、构建、真实网站操作或桌面验收。尚未拿到出错执行的原始回执，无法确认本次实际命中“列表延迟”“时间显示变化”还是“回执缺标识”。浏览器失败保留窗口沿用既有下载保护。回退仅恢复上述文件本轮对应的小范围改动并移除此交接条目；保留这些文件中其他已存在修改。详见[苏诺原作品匹配恢复交接](2026-12-02-suno-wav-original-match-recovery.md)。

## AI 作词历史分页与启动恢复读取（2026-12-02）

20,000 条合成 AI 作词/灵感历史的旧版列表读取 P95 为 357.2ms（约 36.4MB JSON）；Core 初始化时也会全表解析两类任务，只为查找崩溃中断的 dispatching 作业。现新增两表的创建时间索引与 ready/dispatching 部分索引，历史 UI 初次只取 50 条并以 keyset cursor“加载更多”，旧的无参数 lyricWriting.list 仍返回完整数组以兼容既有调用。Core 启动只查 dispatching 状态；ready 队列走同一状态索引。大表索引沿用异步迁移，迁移期间由 Repository.prepare 移除未就绪索引提示并兼容扫描。

验证：合成 20,000 条记录比较分页完整输出与旧排序一致，覆盖相同时间戳跨页、无重复/无遗漏、ready 和启动中断恢复；首 50 条的 30 次 P95 为 2.45ms（本机内存 SQLite，50ms 门槛）。workflow 等价性能/Core/Renderer 集合 125 项中 124 通过、0 失败、1 项 symlink 主机策略跳过；作词分页 Core 3/3、Studio IPC 路由 1/1、隐藏 Chromium UI 3/3，TypeScript 与隔离 Desktop build 通过。另跑完整作词业务测试 37 项中 10 项失败，涉及歌曲内容格式、标题空格、模型提示和评分/重试预期，未定位原因，未归因于分页改动。尚未验证已有大库的后台索引资源占用、真实 Electron IPC 性能旅程、GitHub Actions、真实 dataRoot 或可视桌面；浏览器与桌面共用同一 Renderer，但本轮未启动桌面窗口。回退可恢复本交接涉及的源码/UI/门禁文件；新增索引是非破坏性且可被旧程序忽略，无需改写作品或用户数据。详见[作词历史分页交接](2026-12-02-lyric-writing-history-pagination.md)。

## 苏诺之音只在 WAV 完整落盘后关窗（2026-12-02）

`Download.saveAs` 原本已等待浏览器传输结束，但 WAV 校验只检查文件头及最小长度，截断文件可能被当成成功；苏诺下载失败时任务窗口也会立即关闭。现在按 RIFF/RF64/BW64 长度与音频块校验，内联响应同时核对 Content-Length，直接下载等待上限统一为 10 分钟。苏诺 WAV 下载阶段失败或完整性校验失败时保留浏览器窗口；所有歌曲完整校验并归档后才由成功路径关窗，手动停止仍会取消并关窗。仅做静态调用链审阅；未运行测试、类型检查、构建、真实苏诺下载或桌面验收。附件原 WAV 的 G: 路径当前不可访问，不能确认其头部长度。详见[下载完成保护交接](2026-12-02-suno-download-completion-guard.md)。

## 发布历史文件线程池对照（2026-12-02）

对 10k 番茄回执 / 30k 全平台发布历史的 hidden Electron 10x unique 冷读，交替比较 Node 默认文件线程池 4、8、16：各组 3、2、3 次，全部过现有绝对预算。冷桥接中位数为 541.6、722.55、653.8ms；番茄收据批次中位数 262.4、430.4、361.4ms。增大线程池未提速，暂不改生产参数；样本属单机探索性数据，不作为其他机器的保证。无生产代码/数据变更，未开可见客户端或触发 GitHub Actions。全部 JSON/log 在 `../rainfall-studio-build/performance-threadpool-20261202/`。详见[线程池对照交接](2026-12-02-publication-history-threadpool-experiment.md)。

## Core 调度器停用记录全量扫描（2026-12-02）

每秒 Core tick 过去会解析全部 legacy plans 和 publication task definitions 后才筛选启用项。10k/10k 停用记录下，tick P95 连续采到 57–59ms。现为两类记录增加 enabled-only SQLite partial index 与兼容 deferred-index fallback，tick 只读取启用项；新 Electron 10x repeated/unique Core tick P95 为 3.3/3.2ms（一次复跑 6.8ms），1x 为 5.4/6.0ms。4 档绝对预算均通过；同口径旧 Electron 指标分别 21/21 通过，旧报告没有 UI 测量 profile，所以 UI 交互仅执行绝对门槛。隐藏 Renderer 旅程改为关闭后台节流 + 20ms DOM 状态 polling + 程序化 click event；不代表真实鼠标或可见帧体验。完整性能/Core/Renderer 119 项 118 通过、1 项 symlink 主机策略跳过，tsc 与 isolated Desktop build 通过。未读取正式 dataRoot、未开可见窗口、未运行 GitHub Actions。详见[交接](2026-12-02-core-scheduler-enabled-records.md)。

## 番茄缺封面提示列出歌曲名（2026-12-02）

番茄下载目录预检原本只在 `directory:scan` 日志记录缺封面歌名，计划详情却只显示通用错误码。现在扫描页的汇总/逐首提示和计划运行结果都会列出缺封面歌曲；同名歌曲附音频文件名，最多列出 5 首并注明其余数量。只调整提示呈现，不改扫描、匹配、上传与材料状态。仅静态检查，未运行测试、类型检查、构建或桌面验收。[原因、影响、验证和回退](2026-12-02-fanqie-missing-cover-song-names.md)

## 当前工作区完整性能回归（2026-12-02）

工作流同口径性能/Core/Renderer 测试 114 项中 113 通过、1 项受 Windows symlink 主机策略跳过、0 失败；当前 Desktop build 和 `tsc --noEmit` 通过。新构建 Browser 1x/10x journey 通过；Electron hidden journey 的 1x/10x repeated/unique 四档均通过绝对预算。10x Main/Core P95 最高 37.4/30.8ms，queue wait 0ms；发布历史 cold bridge 1,041/1,145ms。10x 同 profile 与上一保存候选各 21/21 通过。所有报告在源码同级 isolated build 下。隐藏窗口时间不代表可视响应；没有启动可见客户端、访问真实 dataRoot 或触发 GitHub Actions。详见[当前回归交接](2026-12-02-performance-governance-current-full-regression.md)。

## Renderer 首访与搜索性能门禁修正（2026-12-02）

10x Chromium 任务搜索的高值来自 fake IPC 每个任务重复扫描全部计划，而不是生产 SQLite 分页查询；采样后未还原搜索也会污染后续路由结果。已为夹具预建索引、等待精确搜索目标、采样后恢复列表，改为 30 个唯一查询 P95，并增加独立首访门禁。1x/10x 各 30 次 Chromium 旅程及 7 项比较通过；8 项基准比较器测试通过。数值仅代表隔离合成 Renderer，不能当作产品已提速；没有改 UI/业务逻辑、读写真实 dataRoot 或启动可见客户端。详见[基准修正交接](2026-12-02-renderer-search-benchmark-fixture.md)。

## 番茄发布历史文件读取分阶段诊断（2026-12-02）

10x 唯一时间戳默认历史冷读新增目录、文件批次及 lstat/read/parse/schema 脱敏时序。10,000 条番茄回执 Electron hidden journey：batch wall 557.2ms、source wall 596.9ms，mapping 91.8ms；并发 worker 的 lstat/read 累计延迟分别 21.7s/49.0s（这些是每项调用等待时间累加，不是端到端耗时）；parse/校验累计 21.3/37.0ms。3k 文件冷/热 230.25ms / 23.65ms P95。64 worker 单次 Electron paired cold 1,169.5ms、batch 574.3ms，较 128 路 1,138.2/557.2ms略慢，故保留 128。完整串行回归 119 项 118 通过、1 项 Windows symlink policy skip，TypeScript 和隔离 Desktop build 通过。只用临时 synthetic data 和隐藏窗口，未读正式数据，未执行可视验收/GitHub CI。[诊断数据、并发试验和回退](2026-12-02-publication-history-fanqie-file-read-diagnostics.md)。

## 汽水发布历史跨筛选来源缓存（2026-12-02）

自动历史筛选/翻页可在 10 秒内复用汽水已提交任务来源快照；显式刷新仍读最新数据库，相关写入通过 `publicationHistoryRevision` 使缓存失效，超过 50,000 条不保留。历史集 8/8、完整性能集 110 通过/1 symlink 主机策略跳过、tsc、隔离 Desktop build 通过；10x 隐藏 Electron journey 与上一同口径 report 比较 21/21，冷 bridge 1,158.3ms / 热读 P95 1.5ms。该旅程确认无回归，不代表跨筛选请求有稳定可感知的延迟变化。只用了临时 synthetic 数据，未读取正式 dataRoot、未打开可视窗口，未运行 GitHub CI。实现、测试边界、报告路径和回退见[汽水来源缓存交接](2026-12-02-publication-history-qishui-source-cache.md)。

## 发布历史来源阶段拆分和腾讯映射续轮（2026-12-02）

10x 唯一时间戳冷读拆分后，腾讯阶段的客户端投稿 read/校验/关联/映射分别为 55.8/61.0/10.2/106.0ms，总计 233.7ms；汽水查询/映射 115.3/76.0ms；番茄文件读/映射 550.3/89.1ms。腾讯 link 聚合改为按提交 ID + work ID 直接映射，避免每首歌重复过滤关联数组，错误 workId 关联仍被排除。总冷 bridge 1,080.9ms；同口径 Electron 比较 21/21。完整性能集 110 通过、1 项受主机 symlink 策略跳过；历史集 8/8、tsc、隔离 Desktop build 通过。采样为单次，腾讯阶段改善幅度较小，不声称稳定 UX 提升。下一步看汽水 JSON 展开读取和番茄冷 I/O；详情及报告见[来源阶段拆分交接](2026-12-02-publication-history-source-phase-breakdown.md)。

## 发布历史分钟时区偏移缓存续轮（2026-12-02）

唯一时间戳发布历史仍在逐回执映射阶段为每条记录调用 `Intl.formatToParts`。现增加 2,048 项有界 UTC 分钟偏移缓存：偏移从运行时 `Asia/Shanghai` 格式化结果动态推导，校验分钟起点、末秒和下一分钟边界；有切换的分钟保留精确 Intl 路径。10x 隐藏 Electron 最终冷桥接 1,078.3ms、Core map 73.3ms（之前同配置 report map 181ms），配对门禁 21/21；冷 bridge 比较 1,398.1→1,078.3ms。首次单跑比较有无关的 Main task-page 采样尖峰，复跑通过，报告已保留该波动。全性能集合 110 通过/1 项 symlink 主机策略跳过，publication history 8/8、tsc、隔离 Desktop build 通过。合成临时库、Electron 隐藏；未触及正式 dataRoot，无可视验收或 GitHub CI。[实现、数据、限制和回退](2026-12-02-publication-history-minute-offset-cache.md)。

## Plan Center 精确总数查询索引续轮（2026-12-02）

10k 计划隐藏 Electron journey 中 dashboard definitions 阶段约 44ms，接近专项 50ms 门槛。精确总数查询现指定已有 plan-only partial index；旧库后台建索引时会移除 hint 并走兼容查询。专项覆盖 query plan、结果正确性及 deferred-index fallback，10k 计划 Core page P95 19.01ms。Electron Main/Core dashboard P95 65.5/45.4ms、定义阶段 44.6ms（前一候选 44.4ms，未测得端到端提速），相对比较 21/21。完整性能集 110 通过、1 项 symlink 主机策略跳过；全仓 TypeScript 和隔离 Desktop build 通过。真实数据和可视窗口均未使用；详情及回退见[计划中心总数索引交接](2026-12-02-plan-center-count-index.md)。

## 发布历史唯一时间戳冷读门禁（2026-12-02）

10x 全平台历史冷读在唯一时间戳下测得 1.756 秒，暴露了逐回执 Luxon 时间转换和腾讯账号重复查找开销。现在 ISO 时间戳用带日历有效性检查的缓存时区格式化快速路径，特殊 ISO 形式仍走 Luxon；腾讯账号按远端 subject 预分组。Electron 同口径基线比较继续执行 +25% +5ms 相对门槛，3 万回执冷读绝对预算调整为 2 秒，热读仍为 250ms。Windows 性能 CI 新增 Browser 1x/10x 和 Electron 1x/10x、重复/唯一时间戳配对旅程。定向测试 30/30、Electron/Renderer 门禁 21/21、完整工作流测试集合 110 通过/1 项受 symlink 主机策略跳过；全仓 TypeScript 与隔离 Main/preload/Core/Renderer build 通过。10x Electron 唯一时间冷桥接候选 1,380.8ms（Core 阶段 1,378.98ms；旧同口径基线 1,755.8ms），重复时间 974ms（基线 983.5ms）。均为隐藏窗口、临时合成数据；GitHub Actions、可视双端、正式数据根和已安装客户端未验收。详情、报告与回退见[唯一时间戳门禁交接](2026-12-02-publication-history-unique-timestamp-gate.md)。

## 性能 CI scheduler 测试替身修复（2026-12-02）

同 CI 命令复跑 109 项性能/Core/Renderer 测试时发现 1 个 legacy scheduler fixture 未实现新加的 `synchronizationSnapshot()`，导致 `Studio.tick()` 测试失败；给无活动 Plan Center run 的 mock 补齐空同步快照后，单项 1/1 通过，整组 108 通过、1 项受 Windows symlink 策略跳过、0 失败。只改测试替身，没有改生产调度逻辑。当前 Windows 用户的 verified desktop 指针不存在；无真实库或可见客户端验收。[根因和回退](2026-12-02-performance-ci-scheduler-fixture.md)

## Plan Album 查询加入 Electron 全链路性能门禁（2026-12-02）

Plan Album 的 run-scoped 查询已从 SQLite 专项延伸到隐藏 Electron preload→Main→Core journey。10x 合成负载下每类包含 10,000 条无关操作/绑定，30 次 status 桥接读取 P95 1.2ms，Main/Core 为 0.7/0.5ms，Core DB 0.2ms；新探针绝对门限 100ms。Electron gate 15/15、offline allowlist 3/3 通过，15 项旧报告可比探针也通过；旧 baseline 不含 album 探针，因此新探针按绝对门限启动，不声称相对提升。当前源码隔离 Desktop build 通过。临时离线库、无可见窗口、未访问正式 dataRoot；真实桌面和 CI 尚待验收。[结果、报告、限制、构建及回退](2026-12-02-plan-album-scoped-reads.md)

## Plan Album 历史读取范围收窄（2026-12-02）

计划专辑操作面板的 4 秒轮询此前拉取并解析完整目录/绑定/操作历史，账号目录读取也会遍历全部旧快照。现在面板按当前 run 读取绑定和操作；目录、绑定、操作及恢复查询都走新增 SQLite 部分索引，内部 operation 上下文按 ID 直读。旧 status 无参完整查询保留。18/18 定向测试通过；每类历史加入 10,000 条无关记录（共 30,000 条）后，30 次 status + catalog 组合读取 P95 为 0.19ms，五个查询计划均命中索引，50ms 门禁通过。TypeScript 与隔离 Desktop build 通过。未跑 Electron journey、可见桌面、真实 dataRoot 或 GitHub Actions；该延迟来自合成 fixture。索引在大旧库会后台构建；构建期间仍用兼容查询。[实现、边界、输出和回退](2026-12-02-plan-album-scoped-reads.md)

## 发布历史 10 倍冷/热读取继续优化（2026-12-02）

发布历史自动首读/筛选不再绕过 10 秒结果缓存，只有“刷新记录”显式强制刷新；缓存失效由全局任意写入收窄为账号、作品/艺人、已提交单元和发布回执源记录。高频计划状态保存不驱逐缓存，模板关联变更可能延迟至 10 秒。番茄目录扫描保留父目录 canonical path、Dirent regular-file 与 lstat 校验，跳过逐回执冗余 realpath，并将有界读取并发从 16 调至 128。10x Electron 全链路临时夹具（10k 计划、10k 任务、三平台各 10k 回执）通过：最新保存报告 cold bridge 414.4ms、20 次 warm P95 1.2ms、Core queue wait P95 0ms、Core tick P95/P99 20.4/27.7ms；另一次同负载测得冷读 950ms，说明冷读受本机状态影响，仍需独立 Windows 主机复验。3k 番茄文件目录专项 cold 263.80ms、warm P95 23.30ms、30 秒重验 71.57ms；发布历史与目录专项 8/8、TypeScript 和隔离 Desktop build 通过。仅合成数据、隐藏 Electron；未访问正式 dataRoot、未启动可视客户端、未跑 GitHub Actions。详细范围、报告、陈旧度边界和回退见[性能交接](2026-12-02-publication-history-cache-cold-scan.md)。

## Plan Center dashboard 服务端分页（2026-12-02）

计划中心 4 秒轮询从全量定义读取改为 Core/SQLite 服务端搜索与分页，每页默认 50 条；旧 `planCenter.dashboard {}` 数组契约保留，详情/编辑入口按需读取，deep-link 页码可回查计划。10k 合成计划分页 Core P95 20.67ms；Renderer 1k 计划/任务首屏 P95 415/369.3ms、搜索 8.5/286.6ms；隐藏 Electron 1k journey 的计划/任务 RPC Main/Core P95 为 117.5/6.6ms、任务分页桥接 5.3ms、Core tick 6ms、队列等待 0ms。过程中还定位并修复 Electron 的 `SQLITE_ERROR: no query solution`：通用 Plan Center ID 批量读取误强制计划定义专属的 partial index，删去该 hint 后任务分页及关联计划恢复。TypeScript、隔离 Desktop build、计划/任务分页专项门禁通过。计划中心 integration suite 30/32，两个计划并行/重启对账断言失败，未对 clean baseline；隐藏窗口 UI 探测受节流，仅作信息，真实 dataRoot/可视桌面、GitHub Actions 未验收。[实现、结果、限制与回退](2026-12-02-plan-center-paginated-dashboard.md)

## Plan Center dashboard 阶段观测（2026-12-02）

为识别全量 Plan Center dashboard 的非数据库成本，新增固定脱敏阶段计时。10k 合成计划两次阶段 P95：definitions 159.2/140.1ms，latest/active runs 11.2/10.8ms；阻塞检查和组装低于 5ms 记录阈值。两次全 Electron 旅程均因同时出现 history 排队/冷读超预算而失败，已保留报告，不作为基线；性能套件复跑有 1 项 0.76ms 边缘门禁失败，隔离单测重跑通过。TypeScript、隔离 build 和 dashboard 定向用例通过；Plan Center 全套 31 项有 2 个其它断言失败，clean-base 对照未做。下一步评估 dashboard 分页读取，保持搜索/排序/详情兼容。[实现、报告及限制](2026-12-02-publication-history-async-topk.md)

## 发布历史 10 倍 Electron 冷/热旅程及异步文件扫描（2026-12-02）

发布历史首个全平台查询之前被 30k 回执冷读卡在番茄文件系统阶段。番茄回执读取改为最多 128 并发的异步 I/O，同目录并发冷读合并；默认不按提示词引擎筛选时只保留所需 top-K 行，仍精确返回匹配总数。10,000 计划/任务、30,000 条三平台历史的最终隔离隐藏 Electron 旅程通过：保存的 latest cold bridge 414.4ms、warm P95 1.2ms；同负载重复冷读从 950ms 到 414.4ms，表现出明显本机状态差异。当前发布历史专项 8/8、TypeScript 与隔离 Desktop build 通过。真实库、可视客户端和 GitHub Actions 尚未验收。原因、文件、报告、限制和回退见[发布历史性能交接](2026-12-02-publication-history-cache-cold-scan.md)。

## 任务中心把受阻终态误判为仍在执行（2026-12-02）

任务计划全部结束后，父运行已记为 `partial`，但看板的 `activeLinkedPlan()` 仍把子计划 `blocked` 当作活动计划，覆盖任务状态为“待处理”并显示“停止”。现将 `blocked` 与 `completed`、`failed`、`stopped` 一样视为已结算，结果状态按父运行记录显示，按钮自动恢复“立即执行”。调度器本身已将 `blocked` 作为失败并继续后续计划，此改动统一看板活动态判定。仅静态检查，未运行测试、类型检查、构建或桌面验收。[改动、验证范围和回退](2026-12-02-publication-task-terminal-button.md)

## AI 作词歌名去除全部空格与符号（2026-12-02）

AI 作词歌名的现有校验本来会移除标点和表情，但保留普通空格；提示词也允许词间空格。现在校验归一化只保留文字、字母附加音标和数字，所有空白、标点、符号和表情都会被删除；模型提示同步禁止空格和符号。规则应用于普通作词、纯音乐及灵感标题字段。只做静态差异检查，未运行测试、类型检查、构建或客户端验收；历史结果和数据没有改写。[细节和回退](2026-12-02-ai-lyrics-title-character-policy.md)

## 番茄署名缺失错误显示具体艺人名（2026-12-02）

番茄合作艺人列表未找到署名时，上传歌曲行/批次摘要现显示未匹配的艺人名；手动上传接口的错误回复也包含该名字。自动目录上传的扫描阻断项和逐首失败日志新增 `missingArtistName`，覆盖扫描预检与运行时重新解析。错误码仍为 `FANQIE_ARTIST_NAME_NOT_FOUND`，便于原有识别和重试逻辑兼容。仅静态审阅；未运行测试、类型检查、构建或浏览器操作，也未改动执行记录、生产数据或桌面入口。[原因、文件、验证范围和回退](2026-12-02-fanqie-missing-artist-name.md)

## Plan Center tick 改为 run-scoped 同步（2026-12-02）

10 倍合成 Electron 旅程把 `tickPlanCenter` 中三类同步的历史全量读取定位为慢点：每秒分别全量解析 Plan Center runs/items/stages；1 万 plan/task、3 万发布历史夹具下 `planCenter` phase P95 220.5ms，Core tick P95/P99 238.3/262.9ms。tick 现在先按 scheduler 的 run ID 做索引重读，只同步这些 run 及其歌曲/阶段记录；已在本 tick 完成的 run 仍被重读纳入收尾。Fanqie/workflow ready 检查改为集合查找，publication 返回仅包含本轮 run 的状态。显式全量 API/操作仍保持原读取语义。10 倍 Electron 改后 tick P95/P99 28.5/44.9ms（约降 88%/83%），无错误或 100ms 以上阶段；完整旅程另因发布历史冷读 1,331.2ms 超过 1,000ms 而失败，历史查询仍待治理。性能 suite 58 通过、1 项因 symlink 主机策略跳过；Plan publication 19/19，TypeScript 检查与隔离 Desktop build 通过。未访问作品库、账号或当前桌面指针；可视客户端、GitHub Actions、10 倍历史冷读门槛未验收。[根因、改动、证据和回退](2026-12-02-core-tick-run-scoped-sync.md)

## 番茄目录上传部分修复漏设 AI 声明（2026-12-02）

用户日志第 37 首在 `upload:audio` 回读超时后进入局部修复；当时 `fillSong` 只修复缺失的音频/歌词/封面/标题/署名字段，而 AI 声明只在完整填充时执行，导致新歌卡片保留平台默认选项。最终读回抛出 `FANQIE_METADATA_READBACK_REQUIRED:ai-usage`，但 trace 没有识别带字段后缀的元数据错误码，所以 UI 显示成浏览器操作失败。现每次完整或局部填充都会幂等地核对并设置 AI 声明；具字段后缀的元数据读回失败映射为明确元数据错误，并保留脱敏日志里的具体字段。只静态审阅并通过针对文件的 `git diff --check`；未运行测试、类型检查、构建或浏览器操作。初始音频回读超时仍可能由网站/网络导致，当前修复只确保恢复填表不会漏掉 AI 声明。没有重放上传、修改执行记录或越过合同确认边界。详情见[番茄局部修复与 AI 声明交接](2026-12-02-fanqie-partial-repair-ai-disclosure.md)。

## 番茄上传签约前同名作品误拦截（2026-12-02）

本次日志中 `first-step:authorization-readback` 和 `directory:receipts` 均成功，单首回执已识别；随后 `authorization:check-receipts` 报 `FANQIE_AUTHORIZATION_WORK_MISMATCH`，自动化尚未执行 `authorization:mode`，故页面停在签约模式未选状态。原因是授权核对对所有流程都要求目录中同名待授权作品唯一，但从刚上传页面进入时，回执已按本批作品 ID 精确关联，页面本身也持有本批作品。现只在需要从目录按标题选择的路径要求标题唯一；上传页继续核对精确作品 ID、标题、待授权状态和页面作品清单。授权核对失败日志现额外记录固定检查阶段和同名待授权数量，便于区分 ID、标题、状态和重复标题原因。没有放宽批次范围、合同确认或签署边界。只做静态检查，未运行测试/构建或操作番茄账号，执行记录和生产数据未改。详细原因、限制和回退见[签约前回执匹配修复](2026-12-02-fanqie-upload-authorization-receipt-match.md)。

## Electron 任务中心 IPC 采样稳定性（2026-12-02）

任务中心 publicationTasks.page 的 Electron bridge 探针从导航间接取得十余个样本改为 preload→Main→Core 连续采 30 次，并校验每次返回 50 条任务。两次 1k 合成 Electron journey 的 bridge P95 均为 2.5ms，Main/Core RPC P95 为 3.5/2.5ms 与 3.0/2.2ms；同口径 18/18 比较通过。旧报告缺少新采样配置时跳过任务页和汇总 RPC 的相对比较，绝对预算仍保留。完整性能 suite 56 通过、1 项因 Windows symlink 策略跳过。仅改 benchmark/comparator/test；未修改客户端运行逻辑或真实数据。隐藏窗口交互耗时受 frame throttling 影响，真实可视 Browser/desktop、GitHub Actions 与正式 dataRoot 验收仍待完成。[交接、报告、限制和回退](2026-12-02-electron-task-page-sampling-stability.md)

## Electron Core tick 性能门禁（2026-12-02）

Electron 隔离性能旅程先前没有汇总已存在的 Core `studio.tick` 遥测。现报告 tick P95/P99、最大值、≥100ms 慢阶段最大值和错误数；门禁预算为 50/100/250ms，candidate 必须有 tick 样本且无 tick 错误。旧基线缺少字段时不伪造相对比较，候选仍通过绝对预算。1k plans/tasks、3k 发布回执隐藏 Electron journey 得到 62 个 tick：P95 25.3ms、P99/最大 33.7ms、慢阶段 0 样本、错误 0。完整 performance suite 54 通过、1 项 symlink 策略跳过、0 失败；定向门禁 12/12，隔离 Desktop build 通过。真实 dataRoot、可视 Electron 和 GitHub Actions 未验收；真实 tick 的 10x Electron 压力样本待补。[实现、报告、限制和回退](2026-12-02-electron-core-tick-budget.md)

## 任务计划终态连续派发性能回归（2026-12-02）

派发时延测试过去只用 `completed` 模拟计划结果，未覆盖失败/停止/阻塞。现有 Core queue 性能旅程新增 `completed → failed → stopped → blocked → completed` 五计划序列，要求每种终态都继续启动下一计划。定向性能测试通过：首计划 1.4ms，四种终态后的最大交接 2,026.3ms；完整性能套件再次通过（52 项通过、1 项因 symlink 策略跳过、0 失败），派发最大交接 2,022.6ms，均低于 3,000ms 上限。只改 `tests/performance/publication-task-dispatch-latency.test.mjs`；性能 README、治理计划、项目台账和详细交接同步更新。GitHub Actions 尚未运行；本地同步 Core 工作仍不可抢占，也未做真实 dataRoot/可视客户端验收。[实现、验证边界和回退](2026-12-02-publication-task-dispatch-tick-coalescing.md)

## 发布历史时间戳解析缓存（2026-12-02）

全平台历史热读反复解析时间值。Core 增加 512 项上限的时间戳 LRU，性能夹具新增重复/唯一时间戳两类分布，Electron workflow 对两类分别配对比较。相同 3k 夹具下重复时间场景：热读 bridge P95 74.9→32.2ms，Core history 68.8→31.0ms；唯一时间场景：83.8→70.3ms，Core history 82.4→69.4ms。4 组结果均通过各自 14/14 比较；唯一时间场景 Main history P95 99→116.7ms（+17.9%，在 +25% + 5ms 内）。性能套件 52 通过、1 项因 symlink 策略跳过，tsc 通过；workflow YAML 经 Prettier parser 检查。真实作品库、可视桌面、GitHub Actions 未验收；没有切换桌面入口。[实现、报告、边界和回退](2026-12-02-publication-history-timestamp-cache.md)

## 发布历史全平台基准与汽水重复点查优化（2026-12-02）

数据看板默认的全平台 `publish.history` 基准此前误用了番茄单平台过滤。现改为临时夹具番茄/汽水/腾讯各 1,000 条、20 次热读，经 Electron Renderer→preload→Main→Core 无筛选查询；已有汽水正式歌名时跳过无用作品点查，并拆分番茄缓存读取和回执映射阶段。同口径优化前后门禁 14/14：冷/热 bridge P95 528.6/197.1ms 降为 454.8/190.8ms，汽水阶段 85.5→41.3ms，history DB query count P95 1,037→40。缓存读取/映射 P95 7.8/37.2ms。无头 Chromium 1k 计划/任务旅程 ready P95 406/352ms，搜索 7.7/287.7ms，计划详情/任务展开 115/93.5ms。完整性能套件 51 通过、1 项因 Windows symlink 主机策略跳过；`tsc` 和隔离 Desktop build 通过。旧番茄单平台报告不参与 history/聚合 RPC 比较，其他 RPC 6/6；真实数据、可视客户端、GitHub Actions 和网络均未触碰。30 秒全目录重验预算调整为 350ms，页面热读 250ms 门槛不变。下一步治理映射及跨平台合并的剩余开销。[详细交接、报告和回退](2026-12-02-publication-history-all-platform-benchmark.md)

## 苏诺文生音乐纯音乐开关等待超时（2026-12-02）

第 29 次执行在填写灵感来源后，于纯音乐开关等待阶段超时，生成请求尚未提交。艺人快照的 `voice: instrumental` 已经映射为计划 `songType: instrumental`，并传入浏览器输入；页面 HTML 显示 Element Plus 的 `role="switch"` 输入框为隐藏 input。文生音乐分支误用可见元素过滤器查找该 input，导致已挂载控件也无法命中。现直接定位隐藏状态 input 读取 `aria-checked`，需要切换时继续点击可见的 `.el-switch__core` 并读回状态。只改源码定位器，没有改写执行记录、真实数据、账户配置或提交供应商请求。仅完成静态核对，未运行测试、构建或客户端验收；正式客户端数据指针不存在，未更新桌面入口。回退方法是恢复 `suno-cn-browser-page.ts` 的旧定位行。详细记录见[纯音乐开关定位修复](2026-12-02-suno-cn-text-instrumental-switch.md)。

## 发布历史 IPC 阶段诊断（2026-12-02）

`publish.history` 在 1,000 条合成番茄回执上的 Electron Main/Core P95 为 142.7/142.4ms，trace 关联 SQLite 仅 1.2ms；番茄回执文件阶段 P95 138.2ms，Core queue wait 0ms。已补 5ms 以上 Core 查询阶段遥测，并将数据库/非数据库分解纳入 journey 报告。完整性能 suite 50 通过、1 因主机 symlink 策略跳过；全仓 TypeScript 检查和隔离 Desktop build 通过。没有访问真实库、账号、桌面入口或 GitHub Actions。下一轮分别测缓存冷读/热读并细分文件 stat、缓存 miss 与映射开销。[本轮交接](2026-12-02-publication-history-phase-diagnostics.md)

## AI 作词本地初始化 SQL 语法修复（2026-12-02）

AI 作词页“生成歌名与风格”持续报 `sql-syntax` 的直接原因已确认：新增的标题历史 SQL 多一个右括号，导致内置/自定义提示词查询在 SQLite 解析阶段失败，任务未写入、文本 API 未派发。已移除多余括号；此前怀疑的历史 JSON 标量问题不是本次报错根因。没有清理作词记录或迁移数据库。工作区内存 SQLite 定向准备已在上一轮证明删去该括号后四种表/模板组合均可解析；本轮未运行项目测试、构建或真实模型调用。`verified-desktop.json` 仍缺失，正式库和已安装客户端未触碰，因此当前修复只在源码中。详见[SQL 语法修复交接](2026-12-02-ai-lyrics-sql-syntax-fix.md)。

## Electron 上传历史 IPC 性能旅程（2026-12-02）

补充验证：完整 `tests/performance/*.test.mjs` 共 50 项，49 通过、1 项因 Windows 主机策略禁止文件 symlink 而跳过，0 失败。

数据看板 `publish.history` 已纳入隔离 Electron journey：1,000 条临时合成番茄回执经 Renderer/preload/Main/Core 的 bridge P95 为 142.8ms，Main/Core RPC 为 141.7/141.4ms，queue wait 0.1ms，低于 1,000/500/300/50ms 门槛。定向比较/遥测测试 7/7，隔离 Desktop build 和真实 Electron 隐藏窗口旅程通过。旧报告缺少多项同类 RPC，比较器会注明基线不可完全比较，并仅对可比单项做相对比较；候选绝对预算始终强制。没有使用正式库、真实账号或可视客户端。后续仍需覆盖更多自动轮询读路径、GitHub Windows workflow 实际运行，以及获授权的可视双端验收。[本轮交接](2026-12-02-electron-publication-history-journey.md)

## 番茄上传历史目录缓存（2026-12-02）

番茄回执文件夹每次历史刷新不再重复枚举目录和逐文件 `lstat`；3,000 条隔离 JSON 首次扫描 340ms，未变化刷新 P95 12.34ms（完整性能套件 19.09ms），缓存热路径对上传文件 `lstat` 和目录枚举均为 0。应用内原子替换、新增、删除立即触发重扫；外部原位覆盖由 30 秒全量校验发现。历史/Headless Chromium 与缓存回归 6/6、完整性能套件 48 通过/1 项因 symlink 策略跳过、全量 `tsc` 和隔离 Desktop build 通过。后续 Electron `publish.history` IPC journey 已完成；真实 dataRoot、可视客户端和 GitHub CI 仍未验收。[实现、证据、限制和回退](2026-12-02-fanqie-history-directory-cache.md)

## AI 作词本地初始化 SQLite 错误续查（2026-12-02）

第 25 次苏诺纯音乐执行已把失败定位到 `lyric-job-initialize`，原生码为 `SQLITE_ERROR`；任务尚未创建成功，因此文本 API 请求未发送。标题历史 SQL 存在非数组 `versions` 被提取后再次按 JSON 解析的风险，现改用 JSON path 形式读取数组长度；Core、计划诊断和 AI 作词页现在保留安全 SQLite 类别，后续可区分 `malformed-json` 等原因。此风险与症状吻合，但旧日志未保存具体错误子类，尚不能认定就是第 25 次的实际原因。`tsc --noEmit --pretty false` 通过；未运行测试、构建或付费调用。正式桌面指针缺失，没有触碰生产库，源码尚未进入正在运行的安装版。详见[SQLite 初始化诊断与限制](2026-12-02-ai-lyrics-sqlite-initialization.md)。

## Plan Center AI 作词初始化失败诊断（2026-12-02）

第 24 次苏诺纯音乐执行中的 `TEXT_CONFIGURATION_REQUIRED` 是旧 `tickPlanLyrics` 对多种本地初始化异常的通用兜底，不能据此断定文本配置缺失。快照显示 DeepSeek 路由非空；`outputs.lyrics=false` 对纯音乐是正常值，文本阶段仍产出歌名和器乐风格提示词。现在作词阶段失败会记录固定本地阶段、异常类别和脱敏校验摘要，旧错误提示明确说明原因已不可恢复；本地失败重试也标示费用可能性。`tsc --noEmit --pretty false` 通过；未运行测试、构建、真实服务或可视客户端。正式数据指针不可用，未触碰生产库或桌面入口。详见[诊断与回退](2026-12-02-plan-lyrics-setup-diagnostics.md)。

## 上传历史汽水回执读取（2026-12-02）

汽水历史只将已提交歌曲 JSON 交给 JavaScript；Tencent 客户端和番茄计划来源分别用部分索引筛出 `submissionByClient=true`、`uploaded/unknown` 回执。25k 汽水状态下全前缀/SQLite 筛选 P95 为 135.56/59.79ms；25k 非客户端 Tencent 投稿为 50.28/0.12ms；25k 无回执番茄状态的聚焦 P95 为 39.07/0.16ms。其后加入番茄目录指纹缓存，详见本页最新交接。汽水仍扫描 `plan-workflow-publication:` 前缀；其他历史来源和跨源聚合仍待治理。未访问正式 dataRoot、未验收 Electron 历史 IPC、未启动或更新桌面客户端、GitHub Actions 未运行。[来源筛选与回退](2026-12-02-publication-history-qishui-source.md)

## 上传历史提示词元数据按页读取（2026-12-02）

数据看板上传历史每 8 秒刷新，过去重复扫描全部 Plan Center run/item 来补提示词引擎。现在默认先筛选、去重、分页，再只为当前 50 行批量查模板；按提示词引擎筛选仍解析所有候选，保证总数与筛选语义。25,000 组无关 run/item 下页查询最新 P95 6.65ms，专项索引测试通过。性能/Core/Renderer/snapshot suite 90 项中 89 通过、1 因 Windows symlink 策略跳过；上传历史 headless Chromium 回归 3/3、全量 TypeScript 检查、隔离 Desktop build 和 hidden Electron IPC journey 通过。最新 build 的 Main/Core RPC P95 22.8/21.9ms，Core queue wait 0ms。发布历史来源本身仍全量枚举并跨源合并；未读取正式数据库、未更新可见客户端、GitHub Actions 未触发。[实现、限制和回退](2026-12-02-publication-history-prompt-scope.md)

## 番茄并行上传、AI 作词评分重试与歌名去重（2026-12-02）

番茄同账号多计划运行此前受账号级互斥和共享页面猜选影响；当旧页位于上传/合同流程时，新流程会误报“请先核对当前番茄页面，并将工作标签页切换到创作首页”。现为各计划运行提供独立原生窗口/Page 与 run 级锁，保留已有窗口和登录上下文。AI 作词评分此前直接严格解析 JSON，模型回复带围栏/解释文字或字段格式不合格便会失败；现在可容错解析，并在格式错误时最多额外计费重试两次，revision 范围不匹配仍单独失败。歌名此前仅向模型提示同艺人最近 50 个作品标题，保存阶段无并发安全去重；现按稳定提示词引擎对最近 500 个逻辑作词任务的主/备歌名及改写标题规范化，并在事务中拦截重复、最多重新生成两次。

涉及 Fanqie 目录上传页面、session、run、broker 和计划派发器；AI 作词 Core/shared contracts 及 Lyrics/Plan Center 的错误和重试提示。共享工作区 `tsc --noEmit` 通过；`git diff --check` 将 CRLF 识别为行尾空白后通过。没有新增或运行测试、构建、模型调用、可视客户端或真实番茄投稿。番茄是否允许同账号并行投稿仍需真实服务验收；真实模型计费和并发下的评分体验未验收。缺少稳定模板 ID、且历史提示内容已变化的旧标题可能无法纳入 500 首历史。当前 `verified-desktop.json` 不存在，未访问正式数据库或更新桌面入口。详见[番茄并行窗口交接](2026-12-02-fanqie-parallel-directory-windows.md)与[AI 作词评分/去重交接](2026-12-02-ai-lyrics-scoring-and-title-dedupe.md)。

## 苏诺文生音乐字段合并与控制错误定位（2026-12-02）

计划中心与直接执行面板的文生音乐现共用“音乐风格 / 文生灵感来源”单一输入；旧计划仍优先读 `inputs.style`，缺少时回退读旧 `inputs.inspiration`。原 `SUNO_CN_CONTROL_UNAVAILABLE` 宽泛捕获现会产出固定操作阶段和异常类别码，界面显示对应诊断，旧错误码也保留历史提示。全量 `tsc --noEmit --pretty false` 与定向 `git diff --check` 通过。旧执行日志无法反推当时失败控件；未运行测试、构建、客户端或真实网页生成。当前 `verified-desktop.json` 缺失，没有访问正式数据或更新桌面入口。详见[字段合并与控制诊断交接](2026-12-02-suno-text-music-style-and-control-diagnostics.md)。

## Electron IPC 基线回归门禁（2026-12-02）

Windows 性能 workflow 现在先创建隔离 baseline worktree 并安装其锁定依赖，再将基线/候选 Desktop build 运行在独立合成 dataRoot 下；Main/Core 总体 RPC、dashboard/task page/task progress 和 Core queue wait 加入相对（+25% + 5ms）与绝对预算。候选绝对门槛仍是 500/300/50ms；旧基线无 telemetry 时会显式报告绝对-only bootstrap。比较器测试 5/5；全性能/Core/Renderer suite 89 项中 88 通过、1 跳过。候选 hidden Electron：Main/Core P95 22/21.3ms，queue wait 0ms。workflow 只完成静态步骤顺序核对，当前环境没有可用 YAML parser/actionlint；实际 CI 尚未触发，hidden window 画面响应仍不作为用户体验指标。[设计、测试与回退](2026-12-02-electron-ipc-baseline-gate.md)

## 任务中心计划派发 tick 连续性（2026-12-02）

Core 队列现在把运行期间到达的定时 tick 合并为一个后续 tick，避免长 tick 完成后再额外等一个整秒周期；交互请求仍按原公平规则优先。真实 1 秒周期的四计划合成旅程：首计划 2.6ms，后续派发最大 1,008.7ms。Core/性能回归 84 项中 83 通过、1 项因 symlink 策略跳过，最终隔离 Desktop bundler build 已重建通过。类型检查仍报 `src/main/plan-pule.ts` 3 条诊断。正式数据和可视客户端未验收。[实施和回退](2026-12-02-publication-task-dispatch-tick-coalescing.md)

## Plan Center 发布历史按 run 定向读取（2026-12-02）

Plan Center 打开 run detail 时，发布关联记录不再解析整段 settings 前缀；改用按 runId 的 partial index。25,000 条合成记录下，索引读取 P95 0.20ms，旧过滤路径 24.56ms。合并派发连续性用例后 Core/性能回归 84 项中 83 通过、1 项受 Windows symlink 策略跳过；最终隔离 Desktop bundler build 通过。全仓 typecheck 有 `src/main/plan-pule.ts` 3 条诊断，未连接正式数据、未更新桌面入口或做可视验收。[改动、测量与回退](2026-12-02-plan-center-publication-run-link-index.md)

## 任务中心服务端分页读取（2026-12-02）

任务列表 4 秒轮询现由 `publicationTasks.page` 在 Core/SQLite 侧搜索、过滤和分页，默认只返回 50 个任务及其所关联的计划摘要；完整计划选项仅在打开任务编辑器时读取。旧 `publicationTasks.list` 仍保留兼容。10,000 任务合成夹具证明无全量任务前缀 API 读取、JSON payload 小于旧定义列表的 1/20；新 partial index 下 Core page P95 1.05ms，EXPLAIN 未使用临时排序。旧库超过 2,000 行时后台建索引，构建期间查询仍可回退。1,000 项 Chromium task center ready P95 355ms；隔离 Electron Main/Core page P95 11/10.6ms、队列等待 0ms。性能 workflow 的 Node 版本已对齐 Node 24，但未触发 GitHub Actions。专项 IPC/分页/离线测试与隔离 Desktop build 通过。类型检查仍有 `plan-pule.ts` 3 项相邻诊断，完整任务及相关 UI suites 有未基线对照失败；未连接真实 dataRoot、未开可视客户端或更新桌面入口。详见[本轮交接](2026-12-02-task-center-paginated-dashboard.md)。

## 任务中心展开进度定向读取（2026-12-02）

展开任务详情现在经 `publicationTasks.progress` 单独读取一个任务的计划进度，原任务列表轮询不再因展开状态改变或重复聚合详情；旧 IPC 参数仍保留兼容。5,000 条合成计划下进度读取 P95 0.28ms、未扫描计划前缀；1,000 项 Chromium 展开 76ms 且无列表重读，隔离 Electron Main/Core progress RPC P95 1.8/1.5ms。隔离 Desktop build 通过。全仓类型检查仍有 `plan-pule.ts` 3 条相邻错误，单独任务中心套件 35/46，11 项未作基线归因；未接触真实库、未开可视客户端/更新桌面入口。详见[本轮交接](2026-12-02-task-center-expanded-progress-query.md)。

## Plan Center 页面操作刷新范围（2026-12-02）

打开计划详情、编辑、诊断、导出和模型目录刷新不再无差别重读计划 dashboard、历史和 run detail；列表执行/删除只刷新列表，详情内恢复/重新生成刷新列表和历史，运行详情随 runId 自动加载，其他状态命令保留完整刷新。1,000 项 Chromium 合成旅程测得详情打开 113.5ms，读取仅 `planCenter.read` 与 `planCenter.history`；隐藏 Electron Main/Core RPC P95 63.7/60.8ms、Core 队列等待 0ms。Desktop bundler 构建与 Browser/Electron 隔离旅程通过。全仓类型检查仍被相邻 Suno 页面接口的 `creationMode` 类型错误阻断。未访问真实数据根、未启动可视客户端或更新桌面入口。详见[交接记录](2026-12-02-plan-center-refresh-scope.md)。

## 苏诺之音增加文生音乐模式（2026-12-02）

计划节点和直接执行面板都可选择「文生音乐」，灵感来源可映射上游字段，纯音乐开关依据艺人歌曲类型；旧配置默认仍走自定义模式。文生模式以提交前列表基线确认两首新歌并改为计划 A/B 歌名，后续 WAV、封面与归档沿用已有流程；自定义模式保持原逻辑。源码未运行测试、类型检查、构建或真实官网生成；桌面指针当前不存在，没有更新客户端。改动、验证范围和回退方式见[苏诺之音文生音乐模式](2026-12-02-suno-cn-text-to-music.md)。

## Plan Center 执行启动历史读取续轮（2026-12-02）

每次 Plan Center 执行请求原先扫描整个 run 历史查幂等 requestId，创建时又读取所有阶段/发布/专辑关联记录。已改用 requestId 部分索引和按计划活动 run 定向读取。12,000 历史 run + 36,000 关联记录的专项合成回归通过，启动约 4.6ms；全性能套件 33 通过、1 项因 Windows symlink 策略跳过，tsc、隔离 build、Chromium/Electron 合成旅程通过。修正测试中的异步索引等待及定向查询观测后，完整 Plan Center 集成套件为 29/31；剩余 2 项并行调度与恢复对账断言未作干净基线比较。真实用户数据和可视桌面未验收，未改桌面指针；完整边界见[交接记录](2026-12-02-plan-center-run-start-history-index.md)。

## 全平台性能治理双端基准续测（2026-12-02）

当前工作区快照已移除增长型作品/任务/运行历史数据：10x Core 30 样本 P95 2.395ms、payload 4,546 bytes、Repository read telemetry 22 行。1,000 项 headless Chromium 计划/任务 ready P95 408/368ms、搜索 9/15ms；隐藏 Electron Main/Core list RPC P95 27/26ms、Core queue wait 0ms。隐藏 Electron 的 click/frame 约 2 秒是隐藏窗口节流测量，不是可视 UI 指标。所有数据来自合成库和隔离 Desktop build；没有访问真实 dataRoot、启动可见客户端或触发 GitHub CI。Core 全表和 legacy 慢探针是对照组，后续需按生产可达调用分类，再决定优化项。[基准交接与下一步](2026-12-02-performance-dual-end-benchmarks.md) · 报告目录 `../rainfall-studio-build/performance-governance-audit-20261202/`

## 番茄上传后签约模式等待页面就绪（2026-12-02）

确认上传后，签约页标题和授权歌曲列表可能先于签约模式卡片的异步渲染出现。现在执行 `authorization:mode` 前增加 `authorization:wait-signing-mode-page`：要求文档 `readyState=complete`、当前歌曲列表与本批完全匹配、独家/非独家两张卡片均可见且所选项可用，并连续两次检查稳定后才点击；最多等待 20 秒，超时留截图和明确错误码。没有使用可能被官网长连接阻塞的 `networkidle`。仅静态差异检查；未运行测试、构建、官网操作或更新客户端。详细改动和回退见[番茄未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)。

## 番茄正常上传在回执核对阶段误报范围变化（2026-12-02）

最新 trace 的 10 首歌曲已点击“确认上传”，随后进入合同选择页；回执核对遍历之前扫描出的 23 条同账号未决任务时，将 `pendingJobId` 所指的有效任务又要求其旧 `download.id` 必须等于本次重扫的 item ID，因文件/目录重扫 ID 变化而整轮报 `FANQIE_BATCH_SCOPE_CHANGED`。保留账号哈希与平台 UID 的严格校验，允许可信 journal job 引用跨重扫 ID 匹配；回执诊断复用当前 job 列表，避免额外磁盘扫描。另确认 23 条旧任务处于 `upload:lyrics`（4 首）或 `open-finished-release`（19 首），均未到最终确认、没有官方回执或归档证据；新流程按同账号和音频 SHA 自动归档重排，文件/目录 ID 变化不再挡住这些歌曲。最终确认后的歌曲查询按作品 ID 基线等待回执，旧同名作品不算新回执；本地活动 job 缺失时也不会仅因缺本地记录而拦截。原批次 2 首已有官方作品 ID、8 首已最终确认但没有可确认回执，仍不自动重放；另有 1 首缺封面。改动涉及 `src/main/fanqie/directory-run.ts`、`src/main/fanqie/catalog-lookup.ts`、`src/main/fanqie/directory-trace.ts` 与 `src/shared/fanqie-catalog.ts`，未构建或更新客户端，也未重传、归档或改写生产任务。`tsc --noEmit` 仍被工作区其他文件 `src/core/publication-tasks.ts:226` 的未声明 `Row` 错误阻断；本轮没有运行测试和可视客户端验收。细节与回退见[番茄未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)。

## 全平台性能治理最新续轮（2026-12-02）

Main API 凭据 broker 原先用一个全局独占锁包住 provider 回调，DeepSeek/音乐/图片等外部网络等待会串行阻塞不相关调用及凭据读取。现在只读凭据与 provider 操作走共享通道，默认最多 8 个、硬上限 32；凭据写入、清除及既有 `runExclusive` 工作仍走公平独占通道，排队写操作会关门阻止新读取饿死它。Main 性能日志仅记固定操作名、锁等待和持有时长。定向凭据集成 23/23、Core/Renderer/性能套件 70 项中 69 通过、1 项因主机不允许创建文件 symlink 跳过；全量 `tsc --noEmit` 与隔离 Desktop build 通过。最新 1,000 计划/任务合成 Chromium P95 422/356ms；隔离 Electron Main/Core RPC P95 31.9/29.8ms、Core 队列等待 0ms。构建及 JSON 报告在 `../rainfall-studio-build/performance-credential-rwlock-final2-20261202/`。隐藏 Electron 的 UI frame/click 约 2–3 秒只作诊断，不代表可视体验。另修复番茄 trace 类型与字段命名不一致以恢复全仓类型检查。未读取正式作品库、未启动/更新可见客户端、GitHub CI 未触发，RF-032 继续推进。完整变更、影响、未验证和回退方法见[性能治理执行交接](2026-11-30-platform-performance-governance.md)。

Renderer 全局查询调度器现在对失败的自动轮询按 query key 实施指数退避：默认 2 秒起步、最多 60 秒；手动读取可立即绕过，后续成功会清除退避，旧请求迟到时不会覆盖更新结果。退避状态最多保留 512 个 key，调度遥测仍不记录 key/参数。性能/Core/Renderer 汇总回归 70 项中 69 项通过、1 项因 Windows symlink 主机策略跳过；全量 `tsc --noEmit` 和隔离 Desktop build 通过。1,000 计划/任务无头 Chromium 首屏 P95 为 412/367ms，搜索 P95 为 12/11.9ms；隐藏 Electron Main/Core RPC P95 为 44.7/41.6ms、Core 队列等待 0ms。隐藏窗口 UI 点击仍受 frame throttling，不能代表可视响应。构建及报告在 `../rainfall-studio-build/performance-query-backoff-20261201/`。CI、有效 verified-desktop 指针和可视桌面验收仍待完成；没有访问正式作品库或启动客户端。详见[性能治理执行交接](2026-11-30-platform-performance-governance.md)。

## 番茄同名歌曲不再阻止上传（2026-12-02）

追加处理：孤立的待核对 journal 若找不到对应活动上传文件，且本次账号目录完整、上传编辑页关闭，该歌曲会重新排队；trace 会记录本地任务缺失。已显式释放的批次点击“立刻执行”会走新扫描并归档旧批次快照。当前源码仍未构建或更新客户端，23 条生产任务尚未定位或归档。

官网已有同名作品时，上传预检曾返回 FANQIE_OFFICIAL_RECORD_ALREADY_EXISTS，把歌名当成音频身份，导致不同歌曲也无法上传。现在完整目录读取后允许重复歌名；最终确认前的恢复也不因已有同名记录阻止上传。计划执行和单曲上传界面都提示同名作品仅供参考。未决任务仍只按同一账号和音频 SHA-256 保护；最终确认后的待核对记录仍需按提交前目录基线核对，不能只凭歌名释放。verified-desktop.json 仍缺失，因此本轮只改源码，未能定位或归档生产库中的 23 条活动任务。没有运行测试、构建或桌面验收。变更文件、边界与回退方法见[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)。

## 番茄 15:39 回执忽略问题复查（2026-12-01）

81 条事件的 trace 显示 23 首各有 1 条活动 `FANQIE_AUDIO_JOB_PENDING`，全部在 `directory:materials` 被拦，`batchSize=0`，没有 `directory:pending-receipt:auto-*` 事件；另 1 首缺封面。23 首 WAV/TXT/JPG 已在此前明确给出的 `<配置的下载目录>` 下定位到 5 个素素艺人目录。当前 `verified-desktop.json` 缺失，trace 未含生产账号 `dataRoot`/job 路径；未改写或归档任何生产上传任务。详见[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)。

## 全平台性能治理最新续轮（2026-12-01）

收件箱 Core API 已改为每页 50 条；5 秒状态轮询不再重复读取候选和投递历史。隔离 1x/30 样本 API P95 0.246ms，对照旧全量读取 9.163ms；10x/5 样本为 0.165ms 对 86.219ms。路由审计发现 `TextCandidates.tsx` 目前未挂到任何页面，故这只是 API/未使用组件优化，不能视为用户可见提速。补齐番茄执行 trace 字段类型及净化后，全仓 `tsc --noEmit`、Desktop build、无头 Chromium 和隐藏 Electron 计划/任务旅程均通过。候选 build 和旅程报告在 `../rainfall-studio-build/performance-inbox-candidates-final-20261201/`。GitHub Actions、收件箱实际页面接入、真实 dataRoot 和 Windows 可视桌面验收仍待完成；当前 verified-desktop.json 缺失，未读/改正式用户数据。报告和回退在[性能治理交接](2026-11-30-platform-performance-governance.md)。

## 番茄计划未决回执自动重试（2026-12-01）

新一轮计划执行扫描到番茄未决音频时，先核对账号对应的目标歌曲目录结果和上传编辑页：目标歌曲查询完整且没有旧任务之后的新作品、同账号同 SHA 的所有活动任务均可安全释放时，自动归档旧任务并在当前轮次继续上传；扫描同时用同账号音频 SHA 识别路径/目录 ID 变化的旧任务，避免漏进材料准备阶段。找到唯一新回执则登记并防止重传。单首范围或同名歧义只保留该首待核对；账号/会话级故障仍按现有规则暂停受影响轮次。逐首结果写入番茄执行 trace。详情、静态检查、未验证范围及回退见[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)。此轮没有真实账号操作或构建；当前 verified-desktop.json 缺失，尚未更新 Windows 客户端。

## 全平台性能治理最新进展（2026-12-01）

继续收窄旧版任务恢复/完成流程的 runs、steps、exceptions、completions 全表扫描，并把首页 Overview 放回首屏入口，保留其他页面按需加载。隔离基线 `45c31c5` 的 1x/10x Core 30 次对照、1,000 项 Chromium 计划/任务分页搜索旅程、Renderer bundle 门禁和最终 Desktop build 上 Electron hidden IPC journey 均通过。10x snapshot P95 877.832→2.553ms，Repository 读行 1,200,047→22，payload 69.6MB→4.5KB；Chromium 计划/任务首屏 P95 4.66/4.81 秒降至 413/355ms。性能/Core/Renderer suite 70 项通过、1 项因宿主禁止创建 symlink 跳过；`tsc --noEmit` 通过。GitHub Actions 尚未触发；当前没有 verified-desktop.json，未读取正式数据根、启动或更新客户端；Electron hidden 的 UI frame timing不代表可视体验。报告、构建、未验证项和回退见[性能治理执行交接](2026-11-30-platform-performance-governance.md)。

## 番茄未决音频提示歌曲名并隔离跳过（2026-12-01，已被后续修复取代）

历史实现曾把未决音频单首跳过并允许批次完成；这会让歌曲没有上传却被当作结束，不符合用户“所有歌曲都要上传”的要求。当前实现以[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)为准：待核对歌曲保留在 `needs_review`，不计为已完成；其余歌曲继续上传，且核对官网确认没有记录后可单首重试。此处仅作为旧行为记录，不应作为当前状态依据。

## 全平台性能治理续轮（2026-12-01）

性能遥测现在每 10 秒记录 Electron Main/Core 事件循环延迟峰值，每 30 秒记录两个进程 RSS/heap 与 Core SQLite/WAL 字节数；Renderer 每 15 秒报告调度器并发、队列和自动刷新完成/跳过计数，不记录 query key。真实 Electron 隔离旅程 RPC P95 为 27.5/25.4ms、Core queue wait P95 0ms；5 个延迟样本 P95 54.3/50.0ms，SQLite/WAL 2.28MB/99KB，仅作本机基线。性能及调度测试 33 项通过、1 项 symlink 策略跳过，`tsc` 和 Desktop build 通过。没有读取正式 dataRoot、启动或更新客户端；可视 Browser journey、GitHub Actions 和有效桌面指针验收仍待做。详见[性能治理交接](2026-11-30-platform-performance-governance.md)。

## 番茄自动化允许同名不同音频（2026-12-01）

番茄音乐目录扫描不再按歌名排除歌曲；上传目录流程也不再因官网已有同名记录阻止新的音频。相同音频哈希及仍未决的同音频上传继续保护。相同表单歌名会被安排到不同轮次，避免回执无法区分；每轮仍以作品 ID 基线匹配新投稿。旧扫描记录中的 `FANQIE_DOWNLOAD_SAME_TITLE` 说明已更新。测试期望已同步修改但未运行；仅做静态审阅和差异检查，未构建、未操作官网或生产桌面。首次只读盘点这 11 个目录时有 33 个 WAV，其中同名的两首可并存、一首缺封面；后续盘点时数量已变为 24。账号艺人目录映射和真实扫描日志尚未由当前桌面指针核实。详见[番茄同名歌曲按音频区分](2026-12-01-fanqie-duplicate-titles.md)。

## 番茄扫描歌名上限与艺人目录诊断（2026-12-01）

扫描、材料校验、单曲上传表单和官网目录查询的歌名上限统一为 50 个 Unicode 字符；原 40 字校验会将 41–50 字歌曲错误标为无效。扫描阶段现在将账号目录内未匹配艺人配置的文件夹名称和数量写入扫描 trace，避免部分目录未匹配时静默消失。当前 G 盘只读盘点显示所列目录共 24 个音频、分布在 5 个目录；另 1 个目录存在但为空，5 个列出的路径当前不存在。24 个现存歌名均少于 40 字，1 首缺封面。现用桌面指针缺失，无法读取权威扫描 trace 或比对账号艺人配置；未运行测试、构建或官网操作。详见[番茄扫描遗漏诊断](2026-12-01-fanqie-scan-missing-artist-diagnostics.md)。

## 数据看板移除 CSV 指标报表（2026-12-01）

已按用户确认移除数据看板中的 CSV 指标报表界面，以及对应的 CSV 文件导入、指标查询 RPC 和报表解析依赖。歌曲上传记录保持原样；数据库 `metrics` 表、索引和已有行均保留，没有做数据迁移或删除。浏览器与 Windows 客户端共用 Renderer，代码路径同步适用。全量 TypeScript 检查通过；未运行测试、构建、客户端或桌面验收，也未访问正式数据。实现、文件范围、影响、验证边界和回退方法见[移除 CSV 指标报表](2026-12-01-remove-dashboard-csv-metrics.md)。

## 数据看板上传记录显示完整时间（2026-12-01）

歌曲上传记录每行现在展示北京时间 `YYYY-MM-DD HH:mm:ss`，避免日期只在分组标题中、秒数又被省略。没有时间或日期来源的旧记录分别明确显示“时间未记录”或“日期待核对”，不伪造时间；自然日筛选保持不变。未运行测试、构建或 UI 验收。详情与回退见[上传记录时间显示](2026-12-01-publication-history-full-timestamp.md)。

2026-12-01 性能治理续轮：Core 每秒旧计划调度 tick 不再加载并解析完整 `runs` 历史；仅在计划到期时经 SQLite 索引核对。以 `45c31c5` 为隔离基线的 1x/10x 同机对照各 30 次，21 个门禁探针全部通过；10x 旧调度探针 P95 由 60.117ms 降至 0.071ms。Core 性能/回归 35/35、全量 TypeScript 检查及隔离 Desktop build 通过。GitHub Actions、真实 Electron 页面旅程和正式桌面仍未验收。[性能治理执行详情、报告与回退](2026-11-30-platform-performance-governance.md)

## 右上角备份导出入口移除（2026-12-01）

已从应用顶栏移除“备份导出”按钮；不再提供该处的一键备份入口。通用文件导出回调仍被歌词、材料等现有导出流程使用，未改动这些流程。仅改动 Renderer 顶栏，无业务数据或格式变化；本轮未运行测试、构建或桌面验收。详情与回退见[右上角备份导出入口移除](2026-12-01-remove-header-backup-export.md)。

## 番茄未决投稿核对与单首重试（2026-12-01）

用户指出所有歌曲都必须上传，未决投稿不能被标成“跳过后整批完成”。最终确认之前的失败，在官网完整目录核对无新作品且编辑页已关闭时，自动归档旧任务并把该歌曲重新排队；最终确认之后缺回执的歌曲保留 `needs_review`，不自动重投。若本轮回执读取失败但目录读取完整、且仍有排队歌曲，runner 会记录未决歌曲并继续后续轮次。账号目录页增加回执核对和单首重试入口；重试要求用户确认官网无作品，Main 再核对同账号、音频来源、原任务状态和无打开的上传编辑页，若目录中已读到作品则直接记为已上传，不重复投稿。计划执行摘要显示待核对歌曲名。源码/界面范围、未验证边界和回退见[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)；此前“跳过并完成”的实现已被此轮替代。

2026-12-01 性能治理新增计划中心/任务中心 50 条分页，1,000 项合成 Browser Renderer 旅程 P95 从 6.610s/7.052s 降到 371ms/373ms，搜索约 10ms；翻页行为通过。Windows CI 已加入安装 Chromium、基线/候选页面旅程比较与 JSON 报告。类型检查、完整隔离 desktop build 和 61 项性能/Core/Renderer 回归通过，1 项因本机 symlink 限制跳过。GitHub CI、真实 Electron IPC/安装客户端和桌面验收仍未运行；未访问正式作品库。[变更、报告与回退](2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理续轮：封面请求/回执不再解码全部 settings，计划封面工作流按作品 ID 定位计划 item 并按 run ID 读取；新增可重建 workId 索引并兼容旧库后台索引迁移。含 2,000 条无关 settings/1,001 个计划 item 的 Core 性能回归 25/25、全量 TypeScript 通过。Renderer 首屏构建基线与候选字节门禁 8/8，初始传输减少约 54.5%，完整隔离 Main/preload/Core/Renderer build 成功。仍未运行 GitHub CI、Browser/Electron 真实旅程或安装客户端，未访问真实作品库。[性能治理执行详情、影响和回退](2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理最新续轮：production Renderer 基线显示初始 JS/CSS 1,008,309 bytes（gzip 295,714），页面按需拆包后为 458,717 bytes（gzip 134,951，减少约 54.5%），最大异步页 chunk 146,307 bytes。Browser/Electron 共用 Renderer 已加入 baseline/candidate 字节预算比较；Windows CI 另编译 Electron Main/preload/Core 和 Renderer，并核对两端 entry 一致。主路由按需加载后，route commit telemetry 改为记录真实页面 commit。Renderer bundle gate 3/3、Core/Renderer/performance 汇总 56/57 通过、1 项主机 symlink 策略跳过，全量 `tsc` 通过；隔离版完整 Main/preload/Core/Renderer 构建成功。浏览器/Electron 实际 journey、GitHub CI、已打包 worker/native 加载和桌面验收仍未验证；未读写真实用户库、未启动客户端。[测量、门禁、影响和回退](2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理最新续轮：量出 58 个可重建索引在大旧库打开时同步创建会阻塞 5.35 秒（10x 合成库 P95），现改为大于 2,000 行的非唯一索引在 `worker_threads` 后台逐个建立，缺失索引期间查询自动使用兼容 SQL。10x/1x 冷开分别为 48.81ms/35.05ms，索引在后台 6.73s/1.84s 补齐；新旧库无数据改写。Core 性能套件 24/24、1x/10x 各 30 次 comparator 均通过，全量 TypeScript 检查及 Main/Core Node 24 CJS 编译通过。只用合成数据库；verified-desktop.json 仍缺失，未访问真实库、未启动或更新客户端，也未验证打包后 Electron worker 加载。[实现、基准、风险及回退](2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理续轮：任务、TME、音乐和 Production Flow 的 operation 恢复/幂等/风险检查已从全历史扫描改为索引定向读取；音乐候选页只查询当前草稿，无草稿时不再每 2 秒轮询。无窗口收件箱状态报告的 candidate/operation 计数改为 SQLite `COUNT(*)`。Core 与 performance suites 40/41 通过、1 项因 Windows 文件 symlink 策略跳过；全量 TypeScript 检查通过。同 runner 1x/10x Core 门禁均通过；10x operation key P95 114.824→0.021ms、Studio snapshot 710.303→0.534ms，snapshot 读取行数 900,045→22、payload 44,576,784→4,566 bytes。报告在 `../rainfall-studio-build/performance-operations-full-gate-20261201/`。临时合并服务 bundle 不完整，live-text/Production Flow/TME 服务套件不计结果，需用正式测试入口复跑。真实大库索引建库耗时、Browser/Electron journey、GitHub CI 和 Windows 桌面验收仍未验证；未触碰正式库、未启动或切换客户端。[执行详情与回退](2026-11-30-platform-performance-governance.md)

2026-12-01 性能治理续轮：更多计划、封面、TME、歌词、身份、目录任务、发布和 DOT 业务读取从 `all('settings')` 全表 JSON 解析切换到业务前缀或关联 ID 查询；TME 观察查重改为按证据哈希精确读取并命中 partial index。上传记录中的 `units` 全表读取改成按已提交用户回执的 partial index；同 runner 旧版/候选 1x、10x 各 30 次对照 P95 为 6.884→0.122ms 和 73.442→0.955ms，两个 12 项门禁均通过。Core 性能 21/21、性能门禁/benchmark 8/8、上传记录 headless 旅程 3/3、DNS 临时失败 1/1、身份选定用例 14/14、Plan Center 定向 5/5、TME scope 11/11 通过；完整 Plan Center 套件仍有 3 项失败待基线核验。修复 Provider/Fanqie 类型问题后，当前 `tsc --noEmit` 全量通过。番茄 native adapter harness 有 37 项通过，另 1 项因缺少生成的 `output/fanqie-tests/upload.cjs` 未启动。未访问正式库、未完成生产构建、GitHub CI 或 Windows 桌面验收。细节与回退见[性能治理交接](2026-11-30-platform-performance-governance.md)。

## 全平台性能治理执行中（2026-11-30）

2026-12-01 P2/P3 补充：继续移除全局快照中的发布请求、待条款、材料工作台、TME 观测、外部 TME 回执集合；发布列表改按可见作品分页查询发布状态与资产，TME 观测按账号/作品最多 100 条读取；独立发布工作台同步改用轻量快照和显式读取 RPC。10x 合成库（100,000 works、100,000 runs、500,000 settings，30 次采样）中，Core `Studio.snapshot()` P95 92.356→0.457ms、Repository 读取行数 100,036→22、载荷 18,894,040→4,566 bytes；作品页 100 条 P95 0.185ms、标题搜索 P95 1.276ms。完整 `settings` 表解析 P95 仍为 369.754ms，说明明确要求全量的历史读取仍是待治理边界。Core/Renderer/门禁测试 38/38、发布/TME 集成 39/39 通过，Main 与发布工作台 esbuild transform 通过；全仓 TypeScript 仍有已知 Provider/Fanqie 类型错误及三个缺依赖。报告 `../rainfall-studio-build/perf-p2-final-20261201/candidate-10.json`。此为合成 Core 和序列化探针，不是完整 Electron 页面耗时；Browser/Electron journey、真实桌面基线及 GitHub CI 仍未验证。未读取或修改正式数据、未启动/重启客户端。[执行细节](2026-11-30-platform-performance-governance.md)

2026-12-01 P2/P3 补充：10x 合成基准定位并移除工作区快照的设置全表扫描、待条款投影的重复作品全表读取，以及全部历史 runs/steps 快照载荷。TME 观测改按键前缀读取，待条款投影按作品 ID 读取；Track 只按需查询当前作品的活动运行记录，旧数据库打开时自动补建可重建 `runs.workId` JSON 表达式索引；异常视图只携带异常引用的 run。10x、30 次样本中快照 P95 从上一候选 583.633ms 降到 92.36ms，读取行数 800,045→100,036，snapshot JSON 载荷 29.58→18.89MB；快照读取调用 62→61。Core 性能用例 11/11、Renderer/性能门禁 25 通过、1 跳过；Track 与诊断页面 esbuild transform 通过。报告在 `../rainfall-studio-build/perf-snapshot-read-20261201/candidate-10-final.json`。Browser/Electron journey 和真实桌面仍未验收，剩余作品全量列表读取将继续拆分；未读写正式库、未打开客户端。[执行细节](2026-11-30-platform-performance-governance.md)

2026-12-01 P5 补充：新增 Windows CI 同 runner 性能回归门禁，基线/候选各跑 Core schema 1x、10x 合成负载，每项 30 次；关键读取/snapshot/stringify P95 回归超过 20% 加 0.5ms 测量余量，或 snapshot Repository 读取调用数、读取行数、payload 任一超过门槛时阻断并上传 JSON 报告。本机以提交 `45c31c5` 对比候选完成 1x/10x 各 30 次，全部指标通过。1x：settings-prefix 5.765→4.857ms、settings 全量 29.305→35.375ms、Studio snapshot 41.084→41.910ms、Renderer stringify 7.854→7.927ms；10x：90.015→89.176ms、349.315→342.568ms、604.474→583.633ms、71.262→64.972ms；读取调用 62→62。报告位于源码同级构建目录 `../rainfall-studio-build/perf-p5-full-gate-20261202`。GitHub CI 尚未触发；该轮 snapshot P95 后经按需读取优化再降至 92.36ms；作品全量列表分页仍是下一阶段目标。Browser/Electron journey 与真实桌面基线待完成。只用隔离合成数据，没有读取正式库或启动客户端。[性能治理执行交接](2026-11-30-platform-performance-governance.md)

2026-12-01 补充：Renderer 主路由已稳定 Studio Context value/回调，并 memo 当前页面根组件，减少无关 toast/播放器状态引起的整页重渲染。esbuild TSX 解析通过；尚无实际 commit 耗时和 Browser/Electron 验收。

2026-12-01 补充：Plan Center scheduler/dashboard 及 Publication Task dashboard/tick 现使用 latest/active SQLite partial/composite indexes，避免按每次轮询扫描并解析终态历史；旧 settings 库打开时自动建立可重建索引，不迁移或改写作品/执行记录。合成历史测试覆盖 2,000 条计划终态记录、32 个任务/6,400 条历史，以及 3,000 条任务终态记录加一个活动 run。P3 首批 Renderer 查询接入全局 4 并行调度、同 key 合并、交互优先、有界队列及隐藏/卸载取消，覆盖计划/任务中心、封面恢复和音乐候选面板。其他页面轮询和真实双端验收仍未完成。详见治理执行交接。

用户已启动全平台性能治理。P0 Renderer bridge-call→Main RPC→Core→Repository 的脱敏 trace、SQL/JSON 分段计时、七天性能日志和隔离合成基准已接入。简化 SQLite 夹具 10 倍为 370 万行/1.07GB；另有真实 Core schema 10 倍基准：10 万作品、10 万运行、50 万设置时，Studio.snapshot() P95 656.887ms，49 次读取共 800,032 行（SQLite 299.854ms、JSON 解析 313.544ms），约 29.6MB 快照另需约 62ms stringify。P1/P2 已开始：中心页暂停全量快照轮询；旧计划 tick 每轮只读一次历史 runs；任务中心列表历史改一次分组，定时 tick 不再加载执行日志详情。P3 已将主要只读 RPC 与高频页面状态轮询接入全局 4 并行查询调度；P4 已将启动/每小时诊断清理和番茄 trace 文件操作改成异步 I/O，按 512 行让出事件循环并保持 trace 顺序。当前桌面权威指针 `%LOCALAPPDATA%\\RainfallStudioLauncher\\verified-desktop.json` 缺失，因此不读取未知正式库、不启动或重启客户端；真实 Browser/Electron 基线待合规运行后采集。[执行记录](2026-11-30-platform-performance-governance.md)

## 本轮全平台性能治理方案（2026-11-30）

backend、frontend、data_analyst 完成只读架构审计，product 复核了首轮 P95/P99 预算。跨层结论是：单 Core IPC/tick 队列、Main 多套后台轮询、工作区全量 snapshot、SQLite 全表 JSON 解析、页面独立轮询及同步文件清理可能随数据增长彼此放大。真实 Core schema 合成数据表明全快照在 10 倍数据下超过 650ms，JSON 解析与 SQLite 时间接近。当前已补强端到端脱敏 trace、真实 Core schema 基准，并开始以 revision 避免后台快照 stringify；方案其余部分继续按事件/到期调度、分域分页查询、全局前端 QueryScheduler、后台分批文件工作和双端 CI 门禁推进。初步预算、负责人、风险与阶段退出条件见[全平台性能治理方案](../docs/superpowers/plans/2026-11-30-platform-performance-governance.md)。

当前桌面指针 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失；本轮未读取正式数据库、未改数据库、未启动/重启客户端，也未做正式构建。所有性能压测仅使用系统临时目录合成库。此前计划/任务中心的局部性能改动仍待运行版本验收，不能视为治理完成。真实运行基线仍须在正式 dataRoot 可由权威指针确认后采集；分域读取、调度队列、Renderer 查询治理及长期门禁仍在实施。[方案交接](2026-11-30-platform-performance-governance.md)

## 本轮计划中心与任务中心响应优化（2026-11-30）

对当前本地浏览器实例数据根做只读检查，没有写入 SQLite、重跑任务或操作/重启可见客户端。中心相关表的直接 SQL 查询为毫秒级，不能单独解释页面数秒无响应。已确认更大的放大器是 Core 将所有 IPC 与每秒 `Studio.tick()` 串行处理；Plan Center tick 还会反复载入全量 run/item/stage 记录，并曾遍历 106 个已停止及 67 个阻塞历史 run。任务时间线中首个关联计划约在点击后 2.35 秒创建、再约 1 秒进入阶段，计划间创建间隔约 0.1 秒；外部作词、音乐生成及素材步骤本身需数分钟。

本轮源码调整：Core 队列优先处理有名称的前台 IPC 请求，将待处理 tick 合并为一个，并在 tick 排队达到 1 秒或处理 8 个请求后让 tick 执行；Plan Center tick 排除 completed/failed/stopped 和无剩余工作的 blocked run，并按 run 索引 item，空闲 Dot 同步改为最多每 3 秒一次；任务中心手动启动在同一前台操作中立即派发首个计划，后续仍按计划返回结果串行调度；中心查询为每个 hook 限制 2 个底层并发读取、合并等待中的刷新、20 秒超时并保留旧数据；Core 对慢 IPC、tick、tick 子阶段及 tick 错误留下限量诊断。

尚未能证明新版在真实运行进程下达到“每次计划间隔不超过 3 秒”：现有日志已证明原版计划间距本就低于 3 秒，而本轮没有重启/操作客户端。正在运行的进程不会自动加载源码变更。未运行测试或构建。下一步使用同一客户端入口复测启动任务的首计划开始时间、每次子计划返回后的下一计划间隔，并导出 Core 慢请求/慢 tick 诊断；若仍慢，可按日志中的方法、队列等待和阶段耗时继续精确定位。文件范围、回退和完整验证限制见[本轮性能交接](2026-11-30-plan-task-center-latency.md)。

## 本轮任务中心首计划长期等待排查（2026-11-30）

用户授权后已对 59327 实例当前数据根执行只读 SQLite 查询，现场 run 证实首计划在点击后 6 秒内派发并于约 16 分钟后完成；后续计划也持续推进。父任务的 `waiting` 表示等待关联计划完成，子计划耗时主要来自 AI 作词、苏诺音乐生成和素材核验；父 `updatedAt` 不随子阶段刷新，造成状态长时间不变的观感。首计划未派发、队列被旧 run 占用均无现场证据。Core tick 异常被静默吞掉仍是单独的诊断风险，不是本次根因。[现场记录与阶段时间](2026-11-30-task-center-first-plan-waiting.md)

## 本轮任务中心执行日志（2026-11-30）

任务记录现按每次任务运行追加关联计划、歌曲、计划阶段、平台发布和谱乐/苏诺浏览器关键操作；“记录”按时间合并展示旧任务状态日志与新增明细，新增日志独立存储并随诊断保留期清理。未回放已有任务或读取正式库。浏览器预览 `-BuildOnly` 命中完整指纹构建缓存；类型检查仍被其他文件/依赖诊断阻塞，本轮未运行测试、未打开 UI/客户端、未更新桌面入口。兼容旧记录；部署后旧计划仅能补记当前状态，历史上未持久化的内部步骤无法追溯。源码、验证边界和局部回退见[任务中心执行日志交接](2026-11-30-task-center-execution-logs.md)。

## 本轮本地浏览器预览响应优化（2026-11-30）

相同源码启动时复用按输入内容指纹隔离的后台构建缓存；渲染端后台轮询先查轻量 SQLite 快照版本，普通 RPC 成功后不再同步等待完整工作台快照。缓存缺失或关键产物不完整时仍走常规私有构建，缓存不可用不阻断本次会话。PowerShell 7 后台构建先 miss 后 hit，未运行测试、未打开浏览器/客户端或验证真实点击延迟。源码、验证边界及回退方法见[本地预览响应优化交接](2026-11-30-local-browser-latency-optimization.md)。

## 本轮任务中心计划等待、失败归因与停止（2026-11-30）

修复了串行计划调度在有活动子计划时仍引用已删除变量 `blocked` 的问题。该 `ReferenceError` 会被折叠为“当前工作流步骤执行失败”，但子计划继续等待，所以父任务的停止按钮会错误恢复为“立即执行”。现在按钮依据父任务或关联计划的活动状态显示；停止会结束本次任务并停止它拥有的所有活动计划，任务启用/定时设置保持原样。其他任务拥有的共享计划不会被停止。用户贴的事件时间线没有明确失败事件，且当前 verified-desktop.json 缺失，因此无法证明历史记录确实由此分支触发；源码修复与当前日志证据、验证边界见[任务中心失败与停止交接](2026-11-30-task-center-stop-all-plans-reapplied.md)。

## 本轮番茄合同生成后续批次与苏诺 WAV 恢复（2026-11-30）

番茄在“否，合同生成后继续”时，识别并核对电子签安全验证页的作品回执后，如果本批已无排队歌曲，就按当前番茄账号重新扫描下载目录；只有新扫描到且通过本地材料/历史回执过滤的歌曲才加入队列，仍按保存的每批上限继续上传。没有可上传歌曲时走既有归档完成与关闭本次拥有的浏览器页；扫描或配置不确定时转待核对并保留页面。未输入验证码或签署。源码静态与类型检查结果、未验收范围见[番茄续批交接](2026-11-30-fanqie-contract-generated-next-batch.md)。

苏诺 `music_submit` 与原 WAV 准备分离，识别歌曲后即保存提交回执；用户提供的列表 DOM 没有 `data-id`，但包含精确到秒的创建时间。回执现在保存平台行 ID（若页面提供），否则保存可见歌名与创建时间；续取时要求该组合唯一并复核菜单/标题，歧义时安全失败，不重新生成。带回执的旧 unknown 也可转入素材阶段。无本次任务日志，当前 `verified-desktop.json` 缺失，未查看正式库、重跑任务或更新客户端；未运行测试或构建。详见[苏诺原 WAV 恢复交接](2026-11-30-suno-original-wav-recovery.md)。

## 本轮任务中心 AI 作词未派发（2026-11-30）

任务中心“苏诺之音每日任务”的“苏诺之音_藏族风格_男普通话”出现“AI作词 · 已确认请求未发送”。源码确认发送前的 DNS 临时失败（`EAI_AGAIN`）会直接阻塞作词，且 DNS、工作区切换、网络策略与安全校验失败此前都被折叠为 `TEXT_REQUEST_PREPARATION_FAILED`。现对确认未发送的 `EAI_AGAIN` 最多重试一次，保留并展示其他已知前置原因；一旦跨过传输发送边界，不会自动重发。未获得本次执行日志且 verified-desktop.json 缺失，实际运行分支仍未确认；未读取正式库、未重跑任务、未运行测试或构建、未更新客户端。详见[未派发原因与 DNS 恢复交接](2026-11-30-suno-lyrics-confirmed-unsent.md)。

## 本轮苏诺原 WAV 失败诊断（2026-11-30）

用户提供的“苏诺之音_东北土嗨曲”记录确认作词和生成完成，失败发生在下载歌曲阶段。旧 `SUNO_CN_WAV_PREPARE_FAILED` 有多个弹窗、下载事件/转换提示交接未识别、转换失败重试预算耗尽三种分支，日志不能区分。阶段卡片的“距阶段开始”是当前时间减 attempt 创建时间；失败后也继续增加，不能解释为下载连续等待时长。本机 verified-desktop.json 缺失，未读取运行库或猜测日志路径。现新分支分别记录具体原因并标明 A/B 版本，旧记录兼容保留。类型检查与 diff-check、未验收范围见[苏诺 WAV 诊断交接](2026-11-30-suno-wav-prepare-diagnostics.md)。

## 本轮任务中心计划队列（2026-11-30）

不同任务中心任务可分别推进；同一个任务里的关联计划按配置顺序串行。前一个计划仍在 running/waiting 时继续等待；completed、failed、stopped 或 blocked 等执行结果一经返回便记录结果并放行下一个，不要求前序成功。共享同一个计划时沿用原计划级冲突保护。此次规则细化见[任务中心任务并行与计划顺序交接](2026-11-30-task-center-parallel-tasks-serial-plans.md)。

## 本轮番茄上传待核对（2026-11-30）

已复现并修正目录预检将“最终确认后回执未知”误当作可重传草稿的问题；同音频未决、原编辑页未关闭、转换音频重复分别显示具体原因并保持待核对。7项定向、28项检查点及3项默认测试通过；完整目录套件22/38，其余16项与隔离基线逐名一致，类型检查12条诊断与基线一致。没有本次现场日志且当前正式桌面指针缺失，未读取正式库、未操作官网或重投、未构建更新客户端。[修改、验证与后续](2026-11-30-fanqie-reconciliation-boundary.md)

状态核对基于 2026-11-27（北京时间）。新会话开始时，重新核对 Git、桌面指针和当前任务。平台回执与账号状态取最新可验证结果。

## 本轮歌词能力升级（2026-11-28）

AI 作词页面和计划节点共用的生成、评分、改写已加入版本化曲风/语体指导、具体词句诊断和保留亮点的修订规则。新人声任务启用，旧任务及沿用旧稿的重试保持来源版本；纯音乐不添加歌词规则，新增提示开销计入预算。作词编辑和独立技术复审通过，16 项新回归通过；原作词套件另有 3 项本轮前基线失败，全仓类型检查有 12 条其他诊断。真实模型输出/试听及原生窗口未验收，已安装客户端未更新。[实现、日志与回退](2026-11-28-genre-lyric-craft.md)

## 本轮番茄艺人头像（2026-11-29）

艺人创建头像现按 `profile.gender` 选择：明确男/女生成对应人像，未设置或其他生成无人物风景图；默认演唱音色不替代性别设置。浏览器和 Windows 共用相同逻辑。目标文件定向 TypeScript 检查通过；未做自动化测试、真实图像生成、官网创建或原生界面验收，客户端未更新。[实现、边界和回退](2026-11-29-fanqie-artist-landscape-avatar.md)

## 本轮任务中心苏诺与番茄队列（2026-11-29）

源码审计确认：苏诺同账号同名的 unknown 歌曲会被 `assertNoPendingBrowserSong` 拦截；音乐提交及 AI 作词在请求可能已发出、但回执未能核实时保留 unknown，不允许直接重发。现有苏诺浏览器流程没有从作品列表自动找回“提交后、回执保存前”中断的歌曲；AI 作词也没有供应商请求回执查询，因此不能安全清除这些拦截。`SUNO_CN_BROWSER_INTERRUPTED` 是主进程对网页错误的概括，未提供本次具体失败子阶段。

任务中心发布任务按关联计划顺序推进；上一计划未完成时，后续的“番茄音乐平台上传”会显示“排队中”。这是计划编排等待，不等同于番茄浏览器会话被另一账号占用。番茄账号本身使用独立浏览器档案和上传 broker。本轮将普通计划上传与目录计划上传的调度锁缩小到每个账号，慢账号的在途调用不再持有全局泵锁；同账号仍串行。

当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，没有读取或猜测正式运行库，也没有修改、重跑第 1–4 项状态。具体是哪条前序计划阻塞番茄步骤仍未核实。未运行测试；全仓 `tsc --noEmit` 仅输出其它文件/依赖错误，两个调度器文件无诊断；`git diff --check` 通过。未构建、未做 Windows 原生验收，桌面客户端未更新。[本轮排查和调度修复](2026-11-29-task-center-suno-fanqie-queue.md)

## 项目与版本

Windows x64 EXE 安装包构建与随包运行验证见[安装包交接](2026-11-26-windows-installer.md)。

Rainfall Studio 是本地优先的 Windows AI 音乐工作台。用户用它管理多个艺人和平台账号，从歌词和曲风、谱乐音频 A/B、每首专属封面，一直做到作品入库、查重、批量上传与合同准备。Electron 主进程保护本地文件和会话，React 提供桌面界面，Core 用 SQLite 和受管素材目录保存状态。

| 入口 | 当前状态 |
| --- | --- |
| 本机源码 | `H:/CodexData/Workspace/Rainfall-Studio/source`。本次交接核对的功能基线是 `05b4e2be7c4b0fbb30a584eeefe145a8b233a7d2`。飞书反馈与汽水接入已合并。 |
| GitHub 下载包 | Windows x64 免安装预发行版 `v0.12.0-preview.14`。标签与上述提交一致，ZIP 和校验文件已比对 GitHub 返回的 SHA-256。[GitHub Release](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.14) |
| 本机 ZIP | `H:/CodexData/Workspace/Rainfall-Studio/build/out/RainfallStudio-0.12.0-preview.14-05b4e2be7c4b-win-x64.zip`。同名 `.sha256`，构建记录为 `build/records/rsb-fd1052b8.json`。 |
| 本机桌面入口 | 「Rainfall Studio 音乐客户端」。当前权威指针 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 仍为 `0.12.0-preview.13`，源码 `d94f020b8b02`。读取指针中的 `dataRoot` 和 `packageRoot` 来识别正式库和运行包。 |

## 用户怎么用

1. 在「配置中心 → 模型 API」配置文本、音乐和封面来源，在「账号管理」添加平台账号、绑定艺人、打开专属登录窗口。
2. 在「创作中心 → 单次 AI 创作 → 风格混搭」选艺人、写故事、选择曲风。在「计划中心」可批量执行，保存计划后可立即运行或启用定时。
3. 在「作品库」核对音频、封面和平台状态。生成的曲风描述在「作品详情 → 歌词与创作提示 → 提示词」。在「发布中心」选作品、平台及账号，查看各渠道独立的处理状态。
4. 番茄按已选账号、艺人署名和发行配置准备上传与合同。用户核对并处理官网签署或验证码。上传完成、待授权、审核中和已上架分别以平台回执判断。

## 下载存放偏好（2026-11-23）

后续歌曲及其 WAV、封面、歌词和相关附件，默认放在配置下载根目录下的 A/B 版本目录：`<账号名称>_<A版歌手>_<提示词引擎名称>` 与 `<账号名称>_<B版歌手>_<提示词引擎名称>`。例如 `素素_锤锤虎_6080台湾苦情女歌手`、`素素_锤锤狐_6080台湾苦情女歌手`。如果 A/B 歌手相同，B 目录追加 `_B` 避免混放。相同内容按哈希复用，不同内容同名时用稳定哈希后缀区分，不覆盖已有文件；旧文件及目录不迁移、不删除。此规则取代 RF-012 的未来文件平铺约定。批次级材料 ZIP 和无法唯一匹配账号/艺人的独立歌词结果仍留在下载根目录，因为现有数据没有可判断的单一 A/B 所有者。实现与未验收项见[下载目录交接](2026-11-23-download-artist-prompt-directories.md)。

## 能力与验收

| 能力 | 实现与证据 |
| --- | --- |
| 人声与纯音乐 | .14 的文本提供商路线可按主题、艺人默认值和混搭曲风分别构思每首歌词，评分和限次改写后把定稿与曲风提示交给谱乐。纯音乐跳过歌词阶段。作品保留音频版本及素材绑定。老的谱乐快捷计划仍可读。 |
| 封面 | 支持按首使用 OpenAI 图片 API，也支持本地导入与自动收图。每首需要自己的封面，计划检测复用。本机正式库目前只有谱乐和 DeepSeek 的提供商条目，真实调用前核对该任务需要的模型、配置和额度。已上架作品的换图走原记录编辑。 |
| 番茄音乐／番茄畅听 | 已有官网查重、单首真实上传和同账号合并签约证据。独家授权和两个发行平台沿用账号发行配置。附件按本地材料处理：匹配到有效歌词 TXT 就上传并核对，没有歌词文件就跳过；不向官网查找或填写纯音乐选项。跨艺人署名仍需最新版真实官网验收。飞书提到的 200 首／合同、每天约 30 多次签约是待核实观察。 |
| 汽水音乐 | .14 有独立账号档案、材料核对、填表上传、选择授权、当前合同核对和验证码停点的代码，已通过隔离页面测试。既往真实上传和打开合同通过官网浏览器操作完成。客户端真实登录复用、上传读回及合同验证码路径仍待端到端验收。业务细节见 [汽水音乐接入](../docs/integrations/qishui-automation.md) 和 [汽水网页验收](../docs/acceptance/2026-11-14-qishui-automation.md)。 |
| 腾讯音乐（QQ 音乐／酷狗） | 共用腾讯发布路线。客户端提供投稿准备、现有记录回读和相关确认入口，继续以实际账号、路线与回执核验正式提交。已做隔离验证，番茄等待时腾讯任务能独立推进。 |
| 浏览器发布台与多账号 | .14 随桌面后台启动本机发布台，复用作品库和队列。官网账号各有持久浏览器档案，工作窗口和艺人有关联。同一登录会话的写入按账号收敛。隔离测试覆盖并行推进、重复点击、窗口与艺人复用。浏览器发布台需要本机桌面后台在线。 |
| 每天 09:00 生成 10 首 | 用户希望轮换恋爱、治愈和生活故事，逐首生成歌词、音频和封面，同一番茄账号批量上传后准备一份合同。正式桌面库现有「每日 09:00 · 10 首」计划仍停用。恢复前核对模型、封面来源、账号和主题配置，先验收小批再启用。 |

## 代码入口

| 工作 | 入口 |
| --- | --- |
| 界面与本机进程 | `src/renderer/main.tsx`、`src/preload/index.ts`、`src/main/bootstrap.ts`、`src/core/index.ts` |
| 创作、曲风、定稿、定时 | `src/renderer/components/ManualCreation.tsx`、`src/renderer/pages/PlanCenter.tsx`、`src/core/generation-config.ts`、`src/core/provider-plan-text.ts`、`src/core/plan-center/` |
| 谱乐与封面 | `src/core/workflow/yourmusic.ts`、`src/core/plan-pule.ts`、`src/main/plan-pule.ts`、`src/main/plan-cover-image.ts`、`src/core/cover-inbox.ts` |
| 作品库与发布 | `src/renderer/pages/Track.tsx`、`src/renderer/pages/PublishCenter.tsx`、`src/main/publish-workbench.ts`、`src/renderer/pages/BrowserPublishWorkbench.tsx` |
| 账号与渠道 | `src/renderer/pages/PlatformAccounts.tsx`、`src/main/browser-accounts.ts`、`src/main/fanqie/`、`src/main/qishui-flow.ts`、`src/main/tme/` |
| 打包与启动 | `Build-Latest.ps1`、`scripts/Build-ArtifactRetention.ps1`、`scripts/verify-portable-build.cjs`、`scripts/Launch-Verified.ps1` |

## 新会话接手

其他机器可在有访问权限的情况下克隆 GitHub 仓库，从检出目录打开新的 Codex 会话。H 盘路径和桌面指针用于原 Windows 主机，换机器时从仓库的相对路径开始，并按 README 准备本地环境。[GitHub 仓库](https://github.com/hongbo31/rainfall-studio)

- 先读 [AGENTS.md](../AGENTS.md)，确认 PowerShell 主版本为 7。记录 `git status --short --branch`、当前提交和远端 `main`。构建、验证库、日志和缓存使用 H 盘的隔离路径。具体安装命令见 [README](../README.md)。
- 同一源码工作区只安排一个写入会话。并行改动使用单独检出，先确认正在进行的任务和未提交改动。新会话优先读本记录及用户的新任务，然后核对相关实际入口。
- 生成调用或上传结果不明时，从已有任务和官网作品记录核对，避免重复扣费、重复上传。涉及实际上传时沿用用户指定的作品、A/B 版本、账号及艺人。保持账号登录与发布配置隔离，Git 和交接文档只存源码、配置示例和脱敏证据。
- 现有包验证通过后再按 [桌面交付规范](../docs/release/desktop-delivery-policy.md) 切换同一快捷方式，复用当前指针的正式数据根并保留回退包。该规范里的旧目录是历史记录，本机以实时指针为准。

## 验证记录与接手顺序

- 2026-11-27 数据看板新增「歌曲上传记录」，汇总本地发布回执及确认记录，按北京时间分日展示。独立筛选平台、歌手、提示词引擎、歌名、日期和状态，打开看板时会自动同步。CSV 指标报表移到折叠区。无头浏览器和隔离 Windows 构建通过。真实账号与桌面入口待验收，基线已有的回归及类型错误见[数据看板交接](2026-11-27-publication-history-dashboard.md)。
- RF-015 下载归档已按账号、A/B 歌手和提示词引擎建目录，明确关联作品的音频、封面、歌词和附件随版本保存。仅完成静态检查，未做测试、构建、真实下载或 Windows 原生验收；材料 ZIP 与无法唯一匹配的歌词结果仍留在根目录。[下载目录交接](2026-11-23-download-artist-prompt-directories.md)
- RF-016 任务中心 AI 作词“结果未知，待对账”已由 backend 和 QA 独立静态分析：作词状态会持久化为 unknown，任务中心约 4 秒刷新但没有同步 API 自动对账；请求异常、进程中断或用量字段无法核验都可能触发，截图不足以定出本次分支。当前 verified-desktop.json 缺失，未读取生产运行记录。[排查交接](2026-11-23-ai-lyric-unknown-reconciliation.md)
- 2026-11-24 按截图和 DOM 为苏诺之音提交增加可选校验歌词确认：创作点击后最多观察 20 秒，找到唯一“提交校验后歌词”按钮便点击，否则继续既有歌词/结果校验。任务自动化与计划执行共用 Main 浏览器函数；未运行测试、构建或 Windows 原生验收。[交接](2026-11-24-suno-optimized-lyrics-confirmation.md)
- 2026-11-24 继续排查任务中心关联计划 AI 作词到歌曲生成耗时：两位同学确认仓库无本次运行日志副本，当前 verified-desktop.json 缺失，未读取其他生产库。静态审计发现作词可能串行生成/评分/改写，unknown 无自动回执对账；作词后音乐生成及苏诺原 WAV 准备又有独立等待预算。现有 stage/job/operation 时间戳可估计阶段墙钟区间，但不能可靠拆分每个 API 请求和队列耗时。本次实际根因仍待权威运行记录；未重跑任务。[排查交接](2026-11-24-linked-plan-workflow-latency.md)
- RF-017 AI 作词余额错误已增加明确分类与界面提示：HTTP 402 或提供商明确余额/额度错误会返回 `TEXT_PROVIDER_CREDITS_REQUIRED`，任务中心和计划中心突出显示“余额/可用额度不足”并提供配置中心入口；其他结果未知仍保留待对账提示。未运行测试或界面验收。[余额提示交接](2026-11-23-text-api-balance-warning.md)
- RF-018 任务中心/计划中心需求稿已由产品完善，product、backend、frontend、QA 在本线程完成评审；susu 于 2026-11-24 连续回复“继续”，按推荐默认闭环决策：同计划跨入口单活跃 run、usage unknown 阻断耗费型下游、核对追加且 not_found 不解锁重试、无延迟数据不设等待阈值。评审在本线程进行，没有创建外部日历事件或发送邀请。[需求评审稿与决策收口](2026-11-23-task-plan-center-requirements-review.md) · [决策单](2026-11-24-rf019-decision-sheet.md)
- 任务中心与计划中心需求、异常动作和验收场景已整理成待评审稿 v2，并纳入 backend/QA 快审约束：unknown 分层、追加核对 observation、禁用自动重试与 item+stage 精确人工重试、usage/reservation 分离、旧数据缺字段保守展示及服务端 active-run 冲突检查。会议建议 45 分钟；时间和参会人由 xb 确认。[需求评审稿](2026-11-23-task-plan-center-requirements-review.md)
- RF-019 A-H 源码实现按用户采用的推荐默认推进：Core 事务按 planId 原子限制跨入口单活跃 run；计划中心可见任务中心来源执行，任务中心冲突按 owned 归属复用或由定时入口跳过；核对 observation 追加保存并脱敏回传；`not_found` 不显示重试且 Core 拒绝，重试仅允许明确 failed。计划中心人工核对入口只追加留痕，不验证证据真实性/归属或改变 attempt。usage unknown 保留 reservation、阻断耗费型下游；等待阈值无数据依据，不自动取消或重发。`tests/publication-tasks.test.mjs` 38 项通过，diff check 通过；全量 TypeScript 检查受当前缺少 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 阻塞。完整集成、构建、双端/UI 与 Windows 原生验收未做。[本轮实施交接](2026-11-24-rf019-safe-concurrency-reconciliation.md) · [验收清单](2026-11-23-rf019-task-plan-acceptance-checklist.md)
- RF-019-D 已将评审稿转换成一页验收清单/测试设计，覆盖旧记录缺字段、402、usage unknown、发送边界、平台回执未知、部分成功、双中心一致、键盘/窄屏/轮询焦点；区分隔离模拟/无头与 Windows 原生验收。只完成设计，未新增或运行测试、构建或 UI 验收。[验收清单](2026-11-23-rf019-task-plan-acceptance-checklist.md)
- RF-019 E-H 推荐默认现按用户“继续”落地；原决策单保留为决策依据与范围记录。[决策单](2026-11-24-rf019-decision-sheet.md)
- 2026-11-26 番茄目录上传以“选择签约模式”页内指定 XPath 可见作为归档证据。本地官网作品回执本身不代表归档；关联任务没有归档标记时允许重新上传。素材回收及清理核验要求归档证据；“数据安全验证”回执可在流程恢复时补记归档。[回执归档边界](2026-11-26-fanqie-receipt-archive-boundary.md)
- 2026-11-27 修正番茄计划上传把待对账歌曲当作“跳过”、最终误报下载目录无歌曲的问题。扫描日志本次显示找到 2 首且 2 首通过目录预检，随后两首都在投稿材料预备阶段命中 `FANQIE_RECONCILIATION_REQUIRED`；日志没有保存当时本地上传任务的细分原因，无法从旧日志区分旧音频任务、仍打开的上传编辑页或音频哈希重复。现在仅官网确认已存在的同名记录会跳过；待对账歌曲标为待核对并阻止计划误报空目录，同时日志带歌曲名、失败阶段和可安全区分的原因。未运行测试、构建或桌面验收；`npm run typecheck` 因当前环境找不到 `npm` 未能启动；也未查看/修改正式库或账号数据。回退：仅回退本条列出的源码改动，保留其他工作区改动。[番茄目录空批次误报修复](2026-11-27-fanqie-directory-empty-batch-diagnosis.md)
- 2026-11-27 继续处理番茄音频源格式兼容：用户提供的 `FM洗脑波2027年DJ爆款纯音乐.mp3` 扩展名为 `.mp3`，文件头是 ID3；该格式已在旧扫描白名单内，且同批历史日志确实报告 2 首候选/2 首 ready，所以此前空目录提示实际来自后续待对账状态，不是 MP3/网易云 MP3 文件无法识别。现在扫描器支持常见 FFmpeg 可解码音频扩展名并在准备阶段转成平台接受的 WAV（MP3 仍可直传）；NCM/QMC/KGM/KWM 等加密源会显示歌曲和明确错误，要求从来源平台导出未加密音频，不再静默成空目录。只做差异检查，未运行测试、构建、转换附件、平台上传或 Windows 原生验收；`npm` 不在当前环境 PATH。详见[同文件记录](2026-11-27-fanqie-directory-empty-batch-diagnosis.md)。
- 2026-11-27 谱乐 AI 浏览器流程在页面检查时识别活动弹窗标题“氛围 MV 大升级”，只在该对话框可见时点击其“关闭”按钮并等待消失；未出现广告时原流程直接继续。沿用统一 `runPuleBrowser` 路径，计划中心与任务入口共享。仅静态差异检查；未运行测试、构建、浏览器或 Windows 原生验收，当前客户端未更新。详见[谱乐活动弹窗处理](2026-11-27-pule-activity-modal-dismiss.md)。
- .14 桌面构建及 TypeScript 通过。汽水、浏览器发布台和番茄相关浏览器回归 21 项通过，番茄定时生成和上传 14 项通过。集成测试 231 项中通过 230 项，剩余测试依赖未随源码交付的历史 100 首本地样本目录。
- .14 压缩包已校验源码清单、SHA-256，并用随包运行时在隔离路径创建和重新打开空作品库。桌面升级需要另做真实库、试听封面及旧入口回退验收。
- 优先闭环汽水客户端真实端到端验收。之后验收番茄纯音乐与同账号跨艺人合同，核实官网限制。待以上发行路径可核对回执后，再确认每天 9 点 10 首计划所需的生成配置并做批量实测。
- 本机历史索引包括 `H:/CodexData/Workspace/Rainfall-Studio/handoff/2026-11-13-音乐平台反馈改进方案.md`、`validation/qishui-new-song-20261114` 和 `validation/qishui-new-song-20261115`（相对 H 盘 Rainfall 工作区）。项目反馈来自 [飞书《音乐平台问题》](https://my.feishu.cn/wiki/DJC9wq9jsi0K0SkNgkhcDBBanid)。官网截图、个人账号和素材留在本机，引用时用脱敏回执。

### 可复制到另一个 Codex 会话

> 继续 Rainfall Studio。Windows 本机源码在 H:/CodexData/Workspace/Rainfall-Studio/source。先读取根目录 AGENTS.md 和 handoff/PROJECT-HANDOFF.md，确认当前 Git 和桌面实际版本，再按我这条消息指定的范围实施。用 PowerShell 7，隔离构建及测试数据放 H 盘，保留正式作品库和账号登录态。根据实际验证报告结果。

- 2026-11-24 按用户指定浏览器入口查看计划中心“番茄音乐平台上传”最近运行：批次扫描 77 首、76 首可用；失败在官网目录查重读取，trace 为 `catalog:batch-lookup` / `page-closed`，没有进入表单上传，76 首仍 queued。增加页面关闭错误码与清晰提示，未重跑计划；运行来自浏览器开发库，非经桌面指针确认的生产库。本次代码修改后未构建或测试，Windows 原生验收未做。[排查与改动交接](2026-11-24-fanqie-upload-plan-page-closed.md)

- 2026-11-24 番茄上传材料曾在本地复制阶段主动为歌词/封面添加 `-歌词`/`-封面`。现改为统一歌曲名主干、扩展名区分 WAV/MP3、TXT、JPG；只影响新生成的番茄发布副本，不更改本地原件。未运行测试、构建或真实投稿，旧发布副本不会追溯改名。[附件文件名交接](2026-11-24-fanqie-attachment-filenames.md)

- 2026-11-24 修正计划中心“立刻执行”：blocked 状态此前误入只读执行详情/重试分支，未执行画布。现统一调用计划运行；无未完成外部工作的 blocked 旧记录可新建 run，有 dispatching/unknown/发布回执等未决工作的 run 仍会阻止重复启动并引导核对。未运行测试、构建或双端验收。[行为修正交接](2026-11-24-plan-center-run-button.md)

- 2026-11-24 番茄目录批量上传遇到元数据回读失败时，日志原先只有通用码 `FANQIE_METADATA_READBACK_REQUIRED`，无法区分歌曲数、标题、AI 标注、纯音乐或音乐类型。`src/main/fanqie/first-step.ts` 现保留阻断门槛，并把失败字段名附加到错误码；不记录标题等表单内容，也不自动点击下一步或提交。仅做源码审阅，未运行测试、构建或 Windows 原生验收；已发生的第 31 次运行仍需人工核对官网回执，代码变更不会追溯修复该次运行。后续可按 `FANQIE_METADATA_READBACK_REQUIRED:<field>` 的 trace 定位具体字段，并在确认原因后再增加针对性恢复。回退方式：还原 `first-step.ts` 中字段级错误码改动及本交接条目。
- 2026-11-24 根据截图核对上传名异常：本次批次快照中的本地文件为 `风过回廊.wav/.txt/.jpg`，歌曲标题也是 `风过回廊`；番茄表单截图却显示音频名和标题带尾随逗号，说明异常出现在平台表单回显/元数据环节，不是批次扫描时改写了文件名。`src/main/fanqie/directory-form.ts` 现在仅把平台音频回执中的实际本地文件名（可带或不带扩展名）作为上传名校验，不能用作品标题替代文件名；校验不符会停止在提交前。加上 `first-step.ts` 的字段级回读错误码，后续可区分文件名与标题问题。未测试、构建或运行桌面验收；对当前运行没有追溯效果，需新版本启用后验证。回退方式：还原两个源文件中的校验变更和本条交接。
- 2026-11-24 番茄单首上传的音频回读预期曾错误使用可编辑作品标题 `input.title`，导致标题含额外字符时把音频附件读回误判成不同名；文件选择器实际传入已校验的本地路径。`native-upload.ts` 已改为以本地音频文件 basename（不含扩展名，符合番茄音频行显示方式）核对附件名，作品标题仍独立使用。目录批量上传原已按源音频 basename 回读。本地音频/歌词/封面副本名维持来源 basename。未运行测试、构建或真实投稿；既有异常运行需在官网核对后处理，当前打开应用不会自动载入修改。回退方式：还原 `native-upload.ts` 的 `audioFileName` 校验预期。
- 2026-11-24 番茄目录上传第 62 首日志显示音频回读成功，歌词上传 120 秒超时；超时截图歌词区为空，官网没有渲染字段错误，因此旧逻辑未触发修复。`directory-form.ts` 现对该超时增加可见草稿回读：完全通过则继续；明确发现音频/歌词/封面缺失则走既有有限修复次数重传；不确定或只有元数据缺失时继续阻断。此操作只在第一步草稿内发生，不进入下一步/最终投稿，不会盲目重复发布。未运行测试、构建或官网重放；现有运行需以番茄后台回执确认已提交状态。交接依据：run 32 的日志序列 3124–3128 和事件截图 event-3127。回退方式：撤销 `directory-form.ts` 中 `upload:timeout-readback` 分支及本条。
- 2026-11-24 用户反馈谱乐 A/B 歌曲归档文件名出现 `95aba199`。原因是下载归档遇到同名但内容不同的 WAV 时，以音频 SHA-256 前 8 位追加到文件主干；不是谱乐生成文本乱码。`download-archive.ts` 改为分配可读的递增冲突名（`歌曲名 (2)`、`歌曲名 (3)`），并检查同一首歌的 WAV、封面、歌词及附件，确保共用主干；完全相同的文件仍按内容哈希复用，不覆盖旧内容。仅源码检查，未运行测试、下载或验收；只影响后续归档，现有 `95aba199` 文件不重命名、不迁移，也不改变官网作品标题。回退：还原下载归档命名 helper 和调用，并删除本交接条目。
- 2026-11-25 番茄歌手搜索失败此前会把“名字候选下拉未加载”与“候选项的艺人 ID 不匹配”统一报成 `FANQIE_SINGER_ID_UNVERIFIED`。`directory-form.ts` 将单轮候选等待从 8 秒增至 15 秒（最多 4 轮，只读搜索）；有同名候选但 ID 不符仍按 ID 错误阻断，无匹配候选则报 `FANQIE_AUTHOR_SEARCH_TIMEOUT` 并展示单独提示，避免误称艺人不存在/ID 错误。未运行测试、构建或真实投稿；既有第 45 次运行未重放，且本修改不应用于当前已阻塞 run。回退：恢复 `directory-form.ts` 搜索等待/分类逻辑，移除 `shared/fanqie-downloads.ts` 新提示和本条交接。
- 2026-11-25 为后续定位番茄浏览器操作失败增加 Chromium 网络错误分类。证据线索是开发运行批次 `9bb25487-be11-4cc2-a38b-33654d3825a7` 的目录查询阶段记录了 `page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE`，此前汇总为通用 `FANQIE_BROWSER_OPERATION_FAILED`；该记录没有 HTTP 状态码、歌序或上传事件，因此只能确认页面导航响应失败，不能推断具体 4xx/5xx，也未开始歌曲上传。`browser-errors.ts` 统一识别 HTTP 响应异常、网络切换/断开、DNS、证书、代理、连接失败、导航取消、超时、页面关闭和控件歧义；`directory-trace.ts` 将分类码连同脱敏的 `browserCode`、可用时的 `httpStatus` 写进原有失败事件；`catalog-session.ts` 的目录查询错误也使用相同分类；`fanqie-downloads.ts` 增加对应的简短中文说明。日志仍隐藏 URL、本地路径和文本内容；Chromium 未提供状态码时字段会留空。未运行测试、构建、原生客户端或重放上传；当前修改只改善后续运行日志和提示，不追溯补充旧日志。回退：还原以上四个文件的本次错误分类改动并移除此条交接记录。
- 2026-11-25 调查用户所称番茄第49次 `FANQIE_BROWSER_TIMEOUT`：当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，browser-dev 执行表中也无可映射的 run 序号，且有多个超时批次，故不能把任一 trace 断言为正式桌面上的第49次。最接近且与第50次同为 124 候选/121 可用/50 首上限的候选批次 `dc082cf7-ce79-4b4c-be55-441a84d66282` 在 `catalog:account` 复核账号阶段，Playwright `locator.evaluate` 等待精确文本目标 15 秒超时；无 songIndex，尚未进入歌曲上传。另一相似批次 `56704b57-b1dd-4587-922b-dd7a10d47bc9` 也在目录读取后账号复核同类等待失败。日志未记录被等待文本内容（已脱敏），不能从现有证据判定登录跳转、页面 DOM 未渲染或网络延迟中的哪一种是根因。`browser-errors.ts` 现细分导航、控件定位、响应等待和一般超时码；`directory-trace.ts` 新增安全诊断字段 `playwrightOperation`、`waitApi`、`timeoutBudgetMs` 与 `causeName`，不记录选择器文本；共享提示按错误类型说明查看点。仅静态审阅与 `git diff --check`，未运行测试、构建、原生验收或重放；改动只作用于后续执行。回退：还原 `browser-errors.ts`、`directory-trace.ts`、`shared/fanqie-downloads.ts` 的本次超时细分并移除此条。
- 2026-11-25 番茄歌曲封面在封面卡片显示“上传失败”时，新增最多 3 次自动补传：自动化悬停失败提示，核对唯一的“重新上传”控件，通过已验证的官网文件选择器重新选择同一张本地封面，并重新完成正方形裁剪与封面预览读回。目录批量上传和单首上传两条 Main 路线均实现；有界重试后仍失败时停止该歌曲并返回 `FANQIE_COVER_UPLOAD_RETRIES_EXHAUSTED`，找不到唯一重试控件时返回 `FANQIE_COVER_RETRY_CONTROL_UNVERIFIED`。不绕过封面验证，不自动进入下一步或提交。改动涉及 `src/main/fanqie/directory-form.ts`、`native-upload.ts`、`shared/fanqie-downloads.ts`。仅静态审阅与 `git diff --check`；未运行测试、构建、真实官网上传或 Windows 原生验收。回退：还原以上三个文件本次封面重试改动并移除此条。
- 2026-11-25 番茄批量上传“下一步”收到官网 `《歌名》歌词内容不符合规范` 页面提示时，现将提示歌名与本批歌曲精确匹配，并在 trace 记录歌曲序号、歌名和 `FANQIE_LYRICS_CONTENT_REJECTED`，同时提供明确的修订提示；没有唯一匹配则记录 `FANQIE_LYRICS_CONTENT_REJECTED_UNMAPPED` 并暂停。不会自动删除、伪造或替换歌词，也不会继续该批次；用户需用真实修订歌词替换附件后再重新核对。改动涉及 `src/main/fanqie/directory-form.ts`、`src/main/fanqie/catalog-session.ts`、`src/shared/fanqie-downloads.ts` 和本交接记录。仅静态审阅与 `git diff --check`；未运行测试、构建、真实官网上传或 Windows 原生验收。未验证事项：官网页面提示的实际 DOM/消失时机及后续运行日志呈现；回退：还原上述源文件中的歌词拒绝分类/提示并移除此条。
- 2026-11-25 番茄作品表单的艺人加载失败提示实际位于当前字段的 `.artist-autocomplete-dropdown .load-more-text`，不是通用 `.arco-select-popup-inner`。`directory-form.ts` 现按词作者、曲作者、歌手各自的字段区域定位并点击精确提示“加载艺人失败，点击此处或下拉列表重试”；点击后重新等待已绑定艺人，最多点击重试 3 次，候选仍需通过名称及可用艺人 ID 校验。仅静态核对用户提供的 DOM 与代码、`git diff --check` 定向检查；未运行测试、构建、官网操作或 Windows 原生验收。回退：恢复 `selectCredit` 内 `retryMessage` 定位逻辑并移除此交接条目。
- 2026-11-25 番茄歌曲音频或歌词上传记录显示“上传失败/上传出错”时，现只在对应文件行内核对唯一 `.serial-fm-icon-general_reload` 重试按钮，点击后等待状态离开失败，再继续等上传回执；最多重试 3 次。重试控件无法唯一核对或 3 次后仍失败会停止该歌曲。版权证明和封面沿用各自原有流程。依据用户截图及 DOM 中的 `.error-message-*` 和 `serial-fm-icon-general_reload`。未运行测试、构建或实际官网操作；定向 `git diff --check` 未发现空白错误。回退：恢复 `directory-form.ts` 的失败行重试逻辑、移除 `fanqie-downloads.ts` 两条提示及本交接条目。
- 2026-11-25 番茄封面裁剪/上传确认等待由 20 秒延长到 60 秒。裁剪窗口、确定按钮或关闭等待超时后，若裁剪框仍在则核对唯一右上角关闭控件并关闭，然后用同一封面重传；批量和单首 Main 路径均实现，单首在关闭后区分失败行重传按钮与初次上传入口。封面超时复用既有限定 3 次的重试上限，关闭控件无法唯一核对则停止。依据本轮两张截图的裁剪弹窗与计划详情超时提示。未运行测试、构建或官网操作；已做定向静态检查。回退：恢复 `directory-form.ts`、`native-upload.ts` 的封面裁剪超时分支，恢复共享提示原文，并移除此条。

- 2026-11-25 按用户要求回退“作品信息提交失败”后自动删除歌曲卡片及本地素材的功能。该次回退记录仍保留；2026-11-26 用户再次明确要求实现，现行行为已由后续条目恢复并更新。回退不会自动还原此前已移入系统回收站的文件。历史设计及回退记录见 [拒绝歌曲功能记录](2026-11-25-fanqie-submission-rejection-removal.md)。
- 2026-11-26 用户再次要求处理确认上传后的“作品信息提交失败”。批量表单现从确认上传点击完成起观察 4 秒，提取《歌名》并唯一映射原始歌序；先用官网作品目录回执复核该歌没有新记录，再核对编号/标题/音频身份后删除拒绝卡片。成功删除的歌曲会从活跃批次移除，音频、歌词、封面按目录根、文件身份、作品库边界和共享引用保护检查后移入系统回收站；保留失败历史与版权证明，并归档该歌曲的活动上传 JSON。最多自动重试提交 7 次（首次提交后再重试 7 次）；上限后若还有多首待复核歌曲，保留终止拒绝歌曲供人工核对。歌名无法唯一映射、发现新官网回执、目录/素材变化、卡片删除或本地回收失败均停止。若最后只剩一首，官网表单要求至少保留一张卡片，因此保留该卡片供核对、回收本地素材并停止。未运行测试、构建、实际官网操作或原生验收；`verified-desktop.json` 未找到，未更新已安装入口。详见 [作品拒绝后自动剔除与复核](2026-11-26-fanqie-submission-rejection-retry.md)。

- 2026-11-25 曾根据截图误判番茄目录缺少提示词段，并加入了旧格式回退。用户明确目录始终为 `<账号>_<歌手>_<提示词>` 后，已撤销该判断与回退：当前扫描按账号前缀、最长已配置歌手前缀及非空提示词后缀识别，提示词可含下划线且不必与当前模板名相同；不再从不匹配目录猜歌手。目录内容校验不变。桌面指针缺失，仍无法确认第 63 次运行的实际配置/日志或访问 G 盘；仅静态复核，未测试、构建、更新桌面版或真实投稿。详见 [番茄下载目录扫描与诊断](2026-11-25-fanqie-legacy-download-folder-scan.md)。
- 2026-11-25 番茄下载空扫描诊断现区分当前账号目录缺失、歌手目录未匹配、目录内没有 WAV/MP3；单首扫描目标已变化时返回材料变化错误。用于让后续运行直接提示应检查的配置/目录层级。桌面指针文件仍缺失，未能核对第 63 次正式运行配置；当前安装客户端未更新。未运行测试、构建或 Windows 原生验收；本轮扫描变更不移动或删除素材。详见 [扫描诊断补充](2026-11-25-fanqie-legacy-download-folder-scan.md)。
- 2026-11-25 番茄计划上传不再把“扫描无候选”和“候选歌曲全部被材料/上传状态拦截”合并为同一错误。无可上传候选时提示看歌曲预览，并在 `directory:scan` 日志写入不含路径/文件名的错误码计数 `issueCounts`；不会清除旧上传 JSON 或跳过官网回执核对。未测试、构建或更新桌面版；详见 [扫描与上传状态诊断](2026-11-25-fanqie-legacy-download-folder-scan.md)。
- 2026-11-25 因本机 `verified-desktop.json` 缺失，无法安全定位当前生产库或第 63 次运行日志，也未访问 `G:\AI音乐`，本次未把旧运行原因冒充为已确认结论。源码新增分阶段扫描 trace 和无批次时打开扫描日志入口：记录根目录枚举数、账号/艺人目录匹配数、音频候选数、材料拦截码及本地上传状态拦截码，不写磁盘路径、账号/文件名。仅静态复核和 `git diff --check`；未测试、构建或更新桌面版。现有客户端需按交付流程验收新版后才包含该诊断；详见 [扫描日志补充](2026-11-25-fanqie-legacy-download-folder-scan.md)。
- 2026-11-26 根据首页截图及用户提供的执行 trace，确认批次材料检查和官网目录查重已完成，但查重后的账号 UID 复核 15 秒超时，发生在 `directory:form` 之前；主标签页停在首页是隐藏同源预检页的预期行为。批次查重和署名预检现保留开始前账号核对，跳过只读预检结束时的重复 UID 读取；表单写入前仍独立核对当前账号，回执读取仍保留读后账号复核。Trace 数字字段 `accountIdentityChecks` 用于区分校验次数。静态调用顺序审阅及 `git diff --check` 通过；未测试、构建、真实官网运行或 Windows 原生验收；桌面指针缺失，未确认截图与所贴日志是否为同一次运行。详见 [首页预检停滞排查](2026-11-26-fanqie-homepage-preflight-stall.md)。
- 2026-11-26 番茄目录批次只有在所有歌曲均已上传或明确跳过、且没有活动轮次/错误时才进入正常完成收尾。之前关闭流程依赖首页或签约页归属登记，批次在已打开的浏览器中结束、且编辑器停留在其他官网路由时可能找不到页面。现在目录表单返回后立即登记本批实际使用的编辑器页，正常完成时复用现有归属校验关闭该页；失败、待核对及等待用户处理签约的批次不会触发关闭。仅静态检查与 `git diff --check`，未运行测试、构建、官网自动化或 Windows 原生验收；`verified-desktop.json` 缺失，未更新桌面入口。回退：移除 `directory-run.ts` 中表单返回后的页面登记并删除本条。[浏览器收尾交接](2026-11-26-fanqie-completion-close-page.md)
- 2026-11-26 苏诺之音已生成 A/B 回执、但后续 B 版改名菜单不可用/改名未确认时，执行会留在 unknown 并阻挡“立刻执行”，且计划摘要没有展示最近失败原因。现仅在页面确认 B 版仍为原始标题且改名对话框未打开时跳过改名继续下载；对于已有旧记录，只有单首苏诺计划、有效双曲回执、唯一未决 `music_submit` 阶段且精确命中上述两种改名原因，同时没有下载、归档、封面、材料或发布活动时，才在用户明确确认后解除计划锁并新建执行。旧回执/原因保留并关联新 run，其他 unknown 情况仍阻断。静态审阅；未运行测试、构建、付费生成、生产库访问或 Windows 原生验收，`verified-desktop.json` 不可用且桌面入口未更新。详见 [苏诺失败执行恢复](2026-11-26-suno-failed-run-recovery.md)。
- 2026-11-26 苏诺之音当前下载菜单会直接启动 Chrome 浏览器下载，不再显示旧版页面进度/弹窗。`suno-cn-browser-page.ts` 现于菜单操作前监听浏览器下载事件；若收到事件则接入现有 `Download.saveAs`，否则兼容旧版 WAV 弹窗，并保留转换就绪、确认按钮等校验。两条路径最终仍通过同一 WAV 大小、RIFF/WAVE 内容及暂存完整性检查；事件监听按歌曲隔离并在收尾清理。静态审阅；未运行测试、构建、真实下载或 Windows 原生验收，已安装客户端未更新。详见 [苏诺 WAV 双下载校验](2026-11-26-suno-wav-dual-download-validation.md)。
- 2026-11-26 Windows 客户端配置中心新增自助更新入口，接入 Electron `autoUpdater` 与既有 `RainfallStudioClient` Squirrel 安装器。更新仅支持配置了 HTTPS feed 且检测到 Squirrel `Update.exe` 的已安装客户端；手动检查后显示检查/下载状态，完成后由用户点“重启并更新”，Main 关闭 Core 和平台工作区后安装。构建脚本可注入 feed 地址，产出 `RELEASES`、完整 `.nupkg` 和校验文件到独立 staging 目录。Electron updater 不提供可靠下载百分比。本轮未提供服务器地址，未构建或部署更新包、未运行测试/原生重启验收，也未切换桌面入口；第一次升级到含更新器的版本仍需手动安装。类型检查未通过仓库既有问题，但没有本轮更新文件的诊断。详见 [客户端自助更新](2026-11-26-client-self-update.md)。
- 2026-11-26 新增日志与截图 7 天保留：Main 在取得数据根工作区租约后立即清理一次，之后每小时重扫。番茄目录 trace 与原生生命周期 JSONL 按行内时间移除 7 天以前的记录；错误截图、番茄操作/上传诊断快照及 TME 本地错误诊断按文件时间清理。Core 每小时从发布任务执行记录中移除过期的 `logs` 项，同时保留执行摘要、状态和回执。番茄 trace 清理会排在该文件当前写入队列之后。只访问应用自有的明确目录和文件名，不删除 `batch.json`、签约核验回执、上传状态、账号资料、作品、配置或登录态。计划阶段/发布尝试状态继续用于续跑、去重与核对。仅静态审阅与差异检查；未运行测试、构建、真实清理或 Windows 原生验收，未读取生产数据根；详见 [诊断日志与截图 7 天保留](2026-11-26-diagnostic-retention.md)。
- 2026-11-27 Suno 账号管理的“打开专属登录窗口”原先仍由 Playwright 启动浏览器，虽然由用户手动操作，Google 仍识别为软件控制浏览器。现有按钮对 Suno 改为启动系统 Chrome/Edge 普通进程，并复用账号独立资料目录；后续自动化接管成功后清除待接续标记，若资料目录仍被占用则提示关闭普通浏览器。其他平台不变。仅静态审阅，未运行测试、类型检查、构建、真实 Google 登录或 Windows 原生验收；当前安装客户端未更新。详见 [Suno Google 登录浏览器修复](2026-11-27-suno-google-login-browser.md)。
- 2026-11-27 番茄目录错误 trace 原只把截图写成相对路径 screenshots/event-….png，直接查看日志不易定位。现在每条成功保存截图的 trace 同时写入 screenshotPath 绝对路径，保留原 screenshot 字段兼容；截图未生成时仍只记录原因。静态检查，未运行测试、类型检查、构建或 Windows 原生验收；客户端未更新。详见 [错误日志附截图完整路径](2026-11-27-error-log-screenshot-paths.md)。
- 2026-11-27 苏诺之音页面的创作按钮名称变为「创作2首 · 10」，旧规则匹配不到。现支持该名称并保留旧名称；新旧按钮、两种 WAV 下载路径通过隔离模拟，完整苏诺回归有两项既有封面断言失败。浏览器构建通过，官网真实生成及 Windows 原生窗口待验收，桌面入口未更新。[按钮适配交接](2026-11-27-suno-create-button.md)。
- 2026-11-27 本地浏览器各页缓慢根因定位为 Core 定时检查挤占共享请求队列、阶段循环重复扫描历史、页面快照持续重绘。已增加 Core tick 合并、按需查询和前端快照合并；隔离样本计划检查约 5.4 秒降至 0.52 秒、番茄待办 1.7 秒降至 0.15 秒、快照 115 毫秒降至 30 毫秒。9 项性能/刷新测试、8 项流水线测试及桌面构建通过；已知基线失败与类型诊断均未由本轮引入。57647/59649 均无监听，遵守后台验收偏好，本轮未启动客户端或更新入口。详见[本地页面卡顿修复](2026-11-27-local-browser-performance.md)。
- 2026-11-27 苏诺之音 WAV 下载失败时，列表 DOM 的更多操作触发器仍存在且 `aria-expanded=true`，旧定位依赖的 `.menu_popover` / `.menu_popover_sub` 与新页面传送弹层可能不匹配。现在按 `aria-controls` 和可见文案定位，并以 `aria-expanded` 关闭重试残留菜单；未重新生成歌曲。用户提供的 DOM 不包含弹层 HTML，未验证真实官网菜单或 WAV 下载；详见[苏诺之音 WAV 菜单兼容](2026-11-27-suno-wav-menu-compatibility.md)。
- 2026-11-27 计划中心双歌手归档曾按作品哈希跨目录复用歌词/封面文件，导致内容相同的 A/B 伴随文件只落在一个歌手目录。现将复用限制到目标目录内，并让纯音乐 `.txt` 保存作品风格；谱乐 AI / 苏诺之音自动化纯音乐下载也保存风格文本，人声歌曲继续保存歌词。仅只读列出用户指定目录中的文件名，未修改成品或重跑生成。由于当前缺少 verified-desktop.json，本轮未回填现有目录。详见[计划中心双歌手素材归档修复](2026-11-27-plan-pule-companion-archive.md)。
- 2026-11-27 番茄音乐上传已允许作品缺少歌词：缺失、空白或纯空白 TXT 会跳过歌词附件，音频、封面、标题和署名继续校验；有效歌词仍会上传并核对回执，编码错误、NUL、超限文件仍报错。静态检查覆盖作品与目录上传路径；本轮未运行测试/构建，未操作官网账号。[番茄歌词可选附件](2026-11-27-fanqie-optional-lyrics.md)。
- 2026-11-27 用户明确番茄上传无需区分纯音乐：官网上传输入/附件列表不再带歌曲类型标记；本地扫描和作品准备按有无歌词文本决定 TXT，目录及普通上传都移除纯音乐控件读写并始终核对署名。有歌词则上传并核对，无歌词则跳过；若官网校验强制歌词而本地无文件，报 `FANQIE_LYRICS_REQUIRED_BUT_UNAVAILABLE`。静态对照用户 DOM/trace 及材料与回读路径，未运行测试/构建或操作官网。[番茄上传按歌词文件处理](2026-11-27-fanqie-instrumental-control-missing.md)。
- 2026-11-27 番茄封面失败时，目录上传路径现在记录悬停失败提示、等待封面区域内唯一“重新上传”控件，再通过受校验文件选择器重传；普通上传路径已有相同步骤。最多重试 3 次，保留原封面读回验证。仅静态对照截图/DOM 与两条上传代码路径并检查差异；未运行测试、构建或官网重传，客户端未更新。[番茄封面失败后悬停重传](2026-11-27-fanqie-cover-upload-retry-hover.md)。
- 2026-11-27 番茄新建歌手姓名已显示在上传表单下拉框，但 singer ID 误报来自依赖 React 私有 Fiber 节点读取 `artist.id`。现在使用唯一可见的精确艺人名称候选，并在打开艺人详情时核对官网请求中的 `artist_id` 与预检 `author_id`，确认后按本批条目记住核验结果；同名歧义或 ID 不一致仍停止。仅静态审阅；未运行测试/构建、官网上传或桌面验收，客户端未更新。[番茄新艺人歌手 ID 核对](2026-11-27-fanqie-singer-id-verification.md)。
- 2026-11-27 番茄署名搜索曾在输入后立即比较搜索框值，React 重绘或短暂清空会把流程误报 `FANQIE_AUTHOR_SEARCH_UNVERIFIED` 并停止在候选选择前。现在先等待输入读回稳定；超过约 1.2 秒仍不一致时限次重填（最多 3 次），每次写入 `credit:<role>:retry-input` 方便区分词作者、曲作者和歌手阶段，读回一致前不会选择候选项。错误提示已补充。仅静态差异检查，未运行测试/构建、官网投稿或桌面验收；客户端未更新。[番茄艺人搜索读回修复](2026-11-27-fanqie-author-search-readback.md)
- 2026-11-27 根据第 83 次补充弹窗 HTML 修正间歇性艺人选择诊断：详情弹窗实际出现；确认前旧代码比较两个新建 Locator 的对象引用，必然误判为弹窗变化。现在用 `aria-labelledby` 核对弹窗标识，等待标题、精确艺人名和“确认选择”文本就绪；候选限定在当前 combobox 的 `aria-controls` 列表并统一点击详情箭头，带 ID 的歌手等待 `get_song_list` 响应并核对 `artist_id`，确认后读回表单艺人标签。失败 trace 增加分阶段详情：候选/重试、弹窗数量和读回文本、按钮状态、请求状态及选择回读；不保存实际艺人 ID 或 URL，可从执行记录打开 `trace.jsonl` 查看。直接运行 `tsc --noEmit` 未报告艺人诊断改动处错误，但全仓检查被当前工作区其它类型错误阻断；未运行测试/构建、官网投稿或桌面验收；客户端未更新。[番茄艺人选择状态机修复](2026-11-27-fanqie-intermittent-author-selection.md)
- 2026-11-27 根据用户补充 HTML 继续修正番茄艺人候选竞态：快照显示词作者搜索框为空、下拉仍展开且“锤锤家”候选未选中。候选、详情箭头、展开状态和实际搜索框读回必须连续稳定 500ms，点详情前二次检查；输入被清空时限次补填，无法稳定时不再误报艺人不存在，若署名标签已意外被选中则记录并暂停。署名日志保留歌曲序号，并记录查询词、是否为空、候选与箭头数量、稳定时间和恢复次数。`git diff --check` 通过；`tsc --noEmit` 仅报告当前文件其它位置的既有 `dialog`/隐式 `any` 错误，本轮候选逻辑无新增类型诊断。未运行测试、构建、官网流程或原生验收，客户端未更新。[番茄艺人选择状态机修复](2026-11-27-fanqie-intermittent-author-selection.md)
- 2026-11-27 对照用户“锤锤家”候选 HTML 查出精确候选 Locator 将 popup 根误带入 `has` 子定位，可能出现列表行可见但匹配数为零。现对候选行本身做精确文本筛选，并日志记录可见 option 行数和精确候选数；保留详情箭头及确认选择步骤。静态检查与类型检查；未运行测试、构建、官网或桌面原生验收。[同一交接记录](2026-11-27-fanqie-intermittent-author-selection.md)
- 2026-11-27 第 1 首封面上传在裁剪弹窗处报 `dialog is not defined`：共享弹窗定位 helper 在艺人状态机调整时被移除，封面逻辑因而在查找“确定”按钮前异常。已恢复标题精确弹窗定位；批量上限由 100 提升到 200。目录表单依索引逐首填写，并在下一步前遍历整批字段、读回和修复。headless Chromium 精确定位弹窗与按钮通过；目录表单隔离用例因旧艺人 fixture 未包含当前 DOM 选择器，在封面阶段前失败。未做真实官网上传、200 首提交、构建或桌面验收；正式桌面指针缺失，客户端未更新。[封面裁剪与 200 首批次](2026-11-27-fanqie-cover-crop-and-200-song-batch.md)
- 2026-11-27 番茄上传同名艺人现在会在候选多于一个时，读取当前账号“艺人信息”页唯一匹配署名的头像，并对照候选头像资源路径；忽略 CDN 主机、图片变换后缀与签名参数。唯一匹配后才开艺人详情，歌手仍需通过既有 `artist_id` 核对；缺少头像或匹配不唯一时安全停止。每次运行按署名缓存头像，trace 增加艺人页行数、候选数及匹配数，不记录头像 URL/资源路径/艺人 ID。附件 DOM 证据显示锤月柔配置头像只匹配两条同名候选中的一条。`git diff --check` 通过；本地 `tsc.cmd` 对本次修改无类型诊断，全仓类型检查仍被其他文件诊断与缺失依赖阻断。未运行测试、构建、官网投稿或 Windows 原生验收；客户端未更新。[番茄同名艺人头像匹配](2026-11-27-fanqie-duplicate-artist-avatar-match.md)
- 2026-11-27 番茄上传签约流程曾在每个本地表单动作前重复读取 45 首作品目录，每次约 19–20 秒；最后一次目录核对在平台面板点击前返回 `FANQIE_CATALOG_LOOKUP_UNVERIFIED`。现跳过纯页面草稿动作的重复全批扫描，仍在既有作品打开、合同预览、平台同步及直接生成合同前做核对；只读目录响应异常按标题最多重试一次，失败日志新增脱敏原因、查询序号和重试次数。此次日志没有保留原始响应，不能回溯确定具体不匹配类型。仅静态核对，未运行测试/类型检查/构建、官网流程或 Windows 原生验收；`verified-desktop.json` 缺失，客户端未更新。[番茄授权页目录核对优化](2026-11-27-fanqie-authorization-catalog-latency.md)
- 2026-11-27 番茄目录提示“当前没有可安全投稿的歌曲”是材料与重复投稿/待对账检查的汇总，不代表本地文件有恶意风险。截图中精确同名 JPG 可匹配，额外的 `(2).jpg` 不足以解释本次提示；由于没有本次 `trace.jsonl`，具体阻断码仍未知。现扫描日志按歌曲记录 issue、界面显示阻断原因；A/B 版本不再默认或显式调度第二封面，直接生成路径复用同一图片。静态审阅及 diff check；未运行测试、构建、官网或原生客户端验收，用户文件未删除。[番茄投稿阻断与单封面交接](2026-11-27-fanqie-no-ready-and-single-cover.md)
- 2026-11-27 计划中心首页曾优先显示 `active` 而非最新执行；历史阻塞 run 即使已无未结工作，仍被 `planRunActive` 视为活跃，导致第 92 次“已阻塞”覆盖第 94 次“本次已完成”。现首页结果始终优先最新 run，`active` 仅保留仍会阻止新执行的未结 run。静态复核及 CRLF-aware diff check；未运行测试/类型检查/构建或桌面验收，客户端未更新。[计划中心最新执行状态](2026-11-27-plan-center-latest-run-status.md)
- 2026-11-27 按 Windows x64 完整安装包流程打包当前工作区为 v0.12.0-preview.15 Setup EXE；因工作区有未提交改动，使用构建根中的隔离源码快照并在快照提交，不改动当前分支。Setup 563,182,080 字节，SHA-256 a3e16df6146d0567f7f24f542a88ce4893aeda069bb23611ae94b2a5e3158092。内嵌 3,563 文件及随包 SQLite、PowerShell、FFmpeg/FFprobe、Sharp、Chromium、APK 验证通过。未安装、未启动客户端、未切换桌面入口；缺少更新源 URL，安装包的在线自助更新未配置。重复打包命令与快照处理见 [Windows 安装包交接](2026-11-26-windows-installer.md)。
- 2026-11-27 用户授权将代码和客户端更新发布到 GitHub。公开源码提交 `edd2171e5ec3f7f024a6ebbb0c77126c6589811e` 已推送；preview.17 Setup 与 Squirrel 更新包已构建，Feed URL 为 `https://github.com/hongbo31/rainfall-studio/releases/latest/download/`，清单/随包运行组件验证通过。此前 404 的直接原因是 Latest Release 缺少 `RELEASES` 与完整 `.nupkg` 附件；现已上传清单、完整包、Setup 和 `.sha256`。未登录 HTTP 检查三条 latest 下载地址最终均为 200，且清单内包名与字节数匹配。旧客户端仍需先手动安装 preview.17 Setup；没有安装客户端、切换桌面指针或运行原生更新验收。详见 [Windows 安装包交接](2026-11-26-windows-installer.md) 与 [GitHub Release 客户端更新](2026-11-27-github-release-client-updates.md)。
- 2026-11-28 谱乐 AI `/create` 浏览器窗口偶尔只显示放大的蓝色首页图标。隔离无头 Chrome 访问同一站点时创作表单正常，未发现 JS 异常或资源请求失败；更像该账号持久浏览器资料里的站点缩放/缓存异常，verified-desktop.json 缺失，未查看或改写账号资料。现由 `src/main/pule-page-recovery.ts` 统一供账号管理和生成任务页调用，打开该页先将站点缩放复位；仅当 4 秒后仍无创作区、自定义模式标签及交互控件时，才临时绕过缓存与 Service Worker 重载一次，健康表单不会重载，且不清 Cookie/Local Storage。只读无头观察，不是项目测试；`git diff --check` 通过。全仓 TypeScript 检查有 12 条其他文件诊断，未涉及本次修改文件；未运行测试/构建或原生验收，安装客户端未更新。[谱乐创作页显示异常恢复](2026-11-28-pule-create-display-recovery.md)
- 2026-11-28 任务中心谱乐生成记录仅保留通用错误 `PULE_CONTROL_UNAVAILABLE`。源码显示该码可能来自创作标签页、表单字段、纯音乐开关或生成按钮；错误记录为失败，意味着生成点击前尚未授权派发，因此这次未记为已调用收费生成。用户此前的巨大图标页面与 Plan Center 隔离生成页未使用账号打开路径的恢复逻辑相符，但附件缺少 trace，不能确认本次具体控件。现账户窗口与 Plan Center 谱乐任务共用 `/create` 恢复逻辑：先等待 12 秒 SPA 渲染，再在异常时无缓存重载一次并最多等待 12 秒；同一次导航只调用一次且不抢前台。通用控件码已拆为创作页、表单、各字段和生成按钮错误码。`git diff --check` 通过；`tsc --noEmit` 未通过，诊断均来自本轮未修改文件及缺失依赖，目标文件无诊断。未运行测试、构建、真实生成或原生验收；verified-desktop.json 缺失、客户端未更新。[谱乐创作控件未出现](2026-11-28-pule-control-unavailable.md)
- 2026-11-29 按用户选择，为任务中心 AI 作词等待诊断准备时间线设计稿：计划记录入队、请求领取/发出/返回、生成/评分/改写阶段变化、终态和低频心跳；仅写脱敏状态、时间、错误码与安全响应摘要，沿用任务运行日志 7 天保留。现仅有设计文件，待用户确认后实施；未改源码、未运行测试或读取正式运行库。详见 [任务中心 AI 作词诊断时间线设计](../docs/superpowers/specs/2026-11-29-task-center-lyric-execution-logs-design.md)。
- 2026-11-30 任务中心 AI 作词显示“请求可能已发送”时，代码会为避免重复生成/扣费保留 unknown；派发后的 HTTP 超时、连接重置或不完整响应此前都被折叠为 `TEXT_OUTCOME_UNKNOWN`，进程中断另记为 `TEXT_PROCESS_INTERRUPTED`。现 `src/core/workflow/provider-text.ts` 将可识别的派发后传输异常保存为脱敏原因码，`src/renderer/plan-execution-labels.ts` 对超时、断线、响应不完整和进程中断显示对应提示；未知状态仍不自动重发。实际“出错的国风计划”运行原因未能从本机确认：当前 `verified-desktop.json` 指针缺失，未读取生产库/日志或重放任务；此补丁改善下次归因，不会自动核对或解除该次 unknown。未运行测试；`git diff --check` 通过，`tsc --noEmit` 有 12 条既有诊断且没有 `provider-text.ts` 诊断，详情见交接文件；未构建、启动或更新 Windows 客户端。详见[AI 作词请求未知原因交接](2026-11-30-task-center-lyric-unknown-reasons.md)。

2026-12-01 P1/P2 补充：活动 Dot 计划 tick 原先仍读取完整 Plan Center 历史并扫描全部 `textCandidates`；桥接导出也会扫描整张 settings。现改为活动 `schedulerSnapshot()`、按作品/频道索引查候选和历史 revision、根据请求里的 runId/itemId 读取 owner，并按精确前缀导出桥接。Plan Dot 隔离测试 35/35 通过，包含 2,000 条无关候选和设置的全表读取禁止回归。10 万零 1 条合成候选的索引读取 P95 0.073ms，对比全表解析筛选 114.686ms；Repository 冷开和建索引 141.938ms。未测真实 tick P95、50 万候选规模或 Electron 旅程；桥接 manifest 仍保留既有历史兼容语义，历史组装量待后续治理。未读取正式库或启动客户端。数据报告：`../rainfall-studio-build/perf-final-20261201/dot-index-bench-h8Ktvd/report.json`。详见[性能治理执行记录](2026-11-30-platform-performance-governance.md)。

2026-12-01 P5 门禁补充：Dot 索引候选查询加入 Windows Core 性能 comparator；性能 fixture 对每次 settings 全表查询清 SQLite 页缓存，并把独立 title-key 回填标为稳态，减少候选表写入造成的缓存偏差。基线 `45c31c5` 对比本轮候选：1x/30 次、10x/5 次均通过，Dot P95 分别 4.50→0.08ms、69.98→0.08ms；10x 暂为短样本预检，非 CI 正式 30 次。`tests/performance/*.test.mjs` 16 项通过、1 项受 Windows symlink 策略限制而跳过。报告：`../rainfall-studio-build/perf-dot-gate-cold-20261201/`。GitHub CI、Electron/Browser 旅程、桌面入口验收仍未完成；桌面指针缺失，未读取正式库。

2026-12-01 全平台性能治理续轮：计划/任务中心三项只读 RPC 已加入有界 Core 读取通道，模拟 provider 等待时 dashboard 读取能先完成；最多 4 个并行读取、64 个排队，写请求/tick 仍串行。真实 Electron 隐藏窗口旅程使用 1,000 条临时计划/任务，经 preload、Main、Core worker、SQLite 验证分页/搜索；Main/Core RPC P95 27.4/25.1ms，Core queue wait P95 0ms。相关 suite 64 通过、1 因 Windows symlink 策略跳过；离线安全测试 3/3、全量 TypeScript 检查和隔离 desktop build 通过。隐藏窗口 UI 时长不代表可视体验；GitHub Actions 尚未实际触发，verified-desktop.json 缺失，未读取正式数据库或启动/更新客户端。治理仍未完成，续接见[治理方案](../docs/superpowers/plans/2026-11-30-platform-performance-governance.md)和[本轮性能交接](2026-11-30-platform-performance-governance.md)。

2026-12-01 性能观测续轮：Main/Core 增加事件循环延迟和 RSS/heap 样本，Core 异步记录 SQLite/WAL 字节数；Renderer 查询调度器按 15 秒间隔记录可见页面运行/排队及自动查询完成/跳过计数。隔离 Electron hidden journey（1,000 计划+任务）Main/Core RPC P95 27.5/25.4ms、queue wait 0ms；5 个 event-loop 窗口 P95 54.3/50ms，Core SQLite/WAL 2,277,376/98,912 bytes。Renderer scheduler 样本为 0（hidden），不可据此判断可视页面；性能 suite 33 通过、1 因主机 symlink 策略跳过，`tsc` 与隔离 Desktop build 通过。报告在 `../rainfall-studio-build/performance-scheduler-health-20261201/electron-health-journey.json`。未访问正式数据库；GitHub Actions、可视 Browser/桌面 journey、权威桌面指针仍待完成。详情：[性能治理执行记录](2026-11-30-platform-performance-governance.md)。

- 2026-12-01 番茄计划日志中 23 首歌曲在上传表单打开前命中 `FANQIE_AUDIO_JOB_PENDING`，不能据此断定官网投稿成功或失败。计划详情新增「释放未决回执」：用户确认官网无记录后，服务端按账号与音频哈希核验，仅把未决的最终确认任务移入 `opening-history` 留存，不立即上传；用户回计划列表点击「立刻执行」才开启全新 run。重复音频冲突仍受保护。仅静态审阅，未运行测试/类型检查/构建/真实账号或桌面验收；不涉及生产数据。详见[回执释放交接](2026-12-01-fanqie-pending-audio-song-title.md)。

- 2026-12-01 复核番茄未决回执仍阻塞后续执行：新日志 23 首均在打开上传表单前报 `FANQIE_AUDIO_JOB_PENDING`。释放代码错误地比较了本地账号 UUID 和官网 UID，导致旧 job 匹配不到；同时仅处理 journal 关联 job。现改为在所选账号专属 broker 内按 `accountKey + 音频 SHA-256` 归档全部符合条件的未知任务，并核验活动清单确无残留；已确认回执或其他状态仍拒绝释放。仅静态分析与 diff hygiene；未运行测试/类型检查/构建/真实账号或桌面验收。详见[释放回执根因复查](2026-12-01-fanqie-pending-audio-song-title.md)。

- 2026-12-01 性能治理继续收窄热查询：收件箱候选、评估去重与音乐工作流账本现在按 item/艺人/操作/日期/预算范围读取。以隔离 `45c31c5` 为基线，1x 各 30 次的 Core comparator 41 项全通过；10x 五次 smoke 也通过（热点 P95 约 91.5–141.7ms 降至 0.03–0.09ms，但尚非 CI 30 次门禁）。1x 新增热点 P95 6.17–11.28ms 降到 0.02–0.15ms。相关回归：Plan Dot 36/36、Production Flow 56/56、workflow music 21/21、Core benchmark 8/8。全量类型检查当前有 6 条未触及的 Fanqie 字段错误；未跑完整 Desktop build、双端 journey、GitHub CI 或真实数据验收。详见[性能治理交接](2026-11-30-platform-performance-governance.md)。

- 2026-12-02 上传历史 Tencent 关联读取继续优化：复合 submission/work partial index 把“全量读统一发布任务 × 每条回执重复过滤”改为批量定向读取。25,000 条无关任务下完整性能 suite P95 0.53ms；performance suite 44 项中 43 通过、1 项因 Windows symlink 策略跳过，0 失败。精确回执匹配与无头 Chromium 历史页回归 6/6；全仓 TypeScript 和隔离 Desktop build 通过。隐藏 Electron Main/Core RPC 20.5/19.9ms、队列等待 0ms；该通用 journey 没有覆盖新的历史 IPC。未访问真实作品库、账号或桌面入口，未运行 GitHub Actions；其它历史来源和跨来源合并仍需继续治理。详见[回执关联索引交接](2026-12-02-publication-history-submission-index.md)。

- 2026-12-02 性能治理续轮：启动恢复、关闭暂停、绑定撤销、模拟发布批次/tick 和 TME 首次列表原来全量解析 `units`；现按状态、绑定 ID、batch 或 TME kind 定向读取。20,011 条合成数据的 P95：恢复 13.96→0.08ms、绑定撤销 11.17→0.08ms、TME 11.20→0.19ms。最终联合性能/Core/Renderer 回归 127 项中 126 通过、1 项 symlink 策略跳过；tsc 和隔离 Desktop build 通过。两个旧 CJS integration suites 的 `build/core.cjs` 请求未声明的 `csv-parse/sync`，因此未启动；新源码 bundle 的 `Studio.call` 回归覆盖绑定撤销和 TME 列表。未访问真实 dataRoot、可视桌面或 GitHub CI；整体治理继续。详见[上传单元生命周期交接](2026-12-02-units-recovery-state-index.md)。

- 2026-12-02 性能治理续轮：按账号艺人列表、番茄目录歌手清单及下载归档匹配现通过 partial index 限定 `accountLocalArtists`；启动空库判定用 `SELECT 1 … LIMIT 1`，避免仅为检查空表解析所有艺人 JSON。未指定账号的完整艺人列表和旧 artist 一次性迁移保持原义。20,001 条合成记录最终全表 P95 17.55ms、按账号 P95 0.21ms。最终联合性能/Core/Renderer 127 项中 126 通过、1 项 symlink 策略跳过；tsc 与隔离 Desktop build 通过。遗留 CJS harness 因 `build/core.cjs` 的未声明 `csv-parse/sync` 无法启动，source bundle 专项通过。未使用真实 dataRoot、桌面入口、可视验收或 GitHub CI；整体治理继续。详见[账号艺人查询交接](2026-12-02-account-local-artist-scope.md)。

- 2026-12-02 性能治理续轮：Creation Workspace 每 4 秒的状态刷新不再解析全部 Plan Center runs/items 与 cover inbox，现限定创作计划、每计划最新创建 run、关联 item 和等待封面错误。20,001 条/类模拟历史的全量扫描 P95 72.23ms、定向 P95 0.93ms；专测、tsc、隔离 Desktop build 通过。歌词业务测试仍有 10/34 个既有文案/评分断言失败，非本轮查询路径；全量性能/Core/Renderer 回归结束后补记录。未访问真实 dataRoot、可视客户端或 GitHub CI。详情见[任务状态查询交接](2026-12-02-creation-task-status-scope.md)。
