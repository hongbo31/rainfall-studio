# Windows 验收包账号登录门禁

公开版 preview.40 缺少内置账号服务地址，未配置地址的 Windows 用户会直接进入本地工作台。正式安装构建现在检查 `RAINFALL_MEMBERSHIP_RELEASE_URL`，要求外部可访问的 HTTPS 根地址。空值、回环地址或带路径和凭证的地址会在下载依赖前退出。带更新源的 Desktop 构建也会拒绝空值。安装构建显式关闭会员权益，结束后恢复调用进程原来的环境变量。调整涉及 `Build-Latest.ps1` 和 `scripts/build-desktop.mjs`。

本机账号服务在 `127.0.0.1:8118`，已确认密码登录可用。自动审批拒绝启动临时外网代理及 Cloudflare 隧道，返回「blocked by policy」。本机后台继续运行。外部试用仍需要能连到本机账号服务的 HTTPS 地址，取得并核验该地址后再注入构建。临时地址只进入试用构建配置，以免写入永久源码。

验收候选以公开 preview.40 的发布提交为基线，候选版本 preview.41，使用保留域名作隔离测试。Setup、ZIP、更新包和校验文件通过构建验证，安装载荷 3,566 个文件与清单一致。先以官方 SHA-256 核对 preview.40 完整更新包，再在同一套无账号服务配置的隔离 Windows 用户目录启动旧版与候选。隐藏窗口复现旧版直接进入总览，候选先显示登录页并拒绝工作台读取。模拟登录成功后可进总览，会员已到期的状态不拦截该账号，购买和提现仍暂停。7 项账号测试、TypeScript、7 项安装地址拒绝检查以及直接 Desktop 构建缺地址检查均通过。

用相同公开基线生成 2,129,336 字节的 Squirrel 差分包，实际应用差分重建新包并与完整包逐文件核对，3,570 项一致。用重建载荷重复上述无本机配置的原生窗口启动验收，结果一致。此验证覆盖实际差分重建及重建产物启动，正式安装版的客户端更新按钮和重启流程待验。

隔离候选只用于测试。正式地址、实际外网登录及可见客户端更新待验收。未推送、发布或切换桌面入口。构建和验证记录位于同级构建目录 `membership-upgrade-qa-20261218-165436`。回退时恢复上述两处构建变更，保留当前公开发布包。

## 私有 HTTPS 接入准备

在现有后台旁以 `--login-only` 启动回环代理 `127.0.0.1:8119`。代理仅转发登录方式查询、密码登录、会话核验和退出，并去除客户端传入的 Cookie 和转发身份头。代理两项回归与本机实测通过。未登录会话核验返回 401，管理、注册、微信登录、修改密码、会员权益、订单与支付提现路径返回 404。现有 8118 后台继续运行。

变更涉及独立会员后台的 `membership-client-proxy.mjs`、`test/membership-client-proxy.test.mjs` 和 `README.md`。回退时停止本轮 8119 代理，再恢复这些变更。当前 Windows 会话无管理员权限，机器没有已登录的私网接入。本轮已准备并核验 Tailscale 官方安装程序的 Authenticode 签名。安装及所有者登录需要在允许管理员授权的会话中完成，或使用现成私网 HTTPS。外部 HTTPS 就绪、真实试用包和实际更新重启仍待完成。

## 后台 BAT 一并启动客户端入口

现有 BAT 调用的 `start-admin.mjs` 在后台就绪后启动仅登录代理。新增 `login-sharing.mjs` 负责创建或复用 Tailscale Serve 私有映射，只有 HTTPS 请求实际返回密码登录能力时才打印客户端地址。设备未授权或 HTTPS 暂时不可用时会继续重试，本机后台仍可使用。关闭 BAT 一并关闭代理。原独立隧道脚本以 `--local-only` 启动后台，避免占用同一代理端口。

隔离 BAT 和 PostgreSQL 健康检查通过，正常代理接真实本机后台的登录方式、拒绝管理路由和随启动器退出通过。路由、映射复用、避让其他映射、未授权不创建 Serve 共 5 项通过。8118 现有后台未重启。回退时恢复本轮的后台启动器、代理和文档改动，移除新增的启动共享模块及对应测试。

