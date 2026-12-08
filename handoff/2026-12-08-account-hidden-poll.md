# 账号状态隐藏页轮询（2026-12-08）

## 原因与修改

Renderer 轮询审计发现两个仍在使用的页面组件未按页面可见性限制自动请求：`src/renderer/components/AccountBinding.tsx` 在账号管理页每 5 秒读取官网浏览器状态和本地身份列表；`src/renderer/components/PublicationBrowserConnection.tsx` 在投稿流程面板每 1.5 秒核对浏览器连接。页面隐藏时这些请求仍进入全局查询调度器和 Main/Core。两组件现在隐藏时跳过周期请求，恢复可见时立即补读。手动连接、核对和身份映射操作保持原流程；浏览器与 Windows 客户端共用这两个 Renderer 组件。

新增 `tests/performance/account-hidden-poll.test.mjs`：在无头 Chromium 同时挂载两组件，捕获自动定时器与桥接调用，验证隐藏页连续触发周期回调不新增浏览器或身份 RPC，恢复可见立即新增这两种读取。该文件由现有性能 CI 通配路径收集。

## 验证与边界

- 新用例连续 3 次通过，修正夹具计入全局查询调度器的 15 秒定时器后复跑通过。
- 全仓 TypeScript 检查通过；隔离 Desktop Main/preload/Core/Renderer 构建通过。
- 刚构建的隐藏 Electron、真实 Main/preload/Core IPC、1,000 计划与任务的 1 倍合成旅程通过，报告为源码同级 `../rainfall-studio-build/performance-account-hidden-poll-20261208/electron-1x.json`。该旅程不覆盖可见账号面板，面板行为由无头组件用例验证。
- 本轮未接入正式账号、浏览器会话或用户数据；可见 Windows 客户端、正式库和托管 CI 尚未验收。此次只消除隐藏状态下的轮询负载，不宣称账号页可见响应提速。

## 回退

如发现恢复可见后的状态未及时刷新，恢复两组件的原定时器回调并移除 `visibilitychange` 监听；无需数据迁移。先检查窗口可见状态与查询调度器日志，确认是请求未发起还是桥接响应延迟。
