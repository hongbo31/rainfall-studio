# Rainfall Studio 0.12.0-preview.18 Windows 发布交接

## 发布范围

Windows x64 安装版从 0.12.0-preview.17 升至 0.12.0-preview.18。源码来自当前开发工作区快照。变更涵盖计划与任务中心性能、AI 作词历史分页及歌名规则、苏诺之音 WAV 下载和番茄音乐上传诊断。网页预览与 Windows 客户端共用业务逻辑。发布快照沿用 npm 锁定依赖，未纳入本地 pnpm 配置草稿，交接中的本机路径与素材明细用通用描述代替。

## 构建与发布

使用 PowerShell 7 执行 Build-Latest.ps1 的 Local、Installer、DeferCleanup 选项。GitHub Latest Release 提供 Setup.exe、Setup 校验文件、RELEASES 和同名完整 Squirrel .nupkg。包名保留 RainfallStudioClient。更新源沿用 GitHub Releases 的 latest/download。用户在配置中心的客户端更新面板检查更新，下载完成后可重启安装。

## 验证与回退

真实作品库与可见客户端验收遵循桌面交付规范。保留 preview.17 的标签、安装包和完整更新包。若发现新版问题，可恢复上一版本为 GitHub Latest，阻止后续用户接收有问题的更新。已升级客户端通过更高版本的修复包前进，降级前先核对作品库兼容性。

## 打包校验兼容

首次构建的随包验证仍从总览快照取作品数组，遇到分页读取改造后退出。scripts/verify-portable-build.cjs 改用当前 Core 的 works.page 检查空库，仍验证 SQLite 文件创建和重开。回退代码时，包验证应使用目标版本实际提供的作品读取接口。

## 发布候选实测

- 构建源为 ad5ab24b2dc235b6cea9e23437fc36329ec042d5。Build-Latest.ps1 通过，共验证 3,563 个安装载荷文件。随包 SQLite、PowerShell 7、FFmpeg 和 FFprobe、Sharp、Chromium 运行检查通过并确认远控 APK 存在。TypeScript 检查通过。安装程序未签名。
- 提取公开 preview.17 Setup 内的 Update.exe，使用隔离安装布局运行实际 Squirrel CheckForUpdate 和 DownloadReleases。清单识别 preview17 到 preview18，读取 564,269,253 字节完整包并比对 SHA-256。两个版本的随包 Core 先后打开同一合成库，新版连续两次核对旧版作品 ID、歌词和设置值。
- 用安装载荷里的无头 Chromium 检查同一共享 Renderer 的 1 倍及 10 倍计划和任务中心，覆盖首访、搜索、翻页、详情和任务展开。真实 Windows 窗口重启验收及真实作品库留待桌面验收。
- GitHub 性能 CI 的 128 项定向测试、共享 Renderer 体积比较和桌面构建通过。后续旧基线的浏览器旅程未进入计划中心，旧版数组接口与夹具分页对象形状不兼容。报告上传另因路径含 .. 被拒绝。该 CI 的 Electron 和 Core 比较未执行。详见 https://github.com/hongbo31/rainfall-studio/actions/runs/46912156459。

## 公开更新源

源码 main 已推进，标签 v0.12.0-preview.18 固定在实际构建提交。Release 已设为公开 Latest。匿名访问 RELEASES 和完整 .nupkg 均返回 HTTP 200，3 项清单字段与构建记录一致。GitHub 记录的两项 SHA-256 与本地一致。完整包首尾各 64 KiB 经公开地址实际下载，比对本地内容一致。旧版 Update.exe 通过公开更新源识别到 preview18 并开始下载。单机公开下载过慢，在读到 13,664,256 字节后停止该验证。旧版读取并校验完整包的验证使用隔离目录中的同一批 release 资产。

公开地址 https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.18

## 独立安装包发布（2026-12-03）

Setup 初次上传返回 HTTP 404。先启用已校验的客户端更新源，随后通过现有网络代理单独重试 Setup，上传返回 HTTP 201。全部四项附件的名称、大小和 GitHub SHA-256 已与打包记录复核，公开 Latest 的安装包及校验文件均返回 HTTP 200。发布正文已指向本版 Setup。

| 资产 | 字节 | SHA-256 |
| --- | ---: | --- |
| RainfallStudio-0.12.0-preview.18-ad5ab24b2dc2-win-x64-Setup.exe | 563035136 | 5aa70f96a2fc77717e37a8c1f5599feb0c06ecf0fbd748930dbf6d3d2442e467 |
| RainfallStudioClient-0.12.0-preview18-full.nupkg | 564269253 | 4e190ebd1420a2baf360ddb1046176c4282e91922b8e27c7442ed365912f44b2 |
| RELEASES | 102 | 8a8dc8911fbb391f84ba0fb2d12e653aab5b80d46d3899963d8adc18779a953f |

本机产物和操作日志位于源码同级 build 目录的 release-preview18-20261202。构建记录为 records/rsb-884d1652.json。保留上一版成品。没有修改当前机器的桌面入口或运行中的客户端。
