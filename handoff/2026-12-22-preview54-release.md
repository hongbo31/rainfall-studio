# Windows preview.54 发布交接

本次将本机 preview.52 和 preview.53 已验收的改动纳入公开 Windows x64 安装器。计划和任务中心打开时直接分页，计划列表同时返回平台及分页偏好。任务页随列表返回关联计划状态，用户打开单个计划的阶段明细时再读取相应记录与截图。Windows 和浏览器共用这些 Core 和界面改动。[首屏验收](2026-12-22-center-first-load.md) · [展开验收](2026-12-22-task-expansion.md)

版本位于 `package.json` 与 `package-lock.json`。发布流程 `.github/workflows/publish-preview54.yml` 调用 `Build-Latest.ps1`，校验安装包、随包运行时以及从公开 preview.51 重建差分。GitHub 更新源包含完整包、差分包、更新清单及校验文件。preview.48 直接升级的单次重启兼容同步指向本版本，随包包含公网登录配置。实际安装与更新按用户原有作品库路径运行。

可通过正式发布流水线查看回归与产物校验。真实会员和发布平台数据不用于验收。使用原安装路径的客户端可在配置中心检查更新。当前桌面入口和数据目录沿用已有验收指针。需要停止分发时可将上一已验证发行版恢复为 GitHub Latest，并保留当前及上一版本的校验资产。