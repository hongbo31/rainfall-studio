# preview.27 Windows 发布记录（2026-12-10）

## 原因与范围

用户要求把最新源码构建为 Windows EXE，上传 GitHub Releases，写明本次优化，并供客户端“检查更新”使用。发布基线是已验证的 `v0.12.0-preview.26`。旧 C 检出基于 11 月 28 日且有大量未提交改动；E 浏览器开发检出与主线分叉，不能整体覆盖已发布源码。因此仅从 E 检出移植尚未发布的汽水妙响旧失败通知修复与两条定向回归测试。谱乐弹窗修复已在 preview.26，不重复计入本版。

## 本次优化

- `src/main/qishui-studio-page.ts`：复用创作页提交新歌曲前，仅关闭上一次残留的“歌曲生成失败”通知，避免旧提示被误判为本次提交失败。
- 本次提交后若官网实际返回同一失败提示，仍按现有流程记录失败并进入原有重试逻辑，不跳过平台检查。
- `tests/qishui-studio-page.test.mjs`：覆盖旧提示清除后成功生成、实际新失败仍可被识别两种情况。
- `package.json`、`package-lock.json`：版本升至 `0.12.0-preview.27`。`handoff/` 记录发布范围、验证和回退。

上述 Main 执行器是浏览器 BAT 与 Windows 客户端的共用源码。浏览器在升级到此提交后使用同一行为；客户端仅在新版包安装后使用。未改桌面入口、账号库、作品或正式数据根。

## 构建与验证

已从源码提交 `a088358512a5d4659aa2c462297097363e90d473` 使用 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 构建。构建根为 `E:\WYX\wyx\rainfall-studio-build`（本次显式指定；应用代码不依赖此盘符），成品为 `release-preview27-20261210/out-release`。安装包中 3,566 项载荷与清单一致；SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium 和安卓 APK 布局通过隔离校验。相对 preview.26 的本地差分包为 2,559,327 字节。本机正式包已写入及校验哈希，保留旧版产物。

| 本机产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.27-a088358512a5-win-x64-Setup.exe` | 563,358,208 | `579f74831cddb183d55a9238efcdb8571ad1c3809d5cd2e5e3c0edd0bc6c3972` |
| `RainfallStudioClient-0.12.0-preview27-full.nupkg` | 564,592,578 | `452ca123ccd22b6382aa56e73caccdc856ff0f622e376d5112d6729fcaeb51c5` |
| `RainfallStudioClient-0.12.0-preview27-delta.nupkg` | 2,559,327 | `daeef0ffe619f793ecf3751ac48f5642e6bc3af730e2540429e7794907becd8b` |
| `RELEASES` | 102 | `0db0fd8913f470456646910b5851f602602f8ea4c7faa8dd64084adeba1346f9` |

在隔离构建源码上，`npm run typecheck` 通过；新增的两项汽水回归均通过。扩大运行 `tests/qishui-studio-page.test.mjs` 时有多条既有用例失败；单独重跑“灵感创作确认纯音乐切换”仍在本次改动执行前报 `QISHUI_GENERATE_UNAVAILABLE`。因此未声称整份测试文件全绿，新增用例与构建校验通过。该旧用例问题需另行处理，不作为本次汽水旧提示修复的结果。

源码及 `v0.12.0-preview.27` 标签已推送 GitHub。新增 `.github/workflows/publish-preview27.yml` 从固定标签在 Windows runner 上重建。Actions 运行 `48539984979` 的构建校验与上传步骤均成功；Release `https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.27` 已发布、设为 Latest，`draft=false`，六个资产均为 `uploaded`。本地差分包不在云端上传范围，客户端远端更新使用完整包，下载量约 565 MB。云端重建的二进制哈希与本机包不同，以远端资产为准。

| GitHub 实际资产 | 字节 | GitHub SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.27-a088358512a5-win-x64-Setup.exe` | 563,355,648 | `4ff52fa942e7b74672cdec44c7f623bdfb8c45afbf63f890aef5b3d6d19c84bc` |
| `RainfallStudioClient-0.12.0-preview27-full.nupkg` | 564,592,578 | `b08219fa4cfbe0c4930e1677a18b40c95b5d754a096d11c0a5fe0fe641ac2fb2` |
| `RELEASES` | 102 | `8fa0e44bacbe84d43d9dd9a3fb1bc561606816897b7b33a5ff9c073552e23a57` |

通过公开 `releases/latest/download/RELEASES` 读取状态 200，索引指向 `RainfallStudioClient-0.12.0-preview27-full.nupkg`，大小 564,592,578 字节，与 Release 资产一致。完整包及 Setup 的公开下载地址 HEAD 均返回 200，`Content-Length` 与 GitHub API 一致。因此已安装客户端的“检查更新”现在有可用的 preview.27 Latest feed；本轮没有实际在可见客户端点击该按钮。

未验证：可见 Windows 客户端实际点击“检查更新”、真实汽水官网生成。当前 Windows 用户的 `verified-desktop.json` 不存在，本轮未改桌面入口或数据根。遵守后台开发偏好，不启动可见客户端或重提歌曲。

回退：保留 preview.26 Release 和标签。如新构建或远端发布失败，不改变 Latest，也不清理当前可用包和用户数据。
