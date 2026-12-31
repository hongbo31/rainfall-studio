# Windows preview.61 交付

按用户要求发布本机最新 Windows 优化，基线采用正式 preview.60，避免开发检出仍标 .59 造成版本回退。独立检出核对本轮 src、scripts、tests 与本地文件内容，按发布目标更新 package.json、锁文件、legacy-update-relaunch.ts 和 app-updater.test.mjs。保留上版账号服务发现与登录界面、热更新、差分基线和下载流量。

妙响找回同组第二首、分轨菜单和逐轨加载校验，原工程失败重试与任务中心调度。同步番茄签约交互、短信关联、平台诊断、远控及相关作词和发行调整。以提交差异与发行说明为准。浏览器和 Windows 使用同一业务逻辑和原数据格式。仅打包 Windows 客户端，安卓端与独立远控服务分别部署。

正式使用 Build-Latest.ps1 -Local -Installer -DeferCleanup，隔离输出、临时目录、缓存及测试库。遵循[热更新清单](2026-12-25-client-hot-update.md)，正式包、运行中下载、登录及启用结果随发布回填。隔离验证不涉及真实生成、发行、合约签署及生产账号登录。未授权可见窗口，桌面指针按验收范围保护。

如更新源异常，暂停新版分发，核对上版清单、账号服务与数据根，必要时恢复 preview.60 公开入口。已升级用户先验证备份兼容性。重建时从发布标签独立检出，保留原工作树与原入口。

首轮打包期间本地又同步了 contract-sms-router.ts 和相关用例。为避免首条短信抵达前卡住，初始化空收件箱，仍按请求时间核实新短信。随正式包重新验收。首轮为未交付的候选。

正式候选锁定于本轮 16:00 的配套修复。以开发检出最终实现为准，替换首轮试用的空收件箱初值。src/renderer/main.tsx 在有历史连接设备时维持同步，src/main/internet-remote-assist.ts 接收本机短信快照，src/main/fanqie/contract-sms-router.ts 继续校验快照，保留请求时间检查。对应 contract-sms-router、internet-remote-background、internet-remote-sms 测试使用隔离目录和模拟输入。候选须按同一标签完整重验。
