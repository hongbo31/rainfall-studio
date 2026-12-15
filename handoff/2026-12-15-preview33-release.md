# Windows preview.33 发布记录

## 本次内容

以 GitHub preview.32 为更新基线，发布本地最新源码 `0.12.0-preview.33`。源码包含本地网易天音流程优化，以及汽水详情编辑器入口的一次性输入点击回退。

- 网易云音乐与网易天音在账号管理中分开维护，使用隔离的账号和登录会话。已有天音计划保留历史账号引用，允许编辑后改绑专用账号。
- 网易天音计划从官网首页按配置的文案和词人提交，读取本轮新作品的歌名和稳定歌词；计划下游可选用天音以及 AI 作词节点的返回字段。处理新作品卡出现而歌词面板还停留在上一首的情形。
- 计划节点按当前执行顺序需要时才打开对应浏览器，会话随计划轮次收尾。妙响工程清理处理「新项目」和「未命名工程」，保留跳转链接引用的工程。
- 汽水歌曲详情中，唯一、可见、启用的「编辑器」入口遇到页面命中检测失准时，补一次 Playwright 输入点击，并记录这次操作。发行入口继续执行发布前校验。
- GitHub Latest 提供 preview.32 → preview.33 差分更新和完整包。客户端在「配置中心 → 客户端更新」点击「检查更新」即可获取新版。

## 文件与影响

- `package.json`、`package-lock.json`：版本升至 `0.12.0-preview.33`。
- `.github/workflows/publish-preview33.yml`：以公开 preview.32 更新包构建、核验 Windows 安装包与差分资产，上传后校验资产清单并发布 Latest。
- `src/main/qishui-song-detail-action.ts`：在详情按钮命中检测失准时补一次输入点击。
- `handoff/PROJECT-HANDOFF.md`、`docs/project/board.md` 和本文件：记录变更、影响、验证与回退。

浏览器预览和 Windows 客户端共用本次 Main 源码。本次不会迁移作品或账号数据，不会改动本机桌面快捷方式或数据根。

## 构建、发布与验证

源码提交 `36d6e8f259291e4fe4ef29c2af5f0548956960cb` 已推送到 GitHub `main`。本机 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 成功，构建记录为 `rsb-6dd3837c`，隔离安装包载荷核对 3,565 个文件，随包 SQLite、PowerShell、FFmpeg、Sharp、Chromium 和 Android APK 验证通过。

- 本机安装程序：[RainfallStudio-0.12.0-preview.33-36d6e8f25929-win-x64-Setup.exe](E:/WYX/wyx/rainfall-studio-build/release-preview33-20261215/out-local/RainfallStudio-0.12.0-preview.33-36d6e8f25929-win-x64-Setup.exe)，SHA-256 `ac0222830d3dac49a6fd82b93bbf00b6f764d37d37b13753805f29d6000b669c`。
- 完整更新包 SHA-256 `77c780af6c50e09abaefc048479cb0a374d0ddbb3c706bbcc0e9919e847181f5`。本机缺少公开 preview.32 完整更新包，因此本机只生成了完整更新包；发布工作流会下载 GitHub 已发布且校验过的 preview.32 基线后再生成差分包。
- TypeScript 检查通过；本次新增的汽水详情编辑器入口回归用例单独通过。汽水页面完整测试未完成，运行期间存在并行测试进程，部分旧页面交互用例超过 25 秒测试时限，不计为通过。

GitHub Actions 发布任务 [49481787765](https://github.com/hongbo31/rainfall-studio/actions/runs/49481787765) 成功。Release [v0.12.0-preview.33](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.33) 已公开并设为 Latest，非草稿，共 10 个资产。更新索引经 GitHub 下载验证，基线 `0.12.0-preview.32`、目标 `0.12.0-preview.33`，与上传包及 `RELEASES` 一致；各 SHA-256 sidecar 和 GitHub 资产摘要一致。

- Windows 安装程序 `RainfallStudio-0.12.0-preview.33-36d6e8f25929-win-x64-Setup.exe`，563,486,208 字节，SHA-256 `16acc31f8b500144c259607575a7e06e2bf44ffff99239ad180a543106d6de4a`。
- 客户端差分包 `RainfallStudioClient-0.12.0-preview33-delta.nupkg`，2,364,080 字节，SHA-256 `11c1822087b2e98f23a5ff9c47626d2aff9028ecc70b6e8ffffb40b00d1f0e9e`。
- 完整更新包 `RainfallStudioClient-0.12.0-preview33-full.nupkg`，564,720,570 字节，SHA-256 `b10d37190d6e5181f86e200eff982170a13d6da6ed691e1cd032fa92a2fda9a8`。
- 更新索引 `rainfall-update-delta.json`，SHA-256 `6279adc5edcf812887100cdfe11037cd1792f7b5f626fad26f18f43d6c33788b`。

本机完整汽水测试文件运行统计 105 项中通过 97 项、失败 7 项、取消 1 项；期间另一个进程也在运行同一测试文件，失败用例包含超时，未据此判定汽水功能回归。新增编辑器入口回归用例单独通过，TypeScript 检查与 Build-Latest Windows 隔离包验证通过。真实官网页面和可见客户端按钮未做验收，不能声称本机已点击检查更新。

## 回退

保留 preview.32 和既有本机版本。若 preview.33 发布或更新校验失败，保持 preview.32 为 Latest。代码回退另发修复版本，不改写已发布资产。桌面入口只有完成原生验收后才可切换。
