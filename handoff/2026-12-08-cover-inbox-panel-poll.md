# 计划详情封面面板轮询分层（2026-12-08）

## 原因与修改

计划详情的 `CoverInbox` 每首歌挂载后，无论面板是否展开、页面是否隐藏，都每 5 秒发一次 `cover.inboxStatus`。多首歌停留在详情页时，这些状态读取会持续占用 Renderer 查询调度和 Core。现保留首次读取；面板展开时每 5 秒读取，折叠时每 30 秒读取，隐藏页不发定时请求。展开面板或页面恢复可见时立即核对。折叠操作本身不会额外触发一次读取，已有状态仍显示在摘要中。

涉及 `src/renderer/components/CoverInbox.tsx`、`tests/cover-inbox-ui.test.mjs`、`.github/workflows/performance-regression.yml`，并同步本交接、`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md` 与性能方案。按定时频率计算，每个折叠面板从每分钟 12 次降为 2 次，隐藏页为 0 次；这是请求频率变化，不是用户现场耗时测量。封面重试及请求 ID 绑定没有改动。性能工作流新增该组件测试，避免后续恢复无条件 5 秒读取。

## 验证

- 无头 Chromium 组件用例覆盖展开状态 5 秒刷新、折叠后的 30 秒刷新、隐藏期间 60 秒不查询、恢复可见和重新展开即时查询，以及既有封面错误和原请求重试。最终连续 3 次均 1/1 通过。
- 全仓 `tsc --noEmit` 通过；隔离 `node scripts/build-desktop.mjs` 通过，产物为 `../rainfall-studio-build/performance-cover-panel-poll-20261208/desktop-build`。
- 同产物十倍 Browser Renderer 旅程通过：计划/任务首访 411.3/358.8ms，后续就绪 P95 100.2/95.8ms。报告为同级 `browser-10x.json`。
- 同产物十倍隐藏 Electron 旅程通过：计划/任务派发 P95 27.5/14.1ms，Main/Core RPC P95 17.3/16.8ms，Core 队列等待 P95 0ms、tick P95 8ms。报告为同级 `electron-10x.json`。该旅程使用真实 Main/preload/Core/Renderer 和隔离库，但未专门展开封面面板；封面行为由上述组件用例验证。

## 边界与回退

未读取正式作品库，未打开或重启可见客户端，未更新桌面入口；GitHub 托管 CI 与用户现场的可见 Browser/Windows 交互仍待验。浏览器版和 Windows 客户端共用该组件与请求格式，构建和隐藏 Electron 旅程仅证明可装载及总体预算，不能替代原生可视验收。若需回退，恢复 `CoverInbox.tsx` 原 5 秒定时读取并移除新增的轮询测试断言；不涉及数据迁移。
