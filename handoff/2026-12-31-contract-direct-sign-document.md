# 番茄签约支持免首验直接进入文件签署页

日期：2026-12-31

## 背景

真机从番茄合同列表点击“签约合同”后存在两条分支：

1. 原分支：进入电子牵“数据安全验证”，等待并填写短信验证码；
2. 新增分支：跳过首次验证码，直接进入 `letsign.com/.../open/sign` 文件签署页，左侧为“手写签名 / 最近手写签名”，中间为合同预览，右下角为“签署”。

旧状态机启动后固定等待首次验证码；页面跳转中的空白期也缺少独立的已保存签名渲染宽限，可能把加载延迟误判为无签名或超时。

## 本次改动

- `src/main/fanqie/contract-signing.ts`
  - DOM 检查新增 `documentTitle`、`documentReady` 和 `linkNotReady`。
  - 初始 `first_code` 阶段增加可见阶段协调：
    - 有可见、可交互的验证码输入框、获取验证码或确定按钮时，按首次验证分支处理；
    - 没有验证码控件，但出现“文件签署”标题、签名选择区、已保存签名节点或签署按钮时，立即切换到 `sign_document`，不再请求或等待首条短信。
  - 多阶段标志同时残留时，以当前可见且可交互的验证码/签署控件决定阶段，避免仅靠旧标题或隐藏 DOM 跳转。
  - 监听签名页 URL 变化；导航到新 URL 时重置阶段截止时间和签名点击状态，给新页面完整加载等待窗口。
  - 文件签署区已出现但 `div.ds-signature-base` 尚未渲染时，先等待 `signatureMissingTimeoutMs`（默认 5 秒），超时后才返回 `saved_signature_unavailable`；完全没有文件签署标志时继续等待控件总超时 `sign_control_timeout`。
  - 识别“未进入签约阶段，签约链接未生成”提示并映射到既有 `FANQIE_CONTRACT_LINK_NOT_READY`；队列在已验证前仍按原规则关闭并跳过该合同。
  - 进入文件签署、点击签名、等待签署按钮、提交验证码和进入回执的状态重置统一收口，避免上一轮点击计数影响下一轮。
- `tests/fanqie-contract-signing.test.mjs`
  - 仿真页支持 `initialStage: "document"`，直接渲染真实结构的文件签署页。
  - 新增免首验分支用例：只产生第二段验证短信，点击顺序为 `div.ds-signature-base -> 签署`，新增签名卡点击数为 0，并完成回执。
  - 新增空白过渡延迟用例：先保持空白页，确认状态机不误失败、不点击签名；延迟渲染文件签署页后继续完成签署。
  - 无已保存签名用例改为使用可控时钟验证渲染宽限：宽限期内等待，超过宽限才返回 `FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING`。
- `tests/fanqie-contract-queue.test.mjs`
  - 合同列表集成夹具支持直接文件签署分支。
  - 新增从列表点击“签约合同”后直接进入签署页的队列用例，断言队列自动完成第二段验证、签名、回执并关闭弹窗，计数为短信请求 1 次、验证提交 1 次、签署点击 1 次、已保存签名点击 1 次、新增卡点击 0 次。
  - 保留原有首次短信验证自动签约队列用例。

## 阶段等待与错误码

当前状态机仍由队列定时器驱动，不使用长期阻塞等待；每轮只在标志性元素可见且可交互时点击：

- 番茄合同列表、待签约数量和“签约合同”按钮：由队列扫描中的 Playwright 可见性/等待逻辑负责，列表行或按钮不唯一时返回既有列表/行校验错误。
- “签约链接未生成”：`FANQIE_CONTRACT_LINK_NOT_READY`，自动队列在首次验证前跳过并继续下一份。
- 电子牵验证码页：等待“获取验证码”、倒计时或验证码输入框；发送失败、无倒计时、短信超时和验证码错误分别使用既有 `FANQIE_CONTRACT_CODE_*` / `FANQIE_CONTRACT_SMS_TIMEOUT`。
- 文件签署页：等待“文件签署 / 手写签名”、`div.ds-signature-base` 和可用“签署”；无已保存签名使用 `FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING`，其他控件加载超时使用 `FANQIE_CONTRACT_SIGN_CONTROL_TIMEOUT`。
- 二次验证：签署点击后等待“数据安全验证”和验证码控件，再处理第二段短信。
- 成功回执：等待“牵起理想合作”，超时使用 `FANQIE_CONTRACT_RECEIPT_TIMEOUT`。

## 验证

PowerShell 7：

```powershell
node --test tests/fanqie-contract-signing.test.mjs
node --test tests/fanqie-contract-queue.test.mjs
npm run typecheck
```

结果：

- 签约状态机：9/9 通过。
- 合同队列：11/11 通过。
- TypeScript：`tsc --noEmit` 0 错误。

## 未验证与边界

- 未启动或重启用户正在使用的客户端/预览，未操作真实番茄或电子牵页面。
- 真机网络跳转、`open/sign?signCode=...` token 过期、签署后直接回执（无二次验证码）等分支仍需真实合同验收；当前仿真覆盖的是用户提供的“直接文件签署后仍有二次验证”结构。
- 若电子牵在验证码提交后长时间保留旧验证 DOM 且不展示明确错误，当前仍由既有提交/控件超时保护；后续可用真实失败样本再细化错误码。
- 远控短信跨页面/多标签共享的真机验收仍按 `2026-12-31-persistent-remote-sms-routing.md` 等待新构建。

## 回退

还原 `src/main/fanqie/contract-signing.ts` 与两个签约测试文件即可移除直接签署阶段协调、URL 加载宽限和新增测试；`FANQIE_CONTRACT_LINK_NOT_READY` 为既有错误码，未新增用户文案。
