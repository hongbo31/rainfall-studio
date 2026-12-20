# 远控切换到互联网方案

## 用户入口

Windows 客户端与浏览器工作台的「远控」共用互联网设备列表、APK 下载、一次性配对、画面与操作。已配对设备可移除。旧版手机需要安装新版 Rainfall 远控 APK 并重新配对，旧手机配对记录不自动迁移。

## 源码和构建

- `src/renderer/pages/RemoteAssist.tsx` 只渲染 `InternetRemoteAssist.tsx`。`src/main/bootstrap.ts` 和共享桥只注册公网远控，其余远控调用通过 `src/main/internet-remote-assist.ts` 走配置好的 HTTPS 服务。
- 从 C 工作树和 E 盘现用工作坊源码移除旧的局域网监听、Appium 手机控制、对应渲染和测试、旧 Android 源码，以及 Windows 包中的旧 APK 暂存入口。保留账号、作品、计划和旧版产生的数据文件。
- `android/internet-remote` 现独立包含 APK 签名工具。构建用原互联网 APK 的签名密钥验证，保留已安装互联网 APK 的升级身份。Windows 安装包校验要求产物不夹带已下线 APK。
- 当前机器的 cpolar 临时入口通过当前 Windows 用户目录 `RainfallStudioLauncher/internet-remote-trial.json` 配置。已有 `RAINFALL_REMOTE_URL` 时优先使用显式配置。试用凭据随本地配置读取，源码、安装包和前端不会收到凭据。

## 交付和回退

E 盘沿用同一个 `Start-Rainfall-Browser.bat`。构建和测试用隔离的数据目录和进程，现有工作坊会话及已安装客户端继续使用各自启动时的快照。此次不切桌面入口。撤销改动时可从工作树同级 `rainfall-studio-build/remote-retirement-rollback` 取两份源码的修改前文件，把 `Workbench` 和 `LiveSource` 分别恢复到对应源码目录。撤下临时环境配置只需移走本轮新增的 `internet-remote-trial.json`。

## 验证

- C 和 E 源码均通过 TypeScript、信令会话隔离、浏览器桥接及网络边界测试。浏览器桥接测试确认旧远控的两个通道均被拒绝。E 盘浏览器原启动脚本已用 `-BuildOnly` 生成独立快照 `source-8817d048`，新 Main 和 preload 只注册互联网远控通道。
- 用 E 盘 Windows 隐藏候选模拟双机，通过 cpolar TURN 验证画面、点按、滑动和断开后的会话隔离。实际启动 E 盘浏览器候选的回环工作台，以本机保存的临时服务配置重复同一组检查。两端的验收均确认旧本地按钮、配对口令和网卡选择已移除。
- 安卓互联网 APK 独立重建并通过 v2/v3 签名验证。实体安卓设备及正式安装包更新不在本轮验证内。