安装向导完成后已将已添加的 Tailscale 账号切为活动账号，设备在线并取得私网 DNS。用户完成 Serve 授权后，确认私有 HTTPS 指向 `127.0.0.1:8119`，Funnel 关闭。重启后的后台进程同时监听 8118 和 8119，表明同一个 BAT 已接管代理生命周期。HTTPS 验证密码登录能力可用，未认证会话返回 401，管理、注册、支付和提现返回 404。试用者须先获得 Tailnet 访问权限。

## 私网体验包和原生更新

`membership-upgrade-qa-20261218-165436/tailscale-trial` 中的 preview.41 安装程序内置已验证的 Tailnet HTTPS 地址。Setup 解包与 3,566 个文件的清单匹配，SHA-256 核对通过。从公开 preview.40 生成 2,128,248 字节的差分。当前包供私网试用，未上传公开更新源。

用同一无账号服务覆盖配置的隔离 Windows 用户目录再次验证，公开 preview.40 进入总览，真实 HTTPS 候选显示登录表单并拒绝未认证工作台读取。运行 Windows Squirrel 更新器，在隔离安装根下实际更新并重新启动新载荷，登录要求和会员暂停状态均通过。首次因测试路径太长回退到完整包。将隔离根映射为临时短路径后，原生 Squirrel 实际应用差分，未回退，并启动隐藏窗口复验真实 HTTPS 登录表单。测试只使用本机已接入 Tailnet 的环境，未使用真实会员密码，也未操作现有客户端的更新按钮。

## cpolar 国内 HTTPS 试用

从 cpolar 官方签名安装包提取便携客户端，在 China Top 免费节点启动单个隧道，转发至后台 BAT 已启动的 `127.0.0.1:8119` 仅登录代理。客户端管理监听限制在回环地址。HTTP 登录 POST 只返回 HTTPS 跳转。国内 DNS 返回公网地址后，绑定物理以太网 IP，绕过系统代理并用实际公网 IP 连接 HTTPS。登录方式和退出返回 200，未登录会话和虚构账号密码返回 401，管理和会员套餐返回 404。隔离数据库的密码账号测试及登录代理两项回归通过。真实试用账号登录待验。

国内试用构建基于现有登录门禁候选提交，独立工作树仅将 `package.json` 和 `package-lock.json` 的版本提升为 preview.42，构建时注入临时 HTTPS 根地址并保持会员权益暂停。构建、回归脚本和日志位于同级构建目录 `cpolar-login-trial`。免费域名约 24 小时更换，试用窗口须保持本机会员后台和 cpolar 进程运行。移除临时入口时通过该目录的 `tunnel.pid` 核对便携客户端进程路径，再停止该进程。公开更新源和现有桌面入口保留原版本。

Setup 解包与 3,566 个文件的清单一致，随包组件校验通过，安装程序 SHA-256 为 `c58bcc064039676ebadbb5304e59bb58715246e773e1e3f13292cfabcec04a1e`。无账号服务配置的隔离 Windows 用户目录中，公开 preview.40 先进入总览。原生 Squirrel 应用 2,129,329 字节的差分后完成安装，测试更新源仅提供差分文件。重启真实 HTTPS 候选的隐藏窗口后显示登录页，未认证请求工作台返回 `SIGN_IN_REQUIRED`。另用模拟账号响应验证登录后进入总览，会员购买和提现返回 `MEMBERSHIP_PAUSED`。真实账号成功登录、其他国内网络和客户端界面的更新按钮待验。

## 随机地址轮换与后台启动

核对 `src/main/bootstrap.ts` 和 `src/main/membership-endpoint.ts`。preview.42 从显式环境变量、本机 JSON 或安装包内置地址取值，客户端没有远程发现入口。继续使用随机域名需要一次客户端更新，接入可从国内直连的固定 HTTPS 配置源。BAT 侧在核验新隧道后更新配置，客户端通过该固定入口读取当前地址。使用 cpolar 保留子域名时，可将该固定 HTTPS 地址直接打入下一份试用包。固定入口待确定。

独立会员后台的 `cpolar-login-sharing.mjs`、`login-sharing.mjs` 和 `start-admin.mjs` 增加由同一个 BAT 管理的可选 cpolar 模式，配置说明位于该项目 `.env.example` 和 `README.md`。模式固定 China Top 和仅登录代理端口，启动后校验 HTTPS 登录状态，只识别供应商域名，HTTP 跳转 HTTPS。验证使用现有签名客户端与空白配置做隔离启动及停止检查，隧道参数、地址解析和代理回归共七项通过。当前独立试用隧道及后台配置仍在运行。待固定入口确认后，再验真实账户绑定、BAT 接管和轮换后客户端登录。回退时移除后台 cpolar 模式或恢复默认启动配置。

