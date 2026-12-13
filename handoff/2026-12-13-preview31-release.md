# Windows preview.31 发布（2026-12-13）

## 目标和改动

从 GitHub `main` 的 preview.30 发布提交建立干净发布分支，把 E 盘合入后的本地源码和回归文件带入 preview.31。E 盘检出内已有的执行截图、诊断日志和无关的本地交接文件不进入公开提交或安装包；与本次纳入源码相关的汽水 15 分钟等待交接一并保留。源码已推送到 GitHub `main`，发布标签指向 `c97762b9ed9b5a76d80f889637e1c627fbee0bb8`。

- `package.json`、`package-lock.json`：版本提升到 `0.12.0-preview.31`。
- `.github/workflows/publish-preview31.yml`：固定从该版本标签构建 Windows x64 安装程序；核对 preview.30 → .31 完整/差分更新资产及 SHA-256，全部核验后发布为 GitHub Latest。
- `src/`、`tests/`：纳入 E 盘最新代码差异。主要覆盖妙响创作/导出/汽水发行衔接（包括发行就绪等待从 10 分钟延长到 15 分钟）、苏诺 WAV 超时恢复、咪咕页面自动化、任务和计划步骤记录。
- `docs/project/board.md`、`handoff/PROJECT-HANDOFF.md`、`handoff/2026-12-13-qishui-release-data-timeout.md`：记录版本范围、汽水等待改动和交付状态。

## 影响范围

浏览器预览和 Windows 客户端共用源码；客户端更新通过 GitHub Latest 的更新索引提供差分包，并保留完整包路径。未修改安装用户的作品库、账号配置或桌面入口。发布分支不带入本地 `diagnostics/` 文件。

## 验证

- TypeScript：最终源码检查通过。
- `Build-Latest.ps1 -Local -Installer -DeferCleanup`：最终源码候选隔离构建通过，安装程序解包校验 3,564 项载荷，随包 SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium 和 APK 验证通过。成品目录：`E:\WYX\wyx\rainfall-studio-build\release-preview31-20261213\out-local-final`。本机 Setup SHA-256：`ad68f54793e686405407662488f82d02d9823d54a324b26d399ebed79a10247b`。本机为隔离完整包构建，真实差分由 GitHub Actions 生成。
- GitHub Actions [发布构建](https://github.com/hongbo31/rainfall-studio/actions/runs/49127053762)成功；验证 preview.30 → preview.31 差分及完整包，10 项 Release 资产全部上传，Release 已设为 Latest：[v0.12.0-preview.31](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.31)。官方 Setup SHA-256：`018cac31621c6a1fe20d05b37480de981c8e0f3cc4cbcad104a09139953014fa`；官方差分包 2,412,930 字节，SHA-256：`3121d9b00fae3281e522f2dc494d1e1c4d5ae41be2a29156428b8258e676c2bd`；完整更新包 564,677,382 字节。
- 真实平台页面、收费生成/发布、已安装客户端点击检查更新：未执行。

## 回退

本版发布后保留 preview.30 Release 与完整安装包作为回退。若需撤销代码行为，应从 preview.31 源码另发修复版本，不重写已发布 Release；桌面安装和数据目录按现有客户端更新策略处理。