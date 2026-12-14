# 封面阶段失败恢复与统一公网解析

2026-12-03，北京时间。RF-038。

## 现场原因

- 02:43 手动启动的「谱乐AI_国风技法随机结构」已将《门环上的铜绿》的 A/B 音频入库。02:47:31 封面阶段进入 `COVER_REQUIRED`，收件记录写入 `failed/HTTP_ADDRESS_REJECTED`。直到 08:09 停止，计划显示等待约 5 小时 22 分钟。02:43 启动的旧浏览器快照 `source-5e0d0eb7` 于方舟派发前拒绝了系统提供的地址。方舟当时只解析出 `198.18.0.110`。该地址属于非全球可达的基准测试网段。 [IANA 特殊用途地址](https://www.iana.org/assignments/iana-ipv4-special-registry)
- 12 月 2 日 20:00 至本次停止共查到 19 笔相同模型的封面收件，10 笔成功收到，午夜后 9 笔同码失败，涉及 7 个计划定义。封面收件箱保存了原因，原计划阶段仍停在 `waiting/COVER_REQUIRED`。原来仅为方舟编写的回退位于开发工作树，实际 E 盘启动源码尚未包含。
- 平台管理两次图像操作只记录了本地范围校验和约 2 毫秒的调用耗时，历史操作的原始错误码未落盘。用实际旧快照和实测地址离线复现时，图像 POST 次数为零，旧错误映射将 `HTTP_ADDRESS_REJECTED` 显示为 `IMAGE_OPERATION_FAILED`。

## 改动

- `src/core/workflow/public-dns.ts` 和 `src/core/workflow/yourmusic.ts` 给 Rainfall 直接发起的模型 API、凭据检查与素材下载共用解析策略。路线白名单验证后，最多等待系统 DNS 2 秒。遇到 `198.18.0.0/15` 合成地址、空应答或可恢复的系统 DNS 错误，依次查询 Cloudflare 和阿里的固定 HTTPS 解析器，每个限 2.5 秒。仅查询主机名与 A 记录，核对问题、CNAME 归属及应答的公网地址。私网、链路本地和其他非公网地址直接拒绝。连接使用已验证地址和原域名证书。浏览器自动化里的站内页面请求由 Chromium 发起。 [Cloudflare DoH](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/) · [阿里公共 DNS](https://help.aliyun.com/en/dns/public-dns-free-version-access-speed-limit-notification-dns)
- `src/main/api-credentials.ts`、`src/main/plan-cover-image.ts`、`src/shared/platform-image.ts` 记录真实的凭据、DNS、TLS、超时和取图错误。图像 POST 按模型使用 90 或 180 秒绝对截止，已有 WAV 调用保留 10 分钟预算。出图已经返回结果 URL 后遇到下载失败时显示取图错误。HTTP 408、超时、下载失败和其他未确认结果提示先核对原请求。
- `src/core/cover-inbox.ts`、`src/core/plan-center-integration.ts`、`src/core/plan-center/index.ts` 将新旧收件箱失败带回原计划阶段。计划可见地阻塞，任务中心可调度下一独立计划。同一计划保留歌曲顺序、A/B 音频、原封面请求和执行记录。确定失败的请求可确认费用后在原请求重试。派发后结果未知时保留人工导入原请求目录，拒绝再次付费提交。停止状态仍按原执行记录处理。
- `PlanCenter.tsx`、`PlanRunAssets.tsx`、`CoverInbox.tsx` 和执行标签按原请求显示原因和可用操作。DNS 回归已加入 `scripts/run-tests.mjs`。

## 验证与启用

- 实际 E 盘检出的隔离副本 61 项定向测试通过。含 DNS 及平台界面 49 项，以及计划/恢复 12 项。最终启动快照另外通过 7 项模拟 Main/Core/SQLite 闭环与 2 项 HTTP 408、503 提示用例。验证覆盖派发前停止零 POST、分段响应到期单次 POST、重复提交保护、旧记录和原请求续取。
- 完整计划套件改前 47 通过、22 失败，候选 49 通过、22 失败。标准集成门禁改前 202 通过、40 失败，候选 237 通过、40 失败。两组的失败名称各自与基线一致。原 HTTPS 状态回归的虚拟上下文补齐 `AbortSignal` 后通过。TypeScript 检查与 Windows 共用 Main、Core、preload、Renderer 构建通过。
- 现场系统 DNS 对七个被查域名中的六个给出 `198.18.*`。最终快照在同机获得七个公网地址。豆包、智谱、OpenAI、DeepSeek 的无密钥模型 GET 通过 TLS 并返回 401，谱乐只读 GET 返回 200。OpenAI 的阿里优先试验曾遇证书或连接异常，Cloudflare 优先的最终共用顺序通过上述实测。
- 修复已合入 `E:/WYX/wyx/rainfall-studio`。同一个 `Start-Rainfall-Browser.bat` 的 `-BuildOnly` 生成 `source-319e42a7`，与复用构建缓存的关键文件哈希相同。当前会话为旧快照，下次通过原入口启动后生效。正式库作只读核验，真实付费生成、线上收图和 Windows 可见安装版验收仍待允许后进行。

回退补丁在源码同级构建目录 `rainfall-studio-build/rf038-cover-dns-service/cover-provider-recovery.patch`，可先在启动检出执行 `git apply -R -p2 --check` 检查本轮范围。`original`、`updated` 保存对照。保留现有作品、封面收件、运行快照及以原始回执为准的重试记录。
