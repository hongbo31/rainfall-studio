# Rainfall Studio 0.12.0-preview.21 Windows 发布交接

北京时间 2026-12-05。

在 GitHub `main` 的 preview.19 发布历史上整合本轮开发源码。版本号递增为 `0.12.0-preview.21`，区分此前生成的本地 preview.20 验收候选。

## 发行内容

- AI 作词和计划任务从真实曲库挑选蓝本，按提示词引擎滚动排除最近 500 首。支持公开榜单、曲目导入和来源查看。[实施交接](2026-12-05-lyric-blueprints-implementation.md)
- 计划中心和任务中心包含筛选、分页及操作列对齐。浏览器自动化失败记录可按日查询，保留最近七天。[计划分页](2026-12-04-plan-center-list-preferences.md) · [失败日志](2026-12-05-automation-failure-history.md)
- 汽水创作与发行、苏诺 WAV 续取、咪咕账号检查和番茄目录发布随本轮源码整合。[项目交接](PROJECT-HANDOFF.md)
- 安装版沿用 GitHub Latest 更新源。完整包与 `RELEASES` 支持现有客户端，支持差分的客户端可读取独立的差分索引。[差分更新交接](2026-12-04-windows-delta-update.md)

## 构建与核对

从版本提交运行 `Build-Latest.ps1 -Local -Installer -DeferCleanup`，使用公共 preview.19 完整包的 SHA-256 作为差分基包身份。发布附件以同次构建记录为准。验证 Setup 的安装载荷、更新清单、附件 SHA-256、随包运行组件和公开更新下载地址。

验证使用隔离目录及测试数据。Windows 可见安装和本机桌面入口切换留待单独验收。公共更新如需回退，可在维护端将已验证的上一个 Release 恢复为 Latest，保留两个版本的发布附件。

## 发布结果

2026-12-05 18:14（北京时间）完成公开验证。GitHub 已将 v0.12.0-preview.21 设为 Latest，main 与标签均指向同一个源码提交。 [Release](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.21) · [源码](https://github.com/hongbo31/rainfall-studio/commit/42f26e0fd8017094cba72967a323b727f019c3b5)

正式构建记录 rsb-071643c3。应用清单内 3,568 个文件及 README、交付清单均通过安装载荷校验，随包 SQLite、PowerShell 7、FFmpeg、FFprobe、Sharp、Chromium 和 Android APK 布局已验证。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| RainfallStudio-0.12.0-preview.21-42f26e0fd801-win-x64-Setup.exe | 563338752 | `39562afddb8df00b606339159450ad6be15c64dc55e128432cf051057bd3c4bc` |
| RainfallStudioClient-0.12.0-preview21-full.nupkg | 564571133 | `84d27fcb1395e8b7bca25fa172a771c4544dc764cd408e49f88112d8236dbbe9` |
| RainfallStudioClient-0.12.0-preview21-delta.nupkg | 2437411 | `acd3677ec62d0b01a15528119e7cd101871bd12e1f8b0baa9ccc10a3122a7972` |

GitHub 八项附件的文件名、大小和 SHA-256 均与构建记录匹配。匿名下载检查了清单和校验文件的完整内容，并核对 Setup、完整包和差分包的首尾字节。使用由已发布 preview.19 安装包提取的 Squirrel 更新器，在隔离目录中通过公开 Latest 源选中了 preview.21 完整包。

发布代码经过 159 项定向与无头验证。隔离构建源码另通过 161 项回归和 TypeScript，随后提交中的文档脱敏不改变程序文件。原生更新验证覆盖检查与选包，安装重启留待实际使用。

本次核对日志、更新资产清单、安装器和校验文件保存在源码同级构建目录的 `release-preview21-20261205`。
