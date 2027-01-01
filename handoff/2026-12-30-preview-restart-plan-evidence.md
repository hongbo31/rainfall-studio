# 预览进程重开、计划中心回归与跨平台错误页面

## 现场复核

北京时间 2026-12-30。按当前 verified-desktop.json 的 browserDataRoot 只读检查 diagnostics/native-lifecycle.jsonl，结合 Windows 进程创建时间、父进程、预览副本时间及启动脚本复核。上次交接中的中断码仅属于子进程。

| 时间 | 证据 |
| --- | --- |
| 17:35:14.516 | 旧浏览器预览主进程 56280 启动，版本 0.12.0-preview.59。 |
| 20:52:52 | 第二首进入导出，官网回执待返回。 |
| 20:54:52.957 | 56280 记录 Utility 子进程被终止，退出码 -1073741510，即 0xC000013A。本机 Windows SDK ntstatus.h 对应 STATUS_CONTROL_C_EXIT。该会话日志止于此，缺少正常退出序列和主进程退出码。 |
| 20:54:56.259 | 资源管理器 11776 启动 cmd 31892 执行 Start-Rainfall-Browser.bat。20:54:56.491 启动 PowerShell 7 进程 48400 执行同名启动脚本。 |
| 20:54:57 至 20:54:59 | 预览工作区建立新的源码快照。20:54:59.949 由上述 PowerShell 启动预览 Electron 52996。 |
| 20:55:00.391 | 新预览进入启动流程，仍为 preview.59。20:55:04 旧任务进入待核对。 |

15:18:37、16:23:01、17:35:07 也出现同样的子进程中断状态，随后约 7 至 12 秒内有新的启动记录。当天 11:52 启动的资源管理器一直存活。事发窗口系统、应用、更新及会话日志未显示整机重启或对应崩溃。安全日志权限受限，计划任务 Operational 未启用。

Start-Rainfall-Browser.bat 和 scripts/Start-Rainfall-Browser.ps1 启动一次并等待应用退出。src/main/bootstrap.ts 对浏览器预览排除了安装包热更新。证据与控制台中断后重新从资源管理器打开预览入口吻合。无法区分关闭控制台、按键或外部程序发出的中断，无法确认操作人。保留现有启动方式。运行中保留启动终端，需重开时先等导出、下载和回执核对结束，正常退出后再开。原单仍需核对官网结果，禁止因缺少回执重新派发。

## 计划中心

同级隔离副本复现 34/38。scripts/test-plan-center.mjs 与 tests/fixtures/plan-center-offline.cjs 只为列表和历史两个本地 UI 夹具允许离线编译器和无头浏览器，保留页面请求拦截和其他单元测试守卫。仅修正环境后 36/38。

tests/plan-center.test.mjs 依照[已确认的异常恢复规则](2026-11-24-rf019-decision-sheet.md)修正两项旧断言。同计划被任务占用时手动入口指向活跃执行，释放后多次调度仅启动一次。重启后回执查无结果仍锁定，再次重启保持核对记录，服务方明确失败后才可重试一次。保留已有生产调度和重试限制。完整入口 node scripts/test-plan-center.mjs 通过 38/38。

## 自动化错误取证

- [AGENTS.md](../AGENTS.md) 将所有现有和未来平台的报错页 PNG、HTML 同时留存列为验收条件。src/main/automation-diagnostics.ts 将苏诺的静态 HTML 能力扩展至九个已登记平台。截图、HTML 和元数据同名，在 diagnostics/automation 按七个北京时间自然日清理。导出进行中临时保存两份，中断后可按原请求找回，正常结束清除。历史记录无法补采。
- HTML 仅保留排查控件所需的静态结构、筛选过的标识和固定文案，禁用网络、脚本与提交，限制元素数、深度及 2 MiB 大小。敏感界面使用布局 PNG、无正文控件结构。来源未核准、页面消失、采集超时或文件写入失败会影响留证，保留可用文件及缺失原因。src/shared/automation-browser.ts、src/renderer/components/AutomationBrowserSettings.tsx 兼容旧记录，配置中心 → 浏览器自动化 → 最近执行失败可查看截图、定位 HTML。
- src/main/fanqie/directory-trace.ts 复用现有标注截图，附同页 HTML。登录与已验证的签署页脱敏。directory-run.ts、contract-queue.ts、upload-broker.ts 补目录扫描和独立合同流程关页前的诊断。签署、短信和收费操作均未在真实账户执行。

## 核验与回退

同级构建目录 preview-report-1230-2315。计划中心 38/38。tests/automation-browser-settings.test.mjs、platform-page-evidence、automation-browser-global-ui、automation-stage-screenshot、qishui-export-interruption、browser-step-log 共 26/26，含九个平台受控页面、敏感页、单项失败、七天清理、中断恢复和文件定位。tests/fanqie-authorization.test.mjs 与 fanqie-contract-queue 共 29/29。苏诺相关选测 41/41。TypeScript 检查和 Windows Main、preload、Core、渲染构建通过。独立测试库注入五个平台的成对记录，Windows 隐藏 Electron 和浏览器本机 HTTP 共用页面均显示五组查看截图及定位 HTML。

未操作生产库或重开在用预览，真实官网、可见原生窗口与资源管理器定位文件待验收。未打包、切换桌面入口。回退仅撤销本次取证、番茄接入和测试差异，保留历史诊断以及同文件其他工作区修改。回退测试守卫和调度断言时可重现四项基线失败。
