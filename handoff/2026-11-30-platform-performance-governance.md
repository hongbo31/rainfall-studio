# 全平台性能治理方案（2026-11-30）

## 2026-12-02 P2 任务中心运行历史定向查询

**原因：**继续检查 Core 的每秒任务调度后发现，`PublicationTaskService.tick()` 为每个到期任务调用 `runs(taskId)`，而该方法原先通过 `settingsByPrefix("publication-task:run:", taskId)` 扫描、解析整个任务运行历史；手动启动幂等判断还会扫描全部任务的运行历史。这让热调度成本随历史总量线性增长，尽管数据库已经有任务运行的 taskId 索引。

**改动文件：**`src/core/database.ts` 增加按 taskId 排序读取任务运行历史、按 manual `requestId` 精确幂等查询的 Repository 方法，并给 requestId 增加可重建部分索引；沿用现有 taskId/startedAt 复合索引。固定查询类别记录 SQL/JSON 耗时与返回行数，不采集任务 ID 或 requestId。`src/core/publication-tasks.ts` 将 `runs(taskId)`、手动启动重试和 runId 兼容停止读取改为精确索引/主键查询；保留每日历史保留工作使用的全量维护读取。新增 `tests/performance/publication-task-scoped-read.test.mjs`，并扩展 `tests/publication-tasks.test.mjs` 验证定时 tick 与启动幂等不做前缀历史扫描。

**验证：**25,000 条合成任务运行记录/30 次采样，legacy 前缀扫描 P95 20.11ms，taskId 索引 P95 0.23ms；结果顺序一致、无前缀回退，SQLite 查询计划命中 taskId 与手动 requestId 索引。任务中心相关定向用例 6/6 通过；全性能套件 32 项中 31 通过、1 项因 Windows 主机策略禁止文件 symlink 而跳过。Desktop Main/preload/Core/Renderer 隔离构建通过，位于 `../rainfall-studio-build/performance-publication-task-history-20261202/`。最终全仓 `tsc --noEmit` 仍报告两条 Fanqie trace 类型错误（见上一节）。另外，包含旧测试“publication tasks finish linked plans...”的扩展选择命令在该用例第 65 行失败：测试期望手动 start 后不创建首个关联计划，但当前实现是在 start RPC 内即时推进；尚未做 clean-base 对照，不能将失败归因到本轮读取改动，也不能记作通过。

**影响与未验证事项：**定时 occurrence 检查和点击立即执行的 requestId 重试不再解析全局运行历史；按 taskId 仍会解析该任务自己的运行记录，因此单一任务拥有极大量历史时仍有线性成本。每日保留扫描仍在 Core tick 中同步维护，后续需单独评估是否分批。性能证据来自内存 SQLite 合成库；没有读取正式数据库、运行可视客户端、执行完整 Browser/Electron journey 或触发 GitHub CI。

**回退方法：**移除本节新增的 requestId 索引及两个 Repository 查询方法，把 `PublicationTaskService.runs(taskId)`、start 幂等和 stop runId 查询恢复到原 settings 前缀扫描，并删除本节对应的测试。不要整体还原共享源码文件，以免撤销其他性能治理内容；这些索引只由设置记录派生，不修改/删除运行历史。

## 2026-12-02 P2 Plan Center run/item 索引与详情聚合

**原因：**源码审查发现，Plan Center 调度虽然只保留活动 run，但 item/stage/publish/album 的 run 范围查询仍由 `settingsByPrefix()` 扫描并解析各自全部历史；任务展开详情又对每个计划、歌曲和阶段重复过滤同一批 attempts。调度错误恢复也曾为单首歌重新读取整个 run 的阶段历史。历史数据增长时，这些路径会把常规 tick 和详情查询的工作量放大。

**改动文件：**`src/core/database.ts` 为四类 Plan Center 设置记录添加可重建的 runId 部分索引，stage 使用 `(runId, itemId)` 复合索引，同时支持 run 范围和单首歌曲范围查询；新增 `planCenterRowsByRunIds()`，最多 500 个绑定值分批、按 rowid 合并，并输出固定类别查询遥测；新增 `planCenterStageRowsByRunItem()` 精确读取一首歌曲的阶段记录。`src/core/plan-center/storage.ts` 将 CenterStore 的 run 范围读取切换至索引，并暴露单 item 阶段读取。`src/core/plan-center-integration.ts` 将 scheduler 快照按 run/item 分组复用，避免在每首歌曲里重筛全量快照；错误恢复使用 runId+itemId 精确查询。`src/core/publication-task-integration.ts` 先按 run/item 建索引并排序，再构建详情结果，避免按每首歌重复筛选 attempts。新增 `tests/performance/plan-center-scoped-read.test.mjs`，并扩展 `tests/publication-tasks.test.mjs` 的多计划详情回归。

**验证：**运行 `node --test tests/performance/*.test.mjs` 对应的 PowerShell 文件列表命令，性能套件 31 项中 30 通过、1 项因 Windows 主机策略禁止创建文件 symlink 而跳过。新增 25,000 条合成 stage 历史读取基准、30 次采样，legacy 前缀扫描 P95 21.20ms，run 索引 P95 0.38ms；核对返回记录一致、没有回退到宽前缀扫描，`EXPLAIN QUERY PLAN` 确认 run 与 run+item 查询命中复合索引。publication task 定向回归 5/5 通过，包括 12 个关联计划的有序详情与多次阶段历史。Desktop Main/preload/Core/Renderer 隔离构建和本轮 diff whitespace 检查通过，最终构建目录为 `../rainfall-studio-build/performance-plan-center-scope3-20261202/`。全仓 `tsc --noEmit` 的最终复核当前有两条未解决诊断：`src/main/fanqie/directory-run.ts` 传入 `pendingJobReferenceCount` 和 `pendingJobDownloadIdChangedCount`，但 `FanqieDirectoryTraceDetails` 尚未声明；这两处均不属于本轮性能改动，保留现有 Fanqie 文件改动未碰。

**影响与未验证事项：**索引只包含现有设置 JSON 的派生字段，不改作品、任务、计划或阶段记录；大表上的新索引沿用仓库既有后台索引迁移机制，迁移未完成时查询会走安全扫描回退。stage 复合索引略增写入及磁盘成本。性能结果来自 25,000 条合成阶段历史和隔离 fixture，不代表真实用户库；当前 verified-desktop 指针缺失，因此本轮没有打开/读取正式数据库、启动客户端或验收真实 Browser/Electron 页面，也没有运行完整直接 Plan Center/Publication Task 套件。由于最终全仓类型检查遇到上述 Fanqie trace 类型错误，本轮以定向测试和成功的 Desktop build 验证已改动路径；未声称全仓类型检查通过。此前直接运行全套的历史失败没有据此归因于本次改动，本轮只报告明确通过的定向和性能回归。

**回退方法：**只移除本节新增的 Plan Center run/item 查询索引、Repository/CenterStore 定向方法以及 scheduler/详情分组逻辑，并恢复对应调用方的旧读取方式；删除本节新增的性能与详情回归用例。不要整体还原这些共享源码文件，它们包含之前已交付的其他性能治理修改。SQLite 索引为派生结构，代码回退后可在后续重建/维护中移除，不触碰作品数据。

## 2026-12-02 Main API 凭据锁并发与持久化观测

**原因与边界：**代码审计发现 Main `ApiCredentials.runExclusive()` 会把 provider 回调整体放在一个全局独占队列里；回调可能等待外部 HTTP/AI/图片服务，导致不同 API 操作、凭据只读状态及检查无谓地互相串行。这个结构具有造成等待的风险，但本轮没有现行安装客户端的同 trace 锁等待样本，不能断言它就是用户现场卡顿的已证实根因。

**改动文件：**`src/main/api-credentials.ts` 新增公平读写锁：只读凭据状态、连接检查、音乐模型证据、音乐/文本/DeepSeek/图片 provider 操作进入共享通道，默认最多 8 个并发（配置值限定 1–32）；已有 `runExclusive` 调用、凭据写入和清除继续独占，等待写操作会阻止新读入场，避免饿死。共享操作完成后校验 workspace scope，独占变更则等待活动 provider 工作结束，保持凭据替换/清除与工作区切换的安全边界。`src/main/bootstrap.ts` 将有限枚举操作名与锁等待/持有时长写入现有 Main 性能遥测；`src/main/performance-telemetry.ts` 只接受明确 allowlist，遥测不含 profile ID、凭据、请求 payload 或错误正文。`src/main/fanqie/directory-trace.ts` 声明并净化已有 `localPendingJobFound` 布尔追踪字段，`directory-run.ts` 统一使用已定义的 `catalogQueryComplete` 名称，以消除全仓类型检查错误。

**验证：**`tests/integration/api-credentials.test.cjs` 隔离集成套件 23/23 通过，其中新增用例验证 provider 操作重叠、并发上限、独占写入等待、写操作优先级及遥测不含 profile ID。`tests/performance/main-performance-telemetry.test.mjs` 与 `tests/renderer-query-scheduler.test.mjs` 16 项中 15 通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过。Core/Renderer/性能汇总回归 70 项中 69 通过、1 项同因跳过；全仓 `node node_modules/.ignored/typescript/bin/tsc --noEmit` 通过；隔离 Main/preload/Core/Renderer Desktop build 通过，位于 `../rainfall-studio-build/performance-credential-rwlock-final2-20261202/`。同构建 1,000 个合成计划/任务 Chromium 旅程：初始总览 163.5ms、列表 P95 421.8/356.2ms、搜索 12.3/9.7ms。真实 Electron preload/Main/Core/SQLite 离线旅程通过：聚合 Main/Core RPC P95 31.9/29.8ms，Core 队列等待 P95 0ms；具体快照/计划/任务 RPC 均在 20.4–36.1ms。报告 `renderer-journey.json`、`electron-journey.json` 均在上述目录。测试凭据和 SQLite 只写到隔离构建 harness/系统临时 fixture。

**影响、未验证事项：**慢 provider 操作不再独占所有无关凭据操作，但每个外部调用仍占用一个共享槽；最多 8 个网络操作可并发。等待写入的账号变更会等现有 provider 操作结束，符合替换/清除安全约束。隐藏 Electron 的 UI frame/click 约 2–3 秒受隐藏窗口节流，仅属信息项，不作为可视交互验收。没有使用现行客户端的真实 dataRoot，没有确认现场锁等待，也未打开可视 Browser/Electron、未触发 GitHub Actions 或更新桌面入口；这些仍是 RF-032 退出条件。

**回退方法：**把 `src/main/api-credentials.ts` 的 `runShared()` 及 provider/status/check/model-evidence 调用恢复为 `runExclusive()`，移除 `recordLockTiming`/`maxConcurrentReadOperations` 注入和 telemetry allowlist 项/测试即可恢复旧锁语义。保留性能遥测其余分类不影响运行。番茄 trace 类型修复可独立保留或回退；不涉及数据库 schema、生产作品或账号配置。

## 2026-12-01 P3/P5 计划与任务列表分页、Renderer 旅程门禁

**原因与测量：**1,000 个合成计划和 1,000 个任务的无头 Browser Renderer 旅程显示，两个列表一次挂载全部记录时计划中心 P95 为 6,609.9ms、任务中心 P95 为 7,052.1ms；列表搜索仅 26.7ms/54.2ms，主要瓶颈在大量表格行和操作控件同步进入 DOM。

