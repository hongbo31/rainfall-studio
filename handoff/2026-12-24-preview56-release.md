# Windows preview.56 发布交接

基于公开 preview.55 与本地 12 月 24 日优化构建 Windows x64 安装器。

- 配置中心的提示词管理新增风格模块，支持导入、检索与预览。账号发布模板可选择风格或原提示词。豆包、网易天音手动作词可采用风格规则。[风格来源](2026-12-24-lyric-style-sources.md)
- 妙响改进歌曲参数确认卡定位，任务明细可打开原对话核对。[参数确认](2026-12-24-miaoxiang-parameter-confirmation.md)
- 妙响经典模式在点击下载后跳转时，继续接收本次关联下载。两版已下载且明确在写入前失败时，可继续归档并复用原文件。[下载跳转](2026-12-24-qishui-download-navigation.md) · [续归档](2026-12-24-miaoxiang-staged-archive-recovery.md)
- Windows Setup 继续包含公网密码登录和 GitHub 更新。preview.55 为差分基线，完整更新包同时提供。

公开交接摘录技术路线与验证范围。现场账号、作品和执行记录留在本地原始交接。需要回退分发时，可将上一已验证的正式发行版恢复为 GitHub Latest。

## 正式发布及验证

北京时间 2026-12-24 12:53:10 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.56)。main 与发布标签对应 653becbf6cf7aa49aec86ed5f9698968672c4de1。正式 Build-Latest.ps1 从隔离源码构建 Windows x64 安装包，37 项更新与登录回归通过，安装器与清单中的 2,966 个载荷一致，随包 SQLite、PowerShell 7、媒体工具、Sharp 与 Chromium 通过验证。10 个发行文件在上传后逐项核对。安装器 SHA-256 为 48916647d3e00005f8fbc282214fab0d7d84b9f064fed816fbb914e8fb6109e8。 [本机 EXE](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/out/RainfallStudio-0.12.0-preview.56-653becbf6cf7-win-x64-Setup.exe) · [公开更新源](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/public-feed-check.json)

安装版 preview.55 使用本机隔离完整包验收 Squirrel 自动更新。开启后台时保留隐藏状态和原隔离数据路径并启动 preview.56，关闭后台时更新就绪后等待手动操作。正式发布后从原 preview.55 点击「检查更新」，GitHub Latest 差分包 1,975,871 字节，界面显示已下载 1,929.6 KB 与 100.0%。校验并安装完成后后台打开新版，显示登录工作台，公网密码登录服务可连接。联网登录验收未使用真实会员凭据。 [后台更新](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/native-auto.json) · [关闭后台](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/native-disabled.json) · [公开升级](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/update-live-check.json)

TypeScript 通过，妙响确认卡、导航接收和相邻流程 9 项通过。账号模板界面合并跑出现一次等待超时，独立重跑 4 项全通过。原 ZIP 导入用例沿用之前同源码测试证据，其余作词风格、续档及任务中心定向用例通过。独立性能流水线复现上版的番茄夹具 WORKFLOW_CONNECTIONS_REQUIRED 与报表上传路径错误。发布验收使用隔离库并保留当前桌面交付指针。 [业务回归](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/release-focused-tests.log) · [账号界面重跑](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/accounts-candidate.log) · [妙响回归](E:/WYX/wyx/rainfall-studio-build/release-preview56-20261224-124156/qishui-focused-tests.log) · [性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/51511550525)
