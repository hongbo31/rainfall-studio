# Plan Center 执行启动历史查询优化（2026-12-02）

## 原因

路径审计发现，点击 Plan Center “立即执行”后，Core 在事务内用 `settingsByPrefix('plan-center:run:')` 遍历全部历史 run 查找 `requestId` 幂等记录；创建运行时又读取所有历史 stage、publish、album 记录，再筛选当前计划的活动记录。历史增长会增加本地 JSON 读取和解析量，直接延长启动操作。此前 10x Core 基准里慢的 `settingsByPrefix.target` 是合成对照探针，不是线上调用根因；本轮根据真实调用路径确认并修复了上述 Plan Center 热点。

## 改动

- `src/core/database.ts`：为非空 Plan Center `requestId` 添加可重建、非唯一部分索引；提供按 requestId 精确读取和按 planId 查询活动 run 的方法，并沿用 Repository 查询遥测。
- `src/core/plan-center/storage.ts`：提供上述索引读取封装。
- `src/core/plan-center/index.ts`：执行幂等检查改为 requestId 查询；活动检查、创建、删除只读当前计划的活动 run，并仅加载这些 run 关联的 stage/publish/album 活动记录。
- `tests/performance/plan-center-run-start-hotpath.test.mjs`：加入 12,000 条历史 run 和 36,000 条关联记录的合成回归；验证索引查询计划、幂等性、同计划活动 run 冲突以及 blocked 删除语义，并禁止回退到全历史前缀读取。
- `tests/plan-center.test.mjs`：索引迁移重建用例先等待后台迁移完成；阶段读取范围用 Repository 的定向索引方法验证，避免继续监测已退出热路径的全前缀 API。

索引是 additive schema change，保留旧记录和既有业务状态；大 settings 表仍通过现有后台索引迁移构建。索引就绪前，Repository 的 `prepare()` 会移除尚未创建的 `INDEXED BY` 提示，查询保持正确但可能暂时走兼容扫描。

## 验证结果

- 专项合成热路径回归：1/1 通过。12,000 条历史 run 加 36,000 条关联记录时，启动路径约 4.6ms；requestId 查询 P95 约 0.03–0.05ms，按计划活动 run 查询 P95 约 0.04–0.05ms。
- `tests/performance/*.test.mjs`：33 通过、0 失败、1 项因 Windows 主机策略拒绝文件 symlink 而跳过。
- `tsc --noEmit`：通过。
- 隔离 Desktop build：通过，输出 `../rainfall-studio-build/performance-plan-center-run-start-20261202/desktop`，未启动应用。
- Chromium 合成旅程（1,000 条计划/任务）：ready P95 409.5/352.6ms，搜索 P95 8.2/9.5ms，旅程通过。报告 `../rainfall-studio-build/performance-governance-audit-20261202/plan-start-renderer-journey.json`。
- 隐藏 Electron 合成旅程：Main RPC P95 58.4ms、Core RPC P95 55.5ms、Core queue wait P95 0.1ms，旅程通过。报告 `../rainfall-studio-build/performance-governance-audit-20261202/plan-start-electron-journey.json`。窗口隐藏导致的 click/frame 约 2 秒只作诊断，不代表可视客户端体验。

另运行了完整 `tests/plan-center*.test.mjs` 隔离集成套件：31 项中 29 通过、2 失败。修正测试迁移等待与索引读取观测后，剩余失败是“任务持有运行时仍应创建独立计划 occurrence”的断言，以及恢复重试时返回 `RECONCILE_REQUIRED` 的断言；尚未与干净基线对照，不能归因于本轮。本轮专项测试及所有性能测试仍通过，但完整 Plan Center 集成套件目前不是全绿，需单独查明这两项预期与实现的差异。

## 影响与未验证

执行入口的历史读取量由全局扫描改为索引定位及当前计划关联记录读取，状态规则和 requestId 幂等行为由专项合成回归覆盖。未读取或修改正式作品库、账号库、配置或桌面交付指针；未启动可见客户端、未触发 GitHub Actions。`verified-desktop.json` 缺失，真实用户库的异步索引迁移时间、可视 Browser/Electron 响应和 Windows 桌面体验尚未验证。

## 回退方法

如回退，只还原本轮在 `database.ts` 中增加的 requestId 查询/索引、`CenterStore` 两个定向方法，以及 `PlanCenterService` 的对应调用；移除专项合成测试。已有 settings 数据无需迁移或删除。SQLite 中可能留下的 additive index 可保留，不影响旧代码；只有在备份后的隔离库中才执行 `DROP INDEX settings_plan_center_run_request_idx` 验证清理。
