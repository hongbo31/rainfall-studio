# AI 作词隐藏页进度轮询（2026-12-08）

## 原因与改动

当前 AI 作词页在有未结束任务时，每 1.8 秒读取一次 `lyricWriting.read`；用户切到其他窗口后仍持续查询。`src/renderer/pages/LyricWriting.tsx` 现仅在页面可见时执行定时读取，恢复可见立即补读，任务本身仍由 Core 继续运行。现有 in-flight 防重、结束状态更新、数据格式和收费调用边界不变。浏览器版与 Windows 客户端共用此 Renderer 页面。

`tests/lyric-writing-ui.test.mjs` 的原任务续取用例现在计数真实组件发出的 `lyricWriting.read`：隐藏超过一个周期无新增读取，重新可见立即补读，随后仍能显示已完成的歌名和歌词。该 UI 文件已在性能工作流的定向检查中运行。

## 验证

- AI 作词 UI 4/4、全仓 TypeScript `--noEmit`、隔离 Desktop build 通过。构建在 `../rainfall-studio-build/performance-hidden-progress-poll-20261208/desktop`。
- 同产物的 10 倍无头 Browser HTTP 旅程通过：计划/任务首次进入 433.2/352.0ms，30,000 条发布历史冷读 638.1ms。报告 `../rainfall-studio-build/performance-hidden-progress-poll-20261208/browser-10x.json`。
- 同产物的 10 倍隐藏 Electron 旅程通过：计划/任务派发 p95 25.1/15.9ms，Main/Core RPC p95 17.7/17.4ms，Core 队列等待 p95 0ms，tick p95 5.4ms。报告 `../rainfall-studio-build/performance-hidden-progress-poll-20261208/electron-10x.json`。旅程没有专门打开 AI 作词页；页面行为由无头 UI 测试直接覆盖。

## 未验证与回退

当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在；未打开正式作品库、可见客户端或真实 AI 服务，未改变桌面入口。GitHub 托管 CI 尚未运行。隐藏期间状态提示会停留在上次读数，恢复可见即核对最新任务。

回退仅需恢复 `LyricWriting.tsx` 的原定时器，去除可见性监听和 UI 测试的新增断言，无需迁移任何任务数据。继续清点其它已挂载高频读取，并在正式桌面入口可用时做可见性能验收。
