# Windows 客户端空闲后自动应用更新

preview.47 发布版已能自动检查和下载，下载后在下次启动应用新版本。本轮在 Windows 安装版接入空闲后自动重启。运行时启动后约 15 秒检查，之后每 15 分钟检查。发布源沿用 GitHub Latest 的更新清单与差分、完整包，保留进度、下载量和速度。手动检查及「重启并更新」入口继续可用。

## 改动

- src/main/app-updater.ts 在安装器确认更新完成后等候空闲并安排 10 秒预告。重启前复核条件，任务繁忙时继续等候，自动启动失败时保留已下载更新供手动重试。检查、下载和安装各自只维护一次进行中的操作。
- src/main/bootstrap.ts 检查系统至少空闲 60 秒、无交互工作区和在途平台操作，也检查本地编辑、弹窗和远控播放。复用平台会话、番茄素材准备与 TME 活动状态。src/main/browser-accounts.ts、src/main/migu/publication.ts、src/main/pule-browser.ts 和 src/main/qishui-studio.ts 提供只读活动判断。
- src/core/index.ts 在 Core 写队列确认可推进的计划和任务、网络、作词、文件传输及扫描空闲，再短暂暂停新调度。Main 复核后正常关闭 Core，无法重启时释放预约。预约 30 秒后自动失效。
- 安装版通过 Squirrel 安装根启动器选择新版，传递当前工作区绝对路径和适用的后台启动参数。沿用现有数据库与作品目录。浏览器和 BAT 共用界面仍通过原有能力判断显示当前运行方式。
- Build-Latest.ps1 沿用 preview.47 已验证的更新、登录和隐藏窗口门禁，补上 Core 空闲预约回归。scripts/test-membership-ui.mjs 同步正式版登录与推荐夹具。

## 验证与发布状态

- 以 preview.47 源码为基线，在隔离检出叠加本轮改动。TypeScript、Desktop Main、preload、Core 和共用渲染层构建通过。更新、Core 与登录共 28 项回归，通过等待、重查、取消预约、重启失败手动重试和进度展示。[回归日志](E:/WYX/wyx/rainfall-studio-build/auto-install-qa-20261221-193113/regression.log)
- Windows 隐藏 Electron 和无头浏览器通过隔离密码登录、总览及退出检查。[Windows 登录](E:/WYX/wyx/rainfall-studio-build/auto-install-qa-20261221-193113/login-native.log) [浏览器登录](E:/WYX/wyx/rainfall-studio-build/auto-install-qa-20261221-193113/login-browser.log)
- 用真实 Windows Squirrel 根启动器和无窗口测试载荷验证 Electron relaunch 选择新版本目录，完整转发包含空格的数据根和后台参数。[启动器验证](E:/WYX/wyx/rainfall-studio-build/auto-install-qa-20261221-193113/native-launcher-result.json)
- 本轮未发布新安装包，也未使用新版从公开源完整验证一次自动升级。现用客户端、作品库和桌面入口仍沿用已交付版本。已有用户接收包含本轮改动的安装版后，后续公开更新才会自动重启应用。

若需要回退，恢复本轮 Main、Core、更新界面和构建回归差异后重建。现有数据格式无需迁移。