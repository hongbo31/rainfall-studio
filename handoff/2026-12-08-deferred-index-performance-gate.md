# 延迟索引性能门禁清理竞态（2026-12-08）

## 原因与改动

全平台性能回归的 321 项中，`lyric-version-scope` 在 Windows 清理隔离临时库时出现 `EPERM`。用例已收到延迟索引线程的 `ready` 消息，但该消息早于线程退出和 SQLite 句柄关闭；歌曲版本读取和追加断言本身通过。

`tests/performance/lyric-version-scope.test.mjs` 在末尾断言后调用 `waitForDeferredIndexMigration()`，再关闭库并清理测试目录。只调整测试资源生命周期，不改生产数据库或业务路径。

## 验证

- 修复前全套：319 通过、1 失败、1 跳过；唯一失败为该用例的临时目录 `EPERM`。记录：`../rainfall-studio-build/performance-current-recheck-20261208/performance-suite.log`。
- 修复后单项连续两次：每次 2/2 通过。记录：`../rainfall-studio-build/performance-current-recheck-20261208/lyric-version-recheck-{1,2}.log`。
- 修复后全套重跑：321 项中 320 通过、0 失败、1 跳过（Windows 文件 symlink 主机策略），耗时约 476.5 秒。记录：`../rainfall-studio-build/performance-current-recheck-20261208/performance-suite-after-fix.log`。`git -c core.whitespace=cr-at-eol diff --check` 对本轮所改文件通过。

## 范围与后续

这次没有读取或修改正式作品、配置、账号库与桌面入口。发布历史十倍 Electron 报告中，番茄历史映射阶段仍有约 155 毫秒同步工作；需另轮做主线程响应分析。托管 CI、真实库与可视双端验收未做。若需回退，仅移除该测试新增的等待调用；回退后 Windows 清理竞态可能复现。
