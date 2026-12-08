# 计划与任务列表的修订号轮询（2026-12-08）

## 原因与改动

计划中心的 `planCenter.dashboard` 和任务中心的 `publicationTasks.page` 原本每 4 秒完整读取并更新页面，即使数据库没有变化。两端现在共用 `useCenterQuery` 的可选修订号探针：自动轮询先调用 `snapshot.revision`，修订号未变时复用上一页结果，不发整页读取，也不重新渲染结果。数据库变化后读取完整页；探针失败时也读取完整页。手动刷新和页面恢复可见始终完整读取，以覆盖临时状态和外部变化。Core 将只读的修订号请求放入有界并发读取通道，避免被等待外部 I/O 的串行任务挡住。

涉及 `src/renderer/use-center-query.ts`、`src/renderer/use-plan-center-data.ts`、`src/renderer/pages/PublishCenter.tsx`、`src/core/index.ts`。回归夹具在 `tests/performance/center-revision-poll.test.mjs` 和 `tests/plan-workflow-ui.test.mjs`。后者的模拟数据库变化同步递增修订号，且把“没有全量快照读取”的断言限定到 `snapshot`，允许轻量 `snapshot.revision` 探针。

## 验证与影响

- 无头 Chromium 同时挂载 4 个查询：首次各读取 1 次，连续 3 个未变化周期不再读取整页或渲染；修订号变化、手动刷新、探针失败均重新读取。定向用例 1/1 通过。
- 计划工作流 UI 11/11 通过，含艺人信息变化后的页面恢复可见刷新。全仓 TypeScript 检查与隔离 Desktop Main/preload/Core/Renderer 构建通过。
- 10 倍合成数据的 Browser HTTP 和隐藏 Electron 绝对门禁均通过；前一同源构建对照的浏览器冷历史 720.2→684.5ms，Electron 35/35 项相对比较通过。本轮隐藏 Electron 计划/任务导航 P95 为 383.2/358ms。报告在源码同级 `../rainfall-studio-build/performance-center-revision-20261208/`。
- 普通可见轮询仍每 4 秒发送一次轻量修订号请求。整页读取会因**任意**数据库写入而刷新，因此省下的是空闲期的整页读取与渲染；这些旅程指标不单独证明空闲轮询的实际省时幅度。浏览器和 Windows 共用 Renderer；此轮双端均在隔离合成数据验证，未用真实作品库。

## 未验证与回退

当前 Windows 用户的 `verified-desktop.json` 指针缺失；未猜测正式 dataRoot，也未修改桌面入口或启动可见客户端。正式库、可见双端、真实账号和托管 CI 待验。若发现列表漏更新，先核对 `snapshot.revision` 是否随相关数据变化；可从两个页面移除 `revisionProbe` 参数，恢复原有每 4 秒完整读取，无需迁移数据。
