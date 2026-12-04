# 咪咕上传目录选择窗口

## 原因和修复

截图中的「正在选择…」对应 Main 进程等待 Windows 选择器返回。现场只读检查确认 Electron 已持有标题为「选择咪咕音乐上传目录」的窗口，Win32 报告窗口可见，但它未获得焦点。`src/main/bootstrap.ts` 原来在浏览器入口调用没有父窗口的选择器。

Windows 浏览器入口改为使用短期置顶原生父窗口。系统目录选择器返回或抛错后释放父窗口。桌面入口仍使用现有桌面窗口作为父窗口。`src/renderer/components/MiguAutomation.tsx` 在等待时提示用户从系统窗口选择，或用 Alt+Tab 切换。已配置的上传路径和分账号、模板的路径校验沿用原流程。

## 验证和回退

`tests/migu-renderer-ui.test.mjs` 以未返回的目录选择请求复现等待提示缺失，修复后 3 项无头界面回归全部通过。全仓 TypeScript 检查通过。按照后台工作约定，没有操作现场窗口、重启正在运行的入口，或验收新版 Windows 原生窗口置顶行为。

回退时恢复 `src/main/bootstrap.ts`、`src/renderer/components/MiguAutomation.tsx` 及 `tests/migu-renderer-ui.test.mjs` 中本次对应改动，并移除本记录及索引条目。无需迁移用户配置。