**改动文件：**`src/renderer/pages/PlanCenter.tsx`、`PublishCenter.tsx` 增加每页 50 条的列表分页、前后翻页和搜索/筛选后回到第一页；`plan-center.css`、`publication-tasks.css` 添加分页布局。新增 `scripts/performance/benchmark-renderer-journey.mjs`，从共享 Browser/Electron Renderer 构建启动真实无头 Chromium，以隔离 RPC 桥接夹具渲染 1,000 个计划/任务，测量初始总览、列表可交互、搜索延迟并验证两页翻页；新增 `compare-renderer-journey.mjs` 与 4 个比较器测试，包含候选绝对预算与基线相对回归。Windows `performance-regression.yml` 安装 Chromium 到 sibling build、构建基线 Renderer 和候选 Electron Renderer，对比相同旅程并上传 JSON 报告。

**验证：**分页候选在本机隔离 Chromium 中 8 次采样：计划列表 P95 371.3ms、任务列表 P95 372.9ms；搜索 P95 分别 9.9ms、10.5ms；首页总览 425.6ms；翻页到第 2 页和返回第 1 页通过。与未分页构建测量比较，列表 P95 分别从 6,609.9ms/7,052.1ms 降到 371.3ms/372.9ms，门禁比较通过。分页比较器 4/4，全量 Core/Renderer/性能回归套件 61 通过、1 项因本机 Windows symlink 策略跳过；`node node_modules/typescript/bin/tsc --noEmit` 通过；完整隔离 Main/preload/Core/Renderer 构建输出 `../rainfall-studio-build/perf-desktop-build-pagination-20261201/`。构建字节门禁再次 8/8 通过，最终初始 JS/CSS 458,818 bytes（gzip 134,966），最大异步 chunk 146,831 bytes。CI YAML 与新增脚本 Prettier 检查通过。基线、候选及比较报告位于 `../rainfall-studio-build/performance-renderer-journey-20261201/`。

**影响与未验证：**列表仅改变可见行数和导航，不更改记录、排序、执行或搜索语义。基准使用本地假 RPC 和内存夹具，没有连接真实数据库、账户、官网或外网；该旅程运行共享 Renderer 的 Chromium 页面，未启动 Electron 主进程，未测 IPC 结构化克隆成本。GitHub Actions 尚未实际运行，真实桌面指针缺失，未打开或更新客户端。完整工作区仍有其他待治理的数据读取/自动化热路径，不能据此称全平台完成。

**回退：**删除两个页面的 `pageSize/listPage/pageRows` 分页状态、搜索重置和导航控件，恢复把全部 `visiblePlans`/`rows` 直接映射为表格；移除对应 CSS、benchmark/comparator/测试和 CI 的 Chromium/Renderer 旅程步骤。不会触及数据库或用户素材。

## 2026-12-01 P2 封面记录与计划所有权定向读取

**原因：**封面状态查询会通过 `Studio.all("settings")` 解析全部设置历史；按作品创建封面请求时又加载完整 Plan Center 列表，仅为判断该作品是否由计划生成及读取对应 run。历史量增大时，这些局部操作仍按全量 settings/计划历史付出成本。

**改动：**`CoverHandoff` 按 `cover-request:` / `cover-receipt:` 前缀与作品 ID 读取目标记录，并按 `plan-cover-work:` 的作品 ID过滤计划封面绑定；计划归属通过 `CenterStore.itemForWork()` 定向取得，run 按 ID加载。`Repository` 增加 `settings_plan_center_item_work_idx` 和 `planCenterItemForWork()`，旧数据库的大表索引沿用后台可重建迁移，迁移期间由现有 `INDEXED BY` 回退机制提供兼容查询。回执、授权和工作流语义未改变。

**验证：**合成测试插入 2,000 条无关设置和 1,001 个计划条目，禁止 `Repository.all("settings")` 后验证封面请求/回执按作品隔离、计划条目查询命中索引；`node --test tests/core-performance.test.mjs` 25/25、合并 Core/Renderer/门禁套件 57 通过、1 项因主机 symlink 策略跳过，`tsc --noEmit` 通过。Renderer bundle 与拆包前基线比较 8/8 通过：首屏 JS/CSS 1,008,309→458,717 bytes，gzip 295,714→134,951；最大异步 chunk 146,307 bytes。修改后完整隔离 Main/preload/Core/Renderer 构建通过，输出 `../rainfall-studio-build/perf-desktop-build-cover-20261201/`；CI YAML 格式检查通过。

**影响与边界：**仅访问隔离合成数据库和构建目录；未连接/读取真实作品库，也未打开客户端。尚未验证已有安装版 Electron 对后台 worker/native SQLite 的加载、GitHub CI 实际执行或 Browser/Electron 交互 P95，不能据此宣称所有平台性能预算已达到。

**回退：**可以把 `CoverHandoff.rows()`、计划归属查找恢复为原 `all("settings")` / `planCenterService().list()` 路径；`settings_plan_center_item_work_idx` 为无数据改写的可重建索引，回退代码可安全保留。

## 2026-12-01 P3/P5 Renderer 首屏拆包与双端构建门禁

**原因与基线：**首轮 production Vite 构建发现 10 个业务页及浏览器工作台被静态打进初始 Renderer chunk：首屏 JS 917,933 bytes、CSS 90,376 bytes，初始传输共 1,008,309 bytes（gzip 295,714 bytes），触发 Vite 500KB chunk 警告。这会增加 Browser 预览和 Electron 首屏共同加载的代码量。

**改动文件：**`src/renderer/main.tsx` 将各业务页和 BrowserPublishWorkbench 改为 `React.lazy` 路由加载，在页面代码到达前显示简短 loading 状态；RemoteAssist 仍常驻以保留既有会话/帧轮询行为。新增轻量 `src/renderer/creation-editor.ts`，避免只为初始化状态而把完整 CreationWorkspace 静态导入主 chunk；`CreationWorkspace.tsx` 继续重导出原类型与默认编辑器，既有导入兼容。页面切换性能事件现在在 lazy 页面实际 commit 后记录，并按目标 route 校验，避免把 Suspense fallback 或切换中的旧页误记为完成。`scripts/build-desktop.mjs` 新增可选 `RAINFALL_BUILD_OUTPUT_DIR`，默认仍输出原来的 `build`；隔离构建可放到源码同级构建目录。新增 `benchmark-renderer-bundle.mjs`/`compare-renderer-bundle.mjs` 和比较器规则测试，并扩展 Windows CI：对 baseline/candidate production Renderer entry、CSS 与最大异步页面 chunk 做相对及绝对字节门禁，再编译候选 Electron Main/preload/Core/Renderer，并校验其 JS/CSS entry 字节与 Browser 候选一致。

**验证：**拆包后的 Renderer 初始 JS 388,272 bytes（gzip 120,956），CSS 70,445 bytes（gzip 13,995），共 458,717 bytes（gzip 134,951），相对本轮拆包前减少约 54.5%；最大异步页面 chunk 为 PlanCenter 146,307 bytes（gzip 44,743）。实际比较器以拆包前构建作为 baseline、拆包后构建作为 candidate，8/8 指标通过；新 gate 测试 3/3。性能/Core/Renderer 调度合并组 56/57 通过，1 项因 Windows 主机策略禁止创建文件 symlink 跳过；`tsc --noEmit` 全量通过。完整 `scripts/build-desktop.mjs` 已输出 Main、preload、Core 和共享 Renderer 到 `../rainfall-studio-build/perf-desktop-build-final-20261201/`；Renderer 对照和报告见 `../rainfall-studio-build/perf-renderer-split-20261201/`。所有产物均在源码同级构建目录。

**影响与未验证：**页面在首次打开时可能先看到 loading 状态，加载完成后既有页面及数据流程不变；按需 chunk 可能增加首次访问某个业务页时的资源请求，最大 chunk 已受门禁限制。字节数和构建只证明 shared Renderer 的静态产物大小/完整性，不等同真实页面首帧或交互 P95。当前没有真实 Browser/Electron journey、已安装 Electron 包 worker/native module 加载、GitHub Actions 运行或桌面验收证据；桌面权威指针缺失，未访问真实 dataRoot、未启动可见客户端。

**回退：**若路由加载在目标环境不兼容，可将 `React.lazy`/`Suspense` 路由恢复为原静态 page imports，恢复 `emptyCreationEditor` 在 `CreationWorkspace.tsx` 的定义并让 main 静态从该组件导入；performance observer 仍可保留“目标页 commit 后记录”的准确时点。移除 `benchmark-renderer-bundle.mjs`、`compare-renderer-bundle.mjs`、相应门禁测试和 CI 步骤可恢复旧门禁。`RAINFALL_BUILD_OUTPUT_DIR` 可保留为隔离构建选项，不改变默认发布输出路径。回退不需触碰数据库或用户作品。

## 2026-12-01 P2 旧库索引迁移不阻塞启动

**原因与证据：**operation/settings/works 等新增的 58 个可重建索引此前都在 `Repository` 构造时同步创建。对 10x 合成旧库（100,000 operations、500,000 settings、100,000 works，约 390 MB）实测，候选代码打开 P95 为 5,347.684ms，基线为 8.615ms；单独归因显示 26 个 operations 索引耗时约 3,768ms、settings 约 886ms、works 约 431ms。

**改动文件：**`src/core/database.ts` 将大于 2,000 行表上的非唯一索引创建移至 `worker_threads`，同一个 SQLite 文件在进程内只运行一个迁移 worker；小表索引及 selectionEvents 的唯一性约束仍同步处理。迁移尚未完成时，Repository 在 SQL prepare 时去掉缺失索引的 `INDEXED BY` 提示，让 SQLite 走正确但可能较慢的兼容查询；worker 按索引逐个建立、遇到 busy/locked 有界重试，并在失败时发出 warning，下一次打开仍会尝试补建。关闭 Repository 会解除其进度监听。该变化仅增加可重建索引，不改写或删除业务记录。`tests/core-performance.test.mjs` 新增大库旧库打开、迁移期间定向查询和并发写入回归。

**验证：**`tests/core-performance.test.mjs` 24/24；大库迁移定向用例确认打开时间低于 500ms、在缺索引时按证据查询仍返回正确作品、后台建索引期间写入成功且低于 1 秒。10x 合成旧库打开从 5.35 秒降至 48.81ms，1x 从约 682ms 降至 35.05ms；对应 58 个索引分别在后台约 6.73 秒和 1.84 秒补齐。当前 Core 合成 1x/10x 各 30 次 comparator 均通过（1x snapshot P95 0.560ms、operation by-key 0.017ms；10x 分别 0.518ms、0.019ms）。`tsc --noEmit` 全量通过；Main 与 Core 的 Node 24 CommonJS esbuild 编译通过。合成数据库、测量脚本、报告和构建产物均位于 `../rainfall-studio-build/performance-operations-full-gate-20261201/`。

**未验证与影响边界：**没有真实用户数据库可用；当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失，因此没有猜测 dataRoot、打开/重启客户端或更新桌面入口。Main/Core 已做打包格式编译检查，但没有运行正式 Electron 安装包或确认其原生 worker 加载；Browser/Electron 旅程、实际桌面启动延迟、GitHub CI 尚未完成。迁移期间没有索引的首次定向查询会按旧兼容 SQL 执行，可能比索引就绪后的读取慢；长期门禁需持续记录冷启动时间及索引 worker 完成情况。

