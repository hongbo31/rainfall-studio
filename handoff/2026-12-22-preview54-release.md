# Windows preview.54 发布交接

本次将本机 preview.52 和 preview.53 已验收的改动纳入公开 Windows x64 安装器。计划和任务中心打开时直接分页，计划列表同时返回平台及分页偏好。任务页随列表返回关联计划状态，用户打开单个计划的阶段明细时再读取相应记录与截图。Windows 和浏览器共用这些 Core 和界面改动。[首屏验收](2026-12-22-center-first-load.md) · [展开验收](2026-12-22-task-expansion.md)

版本位于 `package.json` 与 `package-lock.json`。发布流程 `.github/workflows/publish-preview54.yml` 调用 `Build-Latest.ps1`，校验安装包、随包运行时以及从公开 preview.51 重建差分。GitHub 更新源包含完整包、差分包、更新清单及校验文件。preview.48 直接升级的单次重启兼容同步指向本版本，随包包含公网登录配置。实际安装与更新按用户原有作品库路径运行。

可通过正式发布流水线查看回归与产物校验。真实会员和发布平台数据不用于验收。使用原安装路径的客户端可在配置中心检查更新。当前桌面入口和数据目录沿用已有验收指针。需要停止分发时可将上一已验证发行版恢复为 GitHub Latest，并保留当前及上一版本的校验资产。

## 正式发布与实测

北京时间 2026-12-22 16:08:59 发布为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.54)。main 与发布标签都对应 4203dd9ba8b3634d5fa89ae0c75791d6a34694e6。正式打包的 37 项更新及登录回归通过。隐藏 Windows 登录验收通过，安装器载荷与 2,965 项清单逐项匹配，随包 SQLite、PowerShell 7、FFmpeg、Sharp 和 Chromium 通过隔离校验。10 个发行文件全部核对大小与哈希。 [正式构建](https://github.com/hongbo31/rainfall-studio/actions/runs/51005520585) · [公开源校验](E:/WYX/wyx/rainfall-studio-build/release-preview54-20261222-155642/public-feed-check.json)

本地 TypeScript、计划和任务界面及更新回归 36 项通过，任务中心 Core 全量回归 86 项通过。此版的 11 项业务源码文件与本机已验收 preview.53 一致，更新兼容版本号切换至 preview.54。独立性能流水线复现 preview.51 的旧番茄测试夹具 WORKFLOW_CONNECTIONS_REQUIRED 与报表上传路径错误，正式发布流程通过。 [界面及更新回归](E:/WYX/wyx/rainfall-studio-build/release-preview54-20261222-155642/release-focused-tests.log) · [任务中心 Core 回归](E:/WYX/wyx/rainfall-studio-build/release-preview54-20261222-155642/publication-tasks-tests.log) · [性能流水线](https://github.com/hongbo31/rainfall-studio/actions/runs/51005520540)

隔离 Windows 从公开 preview.51 实际点击「检查更新」，从 GitHub Latest 下载 1,945,789 字节差分。界面显示 0 至 1,900.2 KB、下载速率和 100%。等待 Squirrel 装好后关闭旧实例，后台启动差分安装得到的 preview.54，登录工作台出现，公网账号服务可用且密码登录已启用。旧版登录使用本地隔离账号。升级后仅验证公网登录页和可用性，未使用真实会员登录。当前桌面快捷方式、验收指针及作品库沿用原交付。 [原生升级记录](E:/WYX/wyx/rainfall-studio-build/release-preview54-20261222-155642/update-live-check.json)

已完整下载并复验 GitHub 安装器。文件大小 563,099,136 字节，SHA-256 为 15130d8fc6d9a52033db40fe083b5c4f1b23e79f03bebdbfdccfd478ba28f3f3。 [本地 EXE](E:/WYX/wyx/rainfall-studio-build/release-preview54-20261222-155642/RainfallStudio-0.12.0-preview.54-4203dd9ba8b3-win-x64-Setup.exe)

## preview.53 完整包升级补验

2026-12-22。读取本机验收指针后，对同一份 preview.53 分别测试便携目录和 Setup 安装结构。已核对 preview.53 安装器 SHA-256、完整包 SHA-256、原生 RELEASES 清单中的 SHA-1 与大小。复制本机快捷方式指向的便携目录，在隐藏 Windows 窗口复验「检查更新」禁用，界面提示 Windows 安装版支持自动更新。验收指针的文件哈希在测试前后相同。 [便携版验收](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/portable-update-check.json) · [旧安装包校验](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/baseline-proof.json)

在隔离的 preview.53 Windows 安装结构点击「检查更新」，实际调用 GitHub Latest，原生更新器选择 preview.54 完整包。界面显示总量 550,935 KB、已下载量、百分比和速度。公网测试在已下载 36,586.8 KB、6.6% 时仍以 63.1 KB/s 接收，结束了本次隔离直连下载。公网直连未下载至完成。 [GitHub 直连收据](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/github-direct-receipt.json)

第二台隔离实例仍通过 GitHub Latest 查版本。下载阶段通过仅本机可访问的测试中转读取从正式 preview.54 Setup 提出的相同 nupkg。对照 GitHub 发布记录复核了 564,157,483 字节和 SHA-256 552e191dcf3d8d1d7c631d96a2be76e1d2bd60b23d0e9c9835a0856b46f9b61f，原生下载完成后的文件再次匹配。界面记录 122 个传输样本，显示 550,935 KB / 550,935 KB 和 100.0%。Squirrel 安装完成后关闭旧测试实例并后台启动升级后的 preview.54。公网工作台的账号及密码输入框可用，密码登录服务可连接，随后以隔离夹具账号提交密码并成功进入工作台。全部窗口隐藏，未使用真实账号，常用桌面入口及正式作品库沿用原交付。 [完整包升级记录](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/relay/update-live-check.json) · [下载中截图](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/relay/full-update-progress.png) · [新版登录截图](E:/WYX/wyx/rainfall-studio-build/update-preview53-to54-20261222-164053/relay/updated-login.png)
