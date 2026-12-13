# 汽水工程与发行共用浏览器（2026-12-13）

此前妙响工程页和汽水发行页按账号各自启动 Chromium。选择两个账号后，同一发行任务因此出现两个浏览器实例。

- `src/main/browser-accounts.ts` 按浏览器运行模式复用 Chromium，各账号使用独立上下文和窗口，分别加载各自的登录数据。关闭一个账号仅关闭其上下文，最后一个账号关闭后释放浏览器。
- `src/main/bootstrap.ts`、`src/main/qishui-studio.ts` 和 `src/main/qishui-studio-page.ts` 共用发行接续。已有窗口可继续使用；官网链接被遮挡或在原页打开时，补开的发行窗口属于同一浏览器，并保留或恢复原工程页。`background-page.ts` 与 `qishui-browser-window.ts` 负责同实例开窗和任务页面标记。
- 无头定向测试 9 项通过。覆盖同一 Chromium 中不同窗口 ID、两个账号的登录数据隔离、关闭一个账号仍保留另一个窗口，以及 AI、手填工程、遮挡链接和计划发行接续。TypeScript 和后台构建通过，候选 `source-e1357a86`。
- 浏览器预览与 Windows 客户端共用这段 Main 逻辑。真实官网及可见 Windows 窗口待验，当前桌面入口未切换。回退时撤回本轮浏览器复用及发行开窗逻辑，账号档案无需迁移。