**回退：**若目标环境出现 worker 或 SQLite 并发兼容问题，将 `applyIndexDdl` 恢复为同步 `db.exec`，移除 `startDeferredIndexMigration`/worker 及待建索引字段，并将 Database 类查询中的 `this.prepare(...)` 恢复为直接 `this.db.prepare(...)`；删除本次新增的大库回归即可回到原同步建索引路径。不要重置整个 `database.ts`，该文件还包含此前的性能查询改动。已建立的索引可安全保留，回退不需删库或改动作品数据。

## 2026-12-01 按需读取与快照减载

**原因：**P5 合成对比把 10x `Studio.snapshot()` P95 定在 583.633ms。调用统计显示快照链路中，TME 观测全表读取 50 万条 settings，待条款投影重复全量读取 10 万 works；快照还携带 10 万条 runs 和完整 steps，尽管只有 Track 和异常诊断需要少量 run 记录。

**改动文件：**`src/core/database.ts` 增加按 ID 批量读取、按作品索引读取 run，并给旧库打开时添加可重建 runs JSON 表达式索引；`src/core/tme-observations.ts` 用 `tme-observation:` key range 代替 settings 全表筛选；`src/core/simple-publication.ts` 的待条款投影改为按关联作品 ID 批量读取；`src/core/studio.ts` 快照不再返回完整 runs/steps，新增仅供异常诊断的 `exceptionRuns`；`src/shared/schemas.ts` 增加 `run.forWork` 查询；`src/renderer/pages/Track.tsx` 用 `useCenterQuery` 按需读取当前作品的活动 legacy run；`PublicationDiagnostics.tsx` 使用异常关联 run；`src/renderer/query-scheduler.ts` 将该查询纳入全局并发与隐藏页策略。合成基准计入 `Repository.byIds` 和 `runForWork`，性能测试锁定不再全表读取。

**影响和兼容：**数据库无用户记录迁移、删除或重写，只在启动时建立一个 SQLite 表达式索引；JSON1 是本项目现有查询所依赖的 SQLite 能力。作品详情仍按 run 表原行序选择首个非 succeeded run；异常卡片只取未解决异常所引用的 run。Browser 与 Electron 共用 Core RPC、schema 和 Renderer 查询实现。

**验证：**10x Core 合成夹具、30 次：`Studio.snapshot()` P95 583.633→92.36ms（-84.2%），Repository 读取行数 800,045→100,036（-87.5%），数据库 query rows 800,032→100,023，snapshot payload 29,582,931→18,894,040 bytes，Renderer stringify P95 64.972→47.65ms；读取调用 62→61。报告 `../rainfall-studio-build/perf-snapshot-read-20261201/candidate-10-final.json`。`node --test tests/core-performance.test.mjs` 11/11；`node --test tests/renderer-query-scheduler.test.mjs tests/snapshot-refresh.test.mjs tests/performance/*.test.mjs` 25 通过、1 项因文件 symlink 主机策略跳过；Track 和发布诊断 TSX esbuild transform 通过。首次回归运行发现 benchmark 原先要求快照至少读取 600 行；门禁已改成确认读取行数低于合成全库总行数，并显式锁定 `all.settings`、`all.runs` 不出现。

**性能门禁补强：**同 runner 比较器新增 snapshot Repository 读取行数和序列化 payload 字节数门槛；相对增长超过 20% 且超出噪声容差即阻断，防止即使耗时暂时平稳，数据体量仍随新功能持续膨胀。对应通过/失败测试位于 `tests/performance/performance-gate.test.mjs`。这是门禁逻辑测试，GitHub Actions 尚未实际触发。

**Renderer 轮询补充：**`MusicCandidates` 的 2 秒 `music.list` 状态轮询改用 `useCenterQuery`；查询现在遵守全局并发上限、同 key 合并、交互优先、隐藏页跳过与组件卸载取消。手动操作后仍能立即刷新。尚未完成实际 Electron/浏览器交互验收。

**未验证：**没有完成 Browser/Electron journey、真实桌面测量、production build 或 GitHub CI。当前桌面权威指针缺失；未读取、修改用户数据库、启动可见客户端。仍保留全量 works（10x 10 万项）快照读取，后续应按页面/游标分页拆分作品列表及其引用页面。

**回退：**在对应源码文件恢复 TME settings 全表筛选、待条款作品全表筛选、全量 runs/steps 快照和 Track 的 data.runs 读取；将 `run.forWork` 移出只读调度白名单并恢复原字段消费。新索引可保留，不改变任何业务数据；若后续要删除，须确认本轮索引不存在于已交付数据库或另行 additive migration 处理。禁止回退过程中清理、重置或覆盖用户 dataRoot。

## 执行进度：P0 观测与 Core 合成基准完成；P1/P2/P3/P4 持续实施；P5 首轮 CI 门禁已落地（2026-12-01）

用户已明确要求开始执行。P0 的脱敏观测现已能用同一 trace ID 关联 Renderer bridge-call、Main RPC 和 Core 请求；Core 同步聚合 Repository 调用次数、行数、SQLite 耗时与 JSON 序列化/解析耗时。导航、长任务、快照及页面渲染另有独立观察。日志按日写入且最多保留 7 天。已复核 `%LOCALAPPDATA%\\RainfallStudioLauncher\\verified-desktop.json` 不存在，因此不猜测/读取正式数据库，不运行可见客户端。合成夹具默认位于源码同级 `../rainfall-studio-build/performance-fixtures`，CI 比较报告也写入源码同级构建目录。

隔离 SQLite 10 倍试跑已完成：370 万行、1,071,517,696 字节，生成耗时 10.74 秒。5 次样本中，作品/运行列表索引分页 P95 分别 0.505/0.410ms，运行详情 0.148ms，活动列表 0.050ms，设置分类分页 0.131ms；50 万设置项全量读取并 JSON 解析 P50 390.968ms、P95/P99 425.608ms，状态聚合 3.453ms。该夹具只覆盖合成 SQLite 表与预置索引，不代表 Core Repository 全部访问模式、Renderer/Electron 或当前安装版；5 次采样用于先定位增长趋势，不冻结性能预算。

本轮开始执行计划后的基线补强：新增真实 Studio/Repository schema 的隔离夹具 `scripts/performance/benchmark-core-synthetic.mjs`。1 倍（1 万 works、1 万 runs、5 万 settings）`Studio.snapshot()` P95 47.398ms；10 倍（10 万/10 万/50 万，SQLite 155,729,920 bytes）P95 656.887ms。10 倍 snapshot 读取 800,032 行/49 次 Repository 查询，SQLite 299.854ms、JSON 解析 313.544ms；payload 29,582,931 bytes，Renderer stringify P95 62.293ms。该探针是本机 5 次样本，不是正式预算或安装版延迟保证。

据此对 `src/renderer/snapshot-refresh.ts` 做了窄范围优化：revision token 可用时，后台轮询以 token 判断是否提交快照，不再 stringify 完整快照；显式刷新仍强制应用，保证同一数据库 revision 下的动态状态仍能更新；没有 revision token 的调用方维持旧比较行为。该改动可省去后台轮询每次约 60ms 的 10 倍合成数据 stringify 开销，尚未覆盖完整 React render / IPC 数据传输。

计划中心、任务中心使用专属 dashboard/history/detail 查询，因此本轮还将它们从全工作区 snapshot 的 1.5 秒后台轮询和写操作 revision 轮询中排除；离开两个中心时立即核对 revision。页面列表、执行记录和状态仍从各自定域查询读取，其他页面逻辑不变。

P1 还修正了旧计划 tick 的全量扫描放大：以前每个启用计划都会独立读取两次整张 `runs` 表，复杂度随计划数量与历史规模相乘；现在每次 tick 读取一次，构造 `planId → 日期集合` 和活动计划索引，再为本 tick 新建的 run 更新索引。1,000 条历史、2 个到期计划的隔离集成回归确认 `runs` 只读取一次，并且两个计划都各自启动一次。该改动不修改 Plan Center 新调度、计划归属或任务顺序规则。

任务中心再消除按历史量放大的查询：任务列表改为使用 latest/active `publication-task:run:` partial/composite 索引，仅读取每任务最新 run 与活动 run；每秒推进只读取 running/waiting/action_required run，不再解析所有终态历史。定时任务占用检查仍只读取必要 run 状态/时间，未读取执行日志。隔离回归覆盖 32 个任务、6,400 条混合历史，并新增 3,000 条终态历史加一个活动 run 的 scheduler 测试，确认只推进活动 run。

Plan Center Core tick 新增 `PlanCenterService.schedulerSnapshot()`，只取 running/waiting/blocked/stopping run，再按这些 run ID 读取 item/stage/publish/album；`list()` 继续保留完整历史语义。计划首页改为只取每个计划最新 run 与活动 runs，历史记录仍走 history 查询。`Repository` 以可重建 partial/composite indexes 支持活动与最新查询，调度/首页不再读取终态 run JSON。索引只从旧 settings 数据建立，不改写或迁移业务记录。隔离回归添加 2,000 条已完成 run，验证旧数据库重开会补建活动索引、SQLite 查询计划使用相关索引、scheduler 仅返回活动 run，dashboard 仅返回活动/latest run。

改动动机：从只读方案进入实施，以可观测数据区分 Core 排队、执行、SQLite 与 Renderer 耗时，避免没有证据地继续做局部提速。

涉及实现文件：Core `src/core/index.ts`、`src/core/request-queue.ts`、`src/core/studio.ts`、`src/core/database.ts`、`src/core/publication-tasks.ts`、`src/core/plan-center/storage.ts`、`src/core/plan-center/index.ts`、`src/core/plan-center-integration.ts`；Main `src/main/bootstrap.ts`、`src/main/performance-telemetry.ts`、`src/main/diagnostic-retention.ts`；共享 IPC `src/shared/contracts.ts`、`src/shared/bridge.ts`；Renderer `src/renderer/main.tsx`、`src/renderer/performance-observer.ts`、`src/renderer/snapshot-refresh.ts`、`src/renderer/use-center-query.ts`；夹具 `scripts/performance/benchmark-synthetic.mjs`、`scripts/performance/benchmark-core-synthetic.mjs`；回归 `tests/core-performance.test.mjs`、`tests/plan-center.test.mjs`、`tests/publication-tasks.test.mjs`、`tests/snapshot-refresh.test.mjs`、`tests/performance/`。日志只保留允许的固定事件名和数值字段，不采集歌词、提示词正文、作品/账号名、路径或页面 URL。

验证结果：`node --test tests/snapshot-refresh.test.mjs tests/core-performance.test.mjs tests/performance/*.test.mjs` 为 19 项通过、1 项因主机策略跳过；symlink 创建因主机策略拒绝而跳过，junction 防护通过。任务中心定向历史/日志/活动 tick 用例 3/3 通过；完整 `tests/publication-tasks.test.mjs` 为 30 项通过、11 项失败，尚未与干净基线比较，不能断言这些失败由本轮引入或是既有问题。Plan Center 活动快照、索引重建和 dashboard latest+active 用例通过；`node scripts/test-plan-center.mjs` 全套为 29 项通过、2 项失败，两项失败位于计划冲突与重启后 attempt retry 样例，仍需基线比较。`git -c core.whitespace=cr-at-eol diff --check` 通过。全仓 `tsc --noEmit` 仍报告 Provider/Fanqie 类型错误及缺失 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 依赖，本轮性能修改文件无新增诊断。尚未做正式构建或真实 Browser/Electron 运行。下一步继续拆分域数据读取和调度器，同时保留在合法桌面指针恢复后的运行基线验收。

