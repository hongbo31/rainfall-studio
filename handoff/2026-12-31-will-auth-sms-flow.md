# 2026-12-31 电子牵“意愿认证”短信状态机修正

## 原因

真机当前弹窗标题为“意愿认证”，结构包含脱敏手机号、`input[placeholder="数字验证码"]`、“获取验证码”、“语音验证码”和“确定”。旧状态机只稳定识别“数据安全验证”，且存在把点击失败当作已发送、旧码/已用码复用、第三次拒绝仍返回普通验证码错误等问题。

本轮按用户给出的精确口径收紧自动签约流程，同时保留此前已完成的免首验直接签署、已保存签名 `div.ds-signature-base` 点击和页面过渡等待。

## 修改文件

- `src/main/fanqie/contract-signing.ts`
- `tests/fanqie-contract-signing.test.mjs`
- `tests/fanqie-contract-queue.test.mjs`
- `handoff/PROJECT-HANDOFF.md`

## 实现要点

1. 验证阶段识别：
   - 同时识别精确标题“数据安全验证”和当前真机标题“意愿认证”。
   - 标题未命中时，只要可见数字验证码输入框与“获取验证码”或“确定”控件同时存在，也按活跃验证弹窗处理。
   - 回执页、文件签署页和验证码弹窗残留同时出现时，仍由当前可交互验证阶段优先，避免旧 DOM 残留把状态机带回签名动作。

2. 获取验证码：
   - 查询范围兼容 `span`、`div`、`button`、`a` 和 `role="button"`，选择最内层可见匹配节点；点击文字子节点时事件可冒泡到真实可点击父容器。
   - 只有 Playwright 实际点击成功后才记录请求时间并进入 1 秒最短判定；点击动作失败不假装已发送。
   - 点击后按默认 `countdownCheckMs=1000` 等待最短判定时间，再检查读秒、倒计时或禁用态。
   - 未进入请求中状态时，根据可见错误区/toast 分类为 `send_failed`（发送失败/频繁/稍后再试）或 `no_countdown`，立即终止该合同，不进入短信轮询，也不继续重复点击。
   - 原始错误页面由既有合同队列 `report(...)` 与平台诊断/留证链路保存；本交接不复制手机号、验证码、短信正文或 Cookie。

3. 短信读取与去重：
   - 读码源仍是进程级远控短信 router / 合同队列注入的短信快照，不依赖某个 React 页面是否挂载。
   - 普通机器主动点击“获取验证码”前重新捕获基线：当前 inbox 中已有验证码和本轮已消费码均不得作为本次新码。
   - 新增 `usedCodes` 集合；即使旧码仍在短信列表或基线因重试重新捕获，已填入/提交过的码也不会再次选择。
   - 进入读秒后按默认 `smsPollIntervalMs=1500` 轮询，最多 `smsMaxPolls=40` 次（约 60 秒）；超时映射 `FANQIE_CONTRACT_SMS_TIMEOUT`。
   - 保留“自动化接入时用户已经开始倒计时”的兼容分支：该分支以倒计时剩余时间反推请求窗口，允许接受接入瞬间刚到的码；但 `usedCodes` 仍然始终排除。

4. 填码与提交：
   - 填入 `input[placeholder="数字验证码"]`，并优先点击真实 `button` 中 `normalize-space()` 精确等于“确定”的按钮；旧的 `role=button/div/span` 匹配仅作回退。
   - 填码和确定点击均成功后才记录提交时间，并把该码加入 `usedCodes`。
   - 提交后按默认 `submitSettleMs=3000` 做最短结果判定：
     - 验证弹窗/数字输入仍在：重置本轮请求状态并重发；
     - 进入文件签署页：衔接 `div.ds-signature-base` → “签署”；
     - 进入“牵起理想合作”回执：完成。
   - 每段验证码最多 3 次尝试；第 3 次提交后仍在验证页，统一返回 `retry_exhausted` / `FANQIE_CONTRACT_CODE_RETRY_EXHAUSTED`，不再覆盖成普通 `invalid_code`。

5. 直接签署与签名选择保持不变：
   - `open/sign` 文件签署页可在没有首验控件时直接进入签名阶段。
   - 已保存签名优先选择“最近手写签名/最近签名”上下文中的可见 `div.ds-signature-base`；多候选且无标签时取最后一个可见候选，并排除“添加/手写签名”新增卡。
   - 无已保存签名时返回 `saved_signature_unavailable`，不进入手绘或反复点击空白 canvas。
   - 页面切换和延迟渲染继续由控件/签名缺失宽限超时保护，不用固定长 sleep 替代元素等待；1 秒和 3 秒只是用户指定的最短判定等待。

## 测试与验证

已在 Windows + PowerShell 7 后台执行，未启动或重启用户客户端，未操作真实电子牵页面、QQ 弹窗或桌面输入。

- `node --test tests/fanqie-contract-signing.test.mjs`：12/12 通过。
  - 覆盖完整两段码+签名、免首验直接签署、过渡空白延迟、接入已有倒计时、无已保存签名失败、错误码重试、3 次重试耗尽、无倒计时发送失败、获取按钮延迟出现、“意愿认证”标题流程、旧码/已用码不重复填入和短信提取去重。
- `node --test tests/fanqie-contract-queue.test.mjs tests/internet-remote-sms.test.mjs tests/contract-sms-router.test.mjs`：合计 33/33 通过。
  - 合同队列仿真改用“意愿认证”标题完成自动签约集成，并保留直接文件签署分支。
- `npm run typecheck`：通过，0 错误。

额外运行 `node --test tests/internet-remote-background.test.mjs` 时存在 2 个与本轮无关的既有断言失败：测试仍要求旧的 `RemoteActivity.onStop()` 精确文本和 Android `versionCode=21/1.5.5`，当前源码已是更新后的实现与 `versionCode=27/1.6.1`。本轮按“只改合同签约相关代码/测试/交接”的范围未修改该 Android 测试。

## 未验证事项

- 未操作真实电子牵弹窗，未触发真实短信或真实签署；选择器、倒计时、错误 toast 和提交后跳转仍需真机/真实页面验收。
- 未替换公网下载、未打包 EXE/APK，也未更新桌面入口。
- 当前正在运行的旧预览不是本轮源码构建；刷新或重启客户端前不会包含这些修改。
- 远控连接/短信跨路由的真机刷新、多标签和路由共享验收仍依赖后续新构建与真实新短信。

## 回退

本轮仅修改上述签约状态机、对应仿真测试和交接文档。若新选择器在真实页面误判，可还原 `contract-signing.ts` 中 `inspectSigningDom()` 与 `tickCode()` 的本轮收紧；测试可单独还原，不影响合同队列数据结构和短信 router。
