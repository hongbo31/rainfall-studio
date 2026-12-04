# 自动化窗口显示和失败截图

平台管理的「浏览器自动化」进入配置中心对应分类。番茄音乐、咪咕音乐、谱乐 AI、苏诺之音可分别选择「显示窗口」「后台运行」或恢复「平台默认」。直接执行与定时任务共享偏好，下一次打开自动化会话时生效。账号管理的专属登录由使用者打开。具体平台行为见 [番茄交接](2026-12-03-fanqie-automation-browser-mode.md)、[咪咕交接](2026-12-03-migu-automation-browser-diagnostics.md)及[谱乐和苏诺交接](2026-12-03-music-browser-modes-and-failure-evidence.md)。

`src/shared/automation-browser.ts`、`src/shared/schemas.ts` 定义平台偏好、失败证据和 IPC 合约。`src/main/automation-browser-settings.ts` 写入当前数据根下的 `automation-browser-preferences.json`。`src/main/bootstrap.ts` 将偏好接到浏览器执行器，浏览器版和 Windows 客户端共用。`src/renderer/main.tsx`、`src/renderer/pages/PlatformManagement.tsx`、`src/renderer/pages/ConfigurationCenter.tsx` 和 `src/renderer/components/AutomationBrowserSettings.tsx` 提供设置和诊断入口。

`src/main/automation-diagnostics.ts` 按时间、平台、步骤、错误码和可用的执行 ID 保存本地证据。截图在页面仍存活时采集，限定官网来源并隐藏输入框、内嵌页面、二维码等元素。页面不存在、外站、敏感验证或截图超时会记录原因。`src/main/diagnostic-retention.ts` 按现有七天期限清理这些诊断资料。番茄同时保留既有逐步骤日志、脱敏截图和签约布局保护。`src/main/bootstrap.ts` 为汽水人工协助流程的官网表单失败留证，合同与验证码不保存内容。`src/main/tme/manager.ts` 为已连接的腾讯官网草稿执行留证。窗口模式作用于此应用启动的自动化会话，汽水签约与腾讯已连接的外部浏览器需要保留当前交互方式。API 调用和纯本地步骤没有官网页面。

共用设置、真实无头截图脱敏、音乐会话、网络和浏览器桥接回归 28 项通过。隔离构建的汽水和腾讯回归 11 项通过。番茄会话 8 项与无头专项 12 项、咪咕官网无头 19 项和相关回归 51 项通过。TypeScript 与浏览器后台构建通过。扩展套件中三项番茄旧用例与一项代表性谱乐下载超时在隔离基线复现，番茄旧 CJS 夹具还报告预置 API 缺失。未访问真实账号、付费制作或正式投稿。当前用户缺少已验证桌面指针，可见 Windows 窗口和正式桌面入口待验收。

回退时撤回本文及各平台交接列出的代码范围后重新构建，保留正式作品、账号和执行记录。配置与诊断文件独立于匹配、提交和收费状态，无需回写数据库或删除既有数据。浏览器版使用同一 `Start-Rainfall-Browser.bat`，原生客户端交付按正式验收流程处理。
