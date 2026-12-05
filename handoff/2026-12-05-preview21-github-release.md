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
