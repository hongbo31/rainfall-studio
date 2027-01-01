# 电子牵优先选择已保存手写签名节点

日期：2026-12-31

## 背景

真机文件签署页左侧“选择签署”同时存在“+ 添加 / 手写签名”和“李小蒙 / 最近手写签名”，右下角为“签署”。用户补充真实 DOM：已保存签名落点本身是可见、可点击的 `div.ds-signature-base`，应先点击该节点，再点击文本精确为“签署”的按钮；不能点击新增卡片进入手绘。

## 本次改动

- `src/main/fanqie/contract-signing.ts`
  - 新增 `saved_signature_unavailable` 失败原因，并映射为 `FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING`。
  - 主选择器改为可见且未禁用的 `div.ds-signature-base`。
  - 多个候选节点时，优先选择处于“最近手写签名 / 最近签名 / 已保存签名”文本上下文中的节点；没有最近标签上下文时取最后一个可见候选。
  - 向上识别“添加 / 新增 / 新建”的独立签名卡片，排除其中的 `ds-signature-base`、canvas 或其他新增入口，避免进入手工绘制。
  - 若真实页面只暴露已保存签名卡片而没有 `ds-signature-base`，保留受限的卡片祖先兜底；无法确认属于已保存签名时不设置点击目标。
  - 增加选中态识别（`active/selected/current/checked/chosen` 或 `aria-selected/aria-checked`）。首次点击已保存节点后，等待选中态或“签署”按钮可用，并经过既有签名应用延迟再点击精确文本“签署”按钮；已出现选中态后不因按钮暂未启用而反复点击签名节点。
  - 识别到签名选择区但没有可用已保存签名节点/卡片时立即失败，不进入手绘，不反复点击空白 canvas。
  - 第一段验证码通过并进入文件签署阶段时，重置签名节点点击、签署点击和时间戳状态。
- `src/shared/fanqie-downloads.ts`
  - 增加 `FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING` 用户可见说明，提示确认存在可直接使用的“最近手写签名”后重新扫描。
- `tests/fanqie-contract-signing.test.mjs`
  - 按真实结构渲染：新增卡内放置会被排除的 `ds-signature-base` 干扰节点，最近签名卡内放置 `id="savedSignatureBase"` 的 `div.ds-signature-base`。
  - 记录点击顺序和点击时的目标标记，断言顺序为“已保存签名节点 -> 签署”，新增卡点击数为 0。
  - 无已保存节点/卡片用例断言 `saved_signature_unavailable`、issue `FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING`，且新增卡点击数为 0。
- `tests/fanqie-contract-queue.test.mjs`
  - 自动签约队列集成夹具同步为相同的“新增干扰节点 + 最近签名 `ds-signature-base` + 选中后启用签署按钮”结构。

## 验证

在当前 Windows 源码目录使用 PowerShell 7 执行：

```powershell
node --test tests/fanqie-contract-signing.test.mjs
node --test tests/fanqie-contract-queue.test.mjs
npm run typecheck
```

结果：

- 签约状态机：7/7 通过。
- 合同队列：10/10 通过。
- TypeScript：`tsc --noEmit` 0 错误。

## 未验证与边界

- 尚未在真实电子牵页面和真实合同上验收；若线上 class、节点顺序或选中态实现变化，需要以真实 DOM 再校准。
- “多个候选且无最近标签时取最后一个”来自当前页面顺序约定；若后续页面顺序改变，应优先依赖最近签名标签或选中态。
- 未启动或重启用户正在使用的客户端/预览，未操作浏览器页面或截图中的 QQ 弹窗。
- 远控短信跨页面/多标签共享的真机验收仍按 `2026-12-31-persistent-remote-sms-routing.md` 记录等待新构建。

## 回退

还原 `contract-signing.ts`、`fanqie-downloads.ts` 和两个签约测试文件中的本轮改动即可恢复旧逻辑；新增错误文案可保留为未引用映射，也可一并移除。
