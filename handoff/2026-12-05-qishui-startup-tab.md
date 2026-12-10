# 汽水创作页复用启动标签

2026-12-05，汽水账号浏览器冷启动时 Chrome 会自带一个 `about:blank` 标签。`src/main/browser-accounts.ts` 的 `openQishuiStudio` 又调用了 `newPage` 打开创作页，于是两个标签同时可见。

汽水创作入口只在此次新启动的账号窗口中有一个空白标签时，直接在该页进入创作台。已打开的账号窗口按原逻辑为本次运行开工作页，保留其他页面。计划预打开创作页和平台管理执行走同一入口。

## 验证与回退

- `tests/automation-browser-global-qishui.test.mjs` 使用隔离 Chrome 持久会话与模拟页面。先复现新窗口多一个标签，再验证启动只剩创作页，同时保留已有窗口中用户自己开的空白页。
- 汽水浏览器和生成 7 项、默认测试 3 项、TypeScript 及 `Start-Rainfall-Browser.ps1 -BuildOnly` 均通过。浏览器预览和 Windows 客户端共用打开逻辑。可见原生窗口待验收，桌面入口未切换。
- 回退 `openQishuiStudio` 的初始页复用和对应回归用例即可恢复此前行为。
