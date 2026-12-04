# 活动计划和封面收件箱定向读取（2026-12-02）

## 原因与改动

计划的调度入口已经能按活动 run 取数，但封面和归档阶段进入事务后会再次调用 `PlanCenterService.list()`。等待封面时，每次推进都会重新解析其它 run、歌曲和阶段历史。停止命令、重试和 AI 作词续跑也有同类调用。Main 每两秒轮询封面生成任务时会读完整计划历史及封面收件箱，按作品显示封面状态和本地收件扫描也会查找已结束的请求。

- `src/core/plan-center-integration.ts`、`src/core/plan-center/index.ts`、`src/core/creation-tasks.ts` 用当前 run、歌曲和阶段 ID 读取局部状态。停止流程按 run 读取有关歌曲和阶段，等待状态与归档重试仍在事务内复核。
- `src/core/plan-workflow.ts` 从当前作词阶段 ID 取得已提交的作词任务，重试时只读当前歌曲的先前尝试。使用既有索引并保留原尝试顺序。
- `src/core/cover-inbox.ts`、`src/core/database.ts` 为待处理封面和按作品读取增设部分索引。取任务、接收文件和重试时按作品、歌曲与执行核对归属。无参历史读取和重启后核对不确定结果沿用现有入口。大旧库后台建索引时用既有兼容查询。
- `tests/core-performance.test.mjs`、`tests/plan-workflow-refactor.test.mjs`、`tests/zhipu-cover.test.mjs` 覆盖本地归档、等待封面、停止、重试、作词恢复和封面授权。性能工作流加入作词和封面重试的定向门禁。

## 验证

- 合成库包含 10,000 个已停止 run、10,000 首无关歌曲及 10,000 条历史尝试。Core 30 次本地调度的 P95 从 1,923.12ms 降至 10.85ms，整个用例中的计划历史前缀读取从 477 次降至 0。候选扩展夹具另有 10,000 条已接收封面，封面任务轮询和文件扫描均走待处理索引。缺少两个新索引时也能读取相同结果。
- 工作流同口径性能测试通过 128 项，1 项因 Windows 文件 symlink 策略跳过。作词与封面重试门禁 4/4，独立封面 API 测试 8/8。TypeScript 检查和隔离 Desktop Main、preload、Core、Renderer 构建通过。
- 同一性能集合中的调度探针使用 1 秒 tick，首次派发 1.6ms，覆盖完成、失败、停止和阻塞四种结果。计划间隔最大 2,017.2ms，低于合成用例的 3,000ms 门限。
- 新构建的 10 倍无头 Chromium 与隐藏 Electron 旅程均通过绝对预算。Chromium 计划、任务中心首访 421.8ms、360.7ms，热态 P95 分别为 115.8ms、120.3ms。Electron 真实 IPC 的 Main、Core P95 为 25.4ms、24.9ms，排队 P95 为 0ms。Chromium 与此前 10 倍报告的比较通过。Electron 与此前同档报告比较时，任务列表显示和发布历史冷读超出相对预算，保留 `electron-10x-unique-comparison.json` 及同机即时对照。
- 三个扩展业务套件共 78 项，本轮候选仍有 26 项失败。用隔离源码副本仅撤销本轮六个运行时文件的对应改动，再以同一测试执行，复现了相同的 26 项既存失败。对照另外触发了新加的作词全量读取断言。失败涉及既有 A/B 封面约定、部分作词恢复、浏览器音乐和发布夹具，未纳入通过结论。报告位于源码同级的 `rainfall-studio-build/performance-governance-active-stage-scope`。

### Electron 列表行计时

同机即时对照中，旧任务列表行探测从 3.6ms 变成 26.9ms，任务中心同时核对标题和整页行数的 P95 从 334.1ms 变成 329.7ms。旧行探测在等待标题后才启动，若标题检查先耗掉行的等待时间，剩余行探测就会偏低。两个时长可以在总耗时相近时反向变化。

`scripts/performance/benchmark-electron-journey.mjs` 现在从导航点击开始计时，同时等待标题和目标行数。两种证据仍都需要到齐。`scripts/performance/compare-electron-journey.mjs` 通过报告中的 `rowsProbeMeasurement` 识别口径。旧报告仍能比较总耗时、搜索、展开和 IPC 等指标，两项旧行探测只用新报告的绝对预算校验。新口径的配对报告继续执行相对门槛。

计时比较器 20/20 通过。同机 10 倍 Electron 前后构建均过绝对预算且配对 31/31。计划中心行探测 P95 为 370.6→404.8ms，任务中心为 350.1→350.0ms。对照文件为 `electron-10x-unique-rows-comparison.json`。这组测量使用隐藏原生窗口和合成数据。

## 验证边界与回退

浏览器与 Windows 客户端共享 Core。以上阶段测试在本机隔离合成库执行。生产 dataRoot、已安装客户端的可视交互、真实付费平台和 GitHub Actions 仍待验证。已定位的后续候选包括音乐执行器两秒一次的任务发现读取，以及配置中心折叠引导的独立刷新。

回退时只还原以上文件的本轮差异及新增计时的比较器测试、台账、总计划和交接条目。索引属于可再建结构，旧版本可忽略，回退无需迁移或删除正式作品与记录。