用户选定 Gitee 免费配置源。`gitee-login-config.mjs` 通过 Gitee 内容 API 创建或更新 `rainfall-login.json`，只写当前 HTTPS 地址和 Ed25519 签名。`cpolar-login-sharing.mjs` 在隧道验证后更新配置，登录代理通过已有状态接口签署客户端随机挑战，轮换时清除旧地址的服务证明。`src/main/membership-discovery.ts` 验证配置和当前地址的服务证明，失效时重新读取 Gitee，`bootstrap.ts` 与 `membership.ts` 在认证请求前使用解析结果。构建注入 URL 与验签公钥，Gitee 模式要求暂停会员权益。浏览器启动脚本将配置纳入构建指纹。

Gitee 公开文件 API 使用物理以太网直连得到 200。隔离测试覆盖创建与更新、同行程发现换址、篡改和旧证明拒绝，三项客户端回归、七项后台回归与 TypeScript 通过。隔离 `gitee-login-trial/candidate-source` 的 preview.43 代码及使用测试配置生成的 Main、Core、renderer bundle 已就绪。现有 Gitee 本机登录凭据无法通过 API 身份验证，浏览器需要用户登录。真实公开配置、BAT 实际接管隧道、最终安装包和真实国内登录轮换待完成。现有 preview.42 和试用隧道保留，回退时保留原构建入口及后台共享配置。

## preview.43 国内实网换址验收

在 Gitee 独立公开仓库 `susu19960525/rainfall-login-config` 的 `master` 分支发布签名配置。仓库级令牌和 Ed25519 私钥位于当前 Windows 用户目录，后台 `.env` 保存路径及国内节点设置。`gitee-login-config.mjs` 处理 Gitee 对缺失文件返回 HTTP 200 空数组的行为，读取写入元数据使用仓库令牌。`membership-discovery.ts` 在 Gitee 匿名 API 返回 403/429 时从同仓库原始文件读取，并核对目标、签名及当前隧道的服务身份。12 项客户端与后台回归及 TypeScript 通过。

最终候选提取自已校验的 preview.43 完整包。Windows 隐藏 Electron 用以太网 IP 绑定真实 HTTPS 并校验实际网络地址。在同一个运行进程中使用一次性隔离账号先后经 `5bd2e4d6.r61.cpolar.top` 和 `4464a7e7.r9.cpolar.cn` 登录，两个密码请求均返回 200，跨域名时原会话保持可用，重新登录后购买返回 `MEMBERSHIP_PAUSED`。Gitee 匿名 API 在该轮限流，原始文件以直连 HTTPS 返回 200。初次脚本的最后一项汇总断言只认可 API 200，修正后复跑通过。网络日志和按实际登录请求顺序核对的结果分别保存在 `verified-live-lan-trace-recheck.jsonl` 和 `live-final-acceptance.json`。

交付文件位于同级构建目录 `gitee-login-trial/output-final`，版本 `0.12.0-preview.43`，构建提交 `d844888b0dc4`。Setup 的 3,566 个文件与清单匹配，校验和为 `15157143857da59c7e91bf16318728315fbe47ae62cfeb7901697659f9eff862`，从 preview.42 的差分为 2,131,079 字节。保留原账号库、当前桌面指针和公开更新源。回退试用链路时恢复后台原共享配置，可单独撤销配置仓库的写入令牌。

验收后，临时账号库已关闭，生产账号服务继续由原 BAT 进程提供。控制台重启操作被自动审批拦截，当前以同一共享模块的后台桥接接入原账号服务；下一次正常启动会员后台 BAT 时按照当前 `.env` 接管。桥接在原服务停止时退出。最终公布地址的签名挑战和登录能力通过物理以太网复验，未认证会话返回 401，管理、套餐和注册路由返回 404。生产验证见 `final-production-check.json`。原 `.env` 备份为同级构建目录 `gitee-login-trial/membership-env-before-gitee.bak`。

随后按用户要求关闭临时桥接并后台重启实际的 `启动会员后台.bat --no-open`。新 BAT 启动生产 Node 后台，由同一个进程监听 8118 和 8119 并启动 cpolar，8120 临时桥接已关闭。Gitee 当前签名配置与接管后的国内域名一致，发布器核对通过；域名相同，未生成重复提交。用最终 preview.43 的原生 Windows 载荷与新用户目录，经物理以太网从 Gitee 取址并显示登录页，虚构账号密码在实际后台返回 `CREDENTIALS_INVALID`，未认证工作台被拦截，会员权益保持暂停。真实账号成功登录由前述换址验收覆盖，本次生产复测没有使用真实账号。证据位于 `gitee-login-trial/bat-takeover-client-result.json` 和 `gitee-login-trial/bat-takeover.out.log`。

