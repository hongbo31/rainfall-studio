# Core 调度器只读取启用计划和任务（2026-12-02）

## 原因

10x Electron 合成库有 10,000 个 legacy `plans` 与 10,000 个 publication task definitions，均为停用状态。Core 每秒执行 `Studio.tick()`，之前仍调用 `repo.all("plans")` 并让 `PublicationTaskService.tick()` 调用 `settingsByPrefix()`，从全表解析/JSON.parse 后才筛选启用项。端到端 Core tick P95 连续两轮为 57.4–59.2ms，超过 50ms 门槛。

另发现此前 hidden Electron Renderer 的 Playwright 帧等待被后台节流污染：route/列表探测落在约 1–3 秒。基准现在只在离线 fixture 对隐藏窗口调用 `setBackgroundThrottling(false)`，仍断言没有可见原生窗口；DOM ready 以固定 20ms polling 观察，路由按钮使用 DOM `click()` 事件派发，因此数值表示合成事件到 DOM ready，不是鼠标/键盘手感或可视验收。

## 改动与影响

- `src/core/database.ts` 增加 `plans_legacy_enabled_schedule_idx` 和 `settings_publication_task_definition_enabled_idx` 两个 enabled-only partial index，并提供 `enabledLegacySchedulePlans()`、`enabledPublicationTaskDefinitions()` 有界读取及 Core query telemetry。
- `src/core/studio.ts` 的 legacy daily schedule 只遍历索引选出的 enabled plans。
- `src/core/publication-tasks.ts` 的 scheduler tick 只遍历 enabled 且未删除的 task definitions。用户设置与任务执行语义不变。
- 大型旧库的 SQLite 索引继续走既有 deferred-index migration；索引构建期间 `prepare()` 剥除 `INDEXED BY`，退化为兼容筛选查询，记录本身不迁移或改写。
- Electron offline benchmark 加入 foreground-throttle profile 标记与页面交互门禁。旧基线无此标记时，仍比较已有 IPC/DB 指标、跳过不等价 UI 指标，并显式列出缺失 profile。

## 验证

- 10k legacy plans / 1 enabled，partial index query P95：0.04ms；10k task definitions / 1 enabled：0.04ms。两项均覆盖 `EXPLAIN QUERY PLAN`、未完成索引时兼容 fallback 与 30 次采样。
- 两个专项 + Electron gate 测试：21/21 通过。
- workflow-equivalent performance/Core/Renderer suite：119 项，118 通过、1 项因 Windows symlink 主机策略跳过、0 失败；完整日志 `../rainfall-studio-build/performance-governance-scheduler-index-20261202/workflow-equivalent-tests.log`。
- `node node_modules/typescript/bin/tsc --noEmit` 通过；隔离 Desktop Main/preload/Core/Renderer build 通过。
- 新 build 的 Electron 1x/10x、repeated/unique 四档均通过绝对预算。10x Core tick P95：repeated 3.3ms（复跑 6.8ms）、unique 3.2ms；1x repeated/unique 5.4/6.0ms。计划/任务中心 route-ready P95 约 333–588ms，搜索约 59–400ms，task progress 展开 14–23ms。
- 同 10x repeated/unique 旧候选配对比较各 21/21 通过。一次 repeated 运行因计划页 RPC 抖动（Main/Core 250.4/250ms）比较失败，保留失败报告；相同 profile 复跑为 61.4/低于门槛并通过，不能据单次失败认定稳定回归。
- 报告位于 `../rainfall-studio-build/performance-governance-full-suite-20261202/`，`electron-indexed-schedulers-*` 前缀。旧报告缺 Renderer 测量 profile，UI 交互只能 absolute-only；目前候选可测但尚没有同 profile 历史相对基线。

## 未验证范围

未找到当前用户的 `verified-desktop.json`，没有读取正式 dataRoot / 作品库，没有打开可见窗口，没有切换桌面入口，也没有触发 GitHub Actions。隐藏 Electron 跑数是临时合成数据库且用 DOM event dispatch，不代表物理鼠标、实际屏幕帧率或已安装客户端体验。新索引在真实大库运行时的后台构建资源影响待独立 Windows 用户库验证。

## 回退

如 scheduler 行为异常，将 `Studio.tick()` 恢复为 `this.all("plans")` 筛选，并把 publication task tick 恢复为 `definitions().filter(row => row.enabled && !row.deleted)`；删除两种 query helper 和对应 index DDL。移除 `INDEXED BY` 查询即可，不需要修改、转换或清理用户数据库行。基准改动可独立回退：恢复原隐藏 Electron frame-click 解释并撤去新 Renderer 指标，但这会重新产生不可靠 hidden-frame 数值。
