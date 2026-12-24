# Windows preview.55 发布交接

本次从公开 preview.54 叠加 12 月 23 日本机代码，在隔离检出打包。原工作树、桌面验收入口和正式作品库沿用原交付。

- 平台账号可编辑备注与每日限额，续用账号 ID 和浏览器资料。支持恢复的平台任务检测到会话失效后等待同账号补登，再从安全步骤继续。[账号管理与补登](2026-12-23-platform-account-recovery.md)
- 汽水与妙响改进纯音乐开关和歌曲编辑器定位。妙响按 A/B 保存导出进度，可以从原会话补导缺失的一版。[纯音乐恢复](2026-12-23-qishui-pure-switch-recovery.md) · [双曲补导](2026-12-23-miaoxiang-export-resume.md)
- 谱乐并发同名作品分别保存音频、歌词和封面。各发布平台的新封面采用对应版本的歌名，继续识别旧封面命名。人工投稿材料包清单升为 v2，记录每版文件名。[平台巡检](2026-12-23-platform-daily-run.md) · [材料命名](2026-12-23-publication-cover-filenames.md)
- 正式构建改进临时副本清理和磁盘占用统计。Windows 安装包包含公网登录与 GitHub 更新，preview.54 是本次差分基线。[清理与回退](2026-12-23-isolated-packaging-retention.md)

验证记录将包含安装包文件清单、登录、差分与退回完整包检查以及已有平台回归的状态。需要回退公开分发时，可将上一已验证发行版恢复为 Latest。已输出的作品归档和 ZIP 可按各批次原清单读取。

## 正式发布与验收

北京时间 2026-12-23 19:52:29 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.55)。main 和发布标签对应 21b5325c7710e4be1ade3f5a8931680ca2396cbb。使用本机隔离检出的 Build-Latest.ps1 正式构建，登录与更新回归 37 项通过，安装器载荷匹配 2,965 项文件，随包 SQLite、PowerShell 7、媒体工具、Sharp 和 Chromium 通过。GitHub 上 10 个发行文件逐项核对大小、SHA-256，完整包和差分索引在公开 Latest 可读取。Windows x64 EXE 的 SHA-256 为 a5f7f10674c18e893af8f67d55c0a2c6ee514fe3c6c875dc35abc6a66f62e2d8。 [本机 EXE](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/out/RainfallStudio-0.12.0-preview.55-21b5325c7710-win-x64-Setup.exe) · [公开更新源核对](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/public-feed-check.json)

Windows 隔离验收使用正式 preview.54 与候选完整包，保持 Squirrel 实际安装和启动行为，仅将下载地点设为本机测试源。后台模式开启时静默重启到 preview.55，监视旧窗未唤醒、新进程无可见主窗口，并核对沿用原隔离工作区。关闭后台模式时下载完成后继续等待手动更新。新版公网账号服务可连接、密码登录页可用。正式本机便携入口与库保持原交付。 [自动重启](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/native-auto.json) · [关闭后台](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/native-disabled.json)

发布后从正式 preview.54 点击「检查更新」，由 GitHub Latest 下载 1,959,722 字节差分，进度条显示 1,913.8 KB 和 100%。Squirrel 校验、重建并安装后，在隔离 Windows 启动 preview.55，确认显示登录工作台、可连接公网密码登录服务。登录页检查未提交真实会员凭据。 [公网升级记录](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/update-live-check.json)

TypeScript 校验、28 项账号、材料包、妙响双曲及媒体定向用例通过。番茄同名艺人 ID 两项核对用例在公开 preview.54 和候选同样失败。独立性能流水线仍复现旧番茄夹具 WORKFLOW_CONNECTIONS_REQUIRED 及报表路径错误。真实官网授权发布与谱乐剩余历史回放仍待核对。 [定向回归](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/release-focused-tests.log) · [媒体补跑](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/cover-media-test.log) · [旧版身份用例](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/fanqie-baseline-identity.log) · [新版身份用例](E:/WYX/wyx/rainfall-studio-build/release-preview55-20261223-193657/fanqie-candidate-identity.log) · [性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/51323652757)
