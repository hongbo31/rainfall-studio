# RF-032：旧计划首次迁移批量读取与写入

## 原因

十倍 Core 调度门禁最初把 10,000 条生产计划写成尚未归属的旧计划。首次 `studio.tick()` 创建计划中心服务时，同步迁移对每条旧计划重复读取运行和发生记录，90 秒内无法完成首次 tick。独立迁移专项在去掉重复读后仍耗时约 47 秒：2,000 条样本中 8,001 次 `Repository.save` 占了 6.44/6.84 秒。

## 改动

`src/core/plan-center/index.ts` 的 `migrateLegacy()` 先按待迁移计划 ID 批量读取并分组原 `runs`、`steps`、`occurrences`、生产工作流 run/occurrence 历史；保留源顺序、跨计划 step 归属和每条迁移记录的原始历史。迁移仍是一笔事务，原 `plans`、`dailyPlans` 表继续用 Repository 写入。四类 plan-center/settings 行在事务内复用一条 prepared upsert，保持原先的写入次序、值和回退哈希。原主键定向的归属及冲突检查继续使用，新增本轮 owner 集合处理多个来源行共用 `value.id` 的旧库边界。`rollbackMigration()` 的执行记录检查改为一次集合读取，不改变后续逐条哈希核对和回退写入。

新增 `tests/performance/plan-center-migration-bulk.test.mjs`：10,000 条旧计划与历史查询次数、混合旧来源的历史顺序和回退、重复旧 ID、无关损坏计划兼容，共 4 项。

## 验证

隔离库 10,000 条未归属生产计划的迁移从约 47.316 秒降为 1.920 秒；生产运行和发生记录各查 1 次，不读取无关 `runs`/`steps` 表。四项新增测试、原迁移定向 3/3、TypeScript 通过。与调度历史、DOT 冷批、条件诊断合并的聚焦测试 18/18 通过。

修改后的完整源码重新隔离构建，Browser HTTP 与隐藏 Windows Electron 各用四类 10,000 条已归属历史复跑实际 Core tick，均通过：Core 就绪到首 tick 1,263/1,247 毫秒，首 tick 249.38/246.87 毫秒，热态 P95 1.04/0.99 毫秒，最大间隔各 1,015 毫秒，零错误。报告位于源码同级目录 `../rainfall-studio-build/performance-20261208-migration-final-hosts/{browser-10x,electron-10x}.json`。

浏览器预览和 Windows 客户端共用 Core 迁移，两个宿主均在无头/隐藏隔离库复测。正式库、真实旧库升级、可见窗口及托管 CI 尚未验证；当前用户的 `verified-desktop.json` 不存在，未推断或访问生产数据根。

## 回退与后续

如旧库迁移出现归属或回退差异，仅回退 `migrateLegacy()` 的批量分组和复用写入语句、`rollbackMigration()` 的集合检查，并重跑原迁移与四项边界测试。首次迁移仍是单事务，若真实库包含极大历史，需依据只读规模报告再决定是否设计可恢复的分批迁移；本轮没有拆分事务或更新桌面入口。
