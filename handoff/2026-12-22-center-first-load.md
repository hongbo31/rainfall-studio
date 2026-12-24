# 计划中心与任务中心首屏提速

2026-12-22。发布版启用工作区登录后，每次 RPC 会在 Main 核验会话。两个中心的首屏原本先查修订号，计划中心还要先读独立的列表偏好。慢网下这些串行等待会叠加到分页查询。

- 计划中心的分页请求可在同一次 Core 读取使用并返回已保存的发布平台和每页条数。保留独立的偏好读写入口和旧分页请求，沿用原来的偏好保存和快速调整行为。任务中心沿用原有分页查询。两者都附带对应范围的当前修订号。
- 首屏、筛选、翻页和用户手动刷新直接加载，后台刷新先核对修订号，无变化时沿用当前列表。登录校验、会话失效处理和 SQLite 格式沿用原实现。
- 主要文件为 `src/shared/plan-center.ts`、`src/shared/publication-tasks.ts`、`src/core/plan-center-integration.ts`、`src/core/publication-task-integration.ts`、`src/core/publication-tasks.ts`、`src/renderer/use-center-query.ts`、`src/renderer/use-plan-center-data.ts`、`src/renderer/pages/PlanCenter.tsx`、`src/renderer/pages/PublishCenter.tsx`。

慢网验收沿用 `scripts/test-membership-ui.mjs` 的本地账号服务和隔离工作区。在账号接口增加 500 或 1,000 毫秒响应等待，从导航点击计到首屏列表渲染，每组点击三次。Windows 测试窗口全程隐藏，浏览器使用无头 Edge。退出登录后同时调用两个分页方法，均返回登录要求。计划中心界面测试覆盖保存偏好、筛选翻页、重新进入和后台修订号检测。

## 慢网结果

以下为首屏中位耗时，单位毫秒。前测为本机 preview.50，后测使用从 preview.52 安装器提取的应用。在 24 次新版首屏中，每次均实际请求一次账号服务。

| 环境 | 账号响应延迟 | 计划中心前测 → 后测 | 任务中心前测 → 后测 |
| --- | ---: | ---: | ---: |
| Windows | 500 | 1,542 → 506 | 1,025 → 516 |
| Windows | 1,000 | 3,029 → 1,017 | 2,029 → 1,012 |
| 浏览器 | 500 | 1,540 → 509 | 1,029 → 519 |
| 浏览器 | 1,000 | 3,037 → 1,016 | 2,030 → 1,016 |

TypeScript 和中心界面、修订号、登录定向回归 18 项通过。扩展分页测试中的一项旧多分支计划夹具报 `WORKFLOW_CONNECTIONS_REQUIRED`，在未修改的 preview.51 同名用例也复现。验收采用隔离账号和库，现场其他机型与真实账号的在线耗时仍由实际连接决定。

## Windows 本机交付

在公开 preview.51 源码上仅纳入本次修复，使用 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 构建 preview.52，提交为 `f1e66871d8c1270e2ac2f9e9d786e3f120a010f1`。公网差分基线下载停滞，改用校验过的本机 preview.50 更新包，成功重建并校验 2,073,333 字节差分。打包入口 37 项回归通过，Setup 与便携包 2,965 项内容逐项验哈希，随包 SQLite、PowerShell、媒体工具、Sharp 和 Chromium 通过隔离验证。最终包的 EXE 和 47 项应用构建文件与慢网验收逐项匹配；随包 Core 回读旧库副本并通过 SQLite 完整性检查。 [打包日志](../../rainfall-studio-build/center-first-load-20261222/build-local-base.log) · [成品校验](../../rainfall-studio-build/center-first-load-20261222/package-proof.json) · [慢网与旧库结果](../../rainfall-studio-build/center-first-load-20261222/final-package-acceptance.json)

原 `RainfallStudio.lnk` 已切换至 preview.52，沿用验收指针原有的 Windows 和浏览器数据目录，切换前后 Windows 库只读核对一致。下次从原入口打开即使用新版，验收和交付均在后台进行。交付包括本机入口和安装包，公网更新源继续提供现有公开版本。随后执行 `-CleanupInstalled`，带链接的历史隔离目录自动保留。 [桌面切换记录](../../rainfall-studio-build/center-first-load-20261222/windows-entry-switched.json) · [安装包](../../rainfall-studio-build/center-first-load-20261222/output/RainfallStudio-0.12.0-preview.52-f1e66871d8c1-win-x64-Setup.exe)

回退时将当前用户 Local AppData 的 `RainfallStudioLauncher/backups/center-first-load-20261222/previous-pointer.json` 恢复为启动器目录的 `verified-desktop.json`，并恢复同一备份目录里的 `RainfallStudio.lnk`。旧运行包仍可用，回退继续使用原 SQLite 和素材目录。
