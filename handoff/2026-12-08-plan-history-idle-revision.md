# 计划执行历史空闲读取（2026-12-08）

## 原因与改动

计划详情打开时，`planCenter.historyPage` 每 4 秒重新查询当前页，即使没有运行状态变化。该结果仅由 SQLite 中的计划 run/item 组成，已有的 `snapshot.revision` 信号足以判断页面是否需要重读。因此 `src/renderer/use-plan-center-data.ts` 给执行历史查询加同一个修订号探针：自动刷新时修订未变则复用当前页；发生 Core 写入、手动刷新、重新可见或探针失败时仍完整读取。执行详情 `planCenter.runDetail` 包含文件状态，继续完整轮询。

`tests/plan-center-history-ui.test.mjs` 在真实组件中模拟 4.1 秒无变化、随后修订增加：前者只有一次历史页读取，后者补读第二次。浏览器与 Windows 共用此 Renderer 逻辑；没有改变历史记录、分页格式或 Core API。

## 验证

- 计划历史真实组件无头用例 1/1 通过，覆盖分页、旧执行、迁移记录及新增的空闲/变化判断。
- TypeScript 无报错；隔离 Desktop Main/Core/Renderer 构建通过。
- 十倍合成库的 Browser HTTP 和隐藏 Electron 计划历史旅程均通过，首/次页各 20 条：Browser 32.2/30.2ms，隐藏 Electron 34.7/28.4ms；执行详情 75.4/75.1ms。报告在 `../rainfall-studio-build/performance-plan-history-revision-20261208/`。旅程只测页面操作预算，空闲跳读由组件用例验证。
- 正式库、可见客户端与新版托管 CI 未验；当前 Windows 用户缺少 `verified-desktop.json`，未触碰正式库或桌面入口。

## 后续与回退

正式数据根可用后观察历史面板打开时的 Core 读取量与修订变化。若发现历史来源不经过同一 Core 写入连接，可移除此查询的 `revisionProbe`，恢复每 4 秒完整读取；无需数据迁移。
