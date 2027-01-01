# 2026-12-31 修复“是，签署后继续”卡在数据安全验证页（签约弹窗接入自动机）

## 现象与断点

用户在番茄上传把“是否签约”选为“是，签署后继续”，歌曲上传并点击确认签署后，电子牵弹窗停在“数据安全验证”（脱敏手机号、`数字验证码` 输入框、`获取验证码`、`语音验证码`、`确定`），流程不再自动向下。

签约状态机 `ContractSigningMachine`（取码→填码→确定→已保存签名→签署→二段验证→回执）此前已存在，但目录/下载上传的观察者 `watchSignature()` 是否挂载自动机，依赖外层 `readFanqieSigningPage()` 先把弹窗分类成 `security_verification`。旧分类器只接受**恰好一个** `<span>数据安全验证</span>`：

- 真机标题可能是 `div/p/h3` 等标签，或标题与副标题同处一个容器；
- 标题尚未渲染但验证码控件已出现时也无法识别；
- 分类为 `undefined` 时 `observed/verifiedPopup` 不建立，自动机即使已注入短信 reader 也不会 `advance()`，表现为整页卡住。

此外，自动机启用门控要求进程短信 router 至少收到过一次渲染层快照。下载上传面板仅在 `awaiting_signature` 且挂载时每 1.5s 推送；计划目录等入口或面板未挂载、且尚无短信时，router 为 `undefined`，形成“不点击获取验证码→不会来短信→永远没有快照”的先后依赖。

## 修改文件

- `src/main/fanqie/directory-signature.ts`
  - `readFanqieSigningPage()` 在严格旧选择器未命中后，复用 `contract-signing.ts` 导出的 `inspectSigningDom()` 做兜底结构识别，避免两套 DOM 判定继续漂移。
  - 验证弹窗：`info.verificationActive`（标题“数据安全验证/意愿认证”或验证码输入框+获取/确定控件）映射为 `security_verification`；`followSigning` 下映射 `invalid_code/expired_code/send_failed`，并保留 `requestDidNotStart()` 的 `no_countdown` 判定。
  - 文件签署阶段**只**在存在可操作的 `savedSignature` 或 `signButton` 时映射 `signing`；不仅凭“文件签署”标题/`signatureChooser` 文案认领帮助页、加载页（修复 `/help` 辅助弹窗导致 `FANQIE_CONTRACT_PREVIEW_LEFT` 被覆盖的回归）。
  - 回执映射 `receipt_pending`；链接未生成仍由前置 `linkNotReady` 处理。
- `src/main/fanqie/contract-signing.ts`
  - `inspectSigningDom()` 验证标题查询由 `span,h1,h2,h3,[role=heading]` 扩到 `h4,div,p`，仍用“可见且归一化文本完全相等”，外层包含副标题的容器不会误命中。
- `src/renderer/components/InternetRemoteAssist.tsx`
  - 短信 DataChannel `open` 时除登记通道外立即 `pushContractSmsSnapshot()`，在第一条短信/番茄面板挂载前先把进程级 `contractSmsRouter` 置为可用；短信到达时原有的即时推送不变。
- `tests/fanqie-signing-page-classify.test.mjs`（新增）
  - 无头 Chromium 覆盖 `div` 标题、`意愿认证`、仅验证码控件三种形态均判为 `security_verification`；签名控件页→`signing`、回执→`receipt_pending`、错误 toast→`invalid_code`、签约链接未生成→`link_not_ready`。

未改 `directory-run.ts` 的自动机节奏、重试上限、证据文件与回执对账；“否，合同生成后继续”（`signContract===false`）仍走原核对逻辑，不进入自动签署。

## 验证（Windows + PowerShell 7，后台无头，未启动/重启用户客户端）

- `node --test tests/fanqie-signing-page-classify.test.mjs`：3/3 通过。
- `node --test tests/fanqie-downloads.test.mjs`：59/59 通过（含两段验证、倒计时接入、无倒计时暂停、错误码暂停、辅助 `/help` 弹窗不能保活已放弃预览、生成超时与跨轮次恢复）。
- `node --test tests/fanqie-contract-signing.test.mjs tests/fanqie-contract-queue.test.mjs tests/fanqie-authorization.test.mjs tests/contract-sms-router.test.mjs`：49/49 通过。
- `node --test tests/internet-remote-sms.test.mjs` 与新分类文件合计 24/24。
- `npx tsc --noEmit`：0 错误。

说明：首次全量下载套件曾出现 3 个失败，均因兜底把仅含“文件签署”标题的帮助页误判为签署阶段；收紧为必须有已保存签名节点或“签署”按钮后，整文件 59/59 复跑通过。

## 未验证 / 边界

- 未对真实 `novelfm.com / letsign.com` 页面点击或提交，未触发真实短信与签署；真实 DOM 层级、读秒格式、toast 与提交后跳转仍需现场验收。
- 真机新短信自动入码仍依赖远控短信 DataChannel 已连接且 Android 端短信正文同步正常；若手机未连接，目录“是，签署后继续”会在取码/短信超时后按既有 issue 暂停，不会无限点击。
- 计划目录等无番茄上传面板的入口，现依赖远控短信通道 `open` 时的一次快照武装 router；若从未在本工作坊连接过手机短信通道，仍保持旧的人工观测分支。
- 独立“授权现有作品/单作品发布”按钮（`authorizeExisting`、`publishConfigured`→`authorizeFanqieRecords` 无 `onPreview` 常驻观察者）本次未接入自动机；本次范围是带“是，签署后继续”下拉的目录/下载上传与计划目录链路。
- 未打包 EXE、未做热更新、未更新桌面入口；当前运行的旧预览不含本轮源码，需重新构建/启动预览后生效。

## 回退

还原 `directory-signature.ts` 的 `readFanqieSigningPage()` 兜底块与 import、`contract-signing.ts` 标题选择器、`InternetRemoteAssist.tsx` 的 open 推送，并删除新增测试文件即可；无数据/配置/合同记录结构变更。
