# 计划与任务空闲轮询 Browser HTTP 门禁（2026-12-08）

## 原因与改动

上轮四组件夹具证明 `useCenterQuery` 的修订号分支，但未证明真实 Browser → Main → Core 链路已省去空闲整页 RPC。`scripts/performance/benchmark-browser-http-journey.mjs` 新增 `--idle-center-poll`：在 10 倍合成库中分别进入计划中心和任务中心，等待首屏 50 行就绪后观察 5.2 秒。数据库修订号稳定时，必须至少出现一次 `snapshot.revision`，且 `planCenter.dashboard` 或 `publicationTasks.page` 整页请求为零。跨分钟修订号变化时重测一次，避免把时间驱动的合法刷新记为失败。

`.github/workflows/performance-regression.yml` 的候选 Browser HTTP 旅程启用这个门禁；旧基线不要求具备新优化。`scripts/performance/README.md` 记录运行方法与判定边界。业务代码、数据模式和用户数据没有变化；Browser 与 Windows 共用的列表逻辑继续由前轮测试和隐藏 Electron 旅程验证。

## 验证

- 当前隔离 Desktop 构建，10 倍真实本地 HTTP + Headless Chromium：计划/任务各观测到 1 次修订号请求、0 次整页请求；完整旅程（任务控制、选择器、状态筛选、历史、素材导出）通过。最终报告 `../rainfall-studio-build/performance-center-revision-20261208/browser-full-idle-final-10x.json`。
- 同一脚本对上一同源隔离构建做反向验证：两页各 0 次修订号、1 次整页请求，报告按预期失败。最终报告 `../rainfall-studio-build/performance-center-revision-20261208/browser-idle-prior-final-10x.json`。证明该门禁能检测旧空转行为。
- 上轮当前构建的隐藏 Electron 10 倍旅程及 35/35 相对比较已通过；本轮只改基准和 CI 参数，未重建业务包。

## 未验证与回退

GitHub Actions 托管运行尚未实际触发；当前 Windows 用户的 `verified-desktop.json` 指针仍缺失，正式库和可见客户端未验收。若托管 CI 因页面定时器抖动失败，先检查报告中的修订号是否稳定、是否发出探针以及真实整页请求数；可暂时从 CI 参数移除 `--idle-center-poll` 保留原有旅程预算，随后修正探针窗口。无需数据迁移。
