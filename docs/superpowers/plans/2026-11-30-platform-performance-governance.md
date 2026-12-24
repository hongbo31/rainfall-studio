# Rainfall Studio 全平台性能治理方案

2026-12-22 已按最新功能发布二版方案。本页保留初版及历次验收记录。[查看二版的目标、分工与验收条件](2026-12-22-platform-performance-governance-v2.md)

**2026-12-08 中心分域修订续轮：**计划/任务列表的每秒全库修订探针改为本连接 TEMP 分域计数，外连接变化保守唤醒；10k 无关历史、30 次无关写入下两页分页读取各 31→1 次。新专项 5/5、中心 UI 15/15、迁移 4/4、TypeScript、十倍 Browser HTTP/隐藏 Electron 完整旅程及真实 tick 通过。正式库、可见双端和托管 CI 未验。[验证与回退](../../../handoff/2026-12-08-center-scoped-revision.md)

**2026-12-08 活动 DOT 桥批查续轮：**启用文件桥的历史请求由逐条读取运行改为按 SQLite 主键批查；1k/10k 隔离样本运行点查归零，损坏运行和主键/JSON ID 不一致仍按旧语义处理。专项 4/4、原 DOT 36/36、TypeScript 与独立复核通过。10k 加关联清单仍会被既有 8 MiB 上限阻止，后续需设计历史分片；正式库、可见双端及托管 CI 未验。[验证与回退](../../../handoff/2026-12-08-plan-dot-active-bridge-batch.md)

**2026-12-08 活动状态延迟续轮：**计划/任务列表每秒核对数据库修订号，未变跳过整页读取；非数据库文件状态的执行详情保持完整读取。10 倍真实 Browser HTTP 外部任务启动/停止到页面显示为 1,349/830ms，低于 2 秒门禁；旧 4 秒构建在该探针超时。当前隐藏 Electron 绝对及 35/35 相对指标通过。托管 CI、正式库和可见客户端待验。[验证与回退](../../../handoff/2026-12-08-active-center-status-latency.md)

**2026-12-08 空闲轮询端到端门禁续轮：**10 倍真实 Browser HTTP 旅程现观测计划/任务列表空闲 5.2 秒的请求：当前构建每页 1 次修订号、0 次整页读取；前版各 0/1 并按预期被门禁拦截。候选 Windows 性能工作流已启用；托管 CI、正式库和可见客户端待验。[证据与回退](../../../handoff/2026-12-08-center-idle-browser-gate.md)

**2026-12-08 列表空闲轮询续轮：**计划和任务列表的 4 秒自动刷新先查数据库修订号，未变跳过分页读取和结果渲染；恢复可见、手动刷新及探针失败均完整读取。无头 4 查询专项、计划 UI 11/11、TypeScript、隔离构建、十倍 Browser HTTP/隐藏 Electron 门禁通过，前版 Electron 35/35 项比较通过。正式库、可见双端和托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-center-revision-poll.md)

**2026-12-08 当前构建双端门禁续轮：**计划/任务相关业务 UI 113/113 通过；同一候选构建 10 倍 Browser HTTP 与隐藏 Electron 绝对预算通过。以前一同源隔离构建重跑对照，浏览器冷历史门禁通过，Electron 35/35 项相对比较通过。正式数据根、可见双端与托管 CI 尚未验收。[报告与边界](../../../handoff/2026-12-08-current-dual-end-gate.md)

**2026-12-08 账号轮询续轮：**账号管理 TME 绑定和投稿浏览器连接面板现在隐藏页暂停自动状态读取、恢复可见立即补读。无头组件门禁、TypeScript、隔离 Desktop 构建及 1 倍隐藏 Electron 合成旅程通过；正式账号、可见客户端和托管 CI 未验。[改动、证据与回退](../../../handoff/2026-12-08-account-hidden-poll.md)

**2026-12-08 本机整套性能回归：**按 Windows 性能工作流本机测试清单串行复跑，330 项中 329 通过、0 失败、1 项受主机符号链接策略跳过，耗时约 470 秒。八计划交接和两任务并发用例在聚合测试中通过；正式库、可见客户端与托管 CI 待验。[范围和日志](../../../handoff/2026-12-08-task-eight-plan-concurrency-gate.md)

**2026-12-08 任务交接门禁续轮：**一条八计划任务的七次交接和两条任务独立并行推进均纳入 Core 性能回归。定向 5/5 通过；轮询兜底最大约 1,013ms、提交唤醒最大约 2ms，均低于 3 秒。外部等待、正式库、可见客户端与托管 CI 未验。[证据与回退](../../../handoff/2026-12-08-task-eight-plan-concurrency-gate.md)

**2026-12-08 Core 音频门禁续轮：**旧模拟生成用例在压缩与未压缩 Core 均失败，原因确认是隔离代码构建缺少 `ffprobe.exe`；补齐本机工具和项目依赖后，压缩版业务集成 38/38 通过。测试统一使用可配置的隔离数据根。正式随包工具验证、可见客户端与托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-core-media-integration-fixture.md)

**2026-12-08 任务搜索续轮：**任务中心非空搜索延迟 250→120ms，清空立即提交；十倍同源 Chromium 的 30 个标题搜索 P95 284.1→151.2ms，7 项比较及十倍 Browser/隐藏 Electron 旅程通过。正式库、可见桌面和托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-task-search-debounce.md)

**2026-12-08 Core 启动减量续轮：**Main 已拆出子进程 `spawn` 与 Core 模块加载标记；隔离样本表明主要空档在两者之间。构建只对 Core bundle 做空白和语法减量，3 对本机样本 Core 就绪中位数 286.12→268.32ms、“总览”916.8→884.5ms，51 项专项及十倍 Browser/隐藏 Electron 旅程通过。补齐隔离音频工具后业务集成 38/38。正式库、可见首帧和托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-core-process-module-startup.md)

**2026-12-08 启动观测续轮：**Main/Core 新增固定阶段耗时事件，候选 Electron 基准须采到完整阶段；旧构建仍可作为基线。隔离 1 倍样本 Core 就绪 283.13ms，数据库打开 14.96ms、恢复 0.22ms，剩余时间尚包含子进程创建、模块加载及消息往返。十倍 Browser/隐藏 Electron 和 31 项配对门禁通过；正式库、可见首帧、托管 CI 未验。[证据与回退](../../../handoff/2026-12-08-startup-phase-observability.md)

**2026-12-08 桌面启动续轮：**Core 初始化与隐藏页面加载由串行改为并行，仍在两者就绪后按原配置显示窗口；浏览器入口保持原 Core 就绪边界。1,000 计划/任务的同机前后样本启动到“总览”1016.5→890.0ms，31 项配对门禁通过；十倍 Browser/隐藏 Electron 旅程和 TypeScript/构建通过。该指标不等于可见首帧，正式数据根与托管 CI 未验。[证据与回退](../../../handoff/2026-12-08-desktop-startup-overlap.md)

**2026-12-08 封面面板轮询续轮：**计划详情每首歌的封面状态读取现展开 5 秒、折叠 30 秒、隐藏暂停，恢复可见及展开立即核对。组件专项连续 3 次、TypeScript、隔离构建和十倍 Browser/隐藏 Electron 旅程通过；真实库、可见客户端与托管 CI 待验。[验证与回退](../../../handoff/2026-12-08-cover-inbox-panel-poll.md)

**2026-12-08 性能门禁续轮：**新版 AI 作词节点不再显示旧目标评分和改写次数控件，性能工作流内的 `plan-workflow-ui` 断言已对齐当前界面；番茄文件测试对 Windows 临时目录短/长路径使用规范路径比较。完整 UI 11/11、聚合性能 327 通过/0 失败/1 项主机 symlink 策略跳过、TypeScript 通过；托管 CI 待验。[验证与回退](../../../handoff/2026-12-08-plan-workflow-ui-gate-alignment.md)

**2026-12-08 AI 作词隐藏页轮询续轮：**运行中作词状态仅在页面可见时定时查，恢复可见立即补读。UI 4/4、TypeScript、隔离构建及 10 倍 Browser/隐藏 Electron 旅程通过；正式库、可视双端和托管 CI 未验。[验证与回退](../../../handoff/2026-12-08-lyric-hidden-progress-poll.md)

**2026-12-08 创作中心后台轮询续轮：**已挂载的创作中心在隐藏时暂停任务状态查询，恢复可见立即核对。真实组件无头 UI、TypeScript、隔离构建及 10 倍 Browser/隐藏 Electron 旅程通过；正式库、可视双端和托管 CI 待验。[验证与回退](../../../handoff/2026-12-08-creation-hidden-status-poll.md)

**2026-12-08 专辑面板查询续轮：**已将挂载的专辑操作组件从每 4 秒同时查操作、目录和能力，改为状态 4 秒、目录与能力 30 秒；隐藏页暂停，恢复可见和手动操作立即刷新。组件专项、TypeScript、隔离构建及 10 倍 Browser/隐藏 Electron 旅程通过。正式库、可见桌面和托管 CI 未验；既有计划中心 UI 的 AI 作词节点下拉框断言 1 项失败。[验证与回退](../../../handoff/2026-12-08-plan-album-poll-scope.md)

**2026-12-02 AI 作词历史规模门禁：**20k 合成歌词/灵感任务历史旧全量读取 P95 为 357.2ms；现在 Core 提供 50 条按创建时间/表/rowid 游标分页，Renderer 提供“加载更多”，旧无参数列表 API 保持完整数组兼容。Core 启动恢复不再对两张任务表全量 JSON.parse，只读取 dispatching 项；ready 队列同样按状态筛选。新增 2 个完整时间索引与 4 个 ready/dispatching 部分索引，超过既有阈值时后台构建，构建未完成仍走兼容查询。20k 大载荷合成样本首 50 条分页 30 次最终 P95 为 2.45ms，预算 50ms；续读严格与旧 API 顺序一致且无重复/遗漏。workflow 等价性能/Core/Renderer 集合 125 项中 124 通过、0 失败、1 项因 Windows symlink 策略跳过；Chromium UI、Studio.call 路由、TypeScript、隔离 Desktop build 通过。另有 37 项作词业务测试中 10 项失败（歌词格式、标题空格、提示词及评分/重试断言），未定位原因且未归因于历史分页。单机内存数据库值不能代表已有磁盘库；索引迁移磁盘影响、真实 Electron IPC、GitHub Actions、可视桌面与真实 dataRoot 未验收。[实现、检查与回退](../../../handoff/2026-12-02-lyric-writing-history-pagination.md)

**状态：**P0 脱敏观测和 Core 合成基线已接入；P1/P2 热路径改造进行中，增长型数据已从全局快照拆出并分页/定向读取，operation 历史查询改为索引切片、音乐轮询限定当前草稿；收件箱候选 API、评估记录及工作流账本新增按 item/艺人/操作/日期/预算范围的索引查询。收件箱 Core API 已分页并避免每 5 秒读取候选/投递历史；路由审计发现 `TextCandidates.tsx` 当前未被 Renderer 页面引用，因此该组件改动不计入用户可见提速。新增大旧库非唯一索引后台迁移，避免打开数据库时同步构建索引，计划/任务中心三项只读 RPC 可从 Core 写/tick 串行队列分流至 4 并发/64 排队的有界读取通道；P3 全局 Renderer 查询调度已扩展到主要只读 RPC 与高频状态轮询，业务路由已按需分块并校准页面 commit 埋点；P4 诊断清理、番茄 trace I/O 已改为异步，番茄上传历史使用目录指纹缓存并以 30 秒全量校验兜底；P5 Windows CI 已包含 Core 1x/10x 30 次门禁、shared Renderer entry/chunk 预算、Electron Main/preload/Core/Renderer 构建一致性检查及隔离合成 Electron journey。Plan Album 面板已从 4 秒全历史轮询改为 run-scoped 查询，并为操作/绑定/目录历史新增后台索引读取。当前本机 Electron hidden journey 已通过；Core 基准报告 42 个探针、42 项比较门禁。真实可视 Browser/Electron journey、GitHub CI 实际运行与桌面运行基线待采集，P1–P5 仍在实施。

**2026-12-02 番茄历史 I/O 线程池探索：**相同 10x unique hidden Electron 负载比较 Node 文件线程池 4/8/16，各 3/2/3 次均过绝对门槛；cold bridge 中位数 541.6/722.55/653.8ms，番茄 receipt batch wall 262.4/430.4/361.4ms。较大线程池没有收益，保留 4 线程默认配置和 128 个有界文件 worker；这是单 Windows 主机的探索性样本，不支持跨机器外推，也未改生产参数。[数据、报告路径和回退](../../../handoff/2026-12-02-publication-history-threadpool-experiment.md)

**2026-12-02 Renderer journey 门禁校准：**修复 fake IPC 按任务重复扫描完整计划导致的合成平方成本，以及搜索后残留过滤状态的问题。现预建关联索引、30 个唯一标题采样、显式恢复列表，并把中心首次访问与后续 30 次热态 ready P95 分开门禁。1x/10x Chromium journey 和 7 项配对比较通过；两种规模任务搜索 P95 为 285.0/286.9ms，包含约 250ms debounce。此轮纠正测量夹具，没有改生产 UI，也不声称产品提速；真实可视页面和 GitHub Actions 仍未验收。[实现、报告、限制与回退](../../../handoff/2026-12-02-renderer-search-benchmark-fixture.md)

**2026-12-02 当前工作区工作流等价回归：**运行 workflow 定向性能/Core/Renderer 测试 114 项，113 通过、1 项因 Windows symlink 主机策略跳过、0 失败；隔离 Desktop build 与全仓 `tsc --noEmit` 通过。用刚构建产物执行 Browser 1x/10x、Electron 1x/10x repeated/unique。Electron 10x Main/Core P95 最高 37.4/30.8ms、queue wait 0ms、tick P95/P99 ≤37.2/61.3ms；30k 历史 cold bridge 1,041/1,145ms。相对此前同 profile 保存候选比较各 21/21 通过；1x 只核对绝对预算。浏览器搜索 10x P95 342.9ms，含约 250ms debounce。使用 isolated synthetic data，不代表可视 Windows 响应；GitHub Actions、真实 dataRoot、可视双端仍未验收。[全量结果与报告路径](../../../handoff/2026-12-02-performance-governance-current-full-regression.md)

**2026-12-02 番茄冷读 I/O 分解：**10x hidden Electron trace 显示 10k 番茄回执 receipt batch wall 557.2ms、file source wall 596.9ms、映射 91.8ms。3k 文件 fixture 冷读约 230ms，JSON parse 与 schema validation 的并发累计工作 4/7ms，绝大部分来源延迟在 lstat/read。新增安全固定名 telemetry；每文件 I/O 累计时间包括并发操作等待，不能当作墙钟。64 worker 对照一次 10x cold 1,169.5ms / batch 574.3ms，128 worker 1,138.2ms / 557.2ms，因此保留 128，不宣称提升。全串行治理回归 119 项 118 通过、1 symlink host-policy skip；TypeScript、Desktop build 通过。正式 dataRoot、可视页面与 GitHub Actions 未运行。[阶段、报告、限制和回退](../../../handoff/2026-12-02-publication-history-fanqie-file-read-diagnostics.md)

**2026-12-02 汽水发布历史来源快照续轮：**自动筛选/翻页复用 10 秒汽水 submitted-job 快照；显式刷新强制查询并更新缓存，相关回执保存通过 revision 使其失效，超过 50,000 条不占用缓存。来源读调用计数回归覆盖不同筛选、手动刷新、无关计划状态写入和回执更新；history 8/8、全性能集合 110 通过/1 symlink 策略跳过、tsc、隔离 Desktop build 通过。10x hidden Electron unique profile cold/warm 1,158.3/1.5ms、同口径比较 21/21；单次冷读不受来源缓存加速，不能宣称 UX 提升。项目仍需继续攻克 30k 跨平台冷历史的番茄文件阶段和腾讯校验/映射。[实现、验证、边界与回退](../../../handoff/2026-12-02-publication-history-qishui-source-cache.md)

**2026-12-02 发布历史时区映射缓存续轮：**30k 唯一时间戳报告的回执 map 阶段持续偏高，现用 2,048 项有界 UTC 分钟偏移 LRU，偏移通过运行时 `Asia/Shanghai` formatter 推导，起点、末秒和下一分钟边界校验不一致时退回逐时刻 Intl。10x 隐藏 Electron 最终冷 bridge 1,078.3ms，Core map 阶段 73.3ms；上一同配置报告为 1,398.1ms / 181ms。最终配对比较 21/21，历史集 8/8，完整串行性能集 110 通过/1 symlink 策略跳过，tsc 和 Desktop build 通过。一次无关 Main task-page 采样尖峰比较失败，复跑通过；仍需独立主机确认，GitHub Actions、可视双端与正式库未验收。[实现、样本波动与回退](../../../handoff/2026-12-02-publication-history-minute-offset-cache.md)

**2026-12-02 发布历史 10x 唯一时间戳续轮：**唯一时间戳三平台冷读桥接基线约 1.756s；ISO 时间戳快速路径与腾讯账号按 subject 预分组后约 1.381s（Core 阶段 1.379s），同口径比较通过（桥接约降 21.4%）。重复时间戳冷读候选 974ms，对比 983.5ms 基线；热读仍低于 250ms。3 万回执下冷读绝对预算由 1s 调整为 2s，并保留 +25% +5ms 同 profile 比较，防止以校准门槛掩盖回归。Windows CI 覆盖 Browser 1x/10x 和 Electron 1x/10x 双时间戳分布；本地 110 项通过、1 项 symlink 主机策略跳过，TypeScript 与隔离 Desktop build 通过。门槛仍需独立 Windows 主机复核；GitHub Actions、可视双端和正式数据未验收。[完整证据与回退](../../../handoff/2026-12-02-publication-history-unique-timestamp-gate.md)

**2026-12-02 Plan Center 精确总数索引续轮：**10k 计划 Electron journey 的定义页阶段约 44ms P95，精确计数查询现显式走既有 plan-only partial index；大旧库后台建索引期间 query wrapper 会剥除 hint 并兼容读取。专门测试检查 query plan、精确总数和 deferred-index 回退；Core 10k 计划页 P95 19.01ms。隔离 Electron 10x 配对 21/21，Core dashboard P95 45.4ms，定义阶段 44.6ms，前候选为 44.4ms，因此不声称全链路提速。完整测试 110 通过、1 项受 host symlink 策略跳过；tsc 和隔离 Desktop build 通过。使用合成数据/隐藏窗口，真实数据根和可视页面未验收。[实现、测量和回退](../../../handoff/2026-12-02-plan-center-count-index.md)

