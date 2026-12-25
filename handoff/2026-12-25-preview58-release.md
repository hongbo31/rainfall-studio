# Windows preview.58 发布交接

以正式 preview.57 为基线合入本地妙响工程清理改动。涉及 src/main/qishui-studio-page.ts、src/main/qishui-studio.ts、src/shared/qishui.ts 和页面测试。在本版范围内，按官网工程 ID 核对默认名、跨页加载，确认前重新读取账号关联，避免把已有作品和当前工程移入回收站。详见[清理回放](2026-12-25-qishui-project-cleanup.md)。

同步 package.json、锁文件、legacy-update-relaunch.ts 和更新回归的目标版本。保留生产登录发现、GitHub Latest、差分与完整包回退。交付按[热更新验收清单](2026-12-25-client-hot-update.md)进行。使用隔离库验证，正式数据和桌面入口受保护。浏览器与 Windows 共用工程清理实现，隔离模拟页与双端启动已有记录。真实平台删除、真实账号登录及可见窗口未验证。

若升级异常，暂停新版分发并恢复已核验的 preview.57 更新源，核对本地运行版本和数据根。源码可在独立分支回退本次提交，官网回收站按平台规则恢复。

## 正式交付

北京时间 2026-12-25 09:11:53 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.58)。main 和标签 v0.12.0-preview.58 均为 f405542e42c9269dc5dd8e71dfb99ec4a7366f2b。以 preview.57 正式提交为基线，在独立检出中应用 09:00 本地补丁。保留开发仓库中的全部改动。PowerShell 7 正式安装版使用 Build-Latest.ps1 -Local -Installer -DeferCleanup 构建，使用上版已发布的完整包摘要，沿用 GitHub Latest 与正式密码登录服务发现配置。

[安装程序](E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/out/RainfallStudio-0.12.0-preview.58-f405542e42c9-win-x64-Setup.exe)。安装器内 2969 项已校验，差分还原 2971 项。10 个发布文件经过本地与远程大小和 SHA-256 比对。公开更新索引、清单、五份校验文件、包首尾分段及标签核验通过。[公开源](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-feed-check.json>) · [构建记录](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/build.log>)

## 双端与升级验证

- TypeScript 校验、7 项工程清理与操作定向回归、37 项更新和登录回归通过。浏览器无头登录、Windows 隐藏窗口密码登录及内置运行组件通过。隔离库使用模拟账号进入更新页。升级后验证公开账号服务及密码登录控件，无真实账号登录。
- [差分升级](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-delta/update-live-check.json>) 使用 preview.57 安装版及对应正式完整基包，手动点击「检查更新」，界面实测 160 KB / 1,906 KB（8.4%）到 100%。收到 1951757 字节。包校验与本地还原后出现「重启并更新」，下载前后为同一进程，另启已安装的新版确认版本为 preview.58，密码页及公开服务可用。
- [完整包升级](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-full/update-live-check.json>) 使用无完整基包的独立安装副本，自动接收 569712179 字节。离开设置页再返回，进度从 32 KB 继续增长至 100%，新版登录页通过。另一个在发布前打开的 preview.57 实例全程未点击检查，发布后自动取得完整包。首次脚本要求只走差分而报错，复查实际完整包、同一进程、进度和升级后登录通过。[观察记录](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-automatic/update-live-check.json>) · [完整包复核](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-automatic/full-verified-login.json>)
- [启用后台](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/native-auto.json>) 与 [关闭后台](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/native-disabled.json>) 用隔离的完整包更新源模拟空闲。开启时静默重启到新版并沿用原隔离库，关闭时保持旧版等待。当前生产数据、桌面指针与真实任务沿用既有配置。
- [GitHub 性能任务](https://github.com/hongbo31/rainfall-studio/actions/runs/51698862451) 与 preview.57 对照均报 WORKFLOW_CONNECTIONS_REQUIRED 和报表上传相对路径错误。正式安装包验收另有独立记录。构建结束时测试 Node 仍占用临时目录，工具已保留该轮缓存。
- 打包开始后，开发目录新增了按关联 ID 清理有歌名工程的修改。该变更晚于本轮源码快照。preview.58 只匹配「新项目」「未命名工程 1」两种默认名，后续请单独核对扩大清理范围的授权和测试。

## 补充记录

另一次从差分还原后的旧版缓存手动检查，客户端选择完整包，网络进度长时间停在 61%。本次在约 7 分钟时主动结束该隔离下载，脚本随后记录 download-failed。该次未完成，未计为通过。相同正式完整包已在上面两组自动检查中完整接收并验证登录，手动差分单独通过。[手动额外样本](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/public-manual/update-live-check.json>) · [发布核对汇总](<E:/WYX/wyx/rainfall-studio-build/release-preview58-20261225-085945/release-summary.json>)