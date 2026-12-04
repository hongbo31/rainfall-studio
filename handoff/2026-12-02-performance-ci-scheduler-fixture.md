# 性能 CI scheduler fixture 同步（2026-12-02）

## 原因

执行与 Windows workflow 相同的性能/Core/Renderer 测试命令时，109 项里有 1 项失败：`legacy scheduler never parses run history and only checks due plans by index`。失败是测试替身只实现 `schedulerSnapshot()`，未跟上 `tickPlanCenter()` 新增的 `synchronizationSnapshot(runIds)` 调用；生产 service 已实现该方法。测试在 `Studio.tick()` 中以 `service.synchronizationSnapshot is not a function` 结束。

## 改动

在 `tests/core-performance.test.mjs` 的 legacy scheduler fixture 中增加返回空同步快照的 `synchronizationSnapshot` 方法。该测试场景没有活动 Plan Center run，因此空的 runs/items/stageAttempts 与 fixture 意图一致；保留原有“不解析全部 runs、只对到期计划做索引检查”断言。

## 验证

- 原失败用例修复前复现；针对该用例复跑为 1/1 通过。
- 与 Windows CI 相同的命令 `node --test tests/performance/*.test.mjs tests/core-performance.test.mjs tests/renderer-query-scheduler.test.mjs tests/snapshot-refresh.test.mjs` 复跑后 109 项中 108 通过、1 项因主机策略拒绝创建文件 symlink 跳过、0 失败。
- 本轮未运行 GitHub Actions。桌面指针 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 当前不存在；未打开真实 dataRoot、客户端或窗口。

## 影响与回退

仅测试夹具变化，不影响生产逻辑、用户数据、客户端版本或性能门禁阈值。若测试契约变化，可按当前 `tickPlanCenter()` 参数同步更新 fixture；不能为通过测试移除或短路生产 `synchronizationSnapshot()` 逻辑。