**目标：**一次建立跨 Renderer、Main、Core、SQLite、文件和平台自动化的性能治理体系，让新增功能在设计、合并和发版时持续满足性能预算；避免问题只在用户感觉变慢后才逐项补救。

**2026-12-02 Plan Album scoped-history 读取：**静态调用审计确认 `PlanAlbumOperations` 每 4 秒把全部目录/绑定/操作历史跨 IPC 读取后再按当前 run 过滤；catalog 读取扫描账号旧目录快照，内部 operation ID 上下文也取全状态。现在面板 status 传 `runId`，目录查询按 platform/account/fingerprint 取最新行，run/status/selection 查找分别走 operation run/state 与 binding run/selection 索引；内部 operation 直查主键。无参 status 完整结果保持兼容。定向测试 18/18，operation/binding/catalog 每类加入 10,000 条无关记录（共 30,000 条），30 次 status + catalog 组合读取 P95 0.19ms，五个 SQLite query-plan 索引断言及 50ms 性能门禁通过；全仓 TypeScript 和隔离 Desktop build 通过。延迟来自隔离合成 fixture，不是正式数据或 Electron journey；可视客户端/GitHub CI 未验收。索引在大旧库后台构建期间仍有兼容查询。[实现、边界与回退](../../../handoff/2026-12-02-plan-album-scoped-reads.md)

**2026-12-02 Plan Center dashboard 分页实施：**将 4 秒全量计划列表刷新替换为 Core/SQLite 服务端搜索与 50 条分页，保留旧数组 API 兼容及详情 deep-link。10k 合成计划 Core page P95 20.67ms；1k Renderer plan/task ready P95 415/369.3ms，search 8.5/286.6ms；hidden Electron task-page bridge/Main/Core P95 5.3/6.6/6.2ms、Core tick P95 6ms、queue wait 0ms。端到端还发现 `settingsByIds` 错误强制计划定义 partial index，使通用 run/plan ID lookup 在 Electron 中报 `no query solution`；移除错误 hint 并加回归后修复。专项测试、TypeScript、隔离 Desktop build、Electron hidden journey 均通过；Plan Center integration suite 30/32，2 个并行调度/重启 reconcile 断言失败且未 clean-base 对照。隐藏窗口的约 3 秒 click/DOM 探测受 throttling 影响，不作为可视交互数据。真实库、可视 Browser/Electron、GitHub Actions 未验收。[实现与完整证据](../../../handoff/2026-12-02-plan-center-paginated-dashboard.md)

**2026-12-02 发布历史结果缓存续轮：**把历史页初始/筛选请求改为自动查询复用 10 秒结果缓存，只有手动刷新绕缓存；账号、作品/艺人、已提交单元和发布回执源写入失效缓存，高频计划 run/item 状态更新不驱逐缓存，因此仅模板关联字段变更可能延迟至多 10 秒。番茄文件加载保留目录 canonical path 校验、Dirent regular-file 与逐文件 lstat，仅省去在已验证目录内重复 realpath，并将读取并发从 16 提到 128。10x Electron 冷/热门禁最终通过：30k 三平台回执，最新保存报告 cold bridge 414.4ms、warm P95 1.2ms，Core tick P95/P99 20.4/27.7ms、排队 0ms；同负载另一次冷 bridge 为 950ms，需独立主机确认冷读稳定性。专项 8/8、tsc 与隔离 Desktop build 通过。缓存自动结果最长 10 秒，番茄外部原位更新沿用 30 秒目录完整性重验。未读取正式 dataRoot 或执行可视桌面/GitHub CI。[实现及回退](../../../handoff/2026-12-02-publication-history-cache-cold-scan.md)

## 方案结论

**2026-12-02 Plan Center dashboard 分阶段诊断：**10k 计划下 `planCenter.dashboard` 的 definitions 读入/校验阶段 P95 为 159.2/140.1ms，latest/active run 查询 11.2/10.8ms；阻塞检查和组装未达 5ms 采样阈值。已加脱敏 Core query-phase 指标，不包含标题或计划正文。两次新增计时后的完整 Electron 10x 旅程因 publication-history 冷读/排队回升而失败，aggregate P95 不作通过基线；dashboard Core RPC P95 212.1/193.9ms。完整性能复跑有一个文件系统热读 50.76ms 门槛边缘失败，单项重跑 19.40ms 通过；Plan Center 定向用例、TypeScript 和隔离 Desktop build 通过。下一阶段评估 4 秒全量 dashboard 读取改为服务端搜索和分页，先锁定详情/编辑/删除等跨页行为兼容。真实库、可视客户端、GitHub Actions 未验收。[数据、失败报告、限制与回退](../../../handoff/2026-12-02-publication-history-async-topk.md)

**2026-12-02 发布历史 10 倍 Electron 冷/热路径续轮：**10k 计划/任务、30k 全平台历史的默认查询在两次隔离 Electron 旅程均通过：冷 bridge 891.9/871.9ms（≤1,000ms），20 次热读 P95 248.8/222.2ms（≤250ms），Core `publish.history` P95 221/216.1ms，Core tick P95 27/27.2ms。冷路径根因为番茄回执目录同步逐文件 I/O；现最多 16 路异步读取并合并同目录并发冷扫描。默认分页以 top-K 保持精确总数而避免全量排序；过滤语义保留。完整性能套件 58 通过、1 项因 Windows symlink 策略跳过，TypeScript 与隔离 Desktop build 通过。下一轮基于 10k 追踪检查 `planCenter.dashboard`（Core P95 147.5ms，数据库 60.8ms、非数据库 86.7ms，返回约 10k 行）是否需要分页/分段读取。真实 dataRoot、可视双端、GitHub Actions 仍未验收。[实现、报告、限制与回退](../../../handoff/2026-12-02-publication-history-async-topk.md)

**2026-12-02 发布历史时间戳缓存及分布门禁：**Core 发布历史增加 512 项上限 LRU；基准增加重复/唯一两种时间戳分布，Windows Electron workflow 分布匹配后分别比较。3k 全平台回执、20 次热读：重复时间 bridge/Core history P95 74.9/68.8→32.2/31.0ms；唯一时间 83.8/82.4→70.3/69.4ms，4 组 14/14 通过。唯一时间候选 Main history 为 116.7ms，对比 99ms 基线，+17.9% 且未超过 +25% +5ms 门槛。完整性能 suite 52 通过/1 symlink 策略跳过，`tsc` 和 YAML parser 检查通过；真实库、可视客户端与 GitHub Actions 仍未验收。[时间戳缓存、双分布门禁和回退](../../../handoff/2026-12-02-publication-history-timestamp-cache.md)

**2026-12-02 Electron Core tick 门禁：**已有 `studio.tick` 遥测此前没有进入 Electron 性能报告。现加入 Core tick P95/P99 与最大值、≥100ms 阶段最大值及错误数；基线可比时按 +25% +5ms 比较，绝对预算为 50/100/250ms。旧 baseline 缺少字段时只跳过新相对比较并继续强制候选绝对预算。隔离 Electron journey 使用 1,000 计划/任务、3,000 条发布回执，采到 62 次 tick，P95/P99/max 25.3/33.7/33.7ms，无慢阶段样本、无错误；定向测试 12/12，完整性能 suite 54 通过/1 symlink 策略跳过，Desktop build 与隐藏 Electron journey 通过。没有真实 dataRoot、可视 Electron 或 GitHub CI 验证；10x tick Electron workload 待继续。[实现、门槛、报告与回退](../../../handoff/2026-12-02-electron-core-tick-budget.md)

**2026-12-02 发布历史全平台基准修正与读取优化：**数据看板默认查询无平台过滤，旧 Electron 基准仅测番茄过滤。隔离临时库改为番茄/汽水/腾讯各 1,000 条，按默认全平台查询并进行 20 次热读。汽水提交记录已有正式歌名时跳过作品点查，缺歌名时保留旧回退；新增番茄缓存读取和回执映射阶段诊断。优化前后同口径 Electron 比较 14/14 通过：冷/热 bridge P95 528.6/197.1ms→454.8/190.8ms，汽水阶段 85.5→41.3ms，数据库 query count P95 1,037→40；番茄缓存读取/映射 P95 7.8/37.2ms。无头 Chromium 1k 计划/任务 ready P95 406/352ms、搜索 7.7/287.7ms，详情/展开 115/93.5ms。完整 performance suite 51 通过、1 项受 Windows symlink 主机策略跳过，`tsc` 与隔离 Desktop build 通过。旧番茄单平台 baseline 标为不兼容，不比较 history/汇总 RPC；其他重叠 RPC仍比较。周期目录重验预算调整为 350ms，页面热读门槛仍为 250ms。真实 dataRoot、可视双端、GitHub Actions 未验收；跨平台合并与映射仍待治理。[实现、报告、限制和回退](../../../handoff/2026-12-02-publication-history-all-platform-benchmark.md)

**2026-12-02 发布历史来源筛选续轮：**`publish.history` 每 8 秒刷新时，汽水状态由 SQLite JSON 数组筛选已提交歌曲；Tencent 客户端投稿与番茄计划回执分别用 `settings_tme_ai_submission_client_idx`、`settings_plan_fanqie_history_receipt_idx` 部分索引过滤非客户端/无回执状态。25k 汽水历史全前缀/筛选 P95 为 135.56/59.79ms；25k Tencent 投稿前缀/索引为 50.28/0.12ms；25k 番茄无回执状态的聚焦 P95 为 39.07/0.16ms。完整 performance suite 47 通过/1 因 symlink 主机策略跳过、历史/UI 集成 4/4、TypeScript 与隔离 Desktop build 通过。汽水仍扫描工作流状态前缀；Tencent 旧库索引构建期间保持过滤兼容。未测本次 Electron 历史 IPC、真实 dataRoot、可视客户端或 GitHub Actions；其他历史来源全量枚举和跨源聚合待下一阶段。[交接与回退](../../handoff/2026-12-02-publication-history-qishui-source.md)

**2026-12-02 番茄上传目录缓存续轮：**番茄历史上传目录不再每 8 秒轮询都枚举文件并逐条 `lstat`；以目录设备号/inode/size/mtime/ctime 缓存已验证回执，目录变化或 30 秒周期校验时重新扫描。3,000 条合成回执初次读取 340ms，未变目录热刷新 P95 聚焦 12.34ms、完整性能套件 19.09ms；热路径文件 stat 和上传目录 readdir 均为 0。回执原子替换、添加/删除立即刷新，周期校验发现外部原位改写。新增用例后完整 performance suite 为 49 项、48 通过/1 symlink 策略跳过，发布历史与 Headless Chromium 6/6、`tsc` 和隔离 Desktop build 通过。未验收 Electron `publish.history` IPC、真实 dataRoot、可视客户端与 GitHub Actions；用户手工原位编辑最多有 30 秒缓存延迟，其他历史来源与跨源全量合并待继续治理。[实现、测量、新鲜度边界和回退](../../handoff/2026-12-02-fanqie-history-directory-cache.md)

**2026-12-02 Electron 上传历史 IPC 续轮：**隔离 Electron journey 使用 production-mode Core 和临时 1,000 条合成番茄回执，真实走 Renderer → preload → Main → Core 的 `publish.history` 调用；bridge/Main/Core P95 142.8/141.7/141.4ms、Core queue wait 0.1ms，均低于绝对预算。比较器增加 history 方法与 bridge 样本；旧报告覆盖方法不完整时跳过不可比较的汇总值，并继续要求候选绝对预算和重叠方法相对预算。定向测试 7/7、isolated Desktop build/Electron journey 通过。与旧 Electron 报告配对时明确 `baselineComparable=false`，仅可比 dashboard 2/2 通过，不声称完整配对基线。未触及正式数据、真实账号、可视客户端或 GitHub Actions。更多高频读取、CI 真实运行和可视双端验收仍待治理。[细节、证据和回退](../../handoff/2026-12-02-electron-publication-history-journey.md)

**2026-12-02 发布历史阶段诊断续轮：**为 Core query 加入同 trace 的 SQLite 与非数据库时间汇总，并为 `publish.history` 增加固定阶段、≥5ms 才采样的性能事件。1,000 条合成番茄回执下 Main/Core P95 142.7/142.4ms，数据库 1.2ms，非数据库 141.5ms；番茄回执文件阶段 P95 138.2ms，Core 排队 0ms。完整性能 suite 50 通过、1 项因主机 symlink 策略跳过，TypeScript 检查与隔离 Desktop build 通过，隐藏 Electron journey passed。观测将后续范围缩小到番茄文件阶段，但没有区分该阶段内缓存重验、文件 stat、解析与映射成本，也没有改业务缓存语义。下一步成对测 cold/warm history 与文件阶段细分；真实数据、可视桌面和 GitHub CI 仍待授权/运行。[实现、证据和回退](../../handoff/2026-12-02-publication-history-phase-diagnostics.md)

本轮全量 `tests/performance/*.test.mjs` 实跑 50 项，49 通过、1 项因 Windows symlink 主机策略跳过、0 失败；未运行全仓 TypeScript 或 GitHub Actions。

**2026-12-02 Task Center 列表分页续轮：**任务中心 4 秒轮询原先把全部任务定义和全部计划选项送到 Renderer，再由前端本地搜索/分页。新增 `publicationTasks.page`，在 SQLite/Core 端搜索并返回最多 50 行以及当前页关联计划摘要；完整计划编辑选项改为编辑器打开时加载，旧 `.list` 仍兼容。新 partial expression index 加速 active definition 计数与 rowid 分页，EXPLAIN 确认不做临时排序；旧库超过 2,000 行时后台创建，迁移期间查询自动回退。10k 合成回归：无任务定义前缀全量 API 读取、返回仅 50 行、payload 小于全量定义 1/20，Core page P95 1.05ms，低于 50ms 预算。1k Chromium task ready P95 355ms、搜索 284.9ms（包含 250ms debounce）；隐藏 Electron Main/Core page P95 11/10.6ms、queue wait 0ms。大旧库迁移期间 3,000 任务回退、索引完成后新写入计数均通过。性能 CI 主版本已从 Node 22 对齐到项目要求的 Node 24，但未触发 GitHub Actions。最新完整 task suite 38/49；11 项启动/停止/重试和阶段状态断言失败，尚未 clean-base 对照；分页、状态过滤、IPC 与展开进度用例通过。全仓 tsc 有 3 个相邻 `plan-pule.ts` 诊断；真实 dataRoot、可视桌面与 GitHub Actions 未验收。[本轮交接与回退](../../../handoff/2026-12-02-task-center-paginated-dashboard.md)

**2026-12-02 Plan Center 执行启动续轮：**确认手动执行先扫描全量 run 历史查 requestId，创建运行又加载全量 stage/publish/album 历史；改为 requestId 部分索引及按计划/活动 run 定向读取。12,000 历史 run + 36,000 关联记录的专项合成测试通过，执行启动路径约 4.6ms，request 查询 P95 0.03–0.05ms、活动计划查询 P95 0.04–0.05ms。性能套件 33 通过/1 因 symlink 主机策略跳过；类型检查、隔离 Desktop build、1,000 项 Chromium 与隐藏 Electron 旅程通过。完整 Plan Center 集成套件经调整索引迁移等待和定向读取断言后为 29/31；余下两项是并行调度与恢复重试对账断言，未作 clean-base 对照，不能归因。真实库、可视桌面、GitHub Actions 未验收，整体治理继续进行。[本轮实现与验证边界](../../../handoff/2026-12-02-plan-center-run-start-history-index.md)

**2026-12-02 Plan Center 刷新范围续轮：**打开计划详情时，通用操作包装器原先在 `planCenter.read` 后重复刷新 dashboard/history/run detail；现只读动作停止刷新，列表触发执行/删除仅刷新计划列表，详情内恢复/重新生成刷新列表和历史，run detail 随 runId 加载，其他状态命令保留全量刷新。1,000 项无头 Chromium 旅程加入 RPC 次数断言：最终详情打开 113.5ms，仅调用计划读取与历史查询，dashboard 重读数为 0；隔离 Electron Main/Core 查询 P95 63.7/60.8ms、队列等待 0ms。性能/Renderer 调度回归 42 项通过、1 项因 Windows symlink 主机策略跳过；Desktop build 通过。Browser 和 Electron 可视交互、真实 dataRoot、GitHub CI 未验收；全仓类型检查被 `src/main/plan-pule.ts` 的相邻 `creationMode` 类型错误阻断。[本轮交接](../../../handoff/2026-12-02-plan-center-refresh-scope.md)

**2026-12-02 Task Center 展开查询续轮：**发现任务展开状态进入 `publicationTasks.list` 查询键，造成重复请求整张任务/计划 dashboard；每次请求还会先枚举全部计划，再聚合一个展开任务的运行明细。新增按 taskId 定向的 `publicationTasks.progress` IPC/Renderer 查询，单任务当前 run 走索引读取，关联计划走点查；4 秒任务列表轮询与展开详情解耦，保留旧 list 参数兼容。最终 5,000 条合成计划的 30 次进度读取 P95 0.28ms、全量计划扫描 0；1,000 项 Chromium 展开 76ms，仅发 progress RPC；隔离 Electron Main/Core progress P95 1.8/1.5ms、Core 排队 0ms；build 成功。专项测试通过，定向 13 项通过。单独 task suite 35/46，11 项任务逻辑断言失败，未作 clean-base 对照；`tsc` 报 3 个相邻 `plan-pule.ts` `creationMode` 错误。隐藏 Electron UI 展开约 2.1 秒是帧节流数据，不能代表可视 UX；真实数据、可视双端、桌面指针和 GitHub CI 未验收。[本轮实现与限制](../../../handoff/2026-12-02-task-center-expanded-progress-query.md)

**2026-12-02 最新续轮：**Main API provider 回调不再挤在全局独占锁里等待网络：凭据只读及 provider 工作走有界共享通道（默认并发 8，最大 32），凭据改动保留优先独占，并记录锁等待/持有时长。锁行为集成回归 23/23，全仓类型检查和隔离 Desktop build 通过；Core/Renderer/性能汇总回归 70 项中 69 通过、1 项因主机 symlink 策略跳过。1,000 项 Chromium 计划/任务首屏 P95 421.8/356.2ms、搜索 12.3/9.7ms；隔离 Electron Main/Core RPC P95 31.9/29.8ms、Core 队列等待 0ms。锁争用风险来自代码结构审计，未用安装客户端真实数据确认是现场原因；可视 Browser/Electron、GitHub Actions 和有效桌面数据根验收仍未完成，整体治理继续进行。

