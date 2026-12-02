# Core 任务历史保留清理分页

## 改动原因

Core 每小时的 7 天保留清理曾在同一个同步 tick 内遍历所有任务运行、每个 run 的执行日志、活动游标和 Plan Center 活动。历史行数增长时，这种维护操作会占住 Core 写队列，拖延计划和任务操作。

## 改动文件

- `src/core/database.ts`：新增固定前缀白名单的 `settingsPageByPrefix`，按 settings 主键 keyset cursor 取有限行；无数据库 schema 或索引变更。
- `src/core/publication-tasks.ts`：清理按 task run、执行日志、Plan Center activity 三类分页，每页最多 50 行；单页操作处于短事务中；移除逐个 run 二次扫描所有执行日志的路径。
- `src/core/publication-task-integration.ts`：每秒最多推进一页，完成后按小时启动下一轮；错误保留游标并延迟 60 秒重试。
- `tests/publication-tasks.test.mjs`：新增 7 天 cutoff、无效时间戳兼容与 Core tick 逐页推进覆盖。
- `tests/performance/publication-task-retention-slice.test.mjs`：新增每类 25,000 条合成历史的分页/主键查询门禁。
- `scripts/performance/README.md`、`docs/project/board.md` 与全平台治理实施计划：记录证据和后续验收。

## 行为与数据边界

保留 7 天边界规则：内嵌 run 日志及 activity cursor 只留有效且不早于 cutoff 的时间戳；执行日志仅删除明确早于 cutoff 的记录（无效时间戳仍保留）；Plan Center activity 删除无效或过期记录。Run 记录、作品、作品回执、配置均不删除。

每个 Core tick 最多读取三页，每页最多 50 项。Core 重启会重置本轮内存 cursor 并从头安全重复；不会影响留存期间的业务记录。单页的失败不会推进游标，延迟重试时不会每秒重复扫描和告警。

## 验证

- `node --test tests/performance/*.test.mjs`：33 项，32 通过，1 项由于 Windows 主机禁止创建文件 symlink 跳过，无失败。
- 新增 publication-task retention 定向用例：2/2 通过。
- `tests/publication-tasks.test.mjs` 全量结果为 34/45 通过、11 失败；失败断言在任务启动/停止及计划状态路径，与本次 retention 改动不同。没有在干净基线检出中复现，因此不将其定性为基线问题；本次两个 retention 用例单独通过。
- 25,000 条/类合成数据的 50 行分页：最新完整性能套件样本 P95 5.40ms；验证 settings 主键查询计划并禁止前缀全扫，低于 100ms 合成门槛。
- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- Desktop Main/preload/Core/Renderer build：通过，产物位于 `../rainfall-studio-build/performance-bounded-retention-20261202/desktop/`。

上述性能结果来自内存 SQLite 合成夹具，不代表真实用户库、磁盘争用或可视界面延迟。没有读取真实作品库、数据目录或运行客户端；没有更新桌面入口、正式数据或发布。GitHub Actions 实际执行和可视双端体验仍待验收。

## 回退

恢复 `tickPublicationTasks` 每小时直接调用旧清理，移除分页状态；将 `pruneLogsBefore` 恢复为原实现；移除 `Repository.settingsPageByPrefix`、两个新增测试及 README 性能说明。没有持久迁移，回退不需要数据库恢复；被清理的仅是旧策略已定义的过期诊断记录。
