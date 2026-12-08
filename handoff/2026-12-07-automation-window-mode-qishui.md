# 汽水计划预开与复用窗口遵循配置模式（2026-12-07）

## 原因

汽水计划在计划开始时会预先打开创作页，之后由歌曲任务复用该页。此前窗口模式由 `PlatformBrowserSessions` 的全局 getter 隐式读取，且歌曲任务取用预开页时不会再次校正状态；如果预开窗口使用了旧配置，任务会沿用旧的最小化/显示状态。此前修复的“准备发行”入口也有独立遗漏：调用 `PlatformBrowserSessions.open()` 时漏传模式，触发该方法为手动账号窗口保留的 `visible` 默认值。

## 修改

- `src/main/bootstrap.ts` 在计划预开时捕获本轮窗口模式并显式传给汽水创作页入口；实际开始每首歌时重新读取配置，并传入 `QishuiStudio`。
- `src/main/qishui-studio.ts` 在采用预开或复用页面后、开始填写前，重新应用本轮窗口模式；显示模式会置前窗口，后台模式会最小化窗口。
- `src/main/browser-accounts.ts` 的汽水创作页打开方法接受显式模式，并用于窗口及弹出发行页；没传模式时仍兼容全局 getter。
- 账户管理手动打开页面仍保留可见行为；汽水“打开执行窗口”仍是用户明确请求展示页面，不受后台自动化设置覆盖。

## 验证与限制

- `tsc --noEmit`：通过。
- `tests/qishui-studio-page.test.mjs` 中计划页面模式校正用例：通过。
- `tests/automation-browser-global-qishui.test.mjs`：2 项通过，覆盖显式模式优先级和汽水新建/弹出窗口状态。
- `Start-Rainfall-Browser.bat -BuildOnly`：通过，构建了 Main、preload、Core 和 renderer；未启动可见窗口。
- 当前找不到 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json`，因此无法核对这次已安装客户端所用 dataRoot 和持久化模式；未更新桌面入口，也未做 Windows 原生窗口验收。

## 回退

若需回退本轮计划模式校正，仅撤销 `startQishuiStudio` 对 `QishuiStudio.start` 的显式模式参数、`QishuiStudio.run` 的复用页窗口校正，以及 `startPlanExecution` 的显式模式传递；保留早先“准备发行”入口修复。其他平台和已保存的窗口配置不受影响。