回退方法：快照比较可恢复到原来的全量 `JSON.stringify` 去重实现；合成夹具/测试与 telemetry 独立删除即可回退，不改数据库。移除 `src/core/index.ts`、`src/core/request-queue.ts`、`src/core/studio.ts` 中新增性能事件字段/sink；删除新增 telemetry/observer 与合成脚本/测试，并将本条执行状态恢复为“待实施”。不得回滚或删除任何用户数据库、作品、素材或安装包。

用户希望从专项救火升级为持续的全平台性能治理，减少新增功能带来的性能回归。本轮安排 backend、frontend、data_analyst 做只读审计，并由 product 复核预算。审计与方案已写入[性能治理计划](../docs/superpowers/plans/2026-11-30-platform-performance-governance.md)。

## 审计结论

- Core 将 IPC 和 1 秒一次的 `Studio.tick()` 串行处理；前台优先级不能中断当前长任务。Main 的多个 1–2 秒轮询泵及番茄目录 500ms 轮询可能集中向 Core 排队。
- `Studio.snapshot()` 和 Renderer 全快照刷新仍是数据增长风险；一次数据变化可能触发所有域重新读取、序列化和 Context 消费者更新。
- Repository 全表读取/逐行 JSON 解析、多个组件独立轮询、页面操作等待无关查询和详情全量组装，会共同放大页面等待。
- 7 天诊断清理包含同步文件枚举、读取/JSON 解析/写入；这是需测量的代码风险，尚无证据证明它是当前延迟的主因。
- 上轮中心性能改动（队列优先、历史 run 过滤、首计划即时派发、单 hook 限流）未在新版运行客户端验收，不代表全局性能已解决。

## 计划指标与路线

初始预算：点击反馈 p95 ≤100ms；首帧 ≤500ms；常用页面数据冷/热 p95 ≤2s/1s；普通 IPC service p95 ≤200ms；普通 query p95/p99 ≤300/800ms；Core tick p95/p99 ≤50/100ms；首计划创建 p95 ≤1s；上一计划返回状态到下一计划创建 p95 ≤1s，最大 ≤3s；活动阶段变化到界面 p95 ≤2s。远端 AI/官网等待单独分桶，不能自动重放可能付费或已送达的外部写操作。预算先测基线再冻结。

实施顺序：P0 全链路脱敏 trace 与合成数据基线；P1 事件/到期驱动的有界后台调度与前台通道保护；P2 分域读模型、分页、索引和迁移；P3 全局 Renderer query scheduler、轻量加载和详情懒加载；P4 文件扫描/日志清理后台分批化；P5 10 倍合成数据、Browser/Electron journey 和 P95/20% 回归 CI 门禁。后续每个新功能都申报 IPC、payload、SQL/JSON 扫描、轮询、并发和前端渲染影响。

## 数据和验证边界

- 上一轮只读数据库快照见[中心响应交接](2026-11-30-plan-task-center-latency.md)。当前桌面指针 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失，团队没有把上次样本当成当前正式桌面数据，也没有重新读数据库。
- 本轮已改动源代码、隔离测试和文档；未改数据库，未运行真实作品库压力测试，未打开 UI、重启客户端或更新桌面入口。性能基准只在临时 SQLite 夹具中运行。
- 实施前需先按 `docs/release/desktop-delivery-policy.md` 确认当前 dataRoot；合成数据验证不可写入真实作品库。迁移必须保留源数据及回退能力。

## 负责人建议

xb 统筹；backend 负责 Core/Main/SQLite 和调度；frontend 负责查询层/渲染；data_analyst 建立数据规模及 P95 报表；QA 负责双端性能 journey 与门禁。当前已进入实施：P0 观测代码和隔离探针完成，真实运行基线待采集；P1–P5 继续按证据分阶段登记、实现和验收。

2026-12-01 P3 扩展全局 Renderer 调度：Main bridge 的只读 RPC 白名单现统一经最多 4 并行、同 key 合并、交互优先和 128 项有界队列；正在执行的自动轮询遇到手动同 key 请求后，会在旧请求返回后再执行新读取。计划/任务中心、封面恢复及主要高频页面状态读取均已接入，包括账户会话、作词、番茄目录/下载、更新状态、收件箱、专辑/候选、发布历史与生产流程；番茄状态读取规范化了跨组件 key。隐藏页面只取消排队中的自动读取，不误报连接/状态失败。实现文件包括 `src/renderer/query-scheduler.ts`、`src/renderer/main.tsx`、`src/renderer/context.tsx`、`src/renderer/use-center-query.ts`、`src/renderer/use-plan-center-data.ts`、`src/renderer/components/` 下对应状态面板，以及 `src/renderer/pages/LyricWriting.tsx`、`src/renderer/pages/PlatformAccounts.tsx`。验证：调度器 5/5，Plan/Task UI 2/2，snapshot refresh 7/7；`tsc --noEmit` 仍仅报已有 Provider/Fanqie 类型诊断和 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 缺依赖，P3 Renderer 文件没有新增诊断。production build 无法完成，缺失的已声明依赖 `qrcode-generator` 在 `node_modules` 中不存在；本环境没有可用 npm 命令供安装。既有隔离失败输出仍留在源码同级 `../rainfall-studio-build/perf-p3-ui-20261201`。没有触碰正式数据库或启动客户端。回退时删除全局调度封装与调度器调用，并恢复原始 IPC 读取；无数据库迁移。

2026-12-01 P4 首步将启动后和每小时执行的诊断保留清理改为异步文件 I/O；JSONL 过滤每 512 行让出事件循环。番茄 trace 的目录创建、最近序号读取、追加和截图落盘也改为异步文件操作，写入仍经共享队列保持顺序。清理仍限制在明确的诊断、番茄 download-runs/screenshots 和 TME evidence 目录，保留七天策略和链接检查。`main-performance-telemetry.test.mjs` 5 项通过、1 项因主机策略跳过；`fanqie-trace-async.test.mjs` 1/1 通过，覆盖并发追加的连续序号。未用正式数据目录或运行客户端测时。回退为恢复 `diagnostic-retention.ts` 与 `directory-trace.ts` 的同步实现，并移除新增测试；不涉及数据库迁移。

## 2026-12-01 P5 门禁首轮实施

新增 `.github/workflows/performance-regression.yml`，在 Windows CI 中比较同一 runner 上基线提交与候选提交，使用真实 Core `Studio` / `Repository` schema 的合成数据。CI 跑 1x、10x 两档，每项 30 次采样，重点比较按前缀设置读取、全量设置读取、Studio snapshot、Renderer snapshot stringify 的 P95；snapshot Repository 读取调用数增长超过 20%（至少允许差异 2 次）也会阻断。P95 阈值为基线的 120% 加 0.5ms 噪声余量，报告作为 artifact 上传。

新增 `scripts/performance/compare-core-performance.mjs` 和 `tests/performance/performance-gate.test.mjs`，覆盖通过、超过 P95/查询数门槛、夹具不匹配和缺失探针。夹具默认位于源码同级 `../rainfall-studio-build/performance-fixtures`，可通过 `RAINFALL_PERF_FIXTURE_ROOT` 覆盖；只清除带允许前缀且位于该目录的合成子目录。CI 报告写入源码同级 `../rainfall-studio-build/performance-regression`。

本机以同版本两次独立运行比较轻量预检 scale 0.1x/0.5x，均通过；另以提交 `45c31c5` 对比工作区候选，各 30 次采样运行 1x/10x，全部门槛通过。1x：settings-prefix 5.765→4.857ms、settings 全量 29.305→35.375ms、Studio snapshot 41.084→41.910ms、Renderer stringify 7.854→7.927ms；10x：90.015→89.176ms、349.315→342.568ms、604.474→583.633ms、71.262→64.972ms；Repository snapshot 读取调用 62→62。报告位于 `../rainfall-studio-build/perf-p5-full-gate-20261202`。相关性能套件 30 项通过、1 项因主机禁止创建文件 symlink 跳过；计划/任务中心定向用例 3/3 通过。GitHub CI 尚未实际触发，也没有 Browser/Electron journey 或正式桌面测量；该轮 snapshot P95 后经按需读取优化再降至 92.36ms；作品全量读取 100,000 条是后续分页拆分重点。门禁目前是 Core/序列化代理指标，不能证明客户端已达性能预算。未访问 verified-desktop 指针、正式作品库或安装客户端。


2026-12-01 补充：CI 中真实基线仓库的 benchmark 会从候选 checkout 执行，依赖解析使用候选工作区已安装包，无需在源码目录间建立 `node_modules` junction。删除该 Junction 步骤可避免依赖链接和清理风险，测试/报告行为不变。已在本机使用同一 workflow 脚本等价流程完成 1x/10x 各 30 次对比；GitHub workflow 本身未触发。回退时可恢复原 junction 步骤，但当前不建议恢复。

## 2026-12-01 Renderer 页面重渲染收敛

动机：`App` 的 toast、播放器等独立状态变化会重新创建 Studio Context value 和页面回调，并直接重渲染当前路由页。源码中约 65 个 `useStudio()` 使用点使该更新可能扩散到整个活动页面；该数字是静态调用点数，不是实际 React commit 数。

涉及文件：`src/renderer/main.tsx`。将 Context value、选择状态/导航/素材回调稳定化，并以 `React.memo` 包装主路由页面根组件。当前页面 props、Context 数据、运行模式或选择数据改变时仍会正常更新；toast、音频播放器、切换遮罩等与页面数据无关的 App 状态不会单独触发页面根组件重渲染。没有改 IPC、数据库、文件或作品数据。

验证：esbuild TSX transform 成功、0 警告；`git diff --check` 通过。未运行完整 UI、Browser 或 Electron 性能旅程，因此没有声称实际毫秒或 React commit 数改善；页面局部 Context 更新、当前页面自身状态变化仍会触发正常渲染。

回退：恢复主路由页的原组件元素与内联回调，移除 `useMemo`/相关 `useCallback` 与 memo wrapper 即可；不涉及数据迁移或用户数据。

## 2026-12-01 P2/P3 增长集合按需读取续轮

原因：前一轮 10x 样本中快照仍携带约 18.9MB 作品数据；继续检查确认全局快照还会序列化发布请求、待条款、素材工作台、TME 观察和外部 TME 回执。它们只在特定工作页需要，持续放进共享快照会让所有轮询都承担读库、文件核验和 JSON 传输成本。

涉及改动：

- `src/core/studio.ts`、`src/core/database.ts`、`src/core/tme-observations.ts`、`src/shared/platform-config.ts`、`src/shared/schemas.ts`、`src/shared/tme-observations.ts`、`src/shared/offline-acceptance.ts`：全局快照移除上述增长集合；保留显式发布请求/待条款读取路由；作品列表及资产查询按需分页/按 ID 读取；TME 观察读取接受账号、作品及有界页参数，并使用已添加的账号时间索引。
- `src/renderer/components/PublicationMusicList.tsx`：仅在发布页读取当前作品页、相关资产、最多当前页作品的发布状态和素材目录，不依赖全局快照中的整库作品/资产/发布工作台集合。
- `src/renderer/components/TmeObservationReport.tsx`：按账号和选中作品读取观察记录，每次最多 100 条，支持继续加载；作品与源音频按需读取。
- `src/main/bootstrap.ts`、`src/main/publish-workbench.ts`：独立发布工作台回传轻量快照，并允许其当前工作页调用作品页、素材、相关发布状态/资产和简单发布记录读取，避免旧逻辑继续假设快照带全量数组。
- 相关 integration 与 UI fixture 测试同步改为调用 scoped reads；新性能报告及临时 Core bundle 位于源码同级 `../rainfall-studio-build/perf-p2-final-20261201/`。合成测试数据根为同级 `../rainfall-studio-build/perf-final-test-data`，均为本轮独立 synthetic 夹具。

