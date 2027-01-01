# 番茄签约验证码提取修复

2026-12-31。用户反馈远控短信表已收到验证码，但电子牵“数据安全验证”输入框未自动写入。

## 根因

`src/renderer/fanqie-contract-sms.ts` 旧逻辑只接受严格格式 `【电子牵】验证码：123456`，并把包含“签署、签约、同意、授权”或链接的短信直接排除。电子牵签约验证码正文通常天然包含签署/授权说明和链接，因此有效短信在渲染层快照阶段被丢弃，主进程签约状态机只能持续轮询空快照。

此外，远控页收到短信后只依赖番茄页面挂载的 1.5 秒推送 Hook；操作员停留在“远控 → 短信同步”页面时，新验证码不能立即镜像到主进程签约收件箱。

## 修改

- `src/renderer/fanqie-contract-sms.ts`
  - 删除“签署/签约/授权/URL”等误杀规则和过窄的固定正文正则。
  - 复用 `extractSmsCode()`，与远控短信表使用同一套验证码识别结果。
  - 仅要求短信具备验证码/动态码等凭证上下文，并只接收 6 位数字，避免订单号、合同编号进入签约输入框。
  - 新增 `ingestContractSms()`；`rememberContractSms()` 保留 DataChannel 会话门控。
- `src/renderer/components/InternetRemoteAssist.tsx`
  - 短信入库时把表格已提取的 `record.code` 一并交给签约快照。
  - 短信表更新后立即向主进程 `contractSms` 收件箱推送一次快照，不再只等番茄页面的定时 Hook。
- 测试：
  - `tests/fanqie-contract-signing.test.mjs`：改为覆盖含“签署/授权”和链接的真实签约短信、通用发送方验证码、非验证码数字排除、表格提取码复用与去重。
  - `tests/internet-remote-sms.test.mjs`：固化 `record.code` 传递和远控页即时推送。

## 验证

- `node --test tests/fanqie-contract-signing.test.mjs tests/internet-remote-sms.test.mjs`：25/25 通过。
- `node --test tests/fanqie-contract-queue.test.mjs tests/platform-management-ui.test.mjs`：11/11 通过。
- `npx tsc --noEmit`：0 错误。

以上为本地仿真与静态回归；尚未重启当前浏览器预览，也未用真实电子牵合同和真机新短信验收。运行中的 `source-44cc27d5` 快照不包含本修复，需用户明确要求后再通过 `Start-Rainfall-Browser.bat` 重启。

## 回退

仅回退本轮 `fanqie-contract-sms.ts` 的提取规则、`InternetRemoteAssist.tsx` 的 `record.code`/即时推送 effect 及对应测试断言。不要整体覆盖这两个文件，因为其中还包含同日远控重连锁和前序签约自动化改动。
