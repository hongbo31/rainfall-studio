# preview.26 Windows 发布记录（2026-12-10）

## 原因与范围

用户要求用当前最新源码重新构建 EXE，发布到 GitHub Releases，并让已安装客户端通过“检查更新”获得新版。`v0.12.0-preview.25` 标签已占用，但 GitHub 仍未创建对应 Release，因此本轮使用新版本 `0.12.0-preview.26`，不移动旧标签。

本轮从 `origin/main` 的 preview.25 已发布源码提交起步，纳入 E 盘浏览器开发检出的 `src/main/pule-session.ts` 最新弹窗关闭修复。版本号更新 `package.json` 和 `package-lock.json`。浏览器版与 Windows 客户端共用该 Main 代码；未更新用户现有桌面入口或数据根。

## 构建和验证

已从源码提交 `49de772404c0319e2f1aa9d101da42a95b59cfb6` 执行 `Build-Latest.ps1 -Local -Installer -DeferCleanup`。安装包清单的 3,566 项载荷匹配，SQLite、PowerShell、FFmpeg/FFprobe、Sharp、Chromium 与 APK 布局通过隔离检查；相对已发布 preview.24 的差分更新包为 2,383,275 字节。构建目录为 `E:\WYX\wyx\rainfall-studio-build\release-preview26-20261210\out-release`，源码及 tag `v0.12.0-preview.26` 已推送到 GitHub。

| 产物 | 大小 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.26-49de772404c0-win-x64-Setup.exe` | 563,359,744 字节 | `a39f12cf207a3d2308b59a21f504310aecfa3e5a6386fdfb16b7ebca1c5f8cec` |
| `RainfallStudioClient-0.12.0-preview26-full.nupkg` | 564,593,504 字节 | `ec4d59e8768226f46f5fa52ab73ccedb439f95f665ca00f905f63063b81e7ffb` |
| `RainfallStudioClient-0.12.0-preview26-delta.nupkg` | 2,383,275 字节 | `efabfe7c6a85a9b6b49f3cee92d7ee6dfd486fc4bee5636aeeebb4c923b7a0db` |
| `RELEASES` | 102 字节 | `94bd0600d4b3e3be53fa5bba1d8182ede2a30cc4da95ae6bd6dfcbea46cefc8d` |

GitHub Release 已发布并设为 Latest：`https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.26`。注意上表是本机已验证构建，GitHub Actions 基于同一源码提交独立重建，成品二进制哈希与本机包不同，以 GitHub Release 实际资产为更新来源。

上传路径调整：本机 GitHub 网页的系统文件选择框无法被自动输入，且本机没有 GitHub CLI 授权。增加 `.github/workflows/publish-preview26.yml`，使用 GitHub 官方 Windows runner、仓库内的 `Build-Latest.ps1` 和 Actions 自带的 `GITHUB_TOKEN` 从已固定的 preview.26 标签重新构建。工作流随其文件推送到 main 自动触发，也可手动重跑。工作流先验证成品及更新索引，上传到草稿 Release，核对六个文件均存在后才设置为 Latest。该远程构建不会包含本机已生成的差分包，客户端可使用完整更新包。需要待远程运行成功后记录资产哈希和可达性。

首轮 Actions 构建 `48524919565` 失败于安装包隔离校验：云端 runner 没有本机 `android-sms/Rainfall-SMS.apk` 输入，未进入上传。已从本地已验证构建输入复制 49,495 字节 APK 与 SHA-256 伴随文件到 `.github/release-assets/`，其 SHA-256 为 `3010cb8d7a140d0beef7e60ef25a7142935979850de4787887d97e2c5cc609a2`。工作流从 main 的独立检出复制该文件到 runner 构建根目录，并在执行 `Build-Latest.ps1` 前核对哈希。此文件已随前序 Windows 安装包发布，用于保留现有安卓远程辅助入口；未包含用户数据。

第二轮 Actions 构建与发布 `48526220749` 全部步骤成功，安装包校验和更新 feed 均通过。Release 共有六个资产：安装包及其 SHA-256、Squirrel 完整更新包及其 SHA-256、`RELEASES` 及其 SHA-256。GitHub API 报告这些资产均为 `uploaded`，Release `draft=false`、`prerelease=false`、`latest=preview.26`。通过 `releases/latest/download/RELEASES` 读取状态 200，其索引指向 `RainfallStudioClient-0.12.0-preview26-full.nupkg`，大小 564,593,504 字节，与 Release 资产一致；安装包和完整包的下载地址 HEAD 均返回 200。

| GitHub Release 实际资产 | 字节 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.26-49de772404c0-win-x64-Setup.exe` | 563,357,696 | `1129cab40d8d40ecd58ad12ee323d1fedbddf71f5dff2bd5c4082fdb58dee958` |
| `RainfallStudioClient-0.12.0-preview26-full.nupkg` | 564,593,504 | `323e6dafa89d6b29d060560e36865c5ebce7fe0167cc06b69bec6da4e58f81bf` |
| `RELEASES` | 102 | `bcbf81bfabdb212ee8af2dbe123c4e3309a2b062cbfc5e2a10aef9cf8a5ce3cf` |

客户端可从 Latest feed 检查并下载完整更新包，但本轮未在原生已安装客户端上实际点击“检查更新”；保留用户当前桌面入口和数据目录，待用户端实际更新反馈再做原生验收。此云端发布不含差分包，下载量约 565 MB，可能受用户网络速度影响。

未验证：可见 Windows 客户端安装与真实谱乐页面下载流程。不会自动启动客户端或重提歌曲。

回退：保留 preview.24 已发布 Release、preview.25 标签及原有构建产物；若 preview.26 构建或发布失败，不切换 Latest，不清理或覆盖已验证版本。
