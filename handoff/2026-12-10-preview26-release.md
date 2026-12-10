# preview.26 Windows 发布记录（2026-12-10）

## 原因与范围

用户要求用当前最新源码重新构建 EXE，发布到 GitHub Releases，并让已安装客户端通过“检查更新”获得新版。`v0.12.0-preview.25` 标签已占用，但 GitHub 仍未创建对应 Release，因此本轮使用新版本 `0.12.0-preview.26`，不移动旧标签。

本轮从 `origin/main` 的 preview.25 已发布源码提交起步，纳入 E 盘浏览器开发检出的 `src/main/pule-session.ts` 最新弹窗关闭修复。版本号更新 `package.json` 和 `package-lock.json`。浏览器版与 Windows 客户端共用该 Main 代码；未更新用户现有桌面入口或数据根。

## 构建和验证

构建前：待执行。`Build-Latest.ps1 -Local -Installer -DeferCleanup` 须从提交后的隔离检出运行；仅构建通过压缩包清单、哈希和随包组件校验后才可发布。

GitHub Release 和更新源：待执行。必须确认 Release 资产及 `RELEASES` 指向 preview.26 后，方可声称应用内可更新。

未验证：可见 Windows 客户端安装与真实谱乐页面下载流程。不会自动启动客户端或重提歌曲。

回退：保留 preview.24 已发布 Release、preview.25 标签及原有构建产物；若 preview.26 构建或发布失败，不切换 Latest，不清理或覆盖已验证版本。
