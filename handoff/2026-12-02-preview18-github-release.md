# Rainfall Studio 0.12.0-preview.18 Windows 发布交接

## 发布范围

Windows x64 安装版从 0.12.0-preview.17 升至 0.12.0-preview.18。源码来自当前开发工作区快照。变更涵盖计划与任务中心性能、AI 作词历史分页及歌名规则、苏诺之音 WAV 下载和番茄音乐上传诊断。网页预览与 Windows 客户端共用业务逻辑。发布快照沿用 npm 锁定依赖，未纳入本地 pnpm 配置草稿，交接中的本机路径与素材明细用通用描述代替。

## 构建与发布

使用 PowerShell 7 执行 Build-Latest.ps1 的 Local、Installer、DeferCleanup 选项。GitHub Latest Release 提供 Setup.exe、Setup 校验文件、RELEASES 和同名完整 Squirrel .nupkg。包名保留 RainfallStudioClient。更新源沿用 GitHub Releases 的 latest/download。用户在配置中心的客户端更新面板检查更新，下载完成后可重启安装。

## 验证与回退

构建和升级记录由发布完成后的交接补齐。真实作品库与可见客户端验收遵循桌面交付规范。保留 preview.17 的标签、安装包和完整更新包。若发现新版问题，可恢复上一版本为 GitHub Latest，阻止后续用户接收有问题的更新。已升级客户端通过更高版本的修复包前进，降级前先核对作品库兼容性。

## 打包校验兼容

首次构建的随包验证仍从总览快照取作品数组，遇到分页读取改造后退出。scripts/verify-portable-build.cjs 改用当前 Core 的 works.page 检查空库，仍验证 SQLite 文件创建和重开。回退代码时，包验证应使用目标版本实际提供的作品读取接口。
