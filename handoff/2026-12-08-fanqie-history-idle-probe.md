# 番茄发布历史空闲轮询源探针（2026-12-08）

## 原因与改动

数据看板可见时每 8 秒读取一次发布历史。原来的 10 秒结果缓存到期后，即使番茄上传回执目录没有变化，也会重新合并、筛选全部历史记录，历史越多越容易拖慢 Core 和页面操作。

`src/core/fanqie-publication-history.ts` 在已有目录快照上增加轻量源版本探针：核对默认账号与各账号上传目录、打开记录目录的身份，并核对这次聚合实际引用的批次元数据。目录不变时直接复用发布历史结果；目录有新增文件或账号时下一次轮询重新聚合；文件原位改写沿用已有 30 秒逐文件校验窗口。探针不能确认来源时重新聚合，手动刷新仍走完整读取。

`src/core/publication-history.ts` 只对 `platform: fanqie` 且 `fresh: false` 的自动读取使用源版本加数据库修订号的缓存条件。其他平台仍用原 10 秒策略。浏览器预览与 Windows 客户端共用 Core 接口，UI 与回执数据格式未变。本轮只用了合成目录，未读取或修改正式作品库。

涉及文件：上述两个 Core 模块、`tests/performance/publication-history-idle-probe.test.mjs`、`docs/superpowers/plans/2026-11-30-platform-performance-governance.md`、`docs/project/board.md` 与 `handoff/PROJECT-HANDOFF.md`。

## 验证

- 新增 `tests/performance/publication-history-idle-probe.test.mjs`：10,000 条模拟回执，20 次未变化轮询为 0 次全量重新聚合，源探针 P95 0.7ms；新回执、新账号目录、批次元数据修改在下一次轮询被识别；原位改写在 30 秒校验时识别。
- 合并后 TypeScript 检查通过，相关性能与番茄历史回归 12/12 通过。隔离构建后，10 倍 Browser HTTP 与隐藏 Electron 旅程均通过，样本各含 10,000 个计划和任务。报告位于源码同级 `rainfall-studio-build/performance-20261208-tick-history/`。
- `tests/publication-history.test.mjs` 的一条咪咕历史断言在本轮更改后的代码和干净 HEAD 上均失败，属于既存问题；番茄专项测试通过。用于 HEAD 对照的隔离 worktree 位于源码同级 `rainfall-studio-build/history-baseline-head`。工具自动审批拒绝了清理该 worktree 内 `node_modules` 目录连接的操作，因此保留隔离目录，正式数据不受影响。
- 正式库、可见浏览器/Windows 窗口及新版托管 GitHub Actions 尚未验收；30 秒原位改写窗口是现有读取策略，不能保证瞬时发现这种改写。

## 后续与回退

可见双端验收时分别核对自动刷新、手动刷新、筛选，以及外部写入回执后的变化。若回退，移除 `sourceVersion`、`fanqieHistorySourceVersion` 和 `fanqieSourceVersion` 缓存判断，恢复原 10 秒结果缓存；无需迁移数据。
