# preview.28 Windows 发布记录（2026-12-11）

## 原因与发布范围

用户要求重新打包最新代码、上传 GitHub Releases、写清本次优化，并使客户端“检查更新”获得最新版。以 `v0.12.0-preview.27` 的已发布源码为基线，只移植 E 开发检出当前已修改或新增的源码、测试和七份专项交接。C 检出仍基于 11 月 28 日的旧提交，不能整体打包。E 分支未修改的 `src/main/browser-accounts.ts` 与 `src/renderer/components/PlanWorkflowCanvas.tsx` 相对主线会移除现有接口或工作流节点，保留主线版本。

## 本次优化内容

1. **妙响 AI 写歌与汽水链接发行**：增加经典/AI 写歌模式、模型及素材配置、同轮两首候选识别、分轨导出和发行链接；计划中打开汽水官网发行页后仍要求用户核对实际授权步骤，取得链接本身不记为发布完成。旧配置默认经典模式。见[设计与实施](2026-12-11-miaoxiang-ai-song-design.md)。
2. **咪咕/番茄静态封面**：发布模板或艺人可关闭自动出图，选用符合配置分辨率的正方形静态封面；旧配置仍默认生成封面，资产复用现有本地库和备份。见[封面交接](2026-12-11-miaoxiang-publication-static-cover.md)。
3. **汽水生成恢复**：等待已有生成队列结束后再提交新作；官网明确拒绝时刷新并按既有上限重跑作词/描述；生成等待期的新失败提示进入同一流程，排除旧作品及旧通知误判。见[队列与拒绝](2026-12-11-qishui-queue-and-rejection-refresh.md)及[失败提示](2026-12-10-qishui-generation-failure-during-wait.md)。
4. **谱乐与苏诺下载适配**：谱乐下载弹窗瞬时遮挡或控件变化时重扫、重试缺失原曲；苏诺识别当前“我的歌曲”双首作品行、改名菜单及两阶段 WAV 按钮，保留作品身份校验和旧页面路径。见[谱乐恢复](2026-12-11-qishui-rejection-and-pule-download.md)和[苏诺控件](2026-12-11-suno-song-menu-wav-controls.md)。

范围涉及共用 Main/Core、共享 schema、账号及计划表单、执行界面和定向测试。浏览器版与 Windows 客户端采用同一业务源码；未改既有作品、账号库、正式数据根、桌面入口或旧版回退包。

## 验证状态

E 开发检出 TypeScript 检查通过；妙响 AI 写歌相关 12 文件无头回归记录 56/56。本轮 QA 复核静态封面、AI 写歌、汽水队列/拒绝和苏诺新界面共 33/33。隔离正式构建源码的 TypeScript 检查也通过。扩大运行旧计划中心测试仍有 17 项失败，全量苏诺旧断言仍有 11 项失败；不能声称全仓测试全绿。

从源码提交 `86f3bcc656c9cfa51ef61d14ef908959d9bebc06` 执行 `Build-Latest.ps1 -Local -Installer -DeferCleanup`。本次显式使用 `E:\WYX\wyx\rainfall-studio-build` 作为构建根，应用程序不依赖该盘符。安装包 3,566 项载荷与清单一致；SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium 和安卓 APK 布局通过隔离验证。相对 preview.27 的本地差分包为 2,367,055 字节。新包及校验文件已落盘，旧包与桌面入口保留。

| 本机产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.28-86f3bcc656c9-win-x64-Setup.exe` | 563,378,688 | `58792ffe55f17d8365dd9ec6c336d5d371165a686c46137750a45e74deb822a8` |
| `RainfallStudioClient-0.12.0-preview28-full.nupkg` | 564,613,925 | `41612ed2c7d5ad38e5eabffcc9a7bb4b212c38cee657798bee603c145f134f5a` |
| `RainfallStudioClient-0.12.0-preview28-delta.nupkg` | 2,367,055 | `c730b8437385c0b0d48e9f23c8e4031f9f306a571255d0a1e0b9f65e7e0648ef` |
| `RELEASES` | 102 | `6713eeb2f53841fc1dd2f3f3fd5dcadcf9404496847ceec4a329693f9079dae6` |

GitHub 源码和 `v0.12.0-preview.28` 标签已推送。`.github/workflows/publish-preview28.yml` 从固定标签在 Windows runner 上重建、校验并上传六个文件。Actions 运行 `48694875476` 的构建和上传步骤均成功；Release `https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.28` 已发布并设为 Latest，`draft=false`，六项资产均为 `uploaded`。本地差分包不在云端上传范围；远端更新使用约 565 MB 的完整包。云端重建二进制哈希与本机包不同，以 GitHub 资产为准。

| GitHub 实际资产 | 字节 | GitHub SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.28-86f3bcc656c9-win-x64-Setup.exe` | 563,376,640 | `3ea503dc3992e3c6a7e843af5ba5f98a2cbab9cd6fbdeb40b66bdd50b3a617a2` |
| `RainfallStudioClient-0.12.0-preview28-full.nupkg` | 564,613,921 | `2f2124a89a44bd11bc9ba5206a72f5154705d6eff93e2a5e7ef1c308a229f160` |
| `RELEASES` | 102 | `52cef6c0342e6a2cd9a7b496c5e884b0875d9ba1e8cc0e88c65ef114e1510905` |

公开 `releases/latest/download/RELEASES` 返回 200，其 SHA-256 与 GitHub 摘要一致，索引指向 `RainfallStudioClient-0.12.0-preview28-full.nupkg`、大小 564,613,921 字节。完整包和 Setup 的公开下载地址 HEAD 均返回 200，`Content-Length` 与 API 一致。已安装客户端的 Latest 更新源现可提供 preview.28；未在可见客户端内实际点击更新按钮。

未验证：真实官网付费生成、完整歌曲下载和正式发布；可见 Windows 客户端安装及实际点击“检查更新”。本轮遵守后台开发偏好，不重启在用客户端、不重提未知结果歌曲、不代替用户接受合同或授权。

## 后续与回退

若构建或发布失败，保留 preview.27 Latest、在用桌面入口及所有数据。若新版行为需回退，保留旧 Release/标签和数据根，只撤销本轮选择性移植代码；对已生成但状态未知的歌曲先核对供应商回执，不能重新收费提交。
