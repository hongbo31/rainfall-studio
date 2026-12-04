# Rainfall Studio preview.19 Windows 发布

2026-12-04，北京时间。

## 源码与影响范围

本版基于本地已提交的主力源码 7a31553，以 GitHub 上一版发布交接 b5ed4bb 为父提交，保留安装包的作品列表校验。公开交接中的本机路径和执行标识改为通用描述。客户端和锁文件版本均为 0.12.0-preview.19。发布标签与构建源码同为提交 a3d4ef58f53e141687a2aaf2e6dd4da17b8c0ae9。

本版包含 AI 作词重取重复歌名、同提示词引擎最近 500 首滚动校验、苏诺之音原 WAV 恢复与下载菜单重试、250 MB 原音频接收、数据看板导出和咪咕发布流程。Windows 客户端和浏览器共用相关业务代码。

## 构建与发布

使用 `Build-Latest.ps1 -Local -Installer -DeferCleanup` 在同级隔离目录构建。构建记录为 `rsb-13444b22`。解包校验核对 3,567 个安装载荷文件，并验证包内 SQLite、FFmpeg、Sharp 和 Chromium 等运行组件。Setup、更新包与更新清单均来自该构建。

公开 Release 已设为 Latest。GitHub 上四个附件的文件名、字节数和 SHA-256 均与构建一致。公开更新入口完整下载了 `RELEASES` 与 Setup 校验文件，两个大文件的首尾字节也已核验。上传遇到连接中断时，先按同名附件的状态、大小和哈希确认 GitHub 的接收结果，再补传缺项。[GitHub Release](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.19)

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| RainfallStudio-0.12.0-preview.19-a3d4ef58f53e-win-x64-Setup.exe | 563265536 | `7b44573955c3ad3daccca406bfa79381cd245c152651c6ec7897e0b43c0e9649` |
| RainfallStudioClient-0.12.0-preview19-full.nupkg | 564500656 | `a845d1d82e1fa0b2a6252098ada7c0c23d1e6e6bcd534532b67c095b208a93d1` |
| RELEASES | 102 | `0549e88f659209a8c6a0ac056509ff637230c6d72e72eab941369f3102126c3c` |

## 回归与升级验证

- TypeScript 检查通过。作词、更新器、音频接收、网络和咪咕等 43 项定向测试通过。浏览器及共享界面的定向测试 9 项通过。苏诺之音共核验 10 项，其中受并发构建影响取消的一项单独重跑通过。
- 完整集成套件为 270 项通过、40 项失败。失败用例与原源码基线逐项一致。
- 隔离环境中的 preview.18 原生更新器从 GitHub Latest 识别并完整下载了 preview.19，收到的 564,500,656 字节更新包与构建 SHA-256 一致。本次公开下载约 14 分钟。解包后两次读取 preview.18 创建的同一测试库，作品和配置均正常。
- 发布验证采用隔离环境。实际 Windows 安装窗口和真实平台账号流程未验收。

## 用户更新与回退

已支持 GitHub 更新的 Windows 安装版可在「配置中心 → 客户端更新」点击「检查更新」，下载完成后选择重启安装。[Windows x64 安装包](https://github.com/hongbo31/rainfall-studio/releases/download/v0.12.0-preview.19/RainfallStudio-0.12.0-preview.19-a3d4ef58f53e-win-x64-Setup.exe)

如需回退客户端，使用已核验的 preview.18 安装包及对应的数据备份。桌面入口切换遵循正式验收流程。[上一版 GitHub Release](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.18)