验证：10 倍数据夹具含 100,000 works、100,000 runs、500,000 settings，30 次采样。对照上一轮 `candidate-10-final.json`：直接 Core `Studio.snapshot()` P95 由 92.356ms 降到 0.457ms；Repository 读取行数 100,036→22，快照载荷 18,894,040→4,566 bytes。分页作品首屏 100 条 P95 0.185ms、搜索 P95 1.276ms；测试同时测得显式全量解析 500,000 条 settings 的 P95 369.754ms，仍需按具体调用继续拆分。`tests/core-performance.test.mjs`、TME UI、query scheduler、snapshot refresh、publication music list 和 performance gate 合计 38/38 通过；simple publishing/material feedback/TME observation integration 39/39 通过；Main 与 publish-workbench esbuild transform 成功。全仓 `tsc --noEmit` 仍受既有 Provider/Fanqie 类型错误及 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 缺失依赖阻断，本轮文件未新增诊断。明细：`../rainfall-studio-build/perf-p2-final-20261201/candidate-10.json`。

验证边界与回退：这个基准只直测隔离 Core Repository、`Studio.snapshot()` 与 JSON stringify，不包括 Main handler、IPC 传输、浏览器 DOM、窗口绘制或真实点击延迟；未触发 GitHub CI，也未启动/重启或操作客户端。当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 仍缺失，因此未访问正式 dataRoot。未做数据库迁移，新增索引可随代码移除并重建；需要回退本轮 UI 读取时，恢复旧快照消费者之前需先恢复 `Studio.snapshot()` 对应字段，并撤销 `publish-workbench` 的读取白名单及对应显式路由，避免新旧 API 契约不一致。不得回退或覆盖用户数据。

## 2026-12-01 P1/P2 Dot 活跃计划 tick 扫描续轮

**动机：**进一步核查时钟热路径后发现，活动 Dot 计划每秒同步时仍会调用完整 `PlanCenterService.list()`，并逐个请求过滤全局 `textCandidates`；发布本地文件桥接时还用 `all('settings')` 读取所有设置历史。全历史解析、重复筛选和 JSON 分配会阻塞 Core tick，并随历史增长线性变慢。

**涉及文件：**`src/core/database.ts`、`src/core/plan-center-dot.ts`、`src/core/inbox/plan-dot-bridge.ts`、`tests/plan-dot.test.mjs`。Dot 同步改用 `schedulerSnapshot()` 取得活动运行和条目，根据未处理请求中的 runId/itemId 定向读取 owner；按 channel + 外部作品 ID 查询相关候选和 revision 历史，并添加可重建 partial index。回执收集按 channel/作品 ID 分组后只查询匹配候选，保留 requestEcho、旧版唯一 owner 校验、过期/停止回执和防重复归属规则。Bridge projection 改按请求/关联前缀读取，避免扫无关 settings。

**影响与风险：**不改回执结构、计划执行顺序或用户作品数据；新索引随 SQLite schema 初始化添加，不搬迁/删除记录。10 万零 1 条合成候选行的旧库冷开（包括 Repository 初始化和新索引建立）耗时 141.938ms；50 万候选规模仍未测量。Manifest 仍包含既有 Dot 历史，全部历史请求/关联的组装量尚未消除，后续需单独评估兼容语义与分页/归档协议。

**验证：**隔离 Plan Dot 套件 35/35 通过。新增场景插入 2,000 条无关候选、禁止 `repo.all('textCandidates')` 和完整 `service.list()`，仍能按历史 revision 分配下一版本；另一个场景插入 2,000 条无关设置，禁止 `repo.all('settings')` 后仍完成 projection。10 万零 1 条合成候选库上，按 channel/作品 ID 索引读取 30 次 P95 为 0.073ms；全表 JSON 解析后筛选 10 次 P95 为 114.686ms。测试报告位于 `../rainfall-studio-build/perf-final-20261201/dot-index-bench-h8Ktvd/report.json`，bundle、fixture 和数据都在源码同级构建目录。

**未验证：**未测量真实活动 tick P95，也没有 50 万候选项专项基准；未运行 Browser/Electron 旅程、完整生产构建、GitHub CI 或真实桌面数据。桌面权威指针缺失，未猜测 dataRoot、读写正式库或启动/更新客户端。

**回退：**恢复原有全局 `all('settings')`、`service.list()` 和 `all('textCandidates')` 路径即可回退逻辑；索引可保留并由 SQLite 重建，不需删除数据。移除测试时保留 Plan Dot fixture 对同级 build 测试目录的定位。不得重置、删除或覆盖用户作品库。

## 2026-12-01 P5 Dot 热路径门禁复核

**动机：**把活跃 Dot 候选读取加入长期回归门禁，防止后续改动重新扫描全部候选。第一次比较显示 `all.settings` 有约 48% P95 回退，但复核发现写入 Dot 合成索引后的 SQLite 页缓存冷热状态不一致，干扰了设置全表探针；性能基准因此改为每次测量该探针前清理 SQLite 页缓存。候选数据建库后，基准也将与这些读探针无关的 title-key 索引标为已就绪，避免等待后台迁移污染运行时长。

**改动文件：**`scripts/performance/benchmark-core-synthetic.mjs` 增加冷缓存设置探针、稳态 title-index fixture 标记和报告字段；`tests/performance/core-synthetic-benchmark.test.mjs` 锁定这些口径；候选查询已纳入 `scripts/performance/compare-core-performance.mjs` 与 Windows CI 门禁。

**验证：**性能套件 16 项通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过。以 `45c31c5` 为基线：1x（1 万 works、1 万 runs、5 万 settings、5 千 candidates）各 30 次，所有门禁通过；Dot 定向查询 P95 4.50→0.08ms，`Studio.snapshot()` 62.29→0.63ms，`all.settings` 冷缓存 P95 43.15→45.33ms（低于 20% 回归门槛）。10x（10 万/10 万/50 万/5 万）各 5 次预检也全部通过；Dot 定向 P95 69.98→0.08ms，snapshot 674.09→0.69ms，settings 全量解析 428.35→412.29ms。对比报告及源数据位于 `../rainfall-studio-build/perf-dot-gate-cold-20261201/`。

**验证边界与后续：**10x 仅 5 次样本，不代替 CI 设定的 30 次；未触发 GitHub Actions。以上只测合成 Core/Repository，不是 Electron 页面或实际用户库延迟。全量 settings 和 Dot manifest 历史仍有其他调用需要继续按域拆分。回退时恢复原有 benchmark 探针和 comparator 项即可，不需要改数据库或作品数据。

## 2026-12-01 P2 业务设置按范围读取续轮

**原因：**快照减载和 Dot 专项后，源码仍有多个业务热路径通过 `repo.all('settings')` 解析整表，再按 key 前缀、计划/运行/作品 ID 过滤。即使结果很少，CPU 与 JSON 解析仍随无关历史记录增长；计划、TME、封面、目录任务、身份、发布和收件箱流程更适合沿用已有前缀/ID 索引。

**改动范围：**将目录任务、番茄计划/任务、专辑/封面队列、身份、Plan Center 所有权/模型/素材、歌词版本、provider 文本、production flow、TME AI 准备/提交、DOT 投递、实时歌词、发布授权及 Studio 文本配置等读取改为按前缀或关联 ID 查询。封面任务/阶段诊断还改为只读目标 run/item；终态阶段明细继续从 scoped CenterStore 读取，避免丢失历史尝试。TME 观察写入的证据去重增加 `settings_tme_observation_evidence_idx`，按证据哈希直接读取唯一命名空间中的候选记录。测试用精简 adapter 保留显式兼容分支，生产 Repository 优先走索引查询。回归用例增加了 4,000 条无关 settings 的合成样本，并断言身份和文本配置读取不调用全表读取。

**影响：**保留既有 key、数据结构、排序、归档和恢复语义；没有数据库迁移、数据删除或作品库改写。结构上减少无关 JSON 解析，但本轮未对这些具体 Repository 路径单独采集毫秒基准，不声称已有可量化的页面加速。

**验证：**`tests/core-performance.test.mjs` 20/20 通过；TME 证据查重回归确认 SQLite 计划命中新增 partial index；账户身份隔离用例 14/14、Plan Center 定向用例 5/5、TME AI scope 11/11 通过。完整 Plan Center 套件仍有 3 项失败：两项是当前工作区调度/unknown reconciliation 语义与测试预期不一致，尚未用干净基线确认是否既有；另有一项隔离 harness 从同级构建目录解析 `offline-only.cjs` 失败，复制 fixture 后定向用例通过。全仓 `tsc --noEmit` 仍被已有 `provider-text.ts`、Fanqie 目录/上传类型诊断及缺失 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 阻断；本轮修改文件无新增诊断。`git diff --check` 通过。

**边界与回退：**测试与临时 bundle 位于源码同级 `../rainfall-studio-build/perf-prefix-20261201/`；只用了合成输入，没有访问正式数据库或启动客户端。未运行生产构建、GitHub CI、Browser/Electron journey 或 Windows 桌面验收。回退时只需恢复相应业务读取的原始全表筛选；新增索引是启动时可重建的 additive index，回退代码可保留该索引，不需回滚任何用户数据。未解决的完整套件失败需先基线比较，再改动调度或未知结果语义。

## 2026-12-01 精确查重与验证阻断收敛

继续将 TME 观察证据查重从扫描 `tme-observation:*` 命名空间改为按 `evidenceKey` 精确读取，并为该键增加可重建的 partial index。另修复类型检查暴露的三处源码问题：作词 Provider 的 `EAI_AGAIN` 处理局部变量遮蔽；番茄目录回收在旧 journal 缺少 `tracks` 时的防护和受保护文件枚举；番茄上传重试使用与适配器契约一致的 locator。DNS 自动重试仍仅限首次请求确认尚未派发的临时错误，不会重放结果未知的外部写操作。

验证：`tests/core-performance.test.mjs` 20/20、DNS 临时失败定向用例 1/1、`tsc --noEmit` 全量通过。番茄定向组合中 37 项通过；native adapter harness 在加载前因缺少生成文件 `output/fanqie-tests/upload.cjs` 退出，尚未验证该文件覆盖的浏览器行为。类型检查恢复依赖时 `pnpm exec` 识别到旧 `node_modules` 为另一包管理器安装，自动把旧包移入 `node_modules/.ignored` 并安装当前 package.json 范围依赖；`package.json` 和 `package-lock.json` 未改，自动生成的 `pnpm-lock.yaml` 已删除。后续复现应从 `package-lock.json` 做干净安装，不把这次临时依赖目录视为发布环境。

