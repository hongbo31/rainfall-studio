# 暂停工作台会员模块（2026-12-18）

preview.39 为历史候选。用户随后确认保留登录，验收请以 [preview.40 交接](2026-12-18-login-with-membership-paused.md) 为准。

支付接入前暂停客户端会员功能。浏览器和 Windows 桌面共用 Main 启动判断。出包默认关闭会员后，工作台可直接打开，会员入口、登录、到期拦截和会员权限校验暂停，配置过旧会员地址的客户端也不读取该地址。后台会员记录、本地记住登录信息和会员服务配置文件保留。

src/main/bootstrap.ts 在会员启用时才解析会员服务地址。scripts/build-desktop.mjs 在构建时确定启用状态，环境变量 RAINFALL_MEMBERSHIP_ENABLED=1 只在构建时显式开启。scripts/Start-Rainfall-Browser.ps1 将该设置计入构建标识，开启时才补本机服务地址。scripts/package-portable.mjs 在禁用版本的说明中撤下会员配置提示。

scripts/test-membership-ui.mjs 增加 --disabled 回归。浏览器模式用旧服务环境变量，隐藏的 Windows 原生窗口用无效的旧配置文件，两端都进入工作台，会员入口隐藏，模拟接口未收到请求。拒绝会员下单，正常读取真实模式的隔离 SQLite 工作区。7 项会员单测、TypeScript 和 PowerShell 启动脚本语法检查通过。

恢复时，以 RAINFALL_MEMBERSHIP_ENABLED=1 重新构建客户端，并重新验收会员登录及权益。无需清理会员配置或迁移数据。

## Windows preview.39 验收候选

从 preview.38 增量打包，构建提交 dd75271c47d1a6c3df6b2b3f97e22833af82e6b4。完整安装包和 ZIP 位于同级 rainfall-studio-build/preview39-membership-paused/acceptance。53 项打包测试通过。Setup 解包后 3,566 项载荷和随包 SQLite、PowerShell 7、FFmpeg、Sharp、Chromium 均通过验证。成品 SHA-256 与构建记录一致，ZIP 中的 Main 已核对会员入口处于关闭状态。当前正式桌面入口及数据保留，未安装、未公开发布、未重启。

- Setup SHA-256 fb2c28f154578e4d0801c31f54d7f277290fcf4b1e1947819c2dded0bb54b18b。
- ZIP SHA-256 fe94a2e563b22a0481242e5104e6ec4b10c3b6633039ecd19df4d3f866a0648f。
