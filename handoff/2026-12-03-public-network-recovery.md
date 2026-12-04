# 公网域名故障与连接恢复

## 原因

RF-038 的现场记录表明，Windows 系统解析将方舟域名返回为代理使用的 `198.18.0.110`。共享 HTTPS 已能跳过这类地址。后续验证还发现，正常格式的公网地址也可能无法连接，或无法通过原域名证书校验。旧实现只选解析结果的第一条地址，且在连接成功前就执行派发确认。

## 行为和影响范围

- 模型 API、凭据连通性检查、谱乐 API 音频和智谱图片下载共用 HTTPS 传输。地址来自系统或两家固定的 HTTPS DNS 服务。每个来源最多试用三个不同的候选 IPv4 地址，每个握手最多等待 2.5 秒。代理合成 IP 不会被拨号，私网、环回、链路本地和保留地址会被拦截。
- HTTPS 请求复用按原域名完成证书验证的连接。备选地址只在发送请求前使用，请求体和 Key 不参与 DNS 查询。连接全部失败时返回可操作的 DNS、证书、连接或超时原因。请求发送以后若响应不完整，保留原有待核对语义。谱乐 WAV 仍使用每次十分钟的调用预算。
- 浏览器账号、谱乐、苏诺之音和番茄音乐的已知官网入口遇到明确的临时 DNS 或代理错误，可在原页面与导航预算内重试一次 GET。用户登录和浏览器现有网络设置继续生效。证书错误会提示检查时间或证书。谱乐媒体下载只在已确认原曲的实际媒体 GET 发生 DNS 错误时提示该原因。番茄目录沿用已有同源读取和每页重试上限。
- Windows 安装版更新由 Squirrel 使用当前系统代理执行。界面区分检查与下载阶段，分别在等待 60 秒和 10 分钟时显示超时。原生操作尚在运行时继续读取结果，终态到达后才允许再次检查。Squirrel 返回非结构化错误，应用按当前阶段提示检查网络和系统代理。
- `tests/network-egress-boundaries.test.mjs` 检查应用源码中的直接联网入口，并接入默认集成测试。后续新增固定模型、凭据连通检查或公开素材路线，复用 `nodeHttpsTransport` 并添加对应白名单和故障回归。局域网远控、本机 RPC、回环 CDP 和浏览器同源请求仍走各自的现有会话。

## 源码位置

- `src/core/workflow/public-dns.ts`、`public-https.ts`、`await-before-abort.ts` 和 `yourmusic.ts` 管理解析、握手、预算与派发。
- `src/shared/https-failure.ts`、`src/main/api-credentials.ts` 及作词结果、计划详情、配置中心等对应 Renderer 使用可显示的网络原因。
- `src/main/browser-navigation.ts` 与浏览器账号、谱乐、苏诺和番茄入口共享导航保护。`src/main/pule-wav-transfer.ts` 核对下载错误与原曲的关系。
- `src/main/app-updater.ts`、`src/shared/app-update.ts` 和 `SoftwareUpdateSettings.tsx` 记录和显示更新阶段。

## 验证与交付

本机公网验证对方舟注入 `198.18.0.110`，对 DeepSeek 注入错误公网地址。两个新连接均完成原域名证书验证，随后无 Key 的官方模型列表 GET 均返回 HTTP 401。两种失败路径均只到达供应商一次。另用 Node 与 Electron 的环回 TLS 夹具确认同一 socket 的复用、握手与响应超时的隔离、证书错误和取消行为。

隔离 E 候选使用浏览器入口自带的 Node 24.14.0，82 项定向测试全部通过，覆盖真实无头 Chromium 的网络故障拦截、模型与封面错误、Squirrel 模拟事件和离线保护。完整集成测试 249 项通过，40 项失败。改前基线为 237 项通过，同名 40 项失败。TypeScript 和 Windows 共用 Main、Core、Preload、Renderer 构建通过。真实付费生成、人工账号登录和可视 Windows 安装更新留待实际使用验收。

实际 E 启动源码仅同步本轮 40 个文件，已逐文件校验。运行原入口的 `-BuildOnly` 生成 `source-45dc0275`，其中 30 个相关运行源码和四个关键编译文件哈希已核对。Windows 构建基于同一快照，保留 GitHub Release HTTPS 更新源。浏览器版下次启动会使用本次修复，其他用户的安装版随新版本发布交付。

## 回退

本轮验证目录为源码同级构建目录的 `rf039-public-network`。其中 `rf039-code.patch` 保存精确差异，`verified-code-manifest.json` 保存校验记录，`backup` 保留正式入口修改前的文件。需要回退时，先核对文件有无后续修改，再按本轮差异回退。由原 `Start-Rainfall-Browser.bat` 生成的旧版和新版运行快照各自独立。安装版发布按项目的安装包与更新清单验收流程进行。 [桌面交付规范](../docs/release/desktop-delivery-policy.md)
