# Windows preview.34 发布记录

## 发布内容

以 GitHub Latest `v0.12.0-preview.33` 为更新基线，发布本地最新源码 `0.12.0-preview.34`。源码包含本地提交 `0934c91f6e309d485fa42c48722ab97fdaef4747` 的苏诺原 WAV 恢复、下载诊断、妙响工程清理调整，以及修复的苏诺测试夹具。

- 苏诺下载原 WAV 时若浏览器操作中断或重试弹窗被拦，在同账号浏览器上下文打开新标签并恢复会话，按已登记作品身份接续缺失的 A/B WAV，不重新生成歌曲。新增重试页、菜单和传输阶段日志，并显示具体失败版本。
- 妙响工程清理根据官网工程列表条目和项目 ID 定位「新项目」及「未命名工程」，逐项确认并核对删除结果，保留已有发行链接保护的工程，并处理列表加载期间新增的项目。
- 计划执行详情展示苏诺原 WAV 浏览器步骤，方便诊断操作停滞阶段。
- 更新源提供 preview.33 → preview.34 差分包和完整更新包。客户端可通过「配置中心 → 客户端更新 → 检查更新」获取新版。

## 文件与影响

- `package.json`、`package-lock.json`：升至 `0.12.0-preview.34`。
- `.github/workflows/publish-preview34.yml`：基于公开 preview.33 更新包构建、核验并发布安装包及更新资产。
- `src/main/suno-cn-browser-page.ts`、`src/main/plan-pule.ts`、`src/main/qishui-studio-page.ts`、`src/renderer/pages/PlanCenter.tsx`、`src/renderer/plan-execution-labels.ts`：下载恢复、工程清理及步骤诊断。
- `tests/suno-cn-browser.test.mjs`：修复既有页面测试循环引用未定义变量。

浏览器预览和 Windows 客户端共用本次 Main 源码。未迁移作品或账号数据，也未改动本机桌面入口或数据根。

## 构建、发布与验证

TypeScript、苏诺原 WAV 恢复 18 项测试及妙响工程清理 2 项测试通过。`tests/plan-workflow-refactor.test.mjs` 全量运行 138 项中通过 105 项、失败 33 项，存在未通过的既有计划工作流覆盖；因此不将完整回归标记为通过。

本机 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 成功，记录 `rsb-bc770a7c`，来源提交 `156fcfc6e2ad37d742baedcb0f9a11e5f462a2c0`。安装包解包载荷核对 3,565 个文件，随包 SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium 和 Android APK 检查通过。由于本机没有公开 preview.33 的更新包，未生成本机差分包；发布工作流负责下载公开基线并生成差分。

- 本机安装程序：[RainfallStudio-0.12.0-preview.34-156fcfc6e2ad-win-x64-Setup.exe](E:/WYX/wyx/rainfall-studio-build/release-preview34-20261215/out-local/RainfallStudio-0.12.0-preview.34-156fcfc6e2ad-win-x64-Setup.exe)，SHA-256 `9aeb65bf636229288d6b7b6640c290b483c313db8a00cfb6add36cc95d036e87`。
- 本机完整更新包 SHA-256 `25dffc722155489e7aa5adbcd5ea1bc69f6def2ae29163527e6d2592b869630c`。

源码已推送到 `main`，发布提交为 `0c5c9b5b19ee9407df9f5c8948cedf396e06e673`。GitHub Actions 发布工作流 `49515929485` 成功，Release 已公开并设为 Latest。Windows CI 构建核对安装程序载荷 3,565 个文件及 SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium、Android APK，并验证 preview.33 → preview.34 差分更新包为 2,309,692 字节。Release 有 10 项资产，安装包、完整更新包、差分包及校验文件均已上传。

- [GitHub Release v0.12.0-preview.34](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.34)，`draft=false`、`prerelease=false`，`/releases/latest` 返回本版本。
- Windows 安装程序：[RainfallStudio-0.12.0-preview.34-0c5c9b5b19ee-win-x64-Setup.exe](https://github.com/hongbo31/rainfall-studio/releases/download/v0.12.0-preview.34/RainfallStudio-0.12.0-preview.34-0c5c9b5b19ee-win-x64-Setup.exe)，SHA-256 `398dd9dbb517f8a8f8835cb97d3ddec930c16a759aae35f2f35902383e07ce45`。
- 完整更新包 SHA-256 `bdcd165cf75e958ce27cd7f1e751d044f455bd3e930c130287e450caa77a9b49`。
- 差分更新包 SHA-256 `3aaecfb41e735bf5600cbdb3663881b3f889e28081606296020db2dfd5ec2ef1`，大小约 2.20 MiB。
- `rainfall-update-delta.json` SHA-256 `7fdc68b822116d9d1b848a3944f453ad7e33f4a27083c95a43dee8e8fc5def4c`，`RELEASES` SHA-256 `ff4c161ab6cea11e032934bf0f7df12480d6ea0025b8c9638211f98e6dcf6422`。

单独触发的性能回归 workflow `49515929843` 未通过。首个 `fanqie-download-worker` 用例在 `CenterStore.validate` 因 fixture 缺少 workflow connections 报 `WORKFLOW_CONNECTIONS_REQUIRED`，其后步骤被跳过；它不是 preview.34 发布 workflow 的门槛。此问题已记录为后续测试夹具修复项，不影响本次 Windows 包和更新清单的构建校验。

已完成本机 TypeScript、苏诺 18 项、妙响 2 项定向验证以及本机隔离安装包验证。计划工作流测试仍有 33 项未通过，不能视作全量回归通过。未在可见客户端实际点击检查更新，未更改桌面入口、数据根或执行真实官网写入。用户可在客户端「配置中心 → 客户端更新」点击「检查更新」。

## 回退

保留 preview.33 和当前桌面入口。若 preview.34 更新或执行异常，可暂停使用新版本并回退至已验证的 preview.33；代码修复另发新版本，不改写已发布资产。
