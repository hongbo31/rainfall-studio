# Windows preview.31 发布（2026-12-13）

## 目标和改动

从 GitHub `main` 的 preview.30 发布提交建立干净发布分支，把 E 盘合入后的本地源码和回归文件带入 preview.31。E 盘检出内已有的执行截图、诊断日志和无关的本地交接文件不进入公开提交或安装包；与本次纳入源码相关的汽水 15 分钟等待交接一并保留。

- `package.json`、`package-lock.json`：版本提升到 `0.12.0-preview.31`。
- `.github/workflows/publish-preview31.yml`：固定从该版本标签构建 Windows x64 安装程序；核对 preview.30 → .31 完整/差分更新资产及 SHA-256，全部核验后发布为 GitHub Latest。
- `src/`、`tests/`：纳入 E 盘最新代码差异。主要覆盖妙响创作/导出/汽水发行衔接（包括发行就绪等待从 10 分钟延长到 15 分钟）、苏诺 WAV 超时恢复、咪咕页面自动化、任务和计划步骤记录。
- `docs/project/board.md`、`handoff/PROJECT-HANDOFF.md`、`handoff/2026-12-13-qishui-release-data-timeout.md`：记录版本范围、汽水等待改动和交付状态。

## 影响范围

浏览器预览和 Windows 客户端共用源码；客户端更新通过 GitHub Latest 的更新索引提供差分包，并保留完整包路径。未修改安装用户的作品库、账号配置或桌面入口。发布分支不带入本地 `diagnostics/` 文件。

## 验证

- 候选 TypeScript：已通过；当前源码增加 15 分钟发行就绪等待后会再次检查。
- `Build-Latest.ps1 -Local -Installer -DeferCleanup`：首个候选构建通过（3,564 项载荷、SQLite/PowerShell/FFmpeg/Sharp/Chromium/APK 验证）；其后加入 15 分钟发行等待改动，最终候选构建仍待重跑。输出位于 `E:\WYX\wyx\rainfall-studio-build\release-preview31-20261213`。本机未用占位基础哈希生成差分包，差分由 GitHub Actions 基于 preview.30 生成。
- GitHub Actions 差分构建、10 项 Release 资产上传及 Latest 更新：待执行。
- 真实平台页面、收费生成/发布、已安装客户端点击检查更新：未执行。

## 回退

本版发布后保留 preview.30 Release 与完整安装包作为回退。若需撤销代码行为，应从 preview.31 源码另发修复版本，不重写已发布 Release；桌面安装和数据目录按现有客户端更新策略处理。