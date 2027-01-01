# 番茄合同全自动化签约（独立授权合同 + 发布流程复用）

2026-12-31。按 susu 要求把两条番茄合同链路统一为**全程自动签约**：自动读取远控同步短信、自动填两段验证码、自动点击手写签名区与「签署」、自动等待「牵起理想合作」回执；不再保留“本人手动签署”中间停点。本轮只完成代码、离线/无头验证与交接，**未对真实 novelfm / 电子牵官网发起或执行任何签署**，真实账号运行由用户后续明确触发。

## 需求落点

1. 独立授权合同页 `https://www.novelfm.com/creator/music/contract?menuid=authorize`：统计待签约数量、循环打开、命中“未进入签约阶段，签约链接未生成”则关窗跳过，其余走完整自动签约，成功后关窗继续下一份。
2. 平台管理番茄发布：“是，签署后继续”在歌曲上传后复用同一套自动签约；“否，合同生成后继续”（`active.signContract === false`，`verify_generated_contract`）保持原逻辑不变。
3. 节奏按用户锁定值：点「获取验证码」后等 1s 判断是否读秒；未读秒取页面顶部报错类别并终止；读秒后每 1.5s 读一次远控短信、最多 40 次；填码点「确定」后等 3s，仍在“数据安全验证”则重发重试，每段最多 3 次；第二段验证后等待回执。

## 架构与改动文件

远控短信正文只经渲染层 WebRTC DataChannel（`sms-v1`）到达，主进程不持有短信，因此采用“渲染层快照 + 主进程非阻塞状态机 tick”，没有跨 IPC 长 sleep。

- `src/renderer/fanqie-contract-sms.ts`（重写）：`rememberContractSms(session,text,receivedAt)` 只接收已连接工作坊通道、严格匹配 `【电子牵】验证码：六位` 且排除签署确认/登录/链接等非签约码；按码去重、上限 20 条；`getContractSmsSnapshot()` / `resetContractSmsSnapshot()` / `contractSmsConnection()`。
- `src/renderer/use-contract-sms-push.ts`（新增）：激活后立即并每 1.5s 经 `fanqieUpload("contractSms", …)` 推送内存快照，失败静默。
- `src/renderer/components/InternetRemoteAssist.tsx`：`sms-v1` 消息改调 `rememberContractSms`，连接开关调 `contractSmsConnection`。
- `src/shared/fanqie-downloads.ts`：新增 `ContractSmsCode/ContractSmsSnapshot/ContractSignPhase`；`ContractQueueStatus` 改为 `{entries,stage?,signPhase?,signAttempt?,smsWaiting?,issue?}`，移除旧 `sms/smsRequestedAt/incoming`；新增短信超时、重试耗尽、签约控件超时、回执超时等 issue 文案。
- `src/shared/contracts.ts`：`fanqieUpload` action 联合增加 `contractSms`。
- `src/main/fanqie/contract-signing.ts`（新增）：`ContractSigningMachine` 阶段 `first_code → sign_document → second_code → receipt → done`，`advance()` 非阻塞、带 `busy/stopped`；页面内 `inspectSigningDom()` 只回传结构标志和白名单错误类别（invalid/expired/send/frequency），不回传正文/输入值；基线码集合 + `armedAt-2s` 时间窗排除历史验证码；读秒失败、短信超时、错误码重试耗尽、控件/回执超时均映射到 `fanqieDownloadIssues`。`ContractSmsInbox` 为 broker 内单份最新快照。
- `src/main/fanqie/contract-queue.ts`（重写）：`step(context,guard,verify,autoSign=false)`；`setSmsReader()` / `setSignTiming()`（测试缩短节奏）；自动分支负责“链接未生成跳过”、为每个弹窗复用机器、映射 `complete_signing/review_document/confirm_signature/checking_receipt`、失败写 `state.issue` 并 report/停止、`done` 标 confirmed 并关弹窗；`autoSign=false` 保留原人工观测、错误暂停与 30s 验证超时。
- `src/main/fanqie/upload-broker.ts`：持有 `ContractSmsInbox`；在 `FANQIE_BROWSER_BUSY` 门控前用 zod 校验 `contractSms`（accountId + 6 位码数组、最多 20），只更新内存；普通目录与计划目录的 `createDirectory()` 均注入 `readContractSms`；队列 scan/step 前绑定 reader，step 仅在 `autoSign===true` 时走自动。
- `src/main/fanqie/directory-run.ts`：`Options.readContractSms`；`watchSignature()` 内新增自动机器并由现有 500ms `setInterval(tick)` 与 12s `autoResume` 对账驱动；机器失败 `pause("contract:auto-sign", …)`，阶段映射到 `watch.stage`，`done` 时 `nextCheck=0` 加速既有回执对账；`stop()` 停机器。
  - **启用门控（重要）**：`autoSignActive()` 要求 `followSigning`、`active.signContract !== false`、存在 reader，**且渲染层已推送过至少一次快照**（`readContractSms() !== undefined`）。无头、未挂载上传面板或无 IPC 推送时继续走旧观测/暂停分支，避免空短信把旧手动测试和后台流程直接打成短信超时。
