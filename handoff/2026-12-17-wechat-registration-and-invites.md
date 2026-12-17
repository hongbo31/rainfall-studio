# 微信扫码注册、登录与推荐关系

## 用户路径

- 「微信扫码登录」打开微信官方授权页。客户端等待扫码结果。已绑定会员进入原账号，首次绑定验证手机短信、设置 Rainfall 密码并确认邀请码。
- 后台「账号管理 → 创建推荐根节点」由管理员填写新手机号和原因，根码固定为 `00000000`。普通邀请码为八位大写字母和数字，账号与邀请码均有数据库唯一约束。发生碰撞时重新生成。注册事务同时写入邀请码及上级关系。未填写或清空时归到根节点，错误码给出修正提示。根节点默认佣金比例为 0。
- 微信登录成功后，左下角头像提供「个人信息」和「推荐」。个人信息允许修改 Rainfall 密码，推荐页可复制邀请码或链接。分享页可打开 Windows 客户端并预填，浏览器工作台接受入口的 `?invite=<code>`，跨设备可手填。已有 UUID 邀请链接重定向到新码。

## 文件和兼容性

- 后台 [accounts.mjs](../../rainfall-membership-admin/accounts.mjs)、[invite-codes.mjs](../../rainfall-membership-admin/invite-codes.mjs)、[schema.sql](../../rainfall-membership-admin/schema.sql)、[http.mjs](../../rainfall-membership-admin/http.mjs)、[admin.js](../../rainfall-membership-admin/public/admin.js) 负责开户、归属、管理员根节点、推荐树和公开邀请页。
- 客户端 [membership.ts](../src/main/membership.ts)、[bootstrap.ts](../src/main/bootstrap.ts)、[Membership.tsx](../src/renderer/components/Membership.tsx) 和 [Launch-Verified.ps1](../scripts/Launch-Verified.ps1) 负责授权、双端界面和 Windows 邀请入口。登录令牌、轮询凭证和 OAuth 票据保留在 Main 与后台。
- 升级会给现有账号补发邀请码、结束旧会员密码会话，保留原账号、已存在的上级、会员有效期、订单及佣金。根节点创建前已有绑定会员仍可扫码登录。后台管理员继续用独立账号。Windows 正式交付的邀请协议使用验收通过的新版稳定启动器和现有数据根。

## 验证与部署

- 后台隔离库 9 项测试通过，覆盖唯一根、无根拦截、留空归根、指定上级、邀请码碰撞、微信会话置换、旧链接迁移及重复登录保持归属。无界面 Edge 使用隔离后台验收了创建根节点、账号列表、推荐树及邀请页。客户端类型检查、Main 三项专项测试、浏览器工作台和隐藏 Windows 客户端隔离验收通过。
- 当前本机会员服务报告微信尚未启用，隔离验收用模拟微信和短信。正式启用需配置已审核的微信网站应用、授权回调使用的 HTTPS 域名和腾讯云短信。确认新端可扫码后，再在正式后台创建根节点并验收注册。真实微信、Windows 生产协议注册和可见窗口仍待验收。当前 Windows 用户没有已记录的 `verified-desktop.json`，正式入口切换前确认在用数据根。

## 回退

正式切换前保留 PostgreSQL 备份和可读现有库的客户端版本。回退客户端时保留本地作品及设置。已生成的邀请码、已建立的推荐关系和支付流水继续保留，必要时暂停新注册，保留原关系及财务处理。