**2026-12-02 本轮补充：**Plan Center 的 item/stage/publish/album run 范围读取改用可重建部分索引，stage 复合 `(runId,itemId)` 索引同时服务单首歌曲错误恢复；任务详情和 scheduler 通过一次分组遍历复用记录。25,000 条合成 stage 历史/30 次采样下，前缀扫描 P95 21.20ms、run 索引 0.38ms；12 个关联计划的详情回归及全量性能套件通过（31 项中 30 通过、1 项因 Windows symlink 主机策略跳过），Desktop build 通过。最终全仓 `tsc --noEmit` 报告两条其他工作区的 Fanqie trace 类型错误，本轮没有改动该文件。此结果只证明隔离合成数据上的 Repository/聚合行为；真实库和可视双端 journey 未验收，RF-032 继续进行。具体实现、回退和验证边界见[本轮交接](../../handoff/2026-11-30-platform-performance-governance.md#2026-12-02-p2-plan-center-runitem-索引与详情聚合)。

**2026-12-02 本轮补充：**任务日志与 Plan Center activity 的 7 天保留清理从每小时一次的 Core 全量同步遍历改为 keyset 分页；每秒每类至多 50 条、单页事务，失败保持游标并延迟重试。25,000 条/类的内存 SQLite 夹具 50 行切片最新 P95 为 5.40ms；七天边界及 tick 推进用例 2/2、性能回归 32 通过/1 因 symlink 主机策略跳过、全量 TypeScript 检查与隔离 Desktop build 通过。无真实库、可视桌面或 GitHub Actions 验收；[实现、影响与回退](../../handoff/2026-12-02-core-bounded-retention.md)。整体治理继续进行。

**2026-12-02 双端基准续测：**对当前隔离 Desktop build 跑了 Core 10x/30 样本、1,000 条计划/任务的 Chromium journey 和隐藏 Electron Main/preload/Core journey。当前 `Studio.snapshot()` P95 2.395ms、payload 4,546 bytes、Repository read telemetry 22 行；这确认增长型作品/运行数据不再包含在工作区快照中，旧文档里“10 万作品完整快照仍是当前瓶颈”的表述已过时。Chromium 计划/任务就绪 P95 408.1/368.4ms、搜索 9.2/14.6ms；Electron Main/Core dashboard/list RPC P95 27.3/25.7ms，Core 队列等待 0ms。Browser 和 Electron journey 均通过各自预算；Core 10x profile 完成 42 个 probe 的 30 次采样，没有配对旧版本作回归比较。Electron 隐藏窗口的 click/frame 指标约 2 秒，仅受隐藏页节流影响，不能解读为可视客户端响应。Core 10x 的全表/legacy 对照探针仍很慢，但它们是刻意保留的扫描成本对照，必须先核对生产调用路径，不能据此认定为用户现场根因。报告位于 `../rainfall-studio-build/performance-governance-audit-20261202/`；GitHub Actions、可视验收和真实 dataRoot 仍未验证，RF-032 继续推进。完整记录见[本轮交接](../../handoff/2026-12-02-performance-dual-end-benchmarks.md)。

**2026-12-02 任务调度续轮：**任务 tick 的到期检查和手动启动幂等核对改用 taskId/requestId 索引查询，不再扫描整个 publication task run 历史。25,000 条运行记录/30 次采样下，前缀扫描 P95 20.11ms、索引 P95 0.23ms；任务调度/幂等定向 6/6 通过，全性能套件 31 通过、1 项受 symlink 主机策略跳过，隔离 Desktop build 通过。扩展的另一个旧用例仍因期待“start 后不立即派发首计划”失败，未做 clean-base 对照，未算本轮通过；最终全仓类型检查也有两条 Fanqie trace 字段错误。每日历史保留扫描和单个任务自身超大历史仍是剩余边界，真实库、可视双端及 GitHub CI 未验收。[本轮交接](../../handoff/2026-11-30-platform-performance-governance.md#2026-12-02-p2-任务中心运行历史定向查询)

全平台性能无法靠一轮“全局提速”永久结束。AI 服务、浏览器页面、网络和官网生成耗时会变化；数据也会持续增长。可以一劳永逸建立的是：每段耗时都可定位，交互与后台工作互不拖累，数据增长不再令常用页面按全库线性变慢，并将性能预算纳入每次新功能和发版门禁。

以下是 2026-11-30 的初始风险假设，不代表每项仍是当前根因；已改造部分以本方案最新测量和续轮记录为准。新的现场根因必须由当前 trace/实际调用路径确认：

1. `src/core/index.ts` 将 IPC 和 1 秒一次的 `Studio.tick()` 放进一个串行队列。队列优先级不能打断已经开始的长任务；Main 端多个 1–2 秒轮询泵和番茄目录 500ms 轮询又可同时向 Core 排队。
2. 初始版 `Studio.snapshot()` 曾读取增长型全量数据，Renderer 也曾比较完整快照。当前快照已排除作品、计划、任务、运行和历史等增长型表；后台轮询使用 revision probe，计划/任务等领域列表走定向分页。`snapshot-refresh.ts` 在无 revision 的兼容调用方仍保留内容比较。
3. `Repository.all()` 与无过滤 `settingsByPrefix()` 仍提供兼容/维护读取，性能基准也保留这些全扫描作为对照。对每个候选调用点需区分用户交互、后台维护与导入/备份等一次性操作；不可把对照探针的耗时直接当成线上热点。
4. 前端轮询曾由多个 hook 和组件各自设置；全局并发上限、请求去重与退避已分阶段接入。Plan Center 的无差别操作刷新已于 2026-12-02 按查询数据域收窄；尚需继续排查其他页面的 broad refresh 与重复 polling。
5. 诊断保留期为 7 天，但清理逻辑会同步枚举目录、读取并解析日志、写回文件；目录扫描、清理和缩略图等文件工作也需要从主交互通道移出。是否实际造成当前卡顿须由追踪数据确认。

现场证据及限制：上一轮只读样本中，Plan Center 约 26 个计划、369 个 run、918 个 item、1,293 个阶段；任务中心 3 个定义、89 个 run。定向 SQLite SQL 查询中位数约 0.01–2.60ms；Core 全量调度遍历包含 106 个 stopped 和 67 个 blocked 记录。这个样本说明 SQL 本身不足以解释数秒卡顿，但不能代表 10 倍数据或当前安装客户端。当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在，团队未重新读取数据库；不把上次样本当成当前桌面实时状态。最近的队列优先、历史 run 过滤、首计划即时派发和单 hook 限流尚未在新版运行客户端验收，只能算止急改动。

## 性能预算（首轮提议）

先在隔离样本和标准验收机上测基线，再冻结这些初始预算。任何预算调整须附上实际数据和归因。

| 用户路径 / 系统段 | 首轮目标 | 计算边界 |
| --- | --- | --- |
| 点击、导航反馈 | p95 ≤100ms | 先出现按钮忙碌、toast 或页面壳反馈；不等待后台数据完整刷新 |
| 工作区首帧 | ≤500ms | 本地进程已启动；全量领域数据可随后加载 |
| 常用页面数据 | 冷启动 p95 ≤2s；热加载 p95 ≤1s | 指定页面当前可见的首屏数据，不含远端平台请求 |
| 常规本地查询 | p95 ≤300ms；p99 ≤800ms | 从 Renderer 发起至收到数据，不包含后续独立完整诊断 |
| 普通 Core IPC | 队列等待 p95 ≤50ms、p99 ≤200ms；执行 p95 ≤200ms、p99 ≤500ms | 外部服务等待单独分桶；超过预算必须有 trace 和明确阶段 |
| 本地调度 tick | p95 ≤50ms、p99 ≤100ms；单阶段 >250ms 必须拆分、分批或移出交互执行器 | 只统计本地推进，不把 AI/官网等待算入 tick |
| 任务计划派发 | 点击到首个计划创建 p95 ≤1s；前一计划返回状态到下一计划创建 p95 ≤1s、p99 ≤3s，实测最大值 ≤3s | 计时从本地命令确认/上个计划结果持久化，到下一子 run 创建；所有已返回状态都放行下一计划 |
| 活动任务状态 | 本地阶段变化到界面可见 p95 ≤2s | AI/浏览器/官网实际完成时间独立显示 |
| 停止操作 | ≤500ms 显示已接收停止请求 | 外部浏览器/平台确认另行显示，不让停止按钮等待整页刷新 |
| 大数据验收 | 常用查询在 10 倍历史数据下 ≤当前基线的 2 倍；列表 DOM ≤300 行节点 | 仅使用隔离合成库；初始样本 1 万作品、1 万 run、10 万 item/stage/activity、5 万设置项，随后扩展到 10 倍 |

AI/API、浏览器等待、官网生成、上传和审核的时长单独统计。应用需在本地命令后 500ms 内显示“已提交/等待”状态，并在状态变化后 2 秒内刷新；不得为了满足延迟预算自动重发可能收费的生成、投稿、上传或签约动作。

## 目标架构

### 1. 统一观测和请求关联

为一次用户操作分配 trace ID，串起 Renderer 交互、IPC 排队、handler、数据库读取/JSON 解析、文件操作、Main broker、平台阶段和 UI 绘制。每条 span 记录开始/结束、等待/执行时间、数据行数、响应字节和安全错误码；不采集歌词、提示词正文、Cookie、凭据、完整音频或封面内容。性能事件沿用 7 天保留政策，采样信息和清理失败可导出。

以页面/数据域/操作类型提供 P50、P95、P99、超预算率、队列深度、轮询空转量、SQLite 文件/WAL 大小、事件循环延迟及内存占用。旧事件没有完整 span 时只显示“信息不足”，不补造耗时。

### 2. 前台交互、数据库写入和后台工作分通道

保持 SQLite 单写入者和事务边界；普通读取从只读快照或明确的 read lane 提供，不与正在等待的浏览器/网络工作互相排队。Core 消息只做短小的状态转换和持久化，不在串行 tick 中等待 AI、网站、文件扫描或长轮询。当前运行中的非抢占请求先完成；停止/关闭命令有控制优先级。

用一个到期调度器管理 Core/Main 后台 job：状态变更或 broker 结果触发即时唤醒；持久化 `nextAttemptAt`、lease、重试预算和幂等键；低频 reconciliation 只用于恢复漏通知。并发受全局、平台、账号和浏览器资源配额限制。同一账号仍遵守原串行规则，不同账号仅在安全边界允许时并行。

### 3. 领域读取、分页和数据库演进

启动只读轻量工作区壳和必要摘要。计划、任务、作品、历史、账号和素材各用领域 query，不因一条无关写入刷新整份 snapshot。列表走 keyset cursor / 有界分页；先返回摘要，展开或点击后加载详情和诊断。高增长 run、item、stage、activity、publication log 逐步迁出通用 JSON settings，或先增加经过验证的索引与投影；交互路径避免 `Repository.all()` 全量解析。

数据库演进分步进行：新增 schema/索引，分批回填，双读校验和计数/摘要比对，灰度切换，保留旧数据与回滚开关。只清理明确的诊断临时记录；任务恢复、作品回执、投稿/签约边界和用户作品历史按业务保留，不和截图日志一并删除。

### 4. Renderer 查询与渲染治理

建立应用级查询调度器，按 query key 缓存并合并相同 IPC，设置全应用并发上限、优先级、超时/取消代次、退避和隐藏页策略。活动任务进度比静态历史优先；轮询统一登记到调度器，空闲时不频繁 list RPC。点击操作只刷新受影响的数据域，立即给本地反馈，不等待无关查询。

拆分 Context 和领域状态，只有测得长渲染后再做 memo 优化；大列表分页或虚拟化。完整任务记录、歌词/长诊断仅按需加载，保留“查看完整日志”的用户路径。

### 5. 文件与平台自动化

下载目录建立增量索引/变更游标，文件哈希、封面缩略图、日志清理分批放到后台 worker；启动时不递归扫描整个作品目录。诊断保留期仍为 7 天，清理任务有单轮时间/文件数预算并记录删除数、失败数和耗时。

Browser 与 Electron 共用业务逻辑和性能 trace；Main broker 对浏览器会话、账号、下载、平台提交保持资源级限流和幂等。外部页面迟缓时显示真实阶段并允许停止或核对，不用增加无界并发掩盖等待。

## 分阶段实施与责任

2026-12-08 续轮：腾讯、汽水跨平台发布历史的同步阶段与大量回执映射按 8ms 预算释放 Core 事件循环，2,000 条/平台专项核对其他任务可在查询完成前运行。21 项发布历史回归及十倍隐藏 Electron/无头 Browser 旅程通过；单次 SQLite 读取、正式库和托管 CI 仍需继续验证。[交接与回退](../../../handoff/2026-12-08-publication-history-tencent-qishui-yield.md)

2026-12-08 续轮：番茄发布历史本地回执映射按 8ms 时间片让出 Core 事件循环，3,000 条专项证明发生让出，十倍隐藏 Electron/无头 Browser 旅程及 19 项历史业务回归通过。旧、新冷读总耗时随文件缓存和机器状态显著波动，不作为提速结论；正式库和托管 CI 尚待验。[交接与回退](../../../handoff/2026-12-08-publication-history-map-yield.md)

### 当前执行状态（2026-12-01）

- 2026-12-01 按需读取减载：10x 调用测量找到 500k settings 的 TME 观察全表扫描、100k works 在待条款投影中的重复全表扫描，以及完整 runs/steps 快照。现按设置/作品 ID范围读取，快照只保留异常引用的运行；Track 通过全局 QueryScheduler 按需读取本作品活动 run，并给旧 DB additive 创建 runs.workId JSON 表达式索引。合成 10x、30 次下 `Studio.snapshot()` P95 583.633→92.36ms，Repository 行数 800,045→100,036，payload 29,582,931→18,894,040 bytes，读取调用 62→61。测试：Core 性能 11/11；Renderer 调度/snapshot refresh/性能套件 25 通过、1 跳过；Track 和诊断页 esbuild transform 通过。仍未运行 Browser/Electron journey、真实桌面或 CI；详细范围与回退见最新 handoff 部分。剩余 100k works 全量快照继续作为 P2/P3 数据域拆分重点。
- 2026-12-01 封面工作流补充：封面请求/回执按前缀与作品 ID读取，计划封面绑定按 workId筛选；创建请求从全量 Plan Center 列表改为索引定位关联 item、按 ID读取 run。为旧库添加异步可重建的 plan-center item workId 索引；2,000 条无关设置、1,001 个合成 item 的结构回归禁止 `all("settings")` 并验证索引命中。Core 性能套件 25/25、全量 tsc 通过；仅合成数据验证，真实大库建索引和 Electron worker 加载待测。详见性能治理 handoff。

- P0 观测代码已接入：Renderer bridge-call 的计时和 trace ID 与 Main RPC、Core 请求共享 ID；Core 记录队列等待/深度、tick 阶段和每请求 Repository 查询次数、行数、SQL 时间及 JSON 时间。Renderer 另记录导航、页面切换、长任务、工作区快照、中心查询和全局查询调度器的并发/排队及自动刷新计数。Main 与 Core 每 10 秒记录各自事件循环延迟峰值，每 30 秒记录进程 RSS/heap；Core 同时异步记录 SQLite 文件与 WAL 文件字节数。事件使用严格名称白名单和数值字段，最大 8GiB 字节值，不保存歌词、提示词、查询 key、作品/账号名字或页面路径。
- 观测按日写入 `dataRoot/diagnostics/performance-YYYY-MM-DD.jsonl`，受队列/批次/单日文件大小限制，并沿用 7 天清理。诊断目录、日文件拒绝 junction/symlink、硬链接及写入期间替换；清理按文件 mtime 删除过期日文件，不同步解析它们。

### 2026-12-01 P0 Main 事件循环与内存观测

在现有本地性能日志增加 Main 与 Core 两个进程的事件循环延迟峰值（10 秒采样）、RSS/heap 使用量（30 秒采样），Core SQLite 数据库/WAL 的文件长度（30 秒异步 stat），以及 Renderer 调度器并发/队列深度和自动刷新完成/跳过计数（15 秒采样）。文件路径、查询 key、参数和内容均不写入日志。这些指标可和 Renderer 长任务、Main RPC、Core 队列/SQL 样本按时间对照，帮助判断响应停顿发生在哪个进程段；不记录命令参数、页面文本或用户作品内容。性能日志仍按日写入诊断目录，单日 32 MiB 上限并受 7 天保留清理。

验证：`tests/performance/main-performance-telemetry.test.mjs` 6 项通过、1 项因 Windows 主机策略拒绝文件 symlink 跳过，新增用例验证实际定时采样、字段白名单和 96 MiB 值未截断；`tsc --noEmit` 和所选 CRLF 感知 diff 检查通过。未运行完整构建或 Browser/Electron 可视旅程，未连接真实 dataRoot，也未触发 GitHub Actions。

回退：移除 `PerformanceTelemetry` 的 `monitorEventLoopDelay`、health timer 和 Main/Core health 白名单/字节上限调整；从 `src/core/index.ts` 移除 Core health timer；删除 telemetry 测试中的 health 用例。该改动只增加本地数值日志，不需数据迁移；旧、新 JSONL 行格式兼容。

### 2026-12-01 P0 Main/Core 健康样本进入 Electron 回归报告

`scripts/performance/benchmark-electron-journey.mjs` 汇总 Main/Core event-loop-delay P95/peak、RSS/heap、Core SQLite/WAL 文件长度及 Renderer 调度器样本，并等待异步诊断 flush 完成后再读报告。完整性能及 Renderer 调度套件 33 项通过、1 项因主机 symlink 策略跳过；全量 `tsc --noEmit`、隔离 Desktop build 及真实 Electron hidden journey 均通过。1,000 条合成计划/任务旅程 RPC P95 为 Main/Core 27.5/25.4ms、Core queue wait P95 0ms；5 个事件循环样本 P95 为 54.3/50.0ms，RSS 约 238/143MB，Core SQLite/WAL 分别约 2.28MB/99KB（各 1 个文件样本）。hidden window 下 Renderer scheduler 样本为 0，符合隐藏页跳过后台遥测的规则。由于运行时是 hidden window 且样本少，指标暂不设门禁，只作为本机定位基线。完整报告在 `../rainfall-studio-build/performance-scheduler-health-20261201/electron-health-journey.json`。

未访问正式 dataRoot、未运行可视 Browser journey 或 GitHub Actions；桌面指针仍缺失。回退只需恢复旧 `summarizeTelemetry` 过滤、移除 health/scheduler 汇总测试，并从 Core 移除文件 stat 采样或从 Renderer 移除 scheduler snapshot 计时器，不影响离线夹具或用户数据。
- 隔离合成 SQLite 基准与回归测试已加入。1 倍夹具为 37 万行、约 106.7 MB；全量读取并解析 5 万设置行 P95 39.614ms。10 倍试跑为 370 万行、1,071,517,696 字节；5 次样本中索引分页查询 P95 0.05–0.505ms，而全量读取并解析 50 万设置行 P50 390.968ms、P95/P99 425.608ms。该简化夹具只说明全表 JSON 解析随数据量线性增长的风险，不能代表 Repository 全部访问模式或真实客户端。
- 真实 Core/Repository schema 的临时夹具已加到 `scripts/performance/benchmark-core-synthetic.mjs`。优化前历史基线：1 倍数据（1 万作品、1 万运行、5 万设置）`Studio.snapshot()` P95 47.398ms；10 倍数据（10 万作品、10 万运行、50 万设置，SQLite 约 148.5 MiB）P95 656.887ms，读取 800,032 行/49 次查询，其中 SQLite 约 299.854ms、JSON 解析约 313.544ms。10 倍完整快照 payload 约 29.58 MB，Renderer 侧 JSON stringify P95 62.293ms。5 次样本仅为本机趋势探针，不冻结预算；与简化 370 万行夹具的数字分开解释。此快照基线已由本页 2026-12-02 当前 10x/30 样本结果取代，不再描述当前实现。
- 证据驱动的低风险 P2 优化：`snapshot-refresh.ts` 在已有 revision token 时用 token 判断后台轮询是否需要提交，不再对完整快照做 `JSON.stringify` 比较；显式刷新仍应用同版本里的动态字段。无 revision 调用方保留原有内容比较。新回归验证了不序列化大型 payload、显式刷新行为与过期结果抑制。
- 计划中心、任务中心使用专属 dashboard/history/detail 查询；在这两个页面暂停全工作区 snapshot 轮询及写操作后的全局快照轮询，离开中心回到其他页面时再做 revision 核对。页面状态仍由各自的定域查询驱动，避免中心任务频繁写入时将整库读取排进 Core 队列。
- P1 已开始处理一个确定的 O(启用计划数 × 全部历史 run 数) 热点：旧计划调度过去每个计划都全量读两遍 `runs`；现改为每 tick 读一次并建立索引，启动后即时标记新建的当日与活动 run，避免本轮重复派发。合成回归插入 1,000 条历史和 2 个到期计划，验证整 tick 只查询一次 run 表且两项各启动一次。
- P1/P2 继续收窄任务中心热路径：`PublicationTaskService.list()` 仅查询每个任务的最新 run 与活动 runs；调度 tick 的状态推进仅取 running/waiting/action_required run，不扫描终态历史。活动及最新 task run 使用 `settings` partial/composite 索引；定时占用检查仍只查该任务必要状态，不读取执行日志。合成回归覆盖 32 个任务、6,400 条混合历史，另覆盖 3,000 条终态历史的 tick，仅推进活动 run。
- P1/P2 继续收窄 Plan Center 热路径：新增 `schedulerSnapshot()`，仅解析 running/waiting/blocked/stopping 的 run，再按这些 run ID 读取 item、stage、publish 和 album 记录；停止对整个 `PlanCenterService.list()` 的全历史快照依赖。计划首页同样只查询各计划最新 run 与活动 runs。活动/latest Plan Center run 使用 `settings` partial/composite 索引，避免每秒 scheduler 或 dashboard 扫描并解析终态 JSON。索引创建是旧数据库打开时的一次性 additive schema 操作；没有搬迁或改写业务记录。2,000 条已完成 run 的隔离回归确认旧库重开可补建索引，scheduler 与 dashboard 查询使用对应索引并返回活动/最新记录。展开历史详情仍走完整历史查询。
- P3 已将 `src/renderer/query-scheduler.ts` 接入 Main RPC 只读白名单及主要页面轮询：全应用最多 4 个只读请求并行、同 key 合并、交互读取优先，自动轮询在同 key 手动读取期间完成后会再补一次新鲜读取；队列最多 128 项，满载时交互读取可让出最早后台任务。页面隐藏会撤销排队中的后台读取；调用方不会把这种取消误报成读取失败。计划/任务中心、封面恢复、账户会话、作词状态、番茄目录与下载状态、更新状态、收件箱、专辑和作品候选、发布历史、创作流程等查询共用调度机制；番茄状态查询使用规范化 RPC key。正在执行的只读请求不会被强行中断；组件卸载时由订阅 hook 取消未开始请求。
- P3 补充：主路由 `src/renderer/main.tsx` 将 Studio Context value/回调稳定化，并对当前路由的页面根组件做 `React.memo` 浅比较，避免 toast、播放器等 App 状态变化单独重渲染当前页面。esbuild TSX 解析通过、0 警告；没有 React commit 前后数据或 Browser/Electron 验收，实际耗时改善待测。详见执行交接中的 2026-12-01 Renderer 段。
- P3 回归：`node --test tests/renderer-query-scheduler.test.mjs` 5/5 通过，覆盖全局并行上限、相同 key 合并、交互优先、手动新鲜读取、队列上限/让位、隐藏取消与只读/写入分类；Plan/Task UI 定向用例 2/2、`tests/snapshot-refresh.test.mjs` 7/7 通过。
- P4 首步：Main 启动后及每小时运行的 7 天诊断保留由同步 `readdir/lstat/readFile/writeFile/rename/unlink` 改为异步文件 I/O；生命周期与番茄执行 trace 按 512 行让出事件循环。番茄执行 trace 的目录创建、尾序号读取、日志追加和截图写入也改成异步 I/O，trace 操作仍通过同一写队列串行排序。清理仍只访问固定 diagnostics、Fanqie download-runs/screenshots、TME evidence 目录，仍拒绝目录链接并保持 7 天规则；没有触碰作品、音频、封面、账号库或运行配置。
- P4 回归：`tests/performance/main-performance-telemetry.test.mjs` 5 项通过、1 项因主机策略禁止创建文件 symlink 跳过；`tests/performance/fanqie-trace-async.test.mjs` 1/1 通过，检查首次创建目录不做同步 I/O、并发 trace 追加序号连续。合成测试同时验证 lifecycle/Fanqie trace 的过期行裁剪和近期行保留，截图只在明确自有目录按文件名删除。未在用户 dataRoot 或安装客户端测量启动/IPC 延迟。
- P5 首轮落地：`.github/workflows/performance-regression.yml` 在 Windows runner 上用同一基线提交和候选提交运行真实 Core schema 的 1x/10x 合成夹具、每项 30 次采样；比较设置分类/全量读取、Studio snapshot、Renderer 序列化 P95。超过基线 20% 加 0.5ms 测量噪声余量，或 Repository snapshot 读取调用数、读取行数、snapshot payload 任一增长超过 20%（调用数至少允许 2 次、行数至少允许 100 行、payload 至少允许 64KiB 差异）时阻断；报告上传为 CI artifact。比较器及阈值通过/失败规则已有合成测试。
- P3 轮询补充：音乐候选面板的 2 秒 `music.list` 轮询已从组件本地 timer 迁入全局 QueryScheduler；遵守四并行上限、同 key 合并、手动优先、隐藏页跳过与卸载取消，手动生成/恢复后仍可立即刷新。尚未完成真实 Browser/Electron journey。
- P5 本机核验：性能套件 30 项通过、1 项因主机策略禁止创建文件 symlink 跳过；计划/任务中心定向测试 3/3 通过。本机以提交 `45c31c5` 对比首轮候选，各 30 次采样运行 1x/10x，全部低于回归阈值；报告位于 `../rainfall-studio-build/perf-p5-full-gate-20261202`。2026-12-01 后续按需读取后 10x snapshot P95 为 92.36ms，报告位于 `../rainfall-studio-build/perf-snapshot-read-20261201/candidate-10-final.json`。GitHub CI 尚未实际触发；这些结果只覆盖 Core 查询和序列化代理指标，不代表 Browser/Electron 完整旅程或桌面响应时间。
- 2026-12-01 P2/P3 后续：从 `Studio.snapshot()` 再移除发布请求、待条款、素材工作台、TME 观察和外部 TME 回执增长集合。作品发布列表改按当前作品页读取发布状态和关联资产；观察报告按账号/作品最多分页 100 条；独立发布工作台使用精简快照，并开放其当前页面需要的受限读取 RPC。10x 合成库、30 次采样：`Studio.snapshot()` P95 92.356→0.457ms，Repository 读取行数 100,036→22，payload 18,894,040→4,566 bytes；分页首屏 100 条 P95 0.185ms、标题搜索 P95 1.276ms；全量 settings 解析仍为 369.754ms。报告 `../rainfall-studio-build/perf-p2-final-20261201/candidate-10.json`。`node --test` 对 Core/Renderer/性能门禁相关套件 38/38、发布/TME 集成 39/39 通过；Main 与发布工作台 esbuild transform 通过。`tsc --noEmit` 仍报告既有 Provider/Fanqie 类型问题和缺少 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator`。这些指标是隔离合成 Core/序列化测量，不能代表完整 Electron 渲染或桌面点击耗时；全量显式读取、Browser/Electron journey、真实桌面基线和 GitHub CI 仍待验证。
- 2026-12-01 P2 旧库冷启动回归与修复：发现 Repository 同步创建 58 个可重建索引会使 10x 合成旧库打开 P95 达 5,347.684ms（原同步路径基线 8.615ms）。将大于 2,000 行表上的非唯一索引改由唯一 worker 后台逐个建立，缺索引查询暂时移除 `INDEXED BY` 并使用兼容查询；唯一约束仍同步确保。10x/1x 合成旧库构造分别为 48.81/35.05ms，58 个索引后台约 6.73/1.84 秒补齐。迁移期间定向查询正确、并发写入低于 1 秒；`tests/core-performance.test.mjs` 24/24，当前 1x/10x 各 30 次比较器通过，`tsc --noEmit` 与 Main/Core Node 24 CJS 编译通过。报告位于 `../rainfall-studio-build/performance-operations-full-gate-20261201/`。只在合成旧库测量；未检查真实数据库或已打包 Electron 的 worker/native module 加载，桌面指针缺失，未启动或更新客户端。回退方式见[性能治理交接](../../../handoff/2026-11-30-platform-performance-governance.md)。
- 2026-12-01 P1/P2 旧计划 tick 减载：发现 `Studio.tick()` 每秒都读取并 JSON 解析全部旧 `runs`，即使当前没有计划到期；该同步操作与所有前台 Core IPC 共用队列。现在先筛当秒到期的旧计划，只对这些计划用 `(planId,date)` 唯一索引判断是否已排程、用 `runs_legacy_active_plan_idx` 判断是否存在非成功/取消的活动运行；非到期 tick 不读运行历史。状态分类与旧逻辑保持一致；新增 partial index additive、可重建，大表上沿用后台索引迁移。性能基准和 P5 comparator 增加运行状态探针，baseline 版本自动退回全表路径作为对照。10x/100,000 条运行历史、30 次候选读取 P95：全表读取 65.218ms，定向索引检查 0.040ms；1x/10,000 条分别为 4.854ms 与 0.086ms。Core/性能测试 35/35、全量 `tsc --noEmit`、隔离 Desktop Main/preload/Core/Renderer build 通过。报告 `../rainfall-studio-build/perf-legacy-scheduler-20261201/`。未触碰真实库、未运行 GitHub CI 或真实 Electron 页面。详见同一治理交接的最新续轮记录。
- 2026-12-01 本机 P5 对照复核：从隔离 worktree `45c31c5` 运行旧版基线，并与当前候选在同机分别完成 1x/10x、每档 30 次采样；两档 21 个门禁探针全部通过。10x 旧计划状态探针 P95 为基线 60.117ms、候选 0.071ms。完整 baseline/candidate/comparison JSON 保留于 `../rainfall-studio-build/perf-legacy-scheduler-gate-20261201/`。这是合成 Core 对照，不代替 GitHub Actions 或真实 Electron/桌面验证。
- 2026-12-01 P3/P5 Renderer 拆包与双端构建门禁：生产构建基线首屏 JS/CSS 为 1,008,309 bytes（gzip 295,714），路由 lazy split 后为 458,717 bytes（gzip 134,951），下降约 54.5%；最大延迟页 chunk 146,307 bytes。页面 commit telemetry 改为在 lazy route 实际挂载后记录。新增 Vite shared-renderer bundle baseline/candidate 比较器、绝对预算（初始 JS 500KB/160KB gzip、CSS 100KB/30KB gzip、最大异步 chunk 200KB/65KB gzip）及 Windows workflow 里的 desktop Main/preload/Core/Renderer build + shared entry 相等校验。实测比较 8/8、比较器测试 3/3；性能/Core/Renderer 合并套件 56 项通过、1 项因主机不允许文件 symlink 跳过；全量 `tsc` 及隔离版完整 desktop build 通过。报告在 `../rainfall-studio-build/perf-renderer-split-20261201/`，隔离 Electron 构建在 `../rainfall-studio-build/perf-desktop-build-final-20261201/`。没有在真实浏览器或 Electron 内运行页面旅程，也未触发 GitHub CI/安装包；性能数据仅说明产物体积，不能代替首帧/交互 P95。详见[执行交接](../../../handoff/2026-11-30-platform-performance-governance.md)。
- 合成夹具默认位于源码同级 `../rainfall-studio-build/performance-fixtures`，并可通过 `RAINFALL_PERF_FIXTURE_ROOT` 显式指定；每次仅创建并删除白名单前缀的合成目录。本机比较报告位于 `../rainfall-studio-build/perf-p5-gate-20261201`。没有读写正式作品库或已安装客户端。
- P3 隔离 Vite production build 已尝试，transform 通过但最终被本机缺少 `qrcode-generator` 依赖阻断（该依赖已在 package manifest 声明）；失败的候选输出位置为源码同级 `../rainfall-studio-build/perf-p3-ui-20261201`。未清理该失败产物，未覆盖正式构建或桌面版本。
- 验证：`node --test tests/snapshot-refresh.test.mjs tests/core-performance.test.mjs tests/performance/*.test.mjs` 为 19 项通过、1 项跳过；文件 symlink 回归因当前 Windows 策略拒绝创建而跳过，junction 防护已通过；CRLF 感知的 `git diff --check` 通过。
- 任务中心性能回归：`node --test --test-name-pattern="task center selects|ticks load only active runs|do not load execution logs" tests/publication-tasks.test.mjs` 为 3/3 通过。完整 `tests/publication-tasks.test.mjs` 为 30 项通过、11 项失败；尚未对干净基线比较，不能断言这些失败由本轮引入或是既有问题，需单独核对。
- Plan Center 定向活动快照/索引用例通过；`node scripts/test-plan-center.mjs` 全套为 29 项通过、2 项失败，失败分别位于 `PlanCenterService.tick()` 的计划冲突样例和重启后 attempt retry 样例，不经过本轮修改的 `tickPlanCenter()` 读取入口，仍需后续与干净基线比较。
- 全仓 `tsc --noEmit` 仍被 `provider-text.ts`、Fanqie 目录/上传类型诊断及缺失 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 依赖阻断；当前 P3 Renderer 改动无新增 TypeScript 诊断。Renderer production build 仍因本机缺失 `qrcode-generator` 未完成。
- `%LOCALAPPDATA%` 下的桌面权威指针仍不存在，因此未访问未知 dataRoot、未实测当前安装版，也未打开/重启客户端。真实 Browser/Electron 路径数据待合规运行后采集；据此继续验证预算和 P1/P2 优先级。10 倍合成夹具已运行，但本轮只有 5 次采样，不能冻结预算。

| 阶段 | 负责人 | 交付与退出条件 |
| --- | --- | --- |
| P0：基线与可观测性 | backend + frontend + data_analyst；qa 验收 | **代码和合成基线已接入**：Renderer bridge-call→Main RPC→Core 请求→Repository 脱敏 trace、队列/数据库分段计时、七天日志、简化 SQLite 与真实 Core schema 的 1/10 倍探针均具备。退出条件仍包括在有效数据根和两端实际运行中采集代表性页面/任务路径并量化稳定分位数；完成前不冻结预算、不宣称当前安装客户端瓶颈已解决。 |
| P1：解除调度互相阻塞 | backend | 到期/事件驱动调度、全局 backpressure、短 tick、控制优先级、活动任务即时状态。写入仍单一；任务顺序、stop、restart recovery、unknown reconciliation 和不重复外部动作回归通过。 |
| P2：拆全量数据路径 | backend + data_analyst | **进行中**：全局快照已排除增长型作品/历史/发布/素材/观察集合；按可见作品、账号/作品及游标分页读取；活动/latest 与 operation 恢复/风险查询建立可重建索引；上传历史的已提交用户回执改为 partial index；音乐候选轮询限定当前草稿；无窗口守护的计数使用 SQL `COUNT(*)`。1x/10x 合成 units P95 从 6.884/73.442ms 降至 0.122/0.955ms，10x operation by-key P95 114.824→0.021ms。大旧库索引冷启动已用合成 legacy DB 验证并改为后台迁移；1,000 项 Chromium 合成旅程与 Electron hidden journey 已通过，真实用户库兼容、安装客户端及剩余历史来源审计仍待验证。 |
| P3：统一 Renderer 查询与视图 | frontend | **进行中**：主要只读 RPC 与高频轮询已接全局并发上限、同 key 合并、交互优先、隐藏取消和有界队列；计划/任务中心 50 项分页及 1,000 项合成 Browser journey 已通过，首屏总览 159.5ms、计划/任务中心首屏 P95 413.4/354.9ms、搜索 P95 8.6/8.2ms。仍需清理剩余独立刷新并完成真实数据根/桌面可视验收。 |
| P4：后台文件和平台执行器 | backend + fullstack | **进行中**：7 天诊断日志/截图清理改为异步文件 I/O，并按 512 行分段释放事件循环；还需测量和改造其他大目录扫描/缩略图流程，并确认平台 job 资源锁、并发限制和端到端阶段 trace。不得在交互队列里做长文件/网络操作。 |
| P5：永久性能门禁 | qa + data_analyst + 全体功能负责人 | **首轮门禁与本机 Browser/Electron journey 已实现并通过，尚未退出**：同一 Windows runner 对比基线/候选 Core schema 1x、10x 合成负载，30 次采样；关键 P95 超过基线 20% 加 0.5ms 噪声余量或 snapshot Repository 读取调用数、行数、payload 超预算时阻断并上传报告。1x/10x Core、Renderer 包体、Browser journey、Electron IPC journey 的本机门禁均通过；仍需实际 GitHub CI、获授权桌面样本和冻结实机预算。所有例外记录原因、负责人和补偿验收日期。 |

### 2026-12-02 P1 Plan Center tick run-scoped synchronization

10 倍 Electron 合成旅程（1 万 plan/task、3 万跨平台上传回执）此前 `planCenter` phase P95 为 220.5ms，tick P95/P99 为 238.3/262.9ms。根因是每秒调度周期末尾的 Plan Publication、Fanqie、Workflow Publication 三个同步函数各自调用全量 `PlanCenterService.list()`，重新解析全部 runs/items/stages；同时有 run→item 与 item→stage 的重复数组过滤。现在由 scheduler 先选活跃/待收尾 run ID，周期完成后用索引只重读这些 run 与相关 item/stage；run 即使刚在本 tick 中终态，也保留在显式 ID 集合供收尾。三个同步函数接收可选 scope，其他显式全量调用维持旧语义；记录聚合改为 map/set。10x 隔离 Electron 改后 tick P95/P99 为 28.5/44.9ms，约降 88%/83%；没有 tick 错误，也没有触发 ≥100ms 的慢阶段日志。Core tick 50/100ms 预算通过。`tests/performance/plan-center-run-start-hotpath.test.mjs` 新增 10k 历史 run 的宽前缀读取拒绝；该性能 suite 59 项中 58 通过、1 项因 Windows symlink 策略跳过；Plan Publication 集成 19/19，TypeScript 检查与隔离 Desktop build 通过。

10x Electron 旅程尚未全绿：冷 `publish.history` bridge 为 1,331.2ms，超过 1,000ms 预算；这是剩余跨平台历史冷读瓶颈，不能算作本轮同步优化回归。真实客户端权威指针缺失，没有访问真实作品库、账号或运行客户端；可视双端与 GitHub Actions 未验收。报告在 `../rainfall-studio-build/performance-core-tick-scoped-20261202/electron-core-tick-scoped-10x.json`，优化前对照在 `../rainfall-studio-build/performance-core-tick-20261202/electron-task-page-10x-diagnostic.json`。回退和安全范围见[专门交接](../../../handoff/2026-12-02-core-tick-run-scoped-sync.md)。

P0 观测实现已完成；本地合成 Browser/Electron 旅程可提供稳定的脱敏基线，仍等待合规的桌面数据根以收集真实数据规模样本。P1/P2 已按合成证据逐项消除重复历史扫描，继续实施时先完成数据一致性、幂等与恢复设计。双端验收沿用同一用户旅程：启动/导航、计划列表/详情、任务立即执行/停止、作品筛选/打开、平台自动化等待状态。真实账号操作、付费生成、发布和签约不作为压力测试。

## 后续功能性能完成条件

每个新功能的 PR/任务单必须填写：受影响的数据域和数据规模、IPC 次数/最大 payload、SQL 与 JSON 扫描行数、缓存和失效策略、轮询 cadence/隐藏页面行为/全局并发、文件读写、平台账号资源锁、对首屏和任务进度的测量结果。不得无评审地添加独立 1–5 秒轮询、全库 snapshot 刷新、无上限队列或逐行 N+1 查询。性能结果须附测试数据来源，禁止将用户正式作品库用作压测库。

功能涉及远程等待时，必须区分“本地已受理”“远程处理中”“已完成/失败/待核对”，并定义超时与幂等边界。性能优化不得自动重放可能已经送达平台的写操作。

## 评审事实与未验证项

- 三位专业同学分别完成 backend、frontend、database 只读审计，product 复核了性能预算。结论是全量快照、单 Core 队列、多套轮询、全表 JSON 解析和长 tick/文件工作之间存在结构性耦合。
- 上一轮 Plan/Task 中心热路径有短期代码调整，但没有新版桌面运行验收；已运行 1 倍和 10 倍隔离 SQLite 探针，尚未运行 Browser/Electron 双端 journey 或真实客户端压力测试。
- 当前桌面权威指针缺失，且最近无运行客户端可供重新采样；后续实现前必须按桌面交付政策确认当前 dataRoot，不得猜测或切换用户数据。
- 当前没有证据能把全部慢点按百分比分摊；P0 的目标是建立数据，不用猜测补优化。

## 2026-12-01 P2/P3/P5 查询、首屏与跨进程回归续轮

继续审计 `Studio` 的旧版人工完成/恢复分支，新增 `runs.workId` 既有索引复用与 `steps.runId`、异常 entity/code/scope、完成记录 work/plan 的索引及 scoped repository 方法。`refreshRunForWork`、`confirmRun`、`complete`、`exception` 不再读取并解析整张 runs/steps/exceptions/completions；全表读取禁止测试覆盖人工恢复与完成查询。修改了 `src/core/database.ts`、`src/core/studio.ts`、`tests/core-performance.test.mjs` 和 Core synthetic benchmark/comparator tests。

隔离合成基线 `45c31c5` 与候选以 1x、10x 各 30 次对照，Core 门禁全部通过。10x/100,000 行时 `Studio.snapshot()` P95 877.832→2.553ms；snapshot repository 行数 1,200,047→22、序列化 payload 69,612,309→4,546 bytes、读取调用 62→27。定向读取 P95：runs by work 72.922→1.823ms、first run 69.997→0.043ms、steps by run 43.477→0.828ms、active exception 60.591→0.045ms、completion by work/plan 66.025→0.032ms。50 万 settings 的冷全表读取仍约 350ms，是维护/兼容路径的已知残余，不在日常首页 snapshot 查询中。

无头 Chromium 以 1,000 条合成计划和任务验证首页、分页、搜索及翻页；候选相对基线通过：初始总览 159.5ms，计划/任务中心首屏 P95 413.4/354.9ms，搜索 P95 8.6/8.2ms。该测量使用 fake IPC，不连接生产 Core。测试期间先发现并修复测试夹具缺少旧版 snapshot 的 `series`/`exceptions` 字段，使基线 Chromium journey 可以真实渲染。首页另改为入口同步包含 `Overview`，避免首次进入总览多一次 lazy chunk 请求；其他业务页仍按需加载。Renderer bundle comparator 也改为为 base/candidate 使用同一已安装依赖树，并明确 `--source-root`，避免隔离 baseline worktree 因缺少 `node_modules` 而无法解析 React。

最终隔离 Desktop build 后的 Electron hidden journey 通过，1,000 项合成库 Main/Core RPC P95 28.2/26.0ms、Core queue wait P95 0ms；Main/Core 事件循环延迟样本 P95 53.1/52.1ms。窗口隐藏，UI frame timing 与 Renderer scheduler 样本不能代表可视体验。`tsc --noEmit` 通过；性能/Core/Renderer suite 70 项通过、1 项因 Windows 主机策略拒绝创建文件 symlink 而跳过。Core 对照、Browser、Electron、包体报告与隔离 build 保存在 `../rainfall-studio-build/performance-governance-20261201/`。

回退：可单独恢复 `src/core/studio.ts` 的 scoped 查询为原全表读取并移除新增 repository helpers/indexes；恢复 `main.tsx` 中 `React.lazy(Overview)`；移除 benchmark 的 snapshot 字段与 source-root aliases 时同步恢复旧测试 harness。所有变更均针对临时数据库/静态包，不迁移或删除用户作品。GitHub Actions 尚未实际运行；当前 `verified-desktop.json` 不存在，未打开客户端、读取正式数据根或完成原生窗口验收。全平台治理仍进行中。

## 回退与数据保护

先行观测、查询和调度改造都必须保留 feature flag 或可回退分支。DB migration 分批写入、可重放校验，不删除源表，直到 Browser/Electron 双端验收且备份通过。任何回退都不能清理或覆盖 verified-desktop 指向的数据根、账号会话、作品、音频、封面、配置或回退包。

## 2026-12-01 P1/P2 Dot 活跃 tick 热路径

后续审计发现活动 Dot 同步每秒调用全历史 `PlanCenterService.list()` 并扫描全部 `textCandidates`；本地文件桥接投影也扫描整张 settings 表。现已改用活动 `schedulerSnapshot()`、按外部作品 ID/channel 查询历史请求与候选、根据请求中的 runId/itemId 查询 owner；新增 SQLite 可重建 partial indexes。相关回归隔离插入 2,000 条无关候选与设置，并禁止全表读取，Plan Dot 套件 35/35 通过。10 万零 1 条合成候选上定向索引查询 P95 0.073ms，全表 JSON 解析筛选 P95 114.686ms；Repository 冷开并建索引 141.938ms。真实活动 tick P95、50 万候选规模、Browser/Electron journey 和 GitHub CI 仍待验证；桥接协议仍需生成完整历史 manifest，增长治理未结束。具体改动、风险及回退见[执行交接](../../../handoff/2026-11-30-platform-performance-governance.md)，合成数据报告位于 `../rainfall-studio-build/perf-final-20261201/dot-index-bench-h8Ktvd/report.json`。

### 2026-12-01 P5 Dot 查询回归门禁

Comparator 现以索引前的 `textCandidates` 全表读取为基线、候选版按 channel/外部作品 ID 索引读取为候选，Dot 查询纳入 Windows 性能回归门禁。基准把 Dot 索引行加入 fixture，设置全表探针在每次样本前清理 SQLite 页缓存，避免候选表写入引起的缓存差异；冷启动 title-key 回填单独处理，不混入稳态读取。隔离基线 `45c31c5` 对比结果：1x 30 次样本全部通过，Dot 查询 P95 4.50→0.08ms；10x 5 次预检全部通过，Dot 查询 P95 69.98→0.08ms，snapshot P95 674.09→0.69ms。10x 预检样本不足以替代 CI 30 次门禁。性能测试 16 项通过、1 项因主机策略拒绝文件 symlink 跳过；本地未触发 GitHub CI，亦未完成 Electron 旅程。报告：`../rainfall-studio-build/perf-dot-gate-cold-20261201/`；详见[执行交接](../../../handoff/2026-11-30-platform-performance-governance.md)。

### 2026-12-01 P3/P5 计划与任务中心列表分页

新建无头 Chromium 共享 Renderer 旅程，注入隔离的假 IPC，渲染 1,000 条计划和 1,000 条任务，量初始总览、表格可交互和搜索，并验证上一页/下一页。未分页构建 P95 为 6.610s/7.052s。计划中心及任务中心改为 50 条/页；候选 P95 为 371ms/373ms，搜索约 10ms，翻页与绝对预算、相对比较均通过。分页后 Browser/Electron 共享 Renderer 初始产物 458,818 bytes（gzip 134,966），构建字节门禁 8/8 通过。Windows CI 现安装隔离 Chromium、构建 base SHA Renderer 与当前 Electron Renderer，对比旅程并上传报告。新增门禁测试 4/4，全量相关 suite 61 通过、1 因 symlink 主机策略跳过，TypeScript 和隔离 Electron 构建通过。真实 Electron IPC、GitHub CI、正式桌面和真实库仍待验收；renderer journey benchmark 不能代替这些证据。[执行证据与回退](../../../handoff/2026-11-30-platform-performance-governance.md)

### 2026-12-01 P5 真实 Electron Main/Core IPC 旅程

增加仅使用临时合成库的真实 Electron journey：1,000 条计划及任务经 Renderer、preload IPC、Main、Core utilityProcess 和 SQLite 查询，验证首屏、翻页与搜索。Main/Core 查询 P95 为 26.9/24.7ms，Core queue wait P95 为 0ms，低于 500/300/50ms 阈值；真实 Electron hidden native window 运行通过。隐藏窗口 UI 点击测量受 frame throttling 影响，只作信息，不当作用户可视性能指标。离线 allowlist 仅开放三种只读查询。Electron journey 已加入 Windows workflow，GitHub CI 尚未触发；真实可视 Browser journey、有效 desktop pointer 与作品库验收仍未完成。[执行证据、范围与回退](../../../handoff/2026-11-30-platform-performance-governance.md)

### 2026-12-01 P1 有界 Core 只读通道

Core request queue 会等待每一项工作完成；外部 provider 等待因此可占住随后到来的计划/任务中心读取。新增仅供 `planCenter.dashboard`、`planCenter.history`、`publicationTasks.list` 使用的 4 并发/64 排队只读通道，首次请求仍经串行队列完成 Plan Center 恢复；写操作和 tick 不变。合成并发回归证明在模拟外部等待期间 dashboard 查询先完成，通道溢出明示错误。全量相关 suite 64 通过、1 跳过；TypeScript、isolated desktop build、offline whitelist 与真实 Electron hidden journey 均通过。合成 Electron Main/Core RPC P95 27.4/25.1ms。另有两项 publication-task 顺序相关断言失败，当前表现是任务态 `running`（测试预期 `action_required`）与额外生成一条 run（测试预期 1 条）；这两项不在读取通道改动范围，需要独立对照。该实现只绕过异步等待，不隔离同步 CPU/SQLite 工作；首次读请求仍可能等当前串行任务结束。真实用户数据/Browser 可视测量、GitHub Actions 仍待完成。[执行证据、边界与回退](../../../handoff/2026-11-30-platform-performance-governance.md)

### 2026-12-01 P2 收件箱与音乐账本查询

收件箱候选幂等、频道修订分配、艺人待评分、评分去重与音乐预算/用量校验改为按业务键定向读取，避免每次导入、计划 tick 或歌曲准备解析全部候选、评价和账本历史。给旧账本兼容 `budgetScope ?? planId`。隔离 1x 基准以 HEAD `45c31c5` 对比当前候选，各 30 次；41 项 comparator 全通过。新增 7 个全表扫描 fallback 探针和 4 处 no-global-scan 回归。定向查询 P95 从 6.173–11.280ms 降至 0.021–0.150ms；完整 snapshot P95 105.257→1.422ms、读取行数 120,047→22、payload 6,886,268→4,544 bytes。Plan Dot 36/36、Production Flow 56/56、workflow music 21/21、Core synthetic benchmark 8/8。详细数据和回退见[性能治理交接](../../../handoff/2026-11-30-platform-performance-governance.md)。

10x 五次样本 smoke 也通过 41 项比较：100,000 条候选/评估/账本及 500,000 条 settings 下，热点 P95 从基线 91.457–141.745ms 降为候选 0.030–0.088ms；snapshot 1,195.8→4.341ms，行数 1,200,047→22，载荷 69,612,309→4,546 bytes。10x 样本数少于 CI 的 30 次，仅用于扩容预检，不能视为正式 10x 门禁完成。类型检查当前有 6 条本轮未触及的 Fanqie 字段诊断。

### 2026-12-01 P2 收件箱候选分页与轮询减载

收件箱候选列表过去每 5 秒从 Core 读取全部 `textCandidates`、全部 `drafts`，再把所有结果传过 IPC 并在 Renderer 过滤。现改为 Core 端游标分页，每页最多 50 条，候选与所需 draft 在同一查询中关联；当前/全部版本筛选和歌名/外部 ID 搜索在查询侧完成。候选查询只读/解析当页记录；“加载更多”沿 rowid 游标继续，不改变当前版本与历史版本语义。定时状态刷新不再重新下载候选列表，只刷新状态；投递桥接/包状态轮询额外跳过历史 rows，保留首次加载的详细记录和最新错误/状态，避免每 5 秒重复解析整段收件历史。

`src/core/database.ts` 增加当前版本分页索引和 `textCandidatesPage`；`src/shared/schemas.ts`、`src/core/studio.ts` 更新 IPC；`src/renderer/components/TextCandidates.tsx` 接入 50 条分页和轮询行为；bridge/receiver status 接受省略历史选项。路由检查发现 TextCandidates 组件没有被页面引用；因此该 Renderer 行为目前不可达，Core 接口性能数字只验证 Repository/API，不代表实际页面收益。性能 harness 增加旧版全量候选/草稿读取对照探针，并对新首屏查询加 50ms 绝对 P95 门槛，后续不必等历史基线扩展才开始防回归。

隔离 1x/30 样本：首页分页 P95 0.246ms，旧全量读取对照 9.163ms；返回记录上限严格为 50。隔离 10x/5 样本：首页 P95 0.165ms，旧全量读取对照 86.219ms；返回 50 行且有下一页。测试：Core 性能、合成基准、门禁共 43/43；diff check 通过。类型检查仍失败于未修改的 `src/main/fanqie/directory-run.ts` 四个 `FanqieDirectoryTraceDetails` 字段诊断；无完整构建。报告在 `../rainfall-studio-build/performance-governance-20261201/core-inbox-candidates-{1x-30,10x-smoke}.json`。

未验证项：10x 只有 5 次冒烟，未验证 30 样本扩容门禁；歌名搜索仍使用 SQLite substring predicate，极大候选历史下的搜索扫描尚需单独测量或加入 FTS；未运行 Browser/Electron journey、GitHub Actions、真实 dataRoot 或 Windows 桌面验证。未更改或读取生产作品库与配置。

回退：恢复 `inbox.listCandidates` 空参数以及 `Studio` 的全表读取，移除 Repository 分页查询和其 partial index，将 Renderer 恢复为本地过滤；status 的 `includeHistory` 字段可恢复为默认完整轮询。只涉及 SQLite 可重建索引和读取路径，不改业务作品、候选、回执或作品数据，不需要数据回滚。

本轮全量 TypeScript 检查仍被 6 条 Fanqie `FanqieDirectoryTraceDetails` 字段诊断阻断；完整 Desktop build、Browser/Electron journey、GitHub Actions 和真实数据测量未做。性能数值仅来自隔离合成 SQLite，不代表正式用户库或 GUI 响应。

### 2026-12-01 P0 Main/Core 健康与 Renderer 调度器观测

Main/Core 现记录事件循环延迟峰值（10 秒窗口）、RSS/heap（每 30 秒），Core 额外异步记录 SQLite 与 WAL 字节数；Renderer 查询调度器每 15 秒记录可见页面的运行/排队/完成/跳过计数，不记录查询键或输入。隔离 Electron 隐藏窗口旅程报告 Main/Core RPC P95 27.5/25.4ms、Core 排队 P95 0ms；5 个延迟样本的 P95 为 54.3/50ms，RSS 约 238/143MB，SQLite/WAL 为 2,277,376/98,912 bytes。Renderer 调度器样本为 0，因为窗口隐藏；这些数值只是本机趋势样本，不作为正式用户体验基线。`node --test tests/renderer-query-scheduler.test.mjs tests/performance/*.test.mjs` 33 通过、1 因 Windows symlink 策略跳过，TypeScript 与隔离 Desktop build 通过。报告 `../rainfall-studio-build/performance-scheduler-health-20261201/electron-health-journey.json`。需继续采集可视 Browser/获授权桌面样本并实际触发 GitHub Actions，之后才能评估门禁覆盖及冻结预算。[执行证据与回退](../../../handoff/2026-11-30-platform-performance-governance.md)

### 2026-12-02 P2 Plan Center 发布关联历史定向读取

run detail 的发布关联状态过去按 `runId` 使用通用 settings 前缀过滤，仍需解析整段发布历史。新增 `settings_plan_publication_run_idx` 和 `Repository.planPublicationLinksByRunId()`，仅 run-scoped 详情走索引；未指定 runId 的全量状态 API 保持语义不变。旧库在后台索引迁移窗口仍可使用兼容查询。25,000 条合成链接、30 次样本：旧前缀过滤 P95 24.56ms，定向读取 0.20ms；Core/性能套件 82 通过、1 跳过，隔离 Desktop bundler build 通过。未运行全仓 typecheck（本环境 npm 命令缺失），未做可视客户端、真实数据根或 GitHub CI 验收。该工作只移除一个可达历史扫描；P1 的计划间隔≤3秒回归门禁、Electron 基线对比和其他可达全量读取仍需继续。回退方法及详细记录见[专项目录](../../../handoff/2026-12-02-plan-center-publication-run-link-index.md)。

### 2026-12-02 P1 任务中心计划派发连续性

Core timer 每秒触发，但队列过去把活动 tick 内的后续 timer 信号合并进正在运行的 Promise；tick 若跨周期结束，任务计划还会多等一轮。现在活动 tick 期间只积压一个补偿 tick，重复信号共用它，交互请求仍按原有优先级及公平策略排队。生产定时器和测试共享 `coreTickIntervalMs=1000`。派发回归旅程现覆盖 `completed → failed → stopped → blocked → completed`，确保失败、停止或阻塞也会放行下一计划；首计划创建 1.4ms，定向和全套复测中从终态状态落库到下一计划创建的最大间隔分别为 2,026.3ms、2,022.6ms，低于 3,000ms 硬门槛。完整性能套件 53 项中 52 通过、1 项因 host symlink policy 跳过、0 失败。全仓 typecheck 仍报未修改的 `src/main/plan-pule.ts` 3 条诊断。tick 仍不能抢占正在运行的同步 Core 工作；Electron 对照、GitHub CI 和真实可视桌面验收仍待完成。实现、边界、回退见[交接记录](../../../handoff/2026-12-02-publication-task-dispatch-tick-coalescing.md)。

### 2026-12-02 P5 Electron Main/Core IPC 基线回归门禁

Windows 性能 workflow 新增基线锁定依赖安装、隔离 baseline Desktop build、与候选共用的 synthetic Electron journey，以及 Main/Core 总 RPC、Plan Center dashboard、Task Center page/progress 和 Core queue wait 比较。候选必须满足绝对预算 500/300/50ms 与相对预算 `baseline +25% +5ms`。首次使用没有 telemetry 的旧基线会明确走 absolute-only bootstrap，不伪造相对比较。比较器测试 5/5；核心/渲染器/性能回归汇总 89 项中 88 通过、1 项因 Windows symlink 策略跳过。候选隐藏 Electron RPC P95：Main/Core 22.0/21.3ms，queue wait 0ms；候选与自身比较 9/9 仅验证比较器接线，不作为基线对比。另将 workflow 顺序修正为先创建隔离 baseline worktree，再安装其依赖。GitHub Actions 尚未运行，故 paired baseline 与 CI YAML 实际执行仍待验证；隐藏窗口点击/帧时间不用于可视体验结论。详细实现、限制和回退见[Electron 门禁交接](../../../handoff/2026-12-02-electron-ipc-baseline-gate.md)。

### 2026-12-02 P2 上传历史提示词元数据按页读取


### 2026-12-02 P2 上传历史 Tencent 回执关联索引

腾讯音乐历史此前每条有效投稿回执都会过滤一次完整统一发布任务数组。现新增可重建 partial index `(submissionJobId, workId)` 并按回执批量读取精确关联，保持原有账号、平台和去重语义。25,000 条无关任务下完整 performance suite 的定向查询 P95 0.53ms、提示词页查询 6.99ms；performance suite 44 项中 43 通过、1 项因 Windows symlink 策略跳过，0 失败。发布历史/Headless Chromium 测试 6/6，`tsc` 和隔离 Desktop build 通过。隐藏 Electron journey Main/Core RPC P95 20.5/19.9ms、queue wait 0ms，但该通用 journey 没覆盖上传历史 IPC。其他发布来源的枚举/跨源聚合仍待测量和优化；详细验证、边界和回退见[上传历史索引交接](../../../handoff/2026-12-02-publication-history-submission-index.md)。

### 2026-12-02 P0/P5 Electron 任务页稳定采样

publicationTasks.page Electron journey 从约十余个 UI 导航样本改为 30 次 preload bridge 查询，逐次检查 1,000 个合成任务的 50 行页面，并设置 300ms bridge 绝对 P95 预算。连续两份 1k 合成 Electron 报告的 bridge P95 都为 2.5ms；Main/Core page RPC P95 分别为 3.5/2.5ms 和 3.0/2.2ms；同口径比较 18/18 通过。旧报告缺少采样声明时跳过该页及汇总 RPC 的相对比较，同时仍执行候选绝对预算；其他 9 项与旧 baseline 可比指标通过。性能套件 56 通过、1 项因 Windows symlink 主机策略跳过、0 失败。隐藏 Electron UI 点击时长仍受帧节流，不作为用户可见 UX 证据；GitHub Actions、真实 dataRoot 和可视双端验收未完成。只修改基准、比较器和测试，没有访问或更改用户数据。[详细交接与回退](../../../handoff/2026-12-02-electron-task-page-sampling-stability.md)

### 2026-12-02 P0/P5 Plan Album 状态读取全链路采样

Plan Album 的 scoped status 现在同时有 SQLite 和 Electron 链路门禁。10x Electron fixture 含 10,000 条无关 operation、10,000 条无关 binding，30 次 Renderer→preload→Main→Core 读取只返回当前 run 的 1 个 binding/operation；bridge/Main/Core/Core DB P95 为 1.2/0.7/0.5/0.2ms，预算为 100/500/300ms。Electron gate 15/15、offline-acceptance 3/3 通过；旧 10x 报告有 15 个可比项通过，但不含 album 样本，所以新探针和 aggregate 使用 absolute-only。全链路报告路径见[Plan Album 交接](../../../handoff/2026-12-02-plan-album-scoped-reads.md)。使用临时离线库、没有打开可见窗口或真实 dataRoot；GitHub CI 与可视桌面体验仍需后续验收。平台性能治理仍未完成。

### 2026-12-02 CI 性能测试替身同步修复

运行与 Windows workflow 相同的 109 项性能/Core/Renderer 集合时，发现 legacy scheduler mock 未实现 `tickPlanCenter()` 新增的 `synchronizationSnapshot()` 接口。补齐空快照后，针对用例通过 1/1，完整集合 108 通过、1 项因 host symlink policy 跳过、0 失败。只改 `tests/core-performance.test.mjs`，不改变生产调度行为或门禁预算。verified desktop 指针仍不存在，GitHub Actions 尚未触发，真实数据根和可视双端未验收。细节和回退见[测试 fixture 交接](../../../handoff/2026-12-02-performance-ci-scheduler-fixture.md)。

### 2026-12-02 P1 Core scheduler enabled-only reads 与 Electron renderer 测量校正

连续两次 10x hidden Electron journey 的 Core tick P95 为 57.4–59.2ms；源头包括旧计划 `repo.all("plans")` 全量解析和 publication task scheduler 的 `settingsByPrefix()` 全量解析。现新增两个 partial index 与只读 enabled helper，停用数据不会进入应用层 JSON.parse；索引 deferred migration 期间 query helper 自动剥除 `INDEXED BY`，保持旧库兼容。10k plans/10k tasks、每类仅 1 条启用时专项读取 P95 0.04/0.04ms；新 Electron repeated/unique 10x tick P95 3.3/3.2ms，复跑 6.8ms。1x repeated/unique 为 5.4/6.0ms。四档均通过绝对预算；同旧候选 10x repeated/unique 各 21/21 可比 IPC/DB 指标通过。一次 repeated 比较遇到 Main/Core Plan Center P95 250.4/250ms 而失败，保留失败报告，之后同口径复跑通过。

为消除隐藏窗口 frame throttling 污染，离线 Electron fixture 调用 `setBackgroundThrottling(false)`，仍确保原生窗口不可见；按钮通过 DOM click dispatch，DOM 探测 20ms polling。新 Renderer 候选指标 route-ready 约 333–588ms、搜索约 59–400ms、任务展开约 14–23ms；旧 baseline 缺该 measurement profile，所以 UI 指标只执行候选绝对预算。它不是鼠标/键盘和真实可视帧验收，Renderer scheduler 仍因 hidden document 可见性守卫而没有样本。

workflow-equivalent 全套 119 项 118 通过、1 项因 Windows symlink policy 跳过、0 失败；`tsc --noEmit` 和 Desktop build 通过。全部使用临时 synthetic SQLite/离线 Electron；没有 verified desktop 指针，未触碰正式 dataRoot/作品库、未打开可见客户端、未运行 GitHub Actions。继续任务需取得可审查的可视 Windows host 证据并触发 CI paired workflow；真实大库后台建索引的资源影响仍待验证。详细改动、路径与回退见[Core scheduler 交接](../../../handoff/2026-12-02-core-scheduler-enabled-records.md)。

### 2026-12-02 P1 上传单元生命周期定向读取

启动恢复、关闭暂停、撤销绑定、模拟发布 tick/批次操作和 TME 首次列表过去都会读取全部 `units` 后再筛选。现用三个 partial index 和定向 helper/既有 batch index 收窄读取，保持原状态语义。20,011 条合成记录：恢复全表→索引 P95 13.96→0.08ms，绑定撤销 11.17→0.08ms，TME 列表 11.20→0.19ms。更新后的联合性能/Core/Renderer 集合 127 项中 126 通过、1 项 symlink 主机策略跳过；tsc 和最终隔离 Desktop build 通过。两个旧 CJS integration suites 因当前 `build/core.cjs` 请求未声明的 `csv-parse/sync` 而未能启动；新源码 bundle 的 Core 路由回归覆盖绑定撤销与 TME 列表。真实 dataRoot、可视客户端和 GitHub CI 未验收。详见[实现、限制和回退](../../../handoff/2026-12-02-units-recovery-state-index.md)。

### 2026-12-02 P2 账号艺人按账号定向读取

艺人账号过滤、番茄下载目录歌手列表和下载归档目录匹配过去会解析全部 `accountLocalArtists` 后再按账号过滤。现加 partial account index 与 Repository scoped helper；账号范围查询返回相同记录，完整 roster 和一次性旧数据迁移保持原语义，后台建索引期间也有兼容回退。启动时的艺人库空值检查也从读取全部行改为 `SELECT 1 … LIMIT 1`，不改变用户数据或迁移行为。20,001 条合成艺人中最新全表解析 P95 17.72ms、按账号查询 0.28ms（3 条命中）。最终联合性能/Core/Renderer 集合 128 项中 127 通过、1 项因 Windows symlink 策略跳过；全仓 tsc 和隔离 Desktop build 通过。旧 CJS integration harness 因其现有 `build/core.cjs` 请求 package manifest 未声明的 `csv-parse/sync` 未能启动；source-bundled 性能用例通过。真实 dataRoot、可视桌面和 GitHub CI 未验收。详见[实现与回退](../../../handoff/2026-12-02-account-local-artist-scope.md)。

### 2026-12-02 P2 Creation Workspace 任务状态定向查询

Creation Workspace 每 4 秒轮询一次任务状态，原查询反复解码所有 Plan Center 计划、运行、歌曲和 cover inbox 项。现在新增 creation plan、latest creation run 和 waiting cover item 的 partial indexes，只按所选创作计划/最新运行及对应 item 读取，并保留原状态/错误优先级、顺序及后台索引迁移回退。20,001 条/类隔离历史下旧查询模拟 P95 71.65ms，定向查询 0.91ms；单项专项回归通过，TypeScript 和隔离 Desktop build 通过。`tests/lyric-writing.test.mjs` 仍有 10/34 既有格式、提示词/评分预期失败，查询变更不涉及这些逻辑。最终联合性能/Core/Renderer 测试 128 项中 127 通过、1 项因 Windows symlink 策略跳过。真实数据库、可视桌面和 GitHub Actions 未验收。[实现、验证和回退](../../../handoff/2026-12-02-creation-task-status-scope.md)。

### 2026-12-02 P1/P2/P4 活动计划阶段和封面收件箱定向读取

计划调度事务与 AI 作词续跑改按 run、item、stage 查状态。封面生成任务两秒轮询和本地文件扫描只读待处理条目，并沿用旧库后台建索引兼容路径。合成 10,000 条已停止 run 及其历史下，活动调度 P95 从 1,923.12ms 降为 10.85ms，整库历史读取从 477 次降为 0。性能集 128 通过、1 跳过，新增的作词、封面重试定向门禁 4/4。扩展业务 26 项既存失败已用隔离源码对照复现。TypeScript 和隔离构建通过。后续继续排查音乐执行器任务发现和配置中心折叠引导的独立刷新。[实现、验证与回退](../../../handoff/2026-12-02-active-plan-stage-scoped-reads.md)。

### 2026-12-02 P5 Electron 列表行计时修正

旧 Electron 行探测在标题等待之后单独计时，受探测顺序影响。现在标题和目标行数从同一次点击并行观察，行耗时从点击开始计算。旧报告只保留其它同口径比较，两项新行计时使用绝对预算，新的前后报告继续运行相对预算。比较器 20/20，10 倍 Electron 同机绝对和配对相对 31/31，通过后保留两份报告。无头 Chromium 10 倍绝对和相对预算也通过。可视双端、真实 dataRoot 和 GitHub Actions 仍待验收。[探测和回退详情](../../../handoff/2026-12-02-active-plan-stage-scoped-reads.md#electron-列表行计时)。

### 2026-12-02 P1/P2/P3/P4 音乐执行器与配置引导查询

音乐执行器的两秒任务发现从历史读取改成活动 run 和所属歌曲、阶段的索引查询。待核对回执仅查未知提交，保留原派发顺序、恢复规则和 15 秒下载轮询限制。1 万条已完成执行时，任务发现 P95 237.49→1.96ms，回执 55.04→0.34ms。配置引导折叠时零请求，展开后每次以共享查询调度器读两个统计值。完整性能集 132 通过、1 跳过，全仓 TypeScript 和隔离 Desktop build 通过。下一阶段测量番茄大目录的材料匹配与文件指纹。真实运行端和 GitHub Actions 待验收。[实现、验证与回退](../../../handoff/2026-12-02-music-runner-and-setup-guide-scope.md)。

10 倍 Chromium 绝对门槛和相对对照 7/7。Electron 绝对门槛通过，首次历史相对对照有三项超限，同机相邻构建配对复测 31/31。番茄 1,200 首合成目录的同名材料扫描 304ms，旧版哈希后缀材料扫描 836ms，同步文件操作分别 212ms、232ms。据此继续优化旧配套文件匹配和文件读取路径。[对照与基线脚本](../../../handoff/2026-12-02-music-runner-and-setup-guide-scope.md)。

### 2026-12-03 P0/P4 番茄目录材料索引

旧版封面和歌词从每首歌遍历目录改成每目录建立一次前缀索引，专用版权证明按主名取候选。保留原匹配次序、材料歧义和路径身份检查。1,200 首旧归档合成扫描的 3 次均值从 836.01ms 降到 270.27ms，同步文件操作约 212ms。Core 以同一请求 trace 记录扫描阶段耗时，复杂度回归用 362 首合成歌曲的规范化调用数做门禁。完整性能集 133 通过、1 跳过，TypeScript 和隔离构建通过。番茄扩展套件 37 项在隔离对照中仍失败。下一步核对提交前复核范围，保留目标目录材料歧义和文件身份检查。[实现、证据与回退](../../../handoff/2026-12-03-fanqie-directory-material-index.md)。

### 2026-12-03 P5 隐藏 Electron 标题探测

原相对对照的计划中心整段导航超标，行就绪和 Core 查询变化较小。标题由单独的 Playwright 可见性等待改为与列表行相同频率的 DOM 探测，报告标记口径。比较器 21/21，新口径隐藏 Electron 1 倍绝对和 10 倍同机相对 31/31，10 倍无头 Chromium 对照 7/7。已留存首轮异常和选择器问题。真实端和 GitHub Actions 待验收。[原始比较与验证](../../../handoff/2026-12-03-fanqie-directory-material-index.md#electron-导航计时)。

### 2026-12-03 P4 番茄上传前本批复核

一次内部请求只给当前批次的歌曲匹配材料、读取指纹，目标目录仍按最新文件名检查配套歧义。1,200 首合成目录中复核 30 首的平均耗时 262.81→17.68ms，文件操作 7,206→186 次。使用编译后的 Core 并行请求计划页和任务页，两项 RPC 在全量扫描期间平均约 303ms，在本批复核期间约 20ms，空闲时低于 1ms。下一步将初次扫描和续批重扫的同步文件读取从 Core 主事件循环移出。定向 5/5，完整性能集 134 通过、1 跳过，TypeScript 和隔离 Desktop 构建通过。真实数据、可视端与 GitHub Actions 待验收。[实现、证据与回退](../../../handoff/2026-12-03-fanqie-upload-preflight-scope.md)。

### 2026-12-03 P1/P4/P5 番茄目录后台扫描

初次扫描、续批和提交复核共用一个按需启动的扫描线程。Core 收集及复查相关配置，线程文件读取前后重验下载根。实际 Electron utility process 的 1,200 首合成全量扫描期间，计划页 253.84→0.48ms，任务页 253.86→0.58ms。热扫描本身 253.56→260.83ms，首次启动线程时 272.00→435.21ms。新增可暂停文件读取的 Core 真实 RPC 回归，覆盖页面响应、设置变更、同路径替换和关闭。ASAR 夹具、定向 6/6、TypeScript 及隔离构建通过。真实数据、正式安装包、可视端和 GitHub Actions 待验收。[证据与回退](../../../handoff/2026-12-03-fanqie-background-directory-scan.md)。

### 2026-12-03 P4/P5 番茄 WAV 归档文件操作

番茄发布准备的归档 RPC 将源文件哈希、排他复制和目标校验改为异步，并继续在 Core 写入通道内维护归档记录。实际 Electron 中，合成三首双版本作品的归档期间，已初始化的计划页 423.97→8.19ms、任务页 424.10→8.33ms，归档 422.05→370.33ms。CI 性能集合新增可暂停哈希和复制的真实 Core RPC 回归，覆盖损坏、根目录替换及重新归档。定向 7/7，TypeScript 和隔离 Desktop 构建通过。计划材料、其他发布的事务内归档及任务写入排队待处理。[实现与证据](../../../handoff/2026-12-03-fanqie-wav-archive-io.md)。

### 2026-12-03 P1/P4/P5 计划材料后台归档

计划材料的文件校验、复制与歌词写入异步执行，每个 Core 两份作品并发，空出的归档位置立即接续。归档记录和最终材料阶段写回 Core 串行队列，并检查当前执行、作品材料和下载配置。合成慢复制场景验证停止可以生效，其他计划继续，重启续跑及损坏后重试保持原执行语义。Core 定向 3/3、TypeScript 与隔离构建通过。直接发布的事务内归档仍待验证和拆分。[回归、限制与回退](../../../handoff/2026-12-03-plan-materials-background-archive.md)。

### 2026-12-03 P1/P4/P5 番茄发布准备归档释放 Core 写队列

普通番茄发布准备的归档独立排队，文件复制与哈希等待退出串行写队列。归档记录在短队列步骤中校验，重复作品归档共享互斥。实际 Electron 合成三首双版本，串行探针 368.58→8.01ms，整批归档 367.36→416.41ms。定向覆盖冷页面、配置变更、重复归档和失败重试。后续在直接发布和元数据保存中量化仍同步的材料校验。[测量、回归和回退](../../../handoff/2026-12-03-fanqie-archive-writer-queue.md)。

### 2026-12-03 P1/P4/P5 直接发布准备材料校验

直接发布和汽水准备共用请求内异步验证及后台归档，保存前核对作品、账号、文件及归档身份。合成三首双版本 Electron 场景，发布准备 745.89→433.55ms，串行请求 748.16→2.26ms。Core 定向 4/4、TypeScript 与隔离构建通过。计划发布事务和发布元数据编辑里的同步调用待拆分，真实数据、可视端和 GitHub Actions 待验收。[测试与回退](../../../handoff/2026-12-03-direct-publication-async-preparation.md)。

### 2026-12-03 P1/P4/P5 发布元数据保存与任务索引

当前作品的待发布任务通过索引读取、复用异步材料准备，并在同一次提交中刷新任务和作品。20,000 条无关任务下完整历史读取 4→0 次。Windows Electron 双版本合成作品场景的串行探针 243.88→2.94ms，保存 241.76→164.00ms。定向 2/2，完整性能 140 通过和 1 跳过，发布集成 25/25，TypeScript 及隔离构建通过。计划发布事务、真实数据、可视端和 GitHub Actions 待验收。[证据与回退](../../../handoff/2026-12-03-publication-metadata-writer-queue.md)。

### 2026-12-03 P1/P4/P5 工作流发布后台准备

带发布节点的工作流从调度事务移出 WAV 和封面校验及归档。三个平台的本地队列和工作流状态通过同一次事务写入。暂停 WAV 期间能从 Core 查询和停止，并启动另一个计划至完成。五次 Windows Electron 后台对照取峰值中位数，计划中心查询由 136.99ms 降到 11.99ms，任务中心由 137.11ms 降到 12.15ms。发布进度按任务和批次读取，20,000 条无关任务下平均 15.65→0.26ms。旧版非工作流计划发布、真实数据、可视端和 GitHub Actions 待验收。[证据与回退](../../../handoff/2026-12-03-workflow-publication-background-queue.md)。

### 2026-12-03 P1/P4/P5 旧版计划校验和番茄调度轮询

旧专辑和番茄计划的自动校验移出 Core 写队列，文件未变时复用校验结果，材料就绪后只唤醒对应计划。44 MiB WAV 的无窗口 Electron 对照中，计划中心在持续轮询期间请求峰值中位数 118.53→4.09ms，旧专辑首次入队 1216.07→1078.07ms。10,000 条无关番茄任务下，调度轮询平均 0.42ms、只返回四条相关记录。显式领取前保留原文件校验，后续将拆分其同步 I/O。真实数据、可视端和 GitHub Actions 待验收。[证据与回退](../../../handoff/2026-12-03-legacy-publication-background-verification.md)。

### 2026-12-03 P1/P4/P5 番茄领取、复核与浏览器取材

显式领取与复核仍验证每个请求的文件原始字节，文件校验移出 Core 写入队列，同批相同资产只计算一次。核验前后均核对任务范围，最后以短事务提交领取。三首共用一份 44 MiB WAV 的无窗口 Electron 对照，批次领取中位数 165.51→29.62ms，计划中心同期 Core 查询 147.08→1.40ms。保留停止、待核对及签约边界。腾讯统一发布与真实双端待继续验证。[证据与回退](../../../handoff/2026-12-03-fanqie-claim-background-verification.md)。

### 2026-12-03 P1/P2/P4/P5 腾讯统一发布后台核验

领取、准备上下文和关联已审核条款的原始与衍生文件哈希退出 Core 写入队列，最终核对任务、授权、账号和文件身份。44 MiB 合成 Windows Electron 对照中，领取 112.22→38.12ms，同期计划中心查询 98.09→0.94ms。30,000 条无关记录下四类相关查询 20.03→0.23ms。下一步处理独立准备范围及手动步骤里的同步文件工作。真实数据、可视端和 GitHub Actions 待验收。[证据与回退](../../../handoff/2026-12-03-tme-unified-claim-background-verification.md)。

### 2026-12-03 P1/P4/P5 腾讯手动准备范围后台核验

将手动准备范围的 SHA-256、PCM 检查和文件复制移至后台，准备上下文也在后台核验原录音和封面。确认材料范围及文件身份后，用短队列步骤排他落盘。Windows Electron 的 44 MiB 合成 WAV 对照中，复制期间的计划中心查询 52.71→1.21ms、发布任务查询 52.87→1.39ms。回归暂停复制、PCM 检查和哈希，验证 Core 继续响应，且任务修订变化时清理暂存文件。授权登记和准备步骤领取仍需审计。[证据与回退](../../../handoff/2026-12-03-tme-manual-scope-background-verification.md)

### 2026-12-03 P1/P2/P4/P5 腾讯授权登记和开始准备后台核验

授权登记在后台核验和归档材料，最终事务一起保存账号、授权和发布请求。开始准备在后台校验 PCM 和原始内容，按授权索引复用准备任务。44 MiB Electron 合成对照中，登记与开始准备期间的计划中心查询中位数分别为 282.86→1.14ms、98.46→1.09ms。下一处已复现为准备步骤领取的同步核验，专辑授权的预览还需压缩读取范围。[测量与回退](../../../handoff/2026-12-03-tme-registration-and-start-background-verification.md)

### 2026-12-03 P1/P2/P4/P5 腾讯准备步骤与专辑读取性能

准备领取和成功回执在后台核验文件，最终复核绑定、授权、停止和回执。44 MiB Electron 合成对照中，同期计划中心查询分别为 94.51→1.08ms、42.56→1.10ms。专辑追加按当前执行和作品读取，创建操作使用计划、账号和专辑选择索引。20,000 条无关专辑操作下，创建查询平均为 21.51→0.04ms。专辑操作自身的同步文件校验为后续治理点。[测量与回退](../../../handoff/2026-12-03-tme-prepare-steps-and-album-scope.md)

### 2026-12-03 P1/P2/P4/P5 专辑追加和投稿检查后台核验

专辑的准备、预览、授权、领取、激活以及腾讯投稿前检查退出同步文件校验。事务前复核当前任务、账号、文件和停止条件。44 MiB Electron 合成对照中，追加准备与激活时同期计划中心查询中位数为 294.67→1.56ms 和 152.48→1.37ms。真实 RPC 验证受损 WAV 拒绝授权、并发只领取一次及校验期间停止。最终投稿的写入入口仍需治理。[证据与回退](../../../handoff/2026-12-03-album-actions-and-submission-inspection-background.md)

### 2026-12-03 P1/P2/P4/P5 腾讯最终投稿后台核验

审核、授权、签约与提交领取、接受条款回执在后台核验，最终短事务复核确认与原投稿范围。44 MiB 合成对照中，提交领取 538.09→63.92ms，同期计划中心查询 526.36→1.01ms。20,000 条无关历史下作品和录音归属读取合计 34.37→0.06ms。准备端当前作品的全量历史传输在独立夹具中约 10.4MB、485ms，作为后续限域基线。[证据与回退](../../../handoff/2026-12-03-tme-final-submission-background-verification.md)

实际浏览器预览在同轮候选的 10 倍合成库中通过本地鉴权 HTTP 补测。计划中心与任务中心首访就绪分别为 488.5ms 和 351.1ms；两页后续七次切换最快 30.6ms、最慢 43.8ms。现有自动门禁仍包括 Renderer 夹具和隐藏 Electron IPC，实际 HTTP 补测待接入门禁。

### 2026-12-03 P2/P5 腾讯准备限域与真实 Browser HTTP

Core 按作品、授权或发布任务读取准备记录，按实际发布任务核对账号。同一 10,003 授权和准备记录的合成库中，完整历史回包约 11MB，当前发布任务约 1.5KB。10 倍实际 Browser HTTP 旅程纳入 Windows 工作流，检查首次进入、20 次后续切换以及展开关联计划，使用隐藏 Main/Core 和无头 Chromium。性能套件 154 项通过、1 项 Windows 文件符号链接策略跳过。正式库、可视安装版和托管工作流待验收。[证据与回退](../../../handoff/2026-12-03-tme-preparation-scoped-browser-http-gate.md)

真实 Browser HTTP 本机门禁通过，计划／任务中心首访分别为 479.1／355.4ms，后续切换 P95 为 57.8／46.7ms，展开任务 33.8ms。隐藏 Electron 同规模绝对门禁与上轮候选对比 31 项均通过。故障路径验证非零退出、已存在的报告保留以及测试夹具清理。

### 2026-12-03 P1/P2/P5 任务控制与关联计划启动

任务保存、立即执行和定时启动按关联计划 ID 读取，保留原关联顺序。10,000 个无关计划下全量读取 2→0，Core 启动约 187→16ms。双端 10 倍旅程新增真实按钮启动及停止。实测覆盖两任务并行、各任务串行，以及停止一个任务后同步核对另一个任务持续执行。测试权限只放行离线夹具中的明确任务 ID。正式库、可视安装版和托管工作流待验收。[证据与回退](../../../handoff/2026-12-03-task-controls-linked-plan-performance.md)

桌面首屏按 Electron 实际进程创建到总览就绪测量，10 倍合成候选约 953ms。测试工具在实际创建进程前的等待单独报告。任务编辑的计划选项仍全量读取，10,000 条合成记录回包约 1.72MB、Core 中位数约 183ms，作为后续分页改造的基线。

### 2026-12-03 P2/P3/P5 任务选择器服务端分页

任务编辑只读取已关联计划。选择器打开后按 50 项分页，SQLite 支持原名称、艺人和 ID 搜索，客户端只保留当前页与最多 20 个已选项。跨页、重名提示、排序和保存具备回归，实际双端性能门禁覆盖选择器操作。另将任务日志归组改为线性追加，10,001 条事件的合成样本中位数 111.3→27.6ms。完整任务历史响应仍为后续分页治理范围。[证据与回退](../../../handoff/2026-12-03-task-plan-picker-pagination.md)

### 2026-12-03 P2/P3/P5 任务执行历史和日志分页

任务执行摘要按 20 次分页，单次时间线按 100 条分页，页面只查询和呈现当前打开的时间线。SQLite 限定任务与执行 ID，兼容旧内嵌日志和独立日志，索引后台补建。1 万次执行与 1 万条日志的 Core 夹具中，旧回包约 9.52 MB，分页首屏及日志第 100 页合计约 37 KB。双端旅程覆盖两层翻页、切换执行和数据量门禁。下一步限制启动、停止和定时重叠检查的同任务历史扫描。[证据与回退](../../../handoff/2026-12-03-task-execution-history-pagination.md)

### 2026-12-03 P1/P2/P5 任务控制和定时范围读取

启动、停止和定时调度按活动父任务、关联子计划、定时请求和重叠窗口查询。关联计划启动使用请求索引和活动计划索引，定时冲突只读指定计划区间，无父归属的旧阻塞只查该执行证据。同一任务 1 万次历史下旧记录解码 60,000→0，另有计划活动时 SQLite 的同任务关联核对约 30ms。回归覆盖时间偏移、半开时间窗口、停止归属、旧版未决回执及后台索引迁移。[证据与回退](../../../handoff/2026-12-03-task-control-scope.md)

### 2026-12-03 P1/P5 AI 作词队列并行领取

两条独立作词可并行，定时补入空位，同一 job 在途只领取一次。模拟持有第一条响应时，旧版超过 1 秒仍未发送第二条，候选进入下一次轮询后约 0.4ms 到模拟发送点。阶段诊断需另行核对作词的排队、领取、实际响应、评分和重写。[证据与回退](../../../handoff/2026-12-03-lyric-provider-queue-concurrency.md)

### 2026-12-03 P1/P2/P5 后续计划接续和任务状态摘要

Core 观察到完成、失败、停止或阻塞时在同一轮处理后续调度，保留每计划结果和失败原因。在 1 秒调度测试中最大入队间隔约 1.01 秒。任务状态摘要与时间线读取分离，有 8 次已结束关联执行和 1 万条无关浏览器活动时，5 次列表读取的活动查询 80→0 次，中位约 74.5→2.2ms。首次外部领取和活动计划的重复日志查询仍有观测和限域空间。[证据与回退](../../../handoff/2026-12-03-task-control-scope.md)

### 2026-12-03 P0/P1/P5 作词就绪调度和阶段观测

Core 事务提交后主动通知 Main 领取作词任务，Main 合并满槽通知并保留 2 秒轮询。真实 Core 隔离测试从创建到通知约 9.1ms，测试消费者领取约 13.8ms。诊断按生成、评分和重写的排队、领取、传输写入和响应记录。外部平台的实际响应和生产数据验收仍待测。[证据与回退](../../../handoff/2026-12-03-lyric-wake-and-phase-timings.md)

### 2026-12-03 P1/P2/P5 活动时间线增量采集

每轮继续检查调度状态。时间线根据各计划来源行是否改变重新提取，浏览器活动按 runId 读。同一事务保存日志、持久化去重与临时确认。在首个计划结束、第二个等待且有 10,000 条无关活动时，5 次空闲 tick 的时间线查询 30→0，耗时中位数 9.24→0.60ms。覆盖同时间戳迟到记录、回滚、跨连接变化和七天日志保留。[证据与回退](../../../handoff/2026-12-03-active-task-timeline-reads.md)

### 2026-12-03 P2/P3 按任务状态筛选的待优化基线

10,000 个任务各有一次终态执行的隔离库中，任务列表默认页解码 100 行，中位约 0.96ms。选「已完成」后 Core 为算总数先解码 20,000 行，中位约 78.63ms。合成复现还发现，旧终态父执行有借用的活动子计划时，最新终态可能覆盖它在列表的活动状态，控制入口仍能查到旧父。后续应统一过滤、列表和详情的执行选择规则，数据库计算分页和精确总数，同时保留停用优先关系、借用关联和番茄结束语义。基线见同级构建目录 `performance-governance-lyric-wake/filtered-task-status-audit.log`。

### 2026-12-03 P1/P2/P3/P5 状态筛选分页和定时任务限域

列表及详情按统一规则选取当前执行。状态筛选由数据库计算准确总数，1 万任务 Core 解码从 20,000→100 行，有无关计划在运行的样本约 39.63ms。历史可直接定位仍有活动关联的旧执行，切换执行后展开进度分开读取。定时调度通过部分索引跳过手动定义，1 万手动任务的合成 tick 从 182.77→0.95ms。10 倍合成库复跑通过隐藏 Electron IPC 和本地 Browser HTTP 的绝对门槛。Electron 相对比较只读取前后版本共同执行的操作，独立场景继续使用自身门槛。[证据与回退](../../../handoff/2026-12-03-task-status-filter-paging.md)

### 2026-12-03 P2/P3/P5 计划执行历史分页

计划详情按 20 次执行分页，SQLite 统计完成歌曲和总数。迁移历史展开后才读取，深页与直接打开保留原执行序号。1 万次执行与 2 万条歌曲记录下，Core 首屏解码 30,002→20 行，中位 291.19→9.04ms。全新夹具的实际双端门禁和 Electron 31 项对照通过。[证据与回退](../../../handoff/2026-12-03-plan-center-history-pagination.md)

改造前，单次执行详情走同步素材校验。已编译 Core 的 44 MiB 合成 WAV 夹具中，10 首已绑定歌曲的预览重复校验音频 20 次，详情约 536–548ms，排队的计划列表等待约 536–552ms。[复现与证据](../../../handoff/2026-12-03-plan-center-history-pagination.md#边界与回退)

### 2026-12-03 P1/P4/P5 单次计划详情后台素材校验

查看单次执行时使用专用有界读取队列及请求内文件证据。素材摘要每个文件只校验一次，返回前复核文件身份和库连接。44 MiB 夹具的最终 Core Worker 对照中，同时发起的计划列表中位数 112.98→3.41ms。回归在校验暂停时验证独立停止，并检查同尺寸音频替换、备份恢复和托管音乐冷读。双端计划历史旅程加入实际打开执行与校验音频的探针。[证据与回退](../../../handoff/2026-12-03-plan-run-detail-background-verification.md)

计划编辑器的已选艺人按 ID 定期读取，候选列表只在打开、聚焦或更换账号范围时读取。隔离 Chromium 验证艺人改名、账号改绑、旧计划未绑定艺人和草稿保留。下一处已测的写入瓶颈是 `planCenter.confirmMaterials`，44 MiB 合成本地确认同步读取 WAV 四次。[编辑器证据](../../../handoff/2026-12-03-plan-workflow-artist-refresh.md) · [材料确认基线](../../../handoff/2026-12-03-plan-run-detail-background-verification.md#范围与回退)

### 2026-12-03 P0/P4 番茄旧版批次读取与阶段遥测

番茄旧回执只在当前历史请求中查找一次共享批次路径，并索引当前批次的素材和歌手。1 万条共享已有批次的合成回执，文件检查从 10,000→1，番茄文件源读取中位 1,109.1→377.8ms。修复并发操作累计时长超过进程运行时间时的遥测漏报，实际隐藏 Electron 旅程记录到完整文件读取工作量。[证据与回退](../../../handoff/2026-12-03-publication-history-legacy-batch.md)

### 2026-12-03 P1/P3/P4/P5 材料确认与计划操作刷新

`planCenter.confirmMaterials` 在有界发布核验队列流式检查素材，在短写事务内复核并落盘。44 MiB 合成 WAV 确认中位约 111→31ms，同期计划列表约 112→2ms。实际浏览器和隐藏 Electron 门禁添加本地确认按钮及回读。作词重试立即读回原执行，关联计划选择器回到窗口时按当前页及已选 ID 更新。Windows 工作流运行完整计划界面测试。大库下一处已测量的读取瓶颈是歌词版本 JSON 过滤，30,000 条无关版本下 `lyrics.preview` P95 约 31.5ms。[材料确认](../../../handoff/2026-12-03-plan-material-confirmation-background-verification.md) · [定向刷新](../../../handoff/2026-12-03-plan-operation-scoped-refresh.md)

### 2026-12-03 P1/P2/P3/P4/P5 歌词读取和后台音频校验

歌词历史改按作品 ID 使用可后台建立的索引，发布材料路径只读取当前歌词及对齐状态。30,000 条无关版本下，实际 Core `lyrics.preview` P95 39.38→0.254ms。作品页的确认和预览从串行写队列移出音频校验，确认时同时发出的计划列表约 58→1.4ms。候选双端门禁保存相同数据规模并核对完整版本及当前录音，真实库和可视安装版另行验收。[实现与验证](../../../handoff/2026-12-03-lyric-history-scoped-and-wave-verification.md)

### 2026-12-03 P1/P2/P3/P4/P5 A/B 录音选择与计划绑定

三项录音操作在有界后台通道流式读取音频，写事务复核当前作品、发布锁和素材身份。两份 44 MiB 合成 WAV 的同机对照显示，同期 Core 计划列表 31.46–60.14→1.64–2.03ms。计划和作品界面绑定用户看到的录音，换件后清除旧材料确认。录音旅程发现退出期间日志写入竞争，添加采集器完整退出回归。10 倍真实 Browser HTTP、隐藏 Electron 门禁与 31 项同机比较通过。历史素材切换路径的一份 44 MiB WAV 仍阻塞计划列表 30.80ms，已保存下轮基线。[实现、验证与回退](../../../handoff/2026-12-03-audio-selection-background-verification.md)

### 2026-12-03 P1/P3/P4/P5 作品历史选择及导入

历史录音选择和常用素材导入转后台，独立文件队列释放 Core 写入。44 MiB WAV 的同期计划查询分别从 30.80ms、159.58ms 降至 1.61ms、1.23ms。作品详情改用当前作品定向刷新，修复修订记录读取循环及换录音后旧确认留存。后续已确认两端试听都经 `internal.locate` 同步校验，四次定位重复读取整份 44 MiB WAV，排队快照修订中位 108.46ms。[实现、验证与回退](../../../handoff/2026-12-03-work-asset-history-and-import.md)

试听下一项验证沿用同一 44 MiB 文件和四次并发请求，对比完整读取次数与并发状态查询延迟。浏览器和客户端共用同一素材解析规则，保留范围响应、损坏文件拒绝和工作区切换边界。重复读取的合并只对同一文件身份生效。

### 2026-12-03 P0/P1/P4/P5 试听范围合并与分块核验

同一素材的 44 MiB WAV 四次并发冷请求共用一次后台整文件读取，热请求复用现有证据，Core 同期状态查询中位从 109.17ms 和 111.87ms 降至 1.62ms 和 1.68ms。浏览器 HTTP 和 Windows 隐藏客户端接入媒体范围门禁，覆盖实际字节、跨分块、错误状态和全读次数。范围读取复核文件身份和每个 256 KiB 块的摘要，备份恢复取消在途校验并清空证据。[实现与证据](../../../handoff/2026-12-03-media-range-background-verification.md)

配置目录「下载原始音频」改为统一使用录音分享结构，允许正常请求携带配对素材 ID。已恢复有效请求的导出能力并固定相同内容复用规则。44 MiB WAV 同期查询首次 82.06ms、相同内容重复 123.40ms，下一项处理该导出路径。[复现与基线](../../../handoff/2026-12-03-media-range-background-verification.md#下载原始音频的兼容修复)

### 2026-12-03 P1/P4/P5 原始音频下载退出 Core 写入队列

配置目录导出由独立有界队列完成。复制和 SHA-256 校验在后台进行，写入队列复核当前作品录音、下载目录和同名文件。44 MiB WAV 的同期状态查询中位数由 84.99→3.05 毫秒，重复保存由 127.67→3.01 毫秒。带同一合成素材的两端真实调用门禁加入性能工作流。模拟兼容回退仍会进行一次排他整文件复制。下一处实测为发布材料 ZIP，5 个项目引用同一 44 MiB WAV 时完整校验 5 次，同期查询等待中位数 662.85 毫秒。[实现、验证与回退](../../../handoff/2026-12-03-configured-audio-export-background.md)

### 2026-12-03 P1/P4/P5 人工发布材料包后台压缩与共享素材校验

冻结批次的素材验证和压缩退出 Core 写入队列，单次素材随 ZIP 流校验，重复素材使用一份私有快照。五份不同快照引用一个 44 MiB WAV 时，作品库读取 5→1 次，同期状态查询中位数 661.53→2.85 毫秒。保留旧版歌词回退和同名冲突规则。Browser HTTP 与隐藏 Electron 门禁核验真实解压内容、离线权限和同时发出的状态查询。[实现、验证与回退](../../../handoff/2026-12-03-configured-materials-export-background.md)

### 2026-12-03 P1/P2/P5 计划中心冷启动恢复范围

同夹具中关闭材料包导出后仍复现首轮计划恢复约 170 毫秒。计划中心构造时按状态读取停机待恢复行及相关执行，保留各分支对账规则。在 1 万条终态执行及 3 万条阶段、发布和专辑历史下，首次恢复从解析 5 万行降为 0 行，10 倍隐藏 Electron Core tick P99 降到 25.6 毫秒。下一处实测阻塞为五个不同 44 MiB 素材的工作区备份，备份期间状态查询中位 741.98 毫秒。[实现、验证与回退](../../../handoff/2026-12-03-configured-materials-export-background.md#计划中心冷启动恢复)

### 2026-12-03 P1/P4/P5 工作区备份后台导出

在线复制 SQLite 后从副本确定素材并流式生成归档，最终提交前复核目标。真实 Core Worker 五个不同 44 MiB WAV 的同期状态查询中位从约 711 毫秒降至约 2 毫秒。中止、恢复、长路径、审批字节清除及已选路径竞争均纳入验证。两端备份门禁使用独立 10 倍离线库，校验整个 ZIP 与源工作区。[验证与回退](../../../handoff/2026-12-03-workspace-backup-background.md)

### 2026-12-03 P0/P1/P4/P5 工作区 ZIP 后台恢复

归档解析、候选数据库准备、证据对比和媒体校验在独立队列执行，换库短暂占用写入队列。十倍核验用五份不同 44 MiB WAV，恢复约 69 秒降到 1.32–1.37 秒，同期状态查询约 69 秒降到 3.8–8.9 毫秒。Windows 与浏览器专项门禁覆盖真实离线导入、旧库及平台回执、清权、WAL、源 ZIP 和恢复媒体摘要。另在 100,032 条旧配额账本上复现快照重复全表读取，列为下一项验证。[验证与回退](../../../handoff/2026-12-03-workspace-restore-background.md)

### 2026-12-03 P1/P2/P5 配额账本按范围读取

快照按配额桶批量读取账本，发布和对账按操作号读取。十倍隔离库快照在隐藏 Windows IPC 的 P95 由 4,490.1 降至 3.4 毫秒，浏览器认证 HTTP 由 4,543.8 降至 60.5 毫秒。性能工作流新增双端 250 毫秒上限并核对逐桶预留、已用与可用余额。真实用户库与托管 CI 待验收。[验证与回退](../../../handoff/2026-12-03-resource-ledger-scoped-reads.md)

### 2026-12-08 P1/P2/P5 手工回执范围与任务调度复测

登记回执按占用键、目标所属发布单元与异常所属实体读取。6 万条无关历史下 Core P95 41.65→3.96 毫秒，20 次登记共避免 1,200,059 行全量解码。重新验证任务串行接续与任务间并行运行，从上一计划返回状态到下一计划发起最长 1.014 秒。十倍 Synthetic Browser HTTP 与隐藏 Windows IPC 的启停反馈低于 83 毫秒。128 项 Core 及调度定向回归通过。两端的正式库验收及 GitHub Actions 还需要现场结果。[详细证据](../../../handoff/2026-12-08-publication-receipt-performance.md)

计划结果写入后通过同一 Core 写入队列唤醒关联任务，跳过全量周期扫描。四类结果的合成接续 P95 从约 1 秒降到约 2 毫秒。实际子进程收到停止借用计划的请求后，22–40 毫秒内读回后续计划。双端隔离性能门禁、停止范围与签约等待通过。下一处已测得的 Core 占用是封面收件箱扫描，1,000 个待封面目录测得扫描 P95 193.27 毫秒。[验证与边界](../../../handoff/2026-12-08-publication-receipt-performance.md)

### 2026-12-08 P1/P2/P4/P5 封面收件箱后台扫描

待封面目录按范围分批读取并并行检查，图片校验独立于写入队列。提交前复核当前请求和文件，整个采用过程受一笔事务保护。1,000 待处理目录的双端专项中，最慢的计划和任务读取分别由 191.4 降至 42.1 毫秒（隐藏 Windows IPC）、由 209.0 降至 44.7 毫秒（浏览器 HTTP）。Windows 性能工作流核验真实后台扫描与写队列占用。[验证与回退](../../../handoff/2026-12-08-cover-inbox-scan-background.md)

另在开启本地作品收件箱的路径复现回执重复刷盘。1,000 条已导入回执且无待导入包时，每轮仍发生 1,000 次刷盘，热扫描 P95 约 5.99 秒。该测量独立于封面场景，列为下一处交互写入队列阻塞。[复现说明](../../../handoff/2026-12-08-cover-inbox-scan-background.md#下一处已实测的队列占用)

### 2026-12-08 P1/P2/P4/P5 作品收件箱后台扫描

旧版和 DOT 入站文件处理移出写入队列。回执按通道分页，新来件优先，已一致文件跳过刷盘。十倍库 1,000 条历史的双端门禁通过，计划与任务并发读取最大 23.9 毫秒（隐藏 Windows IPC）和 25.8 毫秒（Browser HTTP）。暂停与关闭测试覆盖文件系统挂起时的写队列与取消行为。下一处已实测的队列占用为旧 DOT 出站导出，队列内执行 286.79 毫秒。[验证与回退](../../../handoff/2026-12-08-work-inbox-background.md)

### 2026-12-08 P1/P4 DOT 出站异步导出

导出 RPC 将本地清单和桥接文件的刷盘移出写入队列，预留与状态提交由短检查点处理。实际 Core 挂起导出刷盘期间，计划状态和任务读取 1.8 毫秒内返回。原有脚本同步 API 保留。正式库、可视双端与托管 CI 待验收。[验证与回退](../../../handoff/2026-12-08-plan-dot-export-background.md)

### 2026-12-08 P5 DOT 长期回归门禁

Windows 性能工作流在隔离目录运行 PlanDot 与 DOT 接收/桥接兼容测试。实际 Core 磁盘挂起响应检查也随每次工作流运行。本机照此布局复跑 36 项 PlanDot 与 66 项 DOT 测试通过。托管 GitHub Actions 待发布后验证。[门禁记录](../../../handoff/2026-12-08-dot-ci-performance-gate.md)

### 2026-12-08 P1/P2/P5 发布历史冷读

提前启动番茄回执异步读取，与腾讯、汽水历史整理重叠，并保留原合并顺序。十倍合成历史中隐藏 Windows 客户端的首次 Core 读取从 1,497.88 降到 609.21 毫秒。Browser HTTP 新增首次读取与结果规模门禁，旧/新构建分别为 658.3/627.0 毫秒，差值较小，不视为稳定浏览器提速结论。定向测试、类型检查、构建和双端离线门禁通过；正式库及托管 CI 未验。[实现与报告](../../../handoff/2026-12-08-publication-history-overlap.md)

### 2026-12-08 P5 Browser 发布历史成对回归

Windows 工作流对隔离基线与候选的十倍 Browser HTTP 首次 `publish.history` 读取进行同口径比较，同时保留 2 秒绝对预算。相对门槛为基线 ×1.25 +50 毫秒。本机重复成对旧/新构建测得 658.4/632.3 毫秒，3 项比较测试及工作流脚本解析通过。托管 CI、正式库和可视双端未验。[实现、证据与回退](../../../handoff/2026-12-08-browser-history-relative-gate.md)

### 2026-12-08 P5 托管运行时间预算

公开 Actions 元数据核查四次旧版 `main` 性能运行：三次在 40 分钟总预算处取消于首组测试，一次失败于旧版 Browser renderer 旅程；尚无成功的托管结果。当前候选把总预算增至 120 分钟、首组限制为 25 分钟，并逐文件输出耗时。原首组本机 332 项用时 448.95 秒，331 通过、1 项主机策略跳过。下一步需要发布候选并检查新版托管运行、报告 artifact 和正式数据根/可见双端验收。[证据与回退](../../../handoff/2026-12-08-performance-ci-timeout-diagnostics.md)

### 2026-12-08 P0/P5 正式库只读规模入口

新增已验收桌面指针限定的只读 SQLite 规模与小查询采样；报告不包含作品内容或路径。隔离合成库 4/4 通过（含 WAL），当前用户指针缺失时安全退出。该测量只覆盖 SQLite，正式库与双端可见交互仍待验。[实现与回退](../../../handoff/2026-12-08-verified-library-readonly-profile.md)

### 2026-12-08 P3/P5 计划执行历史空闲轮询

计划历史页复用数据库修订号，未变化时不再每 4 秒整页读取；文件状态的执行详情仍完整轮询。真实组件空闲/变化用例、TypeScript、隔离构建和十倍 Browser HTTP/隐藏 Electron 历史旅程通过。正式库、可见客户端和托管 CI 未验。[证据与回退](../../../handoff/2026-12-08-plan-history-idle-revision.md)

### 2026-12-08 P3/P5 活动任务历史空闲轮询

任务历史页与展开时间线的 4 秒自动轮询增加修订号探针，未变化跳过整页，变化后补读。真实组件、TypeScript、隔离构建及十倍 Browser HTTP/隐藏 Electron 历史旅程通过，Windows 性能工作流新增 UI 用例。正式库、可见客户端和托管 CI 未验。[证据与回退](../../../handoff/2026-12-08-task-history-idle-revision.md)

### 2026-12-08 P1/P2 生产工作流 tick 限域

每秒生产调度去掉无人使用的全量返回，按部分索引只读取 `ready/waiting` 运行，保留旧库延迟建索引回退。10,000 条已结束历史下 tick P95/P99 为 0.17/0.24 毫秒；合并相关回归 12/12、TypeScript、隔离构建和十倍 Browser HTTP/隐藏 Electron 通过。计划筛选的后续限域见下节。[证据与回退](../../../handoff/2026-12-08-production-flow-tick-scope.md)

### 2026-12-08 P2/P3 番茄发布历史空闲探针

番茄历史自动刷新按上传目录、账号目录、相关批次元数据及数据库修订号核对源版本，未变化时复用结果。10,000 条回执的 20 次轮询无全量重聚合，源探针 P95 为 0.7 毫秒；新目录及回执下一次发现，原位改写沿用 30 秒核验。两端共享 Core；相关回归、隔离构建与十倍双端无头旅程通过。正式库、可见双端和托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-fanqie-history-idle-probe.md)

### 2026-12-08 P1/P2 生产计划与运行触发限域

每秒计划筛选改为只解析启用真值的计划，仍由 JavaScript 执行授权与归属判断。触发时按请求号和计划当地日期检查旧运行，保持原事务、幂等优先及全部状态计数。10k 计划/运行专项中定向读取 P95 为 0.18/0.16/0.22 毫秒（计划、请求、日限），对照全量分别为 7.79/9.51/9.10 毫秒。专项 3/3、原生产流程 56/56、TypeScript、隔离构建和十倍 Browser HTTP/隐藏 Electron 通过。[证据与回退](../../../handoff/2026-12-08-production-flow-plan-trigger-scope.md)

### 2026-12-08 P1/P2 计划中心 DOT 空闲状态探针

没有活动 DOT 运行时，3 秒检查先用主键 EXISTS 判断是否有历史请求。无配置、无请求时跳过整份请求及关联记录解析；有配置或旧请求继续原迟到回执对账。10k 旧关联记录下探针 P95 0.03 毫秒，专项 3/3、合并相关性能 12/12、TypeScript、原生产流程 56/56、十倍双端无头旅程通过。正式库、可见双端与托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-plan-dot-idle-exists.md)

### 2026-12-08 P1/P2 已有 DOT 历史请求的空闲同步

首次仍完整对账全部旧请求，以保留身份歧义和迟到回执规则；后续按数据库版本、最近请求到期及桥接文件身份跳过无变化重扫。10k 已结束请求的 30 次空闲检查零重扫，tick P95 0.09 毫秒。本地/外部写入、迟到封面、到期和桥接异常回归通过；DOT 专项 6/6、原计划中心 2/2、TypeScript、隔离构建及十倍双端无头旅程通过。整体数据库频繁写入时仍会重扫，正式库、可见双端与托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-plan-dot-idle-revision.md)

### 2026-12-08 P1/P2/P5 已归属历史的真实 Core 调度门禁

候选 CI 用实际 Browser HTTP 与隐藏 Windows Electron Core 各加载四类 10,000 条已结束/已归属历史，分别核验首次完整 tick、30 次热态 tick、数据库解码行数及相邻间隔。DOT 缺封面候选合并读取。最终两端首 tick 244.58/244.81 毫秒，热态 P95 1.91/1.36 毫秒，零错误；首 tick 与 Core 就绪至 tick 各限 5 秒。合成夹具最初意外触发未归属旧计划逐条迁移，已从常规调度门禁分离；迁移性能另做专项。正式库、可见双端与托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-scheduler-history-cold-gate.md)

### 2026-12-08 P1/P2/P5 首次旧计划迁移

旧计划迁移按来源批量获取运行、步骤和发生记录，保留原历史顺序，事务内四类 settings 写入复用语句。10k 未归属生产计划独立样本从约 47.316 秒降到 1.920 秒；重复旧 ID、无关损坏计划、跨计划步骤和回退边界通过。最终源码的十倍 Browser HTTP/隐藏 Electron Core 调度复测通过，首 tick 249.38/246.87 毫秒，热态 P95 1.04/0.99 毫秒。真实旧库和托管 CI 待验。[证据与回退](../../../handoff/2026-12-08-plan-center-legacy-migration-bulk.md)