- `src/renderer/components/FanqieContracts.tsx`（重写）：默认不勾选的 opt-in 复选框“自动获取远控短信验证码、手写签名并完成两段验证”；激活推送 hook，step 只传 `autoSign`，展示等待文案与当前重试次数；错误走统一 issue 文案。
- `src/renderer/components/FanqieDownloadUpload.tsx`：仅当批次 `awaiting_signature` 且 `signContract === true` 时推送短信快照；签约阶段文案改为“自动验证/自动签署/签署后验证”。
- 删除 `src/main/fanqie/contract-verification.ts`（旧 WebOTP + 一次性 incoming offer 设计），概念合并进统一机器与快照推送，避免两套取码链路并存。

## 测试

本轮本地 PowerShell 7、无头 Chromium / 组件级验证（均为离线仿真页与注入短信，不代表真机或真实官网）：

- `npx tsc --noEmit`：0 错误。
- `tests/fanqie-contract-signing.test.mjs`（新增）4/4：全程两段码+签名+回执；首码错误后重发换新码并在 3 次内成功；不读秒报发送失败；快照存储只收当前通道电子牵码并去重。
- `tests/fanqie-contract-queue.test.mjs`（重写）10/10：列表计数/行定位/重排/隐藏编号/重复控件/列表变更/账号隔离/关窗重扫、链接未生成跳过、手动阶段回归，以及 `setSmsReader + setSignTiming` 驱动的队列全自动 confirmed 集成、面板 `contractSms` 推送与 `autoSign` step/stop。
- `tests/fanqie-downloads.test.mjs` 59/59（含手动阶段、读秒、错误码安全暂停；这些用例因无短信快照而留在旧分支）。
- `tests/internet-remote-sms.test.mjs` 20/20、`tests/automation-browser-global-fanqie.test.mjs` 5/5、`tests/fanqie-authorization.test.mjs` 25/25。
- `tests/fanqie-directory-setup-ui.test.mjs` + `tests/fanqie-plan-checkpoint.test.mjs` 30/30；`tests/platform-management-ui.test.mjs` 1/1（mock 不再把后台 `contractSms` 推送计为账号校验）。

说明：首次全量 `fanqie-downloads` 曾出现一次 Windows 临时 json `rename EPERM`（测试临时目录文件锁），重跑整文件 59/59，未复现，判断为偶发杀软/文件锁，非本次逻辑错误。

## 未验证与边界

- **未对真实 `novelfm.com` 合同列表、`letsign.com` 电子牵页面执行点击或提交**；选择器/文案来自用户截图与既有 `directory-signature.ts`，真实 DOM（尤其手写签名 canvas、读秒按钮、toast 容器、回执层级）仍需用户明确发令后现场验收。
- **未用真机新短信验收**：测试短信均为构造快照；按项目约定，最终成功标准是远控模块实际收到的新短信/验证码自动填入并完成签署，手动导入或模拟不能替代。
- 短信 inbox 为 broker 内单份最新快照，不按账号路由，沿用“同一时间一个活动签约账号/弹窗”的旧约束；上传面板卸载后不再推送，机器会走到短信超时并暂停，不会无限等待。
- 本轮未执行 `scripts/build-desktop.mjs` 打包、未做热更新验收、未更新桌面入口；未重启用户正在使用的客户端。
- 工作区原本存在大量其他未提交改动（Android 远控、计划中心等），本轮未还原、未提交、未移动；`directory-signature.ts`、`upload-broker.ts` 等文件也含前序轮次改动，回退需按 hunk 处理，**不要直接 `git checkout` 整个文件**，以免覆盖前序未提交工作。

## 回退/停用

- 运行时停用：独立合同面板不勾选自动项（回到逐份打开+人工）；发布流程在配置中选“否，合同生成后继续”，或保持上传面板不挂载/不推送快照（自动机不启用）。
- 代码级停用：移除 `directory-run.ts` 的 `autoSignActive()` 机器分支与 `contract-queue.ts` 的 `autoSign` 分支即可恢复旧观测；短信推送为新增 IPC，旧主进程收到未知 action 会被忽略，但本轮已同步更新 broker 与共享联合类型，建议整体保留类型一致。
- 无数据库/数据目录迁移；验证码与短信正文不落 journal、trace、队列状态或诊断。