按用户要求追加真实试用账号验收。通过后台正常注册入口创建一次性验收账号 `preview43qa_4e6e85181a`，随后退出注册会话。原 preview.43 安装载荷哈希保持一致，未重装。隔离 Windows 用户目录通过物理以太网从 Gitee 原始文件取址，向重启后的 cpolar 入口发送真实试用账号密码，返回 HTTP 200。登录后总览可见，工作台读取成功，购买与提现返回 `MEMBERSHIP_PAUSED`。验收结束已退出会话，专用试用账号记录保留。结果位于 `gitee-login-trial/production-trial-client-result.json`。

后续收到异地试用者「账号服务暂不可用」反馈。故障期间回环 8119 正常，Gitee 取址返回旧的 `4464a7e7.r9.cpolar.cn`，该地址从物理网卡和默认网络实测出现 cpolar 404 和超时。`cpolar-login-sharing.mjs` 支持随机域名在 `cn_top` 和 `cn` 失效时切换，已预留域名仍只使用所属节点。后台 `.env` 改用 `cn_top` 启动，从后台 BAT 验证并发布新地址 `5bd2e4d6.r61.cpolar.top`，原配置备份为 `gitee-login-trial/membership-env-before-region-failover.bak`。后台定向九项通过，原 preview.43 从空账号配置的隐藏 Windows 环境经物理网卡获取新地址、显示密码登录并得到实际后台对错误凭据的正常拒绝，会员权益继续暂停。证据为 `remote-recovery.out.log`、`remote-recovery-client-result.json` 及直连日志。朋友所在网络的登录待本人重试。回退可恢复原节点配置及本轮的 cpolar 模块和定向测试，再重启 BAT。

随后收到已显示密码表单但提交时连接失败的截图。只读核对截图账号已启用且近期请求到达后台，未见成功会话。物理网卡和默认网络对现有隧道均可完成签名校验与密码请求。使用专用生产试用账号及同一 preview.43 勾选记住账号密码，直连登录返回 200，进入总览，购买与提现仍暂停。验收会话已注销并清除本地记住的密码，试用账号记录保留。复测结果为 `remote-remember-result.json`，朋友设备上的报错原因待重试后与实际请求对照。

## 慢网会话校验

下一张截图显示账号名已出现，但工作台提示「账号验证暂不可用」。后台只读记录确认试用者密码已登录成功。现有 preview.43 的渲染轮询每 4 秒发起一次校验，返回超过 4 秒时会丢弃前一个有效结果。Chromium 隔离夹具将校验延迟设为 5.2 秒，复现旧版持续显示错误，校验重叠峰值为 2。`Membership.tsx` 在轮询、焦点和重试之间共用进行中的状态请求，修复后出现总览且并发峰值为 1。`membership.ts` 按会话代次和令牌共用并行工作台操作触发的账户请求。未认证和服务端替换会话仍阻止工作台访问。九项定向测试及 TypeScript 通过。测试位置为 `membership-session-recovery/slow-session-browser-result.json`，回退时恢复上述两处客户端逻辑及新增测试。

Windows 实网复测还观察到 cpolar 返回 HTTP 429。`membership-client-proxy.mjs` 移除后端的逐跳响应头，使外侧连接独立复用，后台定向九项通过，实际公网连续请求确认第二次没有新建连接。后台 BAT 已加载修复，国内域名和 Gitee 配置保持。preview.44 候选提交 `3312db9a0159` 的 Setup 与 3,566 个文件清单一致，从 preview.43 的 2,315,374 字节差分校验通过。隐藏 Windows 使用实际 Gitee 和 cpolar 路径，绑定物理网卡、对会话校验额外注入 5.2 秒延迟，真实专用试用账号进入总览并读取工作台，会员购买和提现继续暂停，测试会话已退出。证据及成品分别位于 `membership-session-recovery/slow-production-result.json` 和 `membership-session-recovery/output`。旧客户端可以先重试；持续遇到慢网卡住的试用者使用 preview.44。未切换公开更新源及当前桌面入口。