影响与回退：新增 SQLite 索引只在打开数据库时建立，不重写用户记录；回退对应代码后可保留此索引。其余修改分别恢复原 Provider 错误分支、目录保护逻辑和原 locator 即可。未访问正式数据目录，未进行生产构建、GitHub CI、Browser/Electron journey 或 Windows 桌面验收。

## 2026-12-01 上传记录历史 units 查询

上传记录原先扫描并解析 `units` 全表，再仅保留 `remoteOutcome=submitted` 且 `receipt.source=user_report` 的条目。现在 Repository 使用这两个条件的 partial index 直接选出候选记录，`readPublicationHistory` 不再通过 `all("units")` 解码无关历史。新增的结构回归以 1,000 条无关 unit 验证命中索引并禁止调用全表读取；上传记录筛选进入长期 Core 基准和 20% P95 回归门禁，旧提交自动走全表解析作为对照。

隔离合成实测均为 30 次采样：1x/10,000 units，P95 6.884→0.122ms；10x/100,000 units，P95 73.442→0.955ms。比较器两档各 12 项检查均通过。Core 性能套件 21/21、性能门禁和 Core benchmark harness 8/8、上传记录 headless 浏览器旅程 3/3 通过；全量 `tsc --noEmit` 通过。报告在 `../rainfall-studio-build/performance-units-gate-20261201/`。

本项只读取合成数据，新增的 partial index 会在数据库打开时构建且不改写 unit 数据。回退时将 `readPublicationHistory` 恢复为 `all("units")`，并移除 Repository 方法、索引和对应门禁探针。其他上传记录来源仍会按各自业务前缀和本地番茄回执目录读取，尚未做同等规模的索引化或基准；GitHub CI、生产构建和实机双端验收仍待执行。

## 2026-12-01 P2/P5 operation 热路径与门禁扩展

**原因：**任务、音乐、TME 与 Production Flow 的恢复/幂等检查仍有多个 `repo.all("operations")` 全历史 JSON 扫描；音乐候选页即使只展示当前草稿，也通过 `music.list` 加载所有音乐操作和候选记录。随着操作历史增长，这些读取会阻塞启动恢复、调度和页面轮询，并让相同查询逐渐变慢。

**改动范围：**`src/core/database.ts` 增加面向派发中 operation、TME job/family、turn unknown、evidence、kind/state、request/draft/attempt/run、作品、歌曲和风险状态的表达式/partial indexes 与窄查询方法；业务侧将 creation、live text、music workflow、Production Flow、daily scheduler、TME prepare/submission、Studio recovery/tick、plan identity、authorized music session 与 unified publication 的恢复、风险、幂等和状态查询改为 scoped reads。备份/恢复保留有意的全量归档读取；`src/core/inbox/headless-host.ts` 状态报告中的数量统计改用 SQLite `COUNT(*)`，不再解析全部候选和 operation 行。`music.list` 改为传入当前 `draftId`，仅返回该草稿的 operation/candidate；无草稿时不再每 2 秒轮询候选。

**影响与风险：**索引是 additive、可重建的，不改写作品或操作记录；旧库首次打开时会创建索引，真实大库的建索引启动耗时仍须实测。`music.list` schema 现在要求草稿 ID，Renderer 活跃草稿行为仍为 2 秒更新；本轮没有更改任何外部平台写入、重试或恢复语义。索引字段和旧数据兼容性由合成回归覆盖，但尚未用真实作品库验证。

**验证：**Core 和 performance suites 共 41 项，40 通过、1 项跳过（Windows 主机拒绝创建文件 symlink）；`tsc --noEmit` 通过。Core regression 包含 operation 历史与当前草稿音乐轮询的全表读取禁止断言。Core 合成门禁在 1x（10,000 operations、1,000 music candidates）和 10x（100,000 operations、10,000 music candidates）各 30 次采样，全组通过。10x P95：operation 按 key 114.824→0.021ms、dispatching 119.380→0.128ms、TME job 查询 108.550→0.067ms、music by draft 115.616→0.031ms、provider risk 118.405→0.041ms、profile risk 109.095→0.061ms；Studio snapshot 710.303→0.534ms，读取行数 900,045→22，载荷 44,576,784→4,566 bytes。完整报告与 synthetic fixture 位于 `../rainfall-studio-build/performance-operations-full-gate-20261201/`。

**未验证：**live-text、Production Flow、TME prepare/submission 服务套件曾在临时合并 bundle 下启动，但 bundle 缺少测试需要的模块导出/运行时配置，结果不计为产品代码通过或失败，需在正式测试入口下复跑。未运行生产构建、GitHub Actions、Browser/Electron journey、Windows 桌面验收或真实数据库建索引测试；权威桌面指针仍不存在。合成基准不代表官网网络等待或用户机器 UI 延迟。

**回退：**回退时先恢复相应业务服务调用的全表兼容路径，再恢复 `music.list` 入参和旧查询行为；新增索引可以保留，由 SQLite 重建，不删除或修改业务数据。不得清理本轮合成报告或触及用户作品库。

## 2026-12-01 P1/P2 旧计划调度 tick 定向读取

**原因：**`Studio.tick()` 每秒执行一次旧计划调度。之前每次 tick 都先读取并 JSON 解析完整 `runs` 表，以构造所有计划的历史日期和活动状态；即使没有计划恰好到期，也会在 Core 的串行队列中占用前台 IPC 时间。运行历史越大，所有页面读写和调度请求越容易被这段无关扫描延迟。

**改动：**先按现有时区解析和 90 秒补偿边界筛选本 tick 内到期的启用旧计划；没有到期计划时不读取 `runs`。只对到期计划调用 `Repository.legacyScheduleRunStatus(planId,date)`，由 `runs(planId,date,slot)` 现有唯一索引检查该日期是否已经有运行记录，并使用新增 `runs_legacy_active_plan_idx` partial index 检查该计划是否存在状态不属于 `succeeded`/`cancelled` 的运行。未知状态仍按活动处理，和旧逻辑保持一致。索引无数据迁移，旧库大表由既有 worker 后台创建；缺索引期间兼容查询仍保持正确。

**涉及文件：**`src/core/studio.ts`、`src/core/database.ts`、`tests/core-performance.test.mjs`、`scripts/performance/benchmark-core-synthetic.mjs`、`scripts/performance/compare-core-performance.mjs`、`tests/performance/core-synthetic-benchmark.test.mjs`、`tests/performance/performance-gate.test.mjs`，以及方案、项目台账和本交接记录。

**验证：**新增合成调度回归使用 10,000 条无关运行历史，禁止 tick 调用 `all("runs")`，覆盖当天已成功、其他日期活动、首次创建、已取消和旧记录缺少状态五种状态，并确认活动查询命中 partial index。Core 和相关性能门禁测试 35/35；全量 `node node_modules/typescript/bin/tsc --noEmit` 通过；隔离 `node scripts/build-desktop.mjs` 完成 Main/preload/Core/Renderer 构建。另按 Windows 门禁流程，以 `45c31c5` 隔离基线与当前候选同机对照，1x/10x 各 30 次、21 个门禁探针均通过。10x `runs.legacy-schedule-status` P95 从基线 60.117ms 降为候选 0.071ms；隔离候选报告位于 `../rainfall-studio-build/perf-legacy-scheduler-20261201/candidate-1x.json`、`candidate-10x.json`，完整对照位于 `../rainfall-studio-build/perf-legacy-scheduler-gate-20261201/`，Desktop 构建位于 `../rainfall-studio-build/perf-desktop-legacy-scheduler-20261201/`。独立 QA 复核未发现阻塞问题。

**影响、未验证与回退：**只改变旧计划调度的历史读取方式；schedule、时区、运行创建和现有运行状态判定保持不变。只写入 SQLite 可重建索引定义，不改作品、运行或配置数据。没有触发 GitHub Actions、真实 Electron 页面旅程、安装包 worker/native module 加载或桌面指针验证；合成结果不能直接代表用户设备的 IPC 延迟。若需回退，恢复原先按计划读取完整 `runs` 历史的分支并移除 `legacyScheduleRunStatus`、partial index 与对应 benchmark/gate 项即可，不需要回滚任何业务数据；索引可留在数据库中。

## 2026-12-01 P5 真实 Electron IPC 合成旅程

**原因：**先前 Browser 性能旅程注入模拟 IPC，不能覆盖 Electron preload、Main RPC、Core utilityProcess 和真实 SQLite 串行队列之间的耗时；离线验收 RPC 白名单也没有计划中心与任务中心所需的只读查询。

**改动：**新增 `scripts/performance/benchmark-electron-journey.mjs`，在带 `rainfall-offline-acceptance-*` 标记的系统临时目录中生成 1,000 条合成计划和 1,000 条合成任务，启动隔离 Desktop build 的 Electron 隐藏窗口，经过真实 preload IPC、Main、Core worker 与 SQLite 加载/翻页/搜索数据。报告 Main/Core RPC 与 Core queue wait 遥测，预算分别为 P95 500ms、300ms、50ms；隐藏窗口点击到 DOM 探测时间只作为信息，不计为用户可见交互门槛。`src/main/bootstrap.ts` 仅在显式 offline acceptance + `--rainfall-perf-headless` 时不显示原生窗口。`src/shared/offline-acceptance.ts` 只为该夹具放行 `planCenter.dashboard`、`planCenter.history`、`publicationTasks.list` 只读 RPC；测试锁定这些允许项并拒绝执行/停止任务等写 RPC。Windows performance workflow 在共享 renderer 旅程后运行该 Electron 旅程并上传 JSON 报告。

**验证：**隔离 Desktop build 位于 `../rainfall-studio-build/performance-electron-journey-20261201/`。真实 Electron、隐藏 Native Renderer、preload IPC、Core utilityProcess 和临时 SQLite 均实际启动；1,000 条计划/任务的表格首屏、分页、搜索及行名断言通过。最终遥测：Main 计划/任务 RPC P95 26.9/28.4ms；Core P95 23.7/26.5ms；Core queue wait P95 0ms；聚合 Main/Core RPC P95 26.9/24.7ms，均低于预算。完整报告为 `../rainfall-studio-build/performance-electron-journey-20261201/final-electron-journey.json`。离线安全测试 3/3 通过；Core/Renderer/performance suite 共 63 项，62 项通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过；全量 `tsc --noEmit` 通过。测试临时目录、构建下临时 package.json 和 node_modules junction 均已清理。没有访问正式库或网络，没有启动可见客户端。

