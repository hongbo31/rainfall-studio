# 临时外网会员服务共享

## 原因

Rainfall Studio 客户端此前仅从启动环境或构建时常量读取会员后台地址。朋友处于其他网络时，`127.0.0.1` / `localhost` 会指向朋友自己的电脑，因此连不到用户电脑上的本地会员服务。后台服务必须运行才能提供会员数据，但管理员网页无需打开。

## 修改

- `src/main/membership-endpoint.ts` 新增按当前 Windows 用户读取会员服务地址配置的逻辑。
- `src/main/bootstrap.ts` 地址优先级调整为 `RAINFALL_MEMBERSHIP_URL`、`%LOCALAPPDATA%\RainfallStudio\membership-service.json`、构建内的 `RAINFALL_MEMBERSHIP_RELEASE_URL`。
- `scripts/Set-MembershipEndpoint.ps1` 设置或清除每用户 HTTPS 源。该文件随 Windows 构建复制，并在免安装包根目录提供。
- `scripts/build-desktop.mjs`、`scripts/package-portable.mjs` 将设置脚本放入交付包。
- 后台 `Start-TemporaryMembershipShare.ps1` 启动 Cloudflare Quick Tunnel，并以前台 `--no-open` 模式运行 API。隧道目标是 `membership-client-proxy.mjs`，仅允许客户端登录、会话、权限与会员只读接口。管理网页、管理员接口、自助注册、支付和提现均不经隧道转发。API 和代理都绑定 127.0.0.1。
- 后台 `README.md` 补充临时共享方式及风险提醒。

## 临时使用

1. 确保会员后台完成首次初始化，且管理员使用强密码。
2. 安装 Cloudflare `cloudflared` 命令行工具。
3. 用 PowerShell 7 在会员后台目录运行 `./Start-TemporaryMembershipShare.ps1`。不要关闭窗口。取得终端输出的 HTTPS Quick Tunnel 地址。
4. 通过可信渠道将地址及客户端设置脚本发给朋友。朋友将脚本与 `RainfallStudio.exe` 放在同一目录，运行 `./Set-MembershipEndpoint.ps1 -Url 'https://<临时地址>'`，随后重启客户端。
5. 隧道重启后会更换域名，朋友需重新设置客户端地址。停止脚本会结束外网访问。
6. 部署服务器后，用同一脚本把配置更新为固定服务器 HTTPS 域名。

## 安全与边界

- Quick Tunnel 属于测试用途，Cloudflare 官方说明临时域名会变化，且持有链接者可访问其后的服务。此处仅为客户端 API 白名单代理，不提供后台管理权限。不要公开转发。
- Quick Tunnel 没有可用性保证，并限制并发请求。Cloudflare 的邮件访问验证要求浏览器交互，Rainfall 客户端的后台 API 请求无法完成该交互，因此本实现不启用邮件验证。
- 后台只绑定回环地址，不开放路由器端口，数据库也不暴露。
- `--no-open` 不启动管理网页，但后台 API 服务仍须保持运行。此脚本的终端窗口保持运行，关闭脚本会停止 API 和隧道。
- 未安装 cloudflared、未启动隧道或后台，未进行外网/真实账号验收。用户尚未授权部署隧道或发放对外地址。
- 该临时路径不适合支付回调、稳定微信 OAuth 回调或长期生产服务。服务器迁移前需另行配置固定 HTTPS 域名和正式支付/登录渠道回调。

## 验证与回退

- 客户端 `tests/membership-endpoint.test.mjs` 与会员登录回归共 6/6 通过，TypeScript `tsc --noEmit` 通过。
- 后台 `runtime/node/node.exe --test test/*.test.mjs` 共 13/13 通过，其中包括代理只转发客户端接口并拒绝后台/管理员/注册/支付/提现路径。
- PowerShell 7 parser 对两份脚本检查通过，未实际执行服务启动和隧道启动。
- 未运行 Windows 打包、压缩包清单/哈希/随包运行组件验证，也未更新桌面入口。源改动尚未进入朋友正在使用的客户端。
- 脚本设置/清除测试在独立 PowerShell 进程里误执行过一次不带测试路径的 `-Reset`，当时指向当前用户 `%LOCALAPPDATA%\RainfallStudio\membership-service.json`。该配置路径由本轮首次引入，之前客户端代码未使用；原文件状态没有留档，因此无法确认是否存在用户手工配置。若曾自行创建该文件，需要重新运行 `Set-MembershipEndpoint.ps1 -Url <HTTPS 地址>`。
- 客户端回退时恢复 `bootstrap.ts` 原始环境变量取值并移除 endpoint helper/设置脚本复制逻辑。后台无需改动数据库。删除 `%LOCALAPPDATA%\RainfallStudio\membership-service.json` 即恢复使用构建地址。
- 本轮不构建正式包、不更换已验收桌面入口、不触碰会员生产数据。
