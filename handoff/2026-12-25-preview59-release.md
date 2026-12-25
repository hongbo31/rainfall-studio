# Windows preview.59 发布交接

2026-12-25，以 preview.58 正式提交为基线，仅把本地工程清理与配套测试合入独立检出。保留纯音乐开关点击等待、生产登录页、登录服务发现、更新进度与热更新。同步 package.json、锁文件、legacy-update-relaunch.ts 和更新测试目标版本。

## 清理范围

妙响工程清理覆盖所有歌名及默认名称。保护当前工程及当前作品库中同账号已保存发行链接的 ID，确认前重新读取保护名单。未保存在当前库的外部联系无法识别。工程名用于检查卡片与确认框，同名工程分别按 ID 核对。ID、标题或弹窗异常时阻止可疑项确认。具体范围及涉及的五个业务和测试文件见[改动与隔离回放](2026-12-25-qishui-project-cleanup.md)。

## 验收和回退

独立回放工程卡片 6/6、模拟集成 13/13、关联链接 1/1、16 页模拟列表、浏览器无头 HTTP 及隐藏 Windows 启动均有记录。仅模拟删除，真实平台、可见窗口、真实用户登录未验。正式包按[安装版热更新清单](2026-12-25-client-hot-update.md)使用隔离账号、目录与安装版完成复核。

升级异常可先暂停新版分发并恢复 preview.58 的正式更新源。已升级用户核对实际运行版本和数据根。回退代码可在独立分支还原本轮修改并重新构建。官网回收站恢复按平台规则处理。

## 正式发布及更新证据

北京时间 2026-12-25 09:40:49 已公开为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.59)。main、v0.12.0-preview.59 与构建记录指向 ef5093165cfa16a1e1c6e4c6f556fc8f8f99842c。原开发目录的本地修改全部保留。正式构建使用 PowerShell 7 和 Build-Latest.ps1，输出与缓存显式放在隔离构建盘。差分基线与 preview.58 正式完整包摘要一致。安装包核对 2969 项，差分还原核对 2971 项。线上 10 个资产的文件名、大小、SHA-256 和公开清单、校验文件及下载范围复核通过。[安装器](https://github.com/hongbo31/rainfall-studio/releases/download/v0.12.0-preview.59/RainfallStudio-0.12.0-preview.59-ef5093165cfa-win-x64-Setup.exe) · [本地包](<G:/rainfall-studio-build/release-preview59-20261225-092646/out/RainfallStudio-0.12.0-preview.59-ef5093165cfa-win-x64-Setup.exe>) · [升级验收汇总](<G:/rainfall-studio-build/release-preview59-20261225-092646/release-summary.json>) · [公开源](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-feed-check.json>)

- 候选源码类型检查通过。工程卡片及官网按钮与链接用例 8/8、隔离模拟集成 13/13、更新与账号 37/37。浏览器无头登录和 Windows 隐藏登录验收通过。隔离测试依赖最初未展开 Electron，补齐经发行校验的运行组件后浏览器登录测试通过。
- [运行中自动发现](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-automatic/update-live-check.json>) 和 [点击检查更新](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-manual/update-live-check.json>) 均用正式 preview.58 安装版从公网 Latest 下载 1950439 字节。自动用例在发布前已启动，全程未点检查。界面有中段读数及 100%，两路旧进程各自保持到更新准备完成。再从实际安装目录启动 preview.59，验证登录标题、正式账号服务可用和密码入口。实际用户密码、可见窗口及正式网站删除未操作。
- [完整包回退](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-full-return/update-live-check.json>) 在缺少旧版差分基包的隔离安装中，客户端手动检查，完整包进度从 8.8% 到 100%。下载中切走再返回，进度由 50,331,525 字节继续至 251,658,240 字节，最终 569712231 字节。两组通过的完整包测试使用与 GitHub 资产同一 SHA-256 的本地隔离下载源，正式包安装和登录可用。另两次 GitHub 完整包直下载入速度持续过慢，在 9.4% 和 15.4% 附近主动结束，未计入通过。[额外实测一](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-full/extra-download-stopped.json>) · [额外实测二](<G:/rainfall-studio-build/release-preview59-20261225-092646/public-full-repeat/extra-download-stopped.json>)
- 后台运行开启且模拟空闲时，[隔离安装版自动切换](<G:/rainfall-studio-build/release-preview59-20261225-092646/native-auto.json>) 保留目录和隐藏状态。[关闭后台运行](<G:/rainfall-studio-build/release-preview59-20261225-092646/native-disabled.json>) 时安装包备妥后继续等待。沿用既有本地数据格式，正式桌面指针未切换。
- [独立性能任务](https://github.com/hongbo31/rainfall-studio/actions/runs/51702714435) 仍在工作流测试报 WORKFLOW_CONNECTIONS_REQUIRED，报表上传路径包含上级相对目录。与 preview.58 同样的两处错误，当前提交未修改对应 Core、性能测试和工作流。 [记录](<G:/rainfall-studio-build/release-preview59-20261225-092646/ci-cause.log>)
