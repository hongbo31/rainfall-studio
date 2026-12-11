# preview.29 Windows 发布记录（2026-12-11）

## 原因与范围

用户要求将最新代码重新打包为 Windows exe 客户端，上传 GitHub Releases，写清本次优化，并让已安装客户端通过「检查更新」获取最新版。本轮以已发布的 preview.28 `main` 为基线，选择性移植 E 盘开发检出中实际不同的源码、测试、方案和交接。未复制开发检出中的旧版 `package.json` / 锁文件、诊断数据及相对主线退步的浏览器账号和工作流画布文件；在隔离检出将版本设为 `0.12.0-preview.29`。

## 本次优化

1. 客户端更新显示下载量、百分比、速度与停顿状态。更新器可验证并串接历史差分包，缺链或校验失败时回退完整包；正式构建默认从上一公开发行版选择基包。浏览器预览与 Windows 客户端共用设置界面，安装版负责实际下载。
2. AI 作词在重新命名仍得不到有效、不重复的歌名后，按既有提示词引擎重新创作歌词与歌名，限制次数并保留最终草稿；重复标题不进入歌曲生成。
3. 妙响适配经典模式候选详情和导出弹窗加载、发布授权标题出现后的等待，并在流程成功收尾时按既有确认范围清理账号内精确名为「新项目」的工程，包括历史同名工程；苏诺账号面板、汽水发行截止与画布重试同轮适配。
4. 番茄音乐按账号核对上传授权，识别新上传行的失败回执并最多重试三次；谱乐适配当前作品行的 WAV 菜单与确认框。计划中心按实际发布平台筛选妙响计划，列表工具栏显示最近执行状态。
5. 文本 API 配置集中在新增/编辑窗口中，保留已有凭据读取与验证边界。

具体实现、影响及回退见本轮 `handoff/2026-12-11-*.md` 专项记录。相关 Core、Main、共享 schema 和 renderer 同时供浏览器版及 Windows 客户端使用；旧作品、正式数据根和桌面入口未修改。

## 验证与边界

隔离候选 TypeScript 检查通过；客户端更新 43/43、番茄失败重试 4/4、妙响收尾集成 5/5、谱乐同首确认框重试 1/1、AI 作词新重作场景 3/3、计划筛选与保留 6/6、文本 API 界面 1/1。旧妙响授权模拟页补齐当前标题；谱乐无弹窗重试测试的整段预算由 2 秒改为 6 秒。一个旧歌词蓝本并行测试仍有与本轮命名重作无关的断言差异，未宣称全量测试通过。

正式本机隔离构建源码提交 `2ec25f8293635ac497105fb02fcef6c6de5a73b2`，使用 `Build-Latest.ps1 -Local -Installer -DeferCleanup`，构建根显式设为 `E:\WYX\wyx\rainfall-studio-build`，应用运行不依赖该盘符。第一次构建等待公开 preview.28 完整包下载时本机网络过慢，主动中止，未交付该次候选。第二次用本机已校验 preview.28 基包 SHA-256 `41612ed2c7d5ad38e5eabffcc9a7bb4b212c38cee657798bee603c145f134f5a` 完成隔离验证：Setup 载荷清单 3,566 项一致，SQLite、PowerShell 7、FFmpeg/FFprobe、Sharp、Chromium 与安卓 APK 布局通过；差分包 2,316,767 字节，并在本机验证还原。正式云端发布须用已公开 preview.28 基包重新生成差分，不能上传本机差分。

| 本机验证产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.29-2ec25f829363-win-x64-Setup.exe` | 563,385,344 | `6bf1b9930b715c2a6402443661055e42918088e55457bed63e160380777ee712` |
| `RainfallStudioClient-0.12.0-preview29-full.nupkg` | 564,618,748 | `e46a5afa0660311a8b9ef97cecaf0f0bac4a1aa5e484959d05593302f1b07269` |
| `RainfallStudioClient-0.12.0-preview29-delta.nupkg` | 2,316,767 | `61f3656c9ad5218b214a07cd17013fec5726fa277f75aaa4b8114f29ffab85fc` |
| `rainfall-update-delta.json` | 898 | `2cfe1fc4089510ae193394ad1f8f5978e6cadba95db7a718a28151ff37609350` |

本机产物位置：`E:\WYX\wyx\rainfall-studio-build\release-preview29-20261211\out-local-verified`。源码和标签 `v0.12.0-preview.29` 已推送到 GitHub，均指向上述构建提交。

GitHub Actions 运行 [48749794918](https://github.com/hongbo31/rainfall-studio/actions/runs/48749794918) 从该固定标签重新构建，构建校验和上传步骤均成功。[preview.29 Release](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.29) 已发布并设为 Latest，`draft=false`，10 项资产均为 `uploaded`（Setup、完整包、差分包、RELEASES、差分索引及各自 SHA-256 附件）。云端二进制与本机产物哈希不同；用户更新以 GitHub 附件为准。

| GitHub 实际资产 | 字节 | GitHub SHA-256 |
| --- | ---: | --- |
| `RainfallStudio-0.12.0-preview.29-2ec25f829363-win-x64-Setup.exe` | 563,386,368 | `ae6437addd199bc28a604b60f225c4215aa462d8f9b22deaba3b838ca882b7e5` |
| `RainfallStudioClient-0.12.0-preview29-full.nupkg` | 564,618,745 | `ba58666bfdf340e4a9e5ec37e0c09e0f0ac4a93b6e56cd55a8b2908e8a931fb8` |
| `RainfallStudioClient-0.12.0-preview29-delta.nupkg` | 2,316,762 | `f10f1a08329ac71d48cb482e3459e66f86651ffcefcc21b44a2e805240ddd021` |
| `rainfall-update-delta.json` | 898 | `3735559094dfef66705cb7a62b272e61fcf98360f9f2e590a23eb9a7e938a294` |
| `RELEASES` | 102 | `0f0d3d7616d8e98eae43e5d51ec27294f6a221cf46fe88055623c07c42bf434a` |

公开 `releases/latest/download/rainfall-update-delta.json` 与 `RELEASES` 均 GET 200，SHA-256 与 GitHub 资产摘要一致。索引的基包 SHA-256 `2f2124a89a44bd11bc9ba5206a72f5154705d6eff93e2a5e7ef1c308a229f160` 与已公开 preview.28 完整包一致，目标版本为 preview.29，差分大小与摘要匹配；`RELEASES` 指向 preview.29 完整包及实际大小。完整包、差分包和 Setup 的公开 Latest 下载地址 HEAD 均返回 200；完整包和差分包的在线 `.sha256` 内容也与 GitHub 摘要一致。客户端真实窗口内点击「检查更新」及安装重启未执行。

本轮不启动可见客户端或真实付费生成、不重复提交不明状态歌曲、不接受用户协议或授权。Windows 原生窗口点击「检查更新」及真实官网流程待用户验收。若新版行为需回退，保留 preview.28 Release、当前桌面入口、正式数据和回退包；在发布端恢复上一版 Latest 前先核对更新源版本，避免旧客户端误取未验证文件。
