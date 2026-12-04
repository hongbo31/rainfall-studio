# DeepSeek 作词 DNS 拦截

第 5 次计划执行记录为 `TEXT_DNS_ADDRESS_REJECTED`。当时 Windows 执行器复现 `api.deepseek.com` 被系统解析为 `198.18.0.100`。Clash Verge 的 TUN 使用 Fake IP，直接询问 Mihomo 的真实解析器可取得公网地址。`src/core/workflow/yourmusic.ts` 在派发请求前拒绝 `198.18.0.0/15`，因此原错误发生在发送作词请求之前。

在当前 Clash 订阅的本地扩展脚本中追加 `api.deepseek.com` 到 `dns.fake-ip-filter`，保留原过滤项。使用 Mihomo 本机接口应用同一条过滤到运行配置。原扩展脚本在同目录备份，名称后缀为 `.rainfall-deepseek-*.bak`。Rainfall 源码和应用数据无改动。

修复后用系统解析与 Rainfall 实际的 `nodeHttpsTransport` 验证。系统在当时返回两个公网 IPv4，`GET /models` 在无 Authorization 的情况下收到 HTTP 401，证明通过了应用地址校验并收到 HTTPS 响应。没有执行收费作词或验证保存的密钥。Windows 桌面和浏览器入口共用 Main 传输逻辑及当前 Windows DNS。若更换 Clash 订阅，这条例外需要在新订阅中对应配置。

回退时恢复同目录的扩展脚本备份，再从 Clash Verge 重新应用该订阅。无需迁移 Rainfall 的执行记录或作品。
