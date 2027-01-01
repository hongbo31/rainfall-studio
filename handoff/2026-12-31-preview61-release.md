# Windows x64 preview.61 发布记录

用户要求从本地优化版本重打 Windows 安装版，带登录页、更新入口与发行说明。采用 preview.60 标签为基线，独立发布检出锁定 Windows 代码，核对打包中补充的远控和番茄短信处理（见 [验证码状态修复](2026-12-31-contract-sms-global-heartbeat.md)）。版本相关文件为 package.json、package-lock.json、src/main/legacy-update-relaunch.ts 及 tests/app-updater.test.mjs。未覆盖开发目录改动。

本轮优化包含[妙响共用波形分轨菜单](2026-12-31-miaoxiang-shared-track-menu.md)、[双首定位](2026-12-31-miaoxiang-second-song-reply-id.md)、[任务失败后继续](2026-12-31-task-center-next-plan.md)、平台失败诊断、远控连接复用、登录及升级兼容。番茄上传选「是，签署后继续」时会尝试用已配对设备同步的新验证码、保存的签名和官网回执完成签约。只生成合同请选择「否，合同生成后继续」。本次只做隔离模拟，未触发真实签约或平台发布。

## 构建与专项验收

- 正式检出提交 eae162bc320958ba26c6d977c2413f81680bb5f7。Windows 按 Build-Latest.ps1 -Local -Installer -DeferCleanup 执行，以已发布的 preview.60 完整包为基线核对哈希。安装载荷校验 2971 个文件，差分重建校验 2973 个文件。最终安装包 SHA-256 为 360429eb619ba7e456bf26687d6bb9c8c13c1d086d28d09b34f8da01893c8535。
- 正式安装包更新和登录回归 37/37。妙响、任务及签约等专项 233/233，最新短信与队列专项 38/38，分组有交集。先前两项安卓断言仍匹配旧清单版本及旧页面生命周期写法，使用本地同步的测试文件复验通过。未修改 Windows 载荷。类型检查、浏览器无头登录、Windows 隐藏登录检查通过。
- 浏览器版与客户端共用任务与验证码逻辑。此次发布 Windows 安装版，安卓与独立中继单独部署。测试统一使用临时配置及隔离数据库。保留既有桌面指针、在用客户端和正式数据目录。可见原生窗口、手机真机收码、真实会员凭据、官网生成及签约留待用户验收。

如公开更新异常，先停止本版下载入口，再复核 preview.60 安装包、更新源与校验文件。已升级数据先验证备份兼容性，按桌面规范单独回退。构建、验收与推送以最终标签提交、构建凭据与发布资产哈希为准。
## 隔离升级核对

- 从 preview.60 的配置中心点击检查更新。差分包使用本机隔离更新源，进程 1756 持续运行，已下载量从 81920 到 2018875 字节，完成时 100%。切页前 81920 字节，切回 917504 字节。完成校验后，在原测试目录启动 0.12.0-preview.61，记住的测试账号及模拟密码登录可用，正式服务状态可用。
- 从 preview.60 的配置中心点击检查更新。完整包使用本机隔离更新源，进程 69140 持续运行，已下载量从 6291456 到 569810658 字节，完成时 100%。切页前 6291456 字节，切回 82837504 字节。完成校验后，在原测试目录启动 0.12.0-preview.61，记住的测试账号及模拟密码登录可用，正式服务状态可用。
- 客户端隐藏运行，模拟系统空闲，在任务执行期间延后切换、任务结束后用原测试目录启动新进程；后台关闭时原进程保留，等待手动选择。隔离试验用更新器保护程序重定向桌面和注册表写入，再调用原 Squirrel。差分和完整包的本地测试仅在旧测试副本中改写测试源，使用正式新包。
- 隔离目录下保留 build4.log、locked.txt、focused.log、locked-remote-queue.log、locked-update.log、locked-browser.log 以及 lockedqa 中本次交付的验收记录。开发目录 16:06 同步的 tests/internet-remote-background.test.mjs 仅作跨端复验。

## GitHub Latest 和公开更新

2026-12-31 16:24:00 +08:00 设为 [GitHub Latest](https://github.com/hongbo31/rainfall-studio/releases/tag/v0.12.0-preview.61)。对应[发布源码](https://github.com/hongbo31/rainfall-studio/tree/v0.12.0-preview.61)。代码单独推送版本标签，以正式 preview.60 为基线，开发分支和远程 main 保持各自进度。构建源码在 final，产物在 out4，证据在 lockedqa。[Windows x64 安装程序](https://github.com/hongbo31/rainfall-studio/releases/download/v0.12.0-preview.61/RainfallStudio-0.12.0-preview.61-eae162bc3209-win-x64-Setup.exe)、完整包、差分包、RELEASES、更新索引和 5 个校验文件共 10 个附件。GitHub 摘要与本地相符。验证公开 Latest 的标签提交、更新索引和校验文件，并对安装文件、两个包的首尾做 HTTP 206 范围读取。

- 自动差分，发布之前打开 preview.60，一直保留旧进程。后台 PID 67368 在下载就绪前一致，实测 188.9 秒，进度 5503 → 2018875 字节（100%），落盘下载文件与 GitHub SHA-256 一致。
- 从 preview.60 手动点击检查更新，差分下载。后台 PID 74572 在下载就绪前一致，实测 175.4 秒，进度 31722 → 2018875 字节（100%），落盘下载文件与 GitHub SHA-256 一致。
- 从缺少缓存基包的 preview.60 手动点击，完整包下载。后台 PID 67380 在下载就绪前一致，实测 85.4 秒，进度 1161856 → 569810658 字节（100%），落盘下载文件与 GitHub SHA-256 一致。切页时 1161856 字节，回到配置中心 41205760 字节。

三个公网使用场景均调用原 Squirrel 准备安装，下载就绪后在隔离环境中关闭旧进程并单独启动升级后的 preview.61，保留原测试目录、模拟密码和账号。确认公开账号服务可达、登录界面和密码入口可用。两个差分重建实例逐文件比对完整包安装结果，排除运行时生成的 Squirrel-UpdateSelf.log 后，2972 个文件一致。自动切换进程使用本地验收源单独实测，公网自动获取是旧客户端在发布前已运行的场景。

本轮证据目录为同级构建根的 pd31-1549-release/lockedqa。保留 draft-proof.json、official-release.log、public-proof.json、live-manifest.log、installed-receipts.json、public-automatic、public-manual、public-fullretry。验收从 preview.60 安装版开始。首次安装、浏览器版以及便携版改用安装版时选择 Setup.exe。可见窗口和其他版本跨度待验。
