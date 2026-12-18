# 保留工作台账号登录（2026-12-18）

用户明确只暂停会员模块。preview.40 保留已配置账号服务工作台的登录、登出、个人信息和密码修改。密码和微信扫码继续走原认证服务，登录验证不再检查会员有效期。会员套餐、订单、钱包、提现及权益限额暂不启用。原有会员记录、账户配置与工作区数据保留。

src/main/bootstrap.ts 和 src/main/membership.ts 将会话认证与会员权益分开。登录服务仍从现有环境变量、本地配置或打包地址读取。只有会员权益启用时才向 Core 提供会员权限、启用平台名额和请求会员接口。src/renderer/components/Membership.tsx 保留个人信息和退出登录，隐藏会员入口。scripts/build-desktop.mjs 保留账号服务地址的独立配置，浏览器启动恢复既有本机账号服务地址。

浏览器和隐藏的 Windows 原生窗口均通过会员已过期账号的隔离回放。未登录读取工作区被拒绝，登录后可进入计划中心，退出后重新要求登录。会员下单和提现调用在本地被拒绝，模拟会员接口未收到请求。7 项账号测试和 TypeScript 检查通过。

支付及会员规则准备好后，可用 RAINFALL_MEMBERSHIP_ENABLED=1 重新构建并验收会员权益。无需迁移账号或工作区数据。

## Windows preview.40 验收包

提交 dcc94eea04dd85adde6478da89e912ab9f4f4a0d。构建输出在同级 rainfall-studio-build/preview40-login-retained/acceptance。Setup 和 ZIP 均通过清单及 SHA-256 校验，3,566 个安装载荷文件与清单匹配，53 项打包检查通过。已核对 Main 保留账号服务地址选择并默认关闭会员权益。显式恢复权益后，浏览器的原密码及微信登录流程通过模拟回归。当前正式入口未替换，未连接真实支付或重启客户端。

- Setup SHA-256 ded9456b5cef37be6bdf1312f5c976211bb678a01accee3115bc1efe8700d45d。
- ZIP SHA-256 2799b6c11b6c242e1e69f212034a36784f3eb32365846a00a7c505a1d5d7f1f6。