**边界：**隐藏窗口的 UI journey p95 约 3 秒，包含隐藏 Electron 的 frame callback 节流，只作提示，不能代表用户可见的页面响应；此处实测证明真实 Main/Core IPC 和队列遥测正常，不等同于可视交互验收。GitHub Actions 尚未实际运行；`%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在，因此没有读取或更新正式作品库/桌面客户端。未测其他 Core 热点、启动时真实大库索引构建或 50 万量级任务。浏览器可视旅程、CI 和桌面双端验收仍是治理计划退出条件。

**回退：**移除 workflow 中 Electron 旅程步骤和 `scripts/performance/benchmark-electron-journey.mjs`；撤销三项只读离线白名单及其测试；移除 `--rainfall-perf-headless` 窗口隐藏判断。此夹具不修改用户数据、数据库 schema 或持久配置，不需数据回滚。

## 2026-12-01 P1 有界 Core 只读通道

**原因：**Core 的 IPC 请求和周期 tick 共用一个串行执行队列，队列会一直 `await` 当前请求结束。若某个已派发操作正在等待外部 provider/网络结果，后续计划中心/任务中心刷新也会排在它后面，即使这类查询本身是本地只读操作。这是从队列实现确认的结构风险；不据此断言某一次用户卡顿的实际根因。

**改动：**`src/core/request-queue.ts` 增加独立只读通道，最多并行 4 项、最多排队 64 项；超额返回 `CORE_READ_QUEUE_FULL`，所有读取仍计入 Core 请求耗时、排队等待、深度和 trace。`src/core/index.ts` 只将 `planCenter.dashboard`、`planCenter.history`、`publicationTasks.list` 列入白名单，所有变更请求、外部动作和 tick 继续使用串行队列。首次允许的读取仍先在原串行队列初始化/恢复 Plan Center，再开启并发读取，避免首次构造服务与现有写入同时运行。`tests/core-performance.test.mjs` 加入外部等待下读取越过写队列、4 并发/64 排队上限与溢出错误回归。

**验证：**read-lane 定向测试 4/4；全 Core/Renderer/performance suite 共 65 项，64 项通过、1 项因 Windows symlink 主机策略跳过；offline acceptance 3/3；全量 `tsc --noEmit` 通过；隔离 Desktop Main/preload/Core/Renderer build 成功。新 build 上实际 Electron 隐藏窗口 journey 加载 1,000 条计划/任务并验证分页/搜索通过；Main/Core 汇总 RPC P95 27.4/25.1ms、Core queue wait P95 0ms。报告：`../rainfall-studio-build/performance-core-read-lane-electron-20261201.json`。另定向执行 publication-task 顺序测试：失败后继续调度下一计划的测试通过 1 项；两项当前工作区测试仍失败，分别是预期任务态 `action_required` 实际为 `running`，以及 start failure 场景预期 1 条 run 实际 2 条。它们不在本轮 read-lane 修改文件内，需独立对照和处理，不计为性能门禁结果。仅测试合成数据，无网络与正式数据访问。

**影响与未验证：**只读白名单在串行队列中途存在外部异步等待时可以执行；所有 SQL/JSON 工作仍在同一 Core 事件循环同步执行，长 CPU 工作或同步 tick 仍会阻塞读取；4 路并发不意味着 SQLite 写入可以并发。真实 Browser 可视响应、真实账户数据量、GitHub Actions 和安装客户端未验证，首次读请求仍需等到当前串行任务返回。溢出只读请求会明确报错，不会丢失或重复执行。未观察到生产任务真实阻塞，数据仍须通过有效桌面指针采集。

**回退：**从 `src/core/index.ts` 删除三项只读白名单、初始化标志和 `enqueueRead` 分派，统一恢复 `queue.enqueue`；从 `src/core/request-queue.ts` 移除只读队列和并发常量，并移除对应两条队列测试。此项不改数据库 schema、作品、配置、平台副作用或持久数据。

## 2026-12-01 P0 Main 事件循环与内存观测

**动机：**已有观测覆盖 Renderer 长任务、Main RPC、Core 队列、tick 与 SQLite SQL/JSON 耗时，但缺少 Main/Core 自身事件循环停顿、进程内存、SQLite/WAL 体积及 Renderer 查询调度器队列样本。RPC 延迟变高时，过去无法快速区分 Main 同步负载/GC、Core 队列、数据库增长或 Renderer 轮询堆积。

**改动文件：**`src/main/performance-telemetry.ts` 启用 Node `monitorEventLoopDelay`，每 10 秒将最近窗口的最大延迟写入既有性能遥测，每 30 秒写入 Main 进程 RSS 和 heap 使用量；只接受 `main-health` 的固定名称与数值字段。`src/core/index.ts` 在 Core utilityProcess 内、`Studio`/SQLite 初始化之前启用事件循环采样，之后每 10 秒记录 Core 进程事件循环延迟，每 30 秒记录 Core RSS/heap，并以异步 `stat` 读取 Core SQLite 文件及 `-wal` 文件长度；不记录路径或内容。Main 仅接受 Core health 白名单项。`src/renderer/query-scheduler.ts` 以 15 秒低频快照记录活动/排队查询数、自动查询等待数、完成数和跳过数；仅在页面可见时记录，隐藏页不会产生遥测流量。`src/shared/contracts.ts`、`src/renderer/performance-observer.ts` 和 Main allowlist 接入 `scheduler-state` 安全数值字段。`scripts/performance/benchmark-electron-journey.mjs` 汇总 Main/Core event-loop、内存、SQLite/WAL 和 Renderer scheduler 样本。字节字段上限从 10 MB 提高到 8 GiB，确保较大进程内存值不被截断/丢弃；其余行长、队列容量、每日 32 MiB 上限和诊断路径安全校验不变。关闭 Main 遥测时会停止采样并释放 histogram。

**验证：**新增 collector/汇总器测试验证定时事件循环、内存、scheduler-state 安全字段、拒绝未知名称，以及 Main/Core/WAL 大字节数的准确保留。`node --test tests/renderer-query-scheduler.test.mjs tests/performance/*.test.mjs` 共 34 项，33 项通过、1 项因 Windows 主机策略不允许文件 symlink 跳过；`node node_modules/typescript/bin/tsc --noEmit` 通过；隔离 Desktop Main/preload/Core/Renderer 构建位于 `../rainfall-studio-build/performance-scheduler-health-20261201/`；CRLF 感知 `git diff --check` 通过。真实 Electron hidden journey 使用 1,000 条合成计划和任务验证分页/搜索，并采到 Main/Core RPC P95 27.5/25.4ms、Core queue wait P95 0ms。5 个 event-loop 样本 P95 为 Main 54.3ms、Core 50ms；RSS P95 约 238/143MB，heap 约 62/27MB；Core SQLite/WAL 文件长度为 2,277,376/98,912 bytes。报告：`../rainfall-studio-build/performance-scheduler-health-20261201/electron-health-journey.json`。Renderer scheduler 样本为 0，因为 Electron 窗口按约定隐藏运行，不能据此评价可见页面调度体验。

**影响、限制与后续：**仅增加本机脱敏诊断行；文件长度仅反映 Core SQLite/WAL 字节数，不读取数据库内容。Renderer scheduler 仅聚合运行数、队列数和完成/跳过计数，不采集 query key、参数或用户内容。延迟峰值可能受 GC/系统调度影响，需与 RPC/Core/Renderer 样本按时间关联，不能单独据此判定根因。当前真实 Electron journey 是 hidden window，只有 5 个 event-loop 窗口、RSS/heap 与 DB/WAL 各 1 个；P95 结果只作为本机趋势探针，不设绝对预算。scheduler 样本为 0，需通过 headless Chromium 可见文档状态旅程或获授权的原生验收采集；隐藏窗口 UI 计时不代表用户可见交互。尚未读取真实用户会话数据。性能日志由既有异步写入、单日容量限制和 7 天清理管理。未触发 GitHub Actions、未验收真实桌面指针或客户端；未访问作品库。

**回退：**从 `PerformanceTelemetry` 移除 `monitorEventLoopDelay`、health timer、Main/Core health 白名单及 8 GiB bytes 上限变更；从 Core worker 移除 health timer/histogram；从 Renderer query scheduler、observer 和遥测契约移除 scheduler-state 采样；删除 Electron 报告汇总与新增测试。JSONL 既有行兼容，无数据库迁移，也不需要回滚用户数据。

## 2026-12-01 P2/P3/P5 查询热点与双端合成旅程续轮

**改动原因：**在已有首页快照/调度优化后，旧版任务人工完成与恢复逻辑还会对 `runs`、`steps`、`exceptions`、`completions` 做全表 JSON 读取。1x/10x 实际 Core Repository schema 基准显示，这类单记录操作随历史条数线性变慢；另外，首次总览跳转因首页也使用 lazy chunk 多出一次 renderer 请求。

**改动文件：**`src/core/database.ts` 增加可重建的 steps/run、exception/entity-code-scope、completion/work-plan 索引；`src/core/studio.ts` 为首次 run、work run 列表、run steps、exception scope 和 work/plan completion 增加 scoped Repository 查询并迁移旧恢复调用。`tests/core-performance.test.mjs` 禁止这几个路径全表读。`scripts/performance/benchmark-core-synthetic.mjs`、`compare-core-performance.mjs`、synthetic/gate tests 增加六个历史读取探针。`src/renderer/main.tsx` 同步导入首页 Overview，其余大页面仍按需加载。`scripts/performance/benchmark-renderer-journey.mjs` 的 fake snapshot 加入旧版 Overview 所需 `series`/`exceptions`；`benchmark-renderer-bundle.mjs` 接收 source root，并把依赖 alias 到同一当前安装树；`.github/workflows/performance-regression.yml` 明确 base/candidate roots。

**验证：**隔离 HEAD `45c31c5` 与候选以 1x/10x 各 30 次同机 Core 合成对照，Core comparator 均通过。10x snapshot P95 877.832→2.553ms；Repository rows 1,200,047→22，payload 69,612,309→4,546 bytes，read calls 62→27。runs/work、steps/run、exceptions/scope 与 completion/work-plan 定向读取 P95 均明显低于全表 fallback。无头 Chromium 1,000 计划/任务 fake IPC journey 相对基线通过：初始总览 166.6→159.5ms，计划中心 P95 4,663.4→413.4ms，任务中心 P95 4,807.4→354.9ms，搜索 P95 25.2/54.3→8.6/8.2ms；分页与翻页通过。Renderer bundle 门禁通过：入口 892,116→279,620 bytes（gzip 269,735→89,246），CSS 90,305→70,546 bytes，28 个 JS chunk，最大异步块 146,777 bytes。最终隔离 Desktop Main/preload/Core/Renderer build 及 Electron hidden journey 通过；1,000 条计划/任务 Main/Core RPC P95 为 28.2/26.0ms，Core queue wait 0ms。性能/Core/Renderer tests 共 71 项，70 通过、1 项因宿主禁止创建文件 symlink 跳过；全量 `tsc --noEmit` 通过。报告及隔离构建位于 `../rainfall-studio-build/performance-governance-20261201/`。

**限制：**10x 稳态合成仍测得全量设置读取 P95 约 350ms；它用于备份/兼容等维护路径，须继续确认没有重新进入交互快照。无头 Chromium 使用 fake IPC，不测 Main/Core 数据、磁盘作品或真实网络。Electron journey 窗口隐藏；其 UI frame 时间受 throttle，Renderer scheduler 样本为 0，仅 RPC/队列指标有效。Windows workflow 仍未触发 GitHub Actions。当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 缺失，因此没有猜测或打开用户数据路径，也未启动或替换客户端。

**回退：**恢复 `src/core/studio.ts` 中旧全表读逻辑并移除本轮新增 scoped 查询和索引；恢复 `src/renderer/main.tsx` 的 `React.lazy(Overview)`；benchmark/CI harness 若回退，需同时撤回 snapshot 夹具字段与 base/candidate `source-root` alias。数据库索引为非唯一、可重建 additive schema，不修改现有作品或执行记录；仅对本轮生成的同级 build 目录报告/隔离 checkout 做清理。

## 2026-12-01 P2 收件箱评估与工作流账本定向读取

**原因：**继续追踪高频 AI 作词收件箱和音乐工作流时发现，导入一首歌为了幂等与修订分配读取全体 text candidate，计划每次评估 tick 也筛全体候选；歌曲准备时评估查重、预算使用量和用量校验还会解析全部 evaluations/workflow ledger。上述成本随历史累积而增长，并会重复执行在交互和计划推进路径上。

**改动文件：**`src/core/database.ts` 增加 inbox item key、频道/外部作品、待评估艺人、评估草稿/配对哈希，以及 workflow ledger 操作 ID、日期/单位、预算范围的可重建索引与定向读取方法。`src/core/inbox/service.ts` 的候选幂等及修订读取按 item/channel/外部作品限定；`src/core/production-flow.ts` 的评估 tick 限定当前艺人待评估候选，预算聚合限定 budget/date/unit；`src/core/workflow/music.ts` 的评估去重和账本校验只读取当前草稿、操作、日期/单位或预算范围。旧有预算行没有 `budgetScope` 时仍按 `planId` 兼容匹配。回执含义、评分策略、预算值和历史数据未改写。

**验证：**新增 regression 禁止收件箱导入、评估 tick、音乐准备在无关历史增长时调用 `all(textCandidates/evaluations/workflowLedger)`；测试合成夹具含 1,000 条候选、2,000 条 inbox 历史、1,000 条评估/账本历史。Plan Dot 套件 36/36、Production Flow 56/56、workflow music 集成 21/21、Core synthetic benchmark tests 8/8 通过。以隔离 HEAD `45c31c5` 对照当前候选，1x（10,000 runs/works、50,000 settings、5,000 text candidates、10,000 evaluations/ledger）各 30 次，性能比较器 41 项全通过。定向查询 P95：收件箱待评估 6.173→0.047ms、item key 8.555→0.021ms、频道/外部作品 8.164→0.150ms、评估去重 9.265→0.025ms、账本按操作 10.713→0.048ms、日期/单位 11.280→0.024ms、预算范围 11.153→0.032ms。snapshot P95 105.257→1.422ms，读取行数 120,047→22，序列化载荷 6,886,268→4,544 bytes。另完成 10x 五次样本预检（100,000 text candidates/evaluations/ledger、500,000 settings、约 571 MB SQLite）：7 个热点的基线 P95 91.457–141.745ms、候选 0.030–0.088ms；snapshot 1,195.8→4.341ms，Repository 行数 1,200,047→22，payload 69,612,309→4,546 bytes，41 项均通过。10x 五次只作 smoke，尚不是 CI 30 次正式采样。1x 报告 `../rainfall-studio-build/performance-governance-20261201/baseline-core-hotpaths-1x-final.json`、`candidate-core-hotpaths-1x-final.json`、`comparison-core-hotpaths-1x-final.json`；10x 报告在同目录 `*-core-hotpaths-10x-smoke.json`。20 次预跑曾让设置前缀探针以 0.033ms 超门槛；未调整门槛，重跑 CI 同档 30 次后通过。

**边界与未验证：**全量 `tsc --noEmit` 当前仍报 6 条既有 Fanqie `FanqieDirectoryTraceDetails` 字段诊断，均不在本轮文件；本轮未完成完整 Desktop build、Browser/Electron journey、GitHub Actions 实跑、生产库测量或真实可视客户端验收。`verified-desktop.json` 仍缺失，因此未解析或访问真实 dataRoot，也未启动/更新客户端。以上 P95 是隔离 SQLite 合成基准，不代表模型调用、官网网络、真实数据库或 GUI 全链路耗时。

**风险与回退：**新建索引为 additive、可重建；大表索引沿用旧库后台迁移与迁移期无索引兼容 SQL，迁移未完成时首次读取可能仍较慢。要回退业务代码，可在 `inbox/service.ts`、`production-flow.ts`、`workflow/music.ts` 恢复原全表筛选，删除本轮数据库 helper/index 声明和相应禁止全表读取回归；保留已建索引安全且无需数据回滚。只删除本轮 sibling build 报告/隔离 worktree 前，需先核对它们仍位于明确的 `rainfall-studio-build` 子目录并确认无在用进程；不得清理任何用户数据或桌面指针目标。

## 2026-12-01 P2 收件箱候选分页与轮询减载

**原因：**收件箱候选列表每 5 秒从 Core 读取全部 `textCandidates`、全部 `drafts`，再将结果经 IPC 传给 Renderer 过滤；候选历史越长，查询、JSON 解析、IPC payload 和渲染数据都持续增长。

**改动：**`src/core/database.ts` 增加当前版本分页索引与 `textCandidatesPage`，用 rowid 游标每页至多读取 50 条候选，并在同一查询中关联所需 draft。`src/shared/schemas.ts` 扩展 `inbox.listCandidates` 参数；`src/core/studio.ts` 返回分页数据；`src/renderer/components/TextCandidates.tsx` 在 Core 侧应用当前/全部版本与歌名/外部 ID 筛选，提供加载更多。5 秒轮询只更新状态，不再重新读取候选页；`inbox.status` 的 `includeHistory:false` 路径跳过 bridge/receiver 的历史行解析，Renderer 保留初次装载的历史条目并更新状态和错误字段。静态路由审计发现 `TextCandidates.tsx` 当前没有被任何 Renderer 页面引用，组件行为没有进入可见页面。

**验证：**新增 Core 回归验证当前/历史版本筛选、游标顺序、draft 标题搜索及每页上限；另验证轻量状态轮询不会调用 delivery history 查询。Core 性能、合成基准和性能门禁 43/43 通过。隔离 1x、30 样本：首页页 P95 0.246ms、旧版全量候选/草稿对照 9.163ms；隔离 10x、5 样本：0.165ms 对 86.219ms，仍返回 50 条并正确标记下一页。新查询增加 50ms 绝对 P95 门槛。报告：`../rainfall-studio-build/performance-governance-20261201/core-inbox-candidates-1x-30.json`、`core-inbox-candidates-10x-smoke.json`。`git diff --check` 通过。

**影响、未验证事项：**只改变本地候选 API/组件代码，不改写候选、评分、作品或回执；因组件未接入页面，不能宣称实际用户页面已提速。标题包含搜索在极大历史下仍使用 SQLite substring predicate，扫描耗时待进一步压测；10x 为 5 次 smoke，不是正式 30 次门禁。随后已补齐执行 trace 类型/字段净化，全仓类型检查和 Desktop build 已通过；无头 Chromium 与隐藏 Electron 的计划/任务旅程通过，但它们未渲染收件箱组件，也不构成真实可视桌面验收。GitHub Actions 和真实 dataRoot 仍未验证；桌面指针仍不存在。

**回退：**恢复 `inbox.listCandidates` 空参数和 `Studio` 全表读取，移除分页 Repository 方法与索引、Renderer 分页/过滤逻辑；将 `inbox.status` 恢复为完整历史刷新。索引只影响数据库查询计划、可由 SQLite 重建，无业务数据回滚需求。保留本轮同级构建目录中的基准报告。

## 2026-12-01 补充：恢复全仓类型检查

**原因与改动：**上一轮全仓 `tsc --noEmit` 被番茄执行 trace 新增诊断字段的类型声明阻断。`src/main/fanqie/directory-run.ts` 已记录待核对歌曲、剩余排队数量、其他歌曲继续及用户确认状态，但 `FanqieDirectoryTraceDetails` 未声明这些字段。为解除完整构建阻塞，`src/main/fanqie/directory-trace.ts` 补齐安全类型、允许的布尔/计数字段，并把待核对歌名限制为最多 200 条、每条 80 字且剔除控制字符；不允许的诊断字段仍被丢弃。`tests/performance/fanqie-trace-async.test.mjs` 覆盖序号、白名单、截断和未知字段不落盘。

**验证与影响：**完整 `tsc --noEmit` 通过；Core、Renderer 调度与性能回归共 66 项通过、1 项因 Windows 策略禁止创建文件 symlink 跳过；trace 定向回归 1/1 通过。随后以 `scripts/build-desktop.mjs` 成功构建到 `../rainfall-studio-build/performance-inbox-candidates-final-20261201/`。同一候选构建的无头 Chromium 合成旅程通过：1,000 计划/任务，首页 158.6ms、计划中心 P95 429.3ms、任务中心 P95 370.3ms、搜索 P95 10.7/16.4ms。隐藏 Electron journey 通过：Main/Core 聚合 RPC P95 42.3/38.9ms、Core queue wait P95 0ms。该 Browser/Electron journey 验收的是计划/任务页面，不包含收件箱页面；Electron UI 时间受隐藏窗口 frame throttle，不作可视体验指标。该修复仅影响本地脱敏 JSONL 诊断，不触碰歌曲、作品库、数据库或平台提交。

**回退：**若撤销目录执行流程中的这些新增诊断字段，可同步移除本节新增的 trace 字段、净化逻辑和测试断言；不要单独删类型声明而留下调用处的 TypeScript 错误。

## 2026-12-01 P3 Renderer 自动查询失败退避

**原因：**统一调度器已限制 Renderer 只读并发、合并相同查询和优先处理手动操作，但失败的定时读取仍可能跟随组件轮询周期反复重试；若 Main/Core 暂时不可用或返回错误，会制造重复 IPC 和错误日志，也会占用有限的只读槽位。

**改动：**`src/renderer/query-scheduler.ts` 为自动查询结果增加按 query key 维护的指数退避，默认从 2 秒开始、上限 60 秒；同一个 key 的手动/交互读取不受退避限制，读取成功后清空失败计数。错误响应只缓存失败次数与下次重试时间，不存查询输入或结果；结果 map 限制为最多 512 项并淘汰最旧项。通过调度顺序号避免早先发出的慢请求在较新的请求之后完成时覆盖较新退避状态。被取消的请求不累积失败次数。

**验证：**新增确定性调度器回归覆盖逐次加倍、手动读取绕过退避及成功清除退避；`tests/renderer-query-scheduler.test.mjs` 9/9 通过。Core 性能、Renderer 与性能门禁汇总 70 项中 69 项通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过；无失败。全量 `tsc --noEmit` 通过，隔离 Desktop build 位于 `../rainfall-studio-build/performance-query-backoff-20261201/`。1,000 条合成计划/任务 Chromium 旅程：总览 183ms、计划/任务中心 P95 412.3/366.9ms、搜索 P95 12/11.9ms。Electron hidden journey：Main/Core RPC 汇总 P95 44.7/41.6ms、Core queue wait P95 0ms。详细 JSON 为该目录下 `renderer-journey.json` 与 `electron-journey.json`。

**影响与未验证：**页面可见且不在退避期时保持原轮询频率；连续失败后自动轮询最高每分钟一次，用户手动操作仍可立即读取并在成功后恢复定时刷新。Browser journey 使用隔离 fake IPC，Electron journey 使用临时合成库且隐藏原生窗口；隐藏 Electron 的 UI click/DOM 探测约 3 秒受 frame throttling 影响，不作为可视响应证据。没有当前有效 `verified-desktop.json`，未打开客户端、连接真实 dataRoot、读取作品库或更改已安装版本。GitHub Actions 尚未触发。

**回退：**从 `query-scheduler.ts` 移除 `retryBaseMs`、`retryMaxMs`、`now` 调度选项、`outcomes` 与自动查询退避分支，并恢复自动失败后不保留按 key 的重试状态；删除相应两条 scheduler 测试。此改动不写入持久数据，不需数据库回滚。全平台治理继续进行；可视桌面、CI 与有效数据根验收仍是未完成项。
