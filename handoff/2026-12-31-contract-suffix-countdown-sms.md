# 电子牵输入框后缀倒计时与签署后验证码等待修复

日期：2026-12-31

## 背景

真实番茄批次 `b677bf12-7efc-4d59-b80f-e9c5f279307b` 在“是，签署后继续”流程中停在电子牵“意愿认证”弹窗。页面实际已显示验证码输入框和输入框右侧 `44s` 倒计时，但自动签约机在点击“获取验证码”后约 1 秒记录 `FANQIE_CONTRACT_CODE_NO_COUNTDOWN`，随后 watcher 暂停。

用户明确要求：文件签署阶段出现的验证码也要按正常短信验证码流程输入，不能因新版倒计时样式或短暂 DOM 更新误停。

## 改动文件

- `src/main/fanqie/contract-signing.ts`
  - 验证码控件识别新增输入框邻近渲染文本中的 `44s` / `44秒` 后缀倒计时。
  - 倒计时文本只读取小范围输入容器的 `innerText`，避免 `textContent` 读到页面脚本或测试 bundle 中的 `59s` 常量而误判为已开始倒计时。
  - 点击发送后不再只检查 1 秒、且不再把“未识别倒计时”作为立即终止条件。
  - 短信轮询与倒计时视觉识别解耦：发送后只要收到本次新短信即可填码；倒计时延迟渲染不会阻止取码。
  - 对无错误提示、按钮仍可点且倒计时始终未出现的静默失效，按 5 秒确认窗口有限重发，最多 3 次点击；仍失败才返回 `no_countdown`。明确的发送失败/频控 toast 仍立即失败。
  - 每轮验证、文件签署后的第二段验证和验证码错误重发都会重置发送点击计数，避免第二段验证码继承第一段的重试状态。
  - 文件签署点击“签署”后若出现新的验证弹窗，仍由既有 `beginRound(2)` 进入第二段取码、填码和确定流程。

- `tests/fanqie-contract-signing.test.mjs`
  - 新增输入框后缀倒计时完整流程回归：第一段验证码、选择已保存签名、签署、第二段验证码和回执。
  - 新增静默发送控件有限重试后才报 `no_countdown` 的回归。
  - 测试夹具模拟新版后缀节点及验证码错误后恢复可发送状态。

## 验证结果

在 Windows PowerShell 7 下执行：

```powershell
node --test tests/fanqie-contract-signing.test.mjs `
  tests/fanqie-downloads.test.mjs `
  tests/fanqie-contract-queue.test.mjs `
  tests/fanqie-signing-page-classify.test.mjs `
  tests/contract-sms-router.test.mjs `
  tests/internet-remote-sms.test.mjs `
  tests/internet-remote-background.test.mjs
```

结果：115/115 通过。

```powershell
npm run typecheck
```

结果：退出码 0。

`git diff --check` 对上述两个已存在工作区文件无输出；这两个文件在当前仓库状态中仍为未跟踪文件，因此没有普通 tracked diff stat。

## 影响范围

- 仅影响番茄/电子牵自动签约状态机的验证码发送确认、倒计时识别、短信等待和第二段验证状态重置。
- 不改变合同生成、歌曲上传、回执核对、已保存签名选择和禁止手绘新增签名卡的边界。
- 不改变短信来源；仍只消费进程级合同短信 router 中本次请求后的新验证码，历史短信和手动导入不能替代真机自动短信验收。

## 未验证事项

- 尚未重启当前 `127.0.0.1:52510` 浏览器预览；主进程代码改动需要重启预览/后端后才会被当前运行实例加载。按项目约定未自动重启用户正在使用的客户端。
- 未对批次 `b677bf12-7efc-4d59-b80f-e9c5f279307b` 做恢复执行，也未点击真实合同最终提交。旧 watcher 已因 `FANQIE_CONTRACT_CODE_NO_COUNTDOWN` 暂停。
- 真机 V2219A 最后可见状态为等待手机端确认屏幕共享，短信同步为 0 条；本次离线测试不能证明真实短信 DataChannel、手机授权、短信到达和最终签署回执已通过。
- 若新版电子牵把倒计时放在输入框三层容器之外、使用 canvas/影子 DOM 或完全不渲染秒数，仍需用脱敏 outerHTML 再补选择器；当前修复依据用户截图、步骤日志和既有 DOM 分类，未取得该弹窗完整 outerHTML。

## 恢复与回退

- 恢复当前批次前先核对 `batch.json`、`trace.jsonl`、`verification-1.json` 和电子牵标签 URL，避免重复生成合同。
- 重启支持本改动的预览后，从计划中心“核对番茄回执并继续”或目录 reconcile 恢复；若短信 router 无快照，先确认已配对手机远控会话和短信同步。
- 回退本次修改只需还原 `contract-signing.ts` 中后缀倒计时与发送重试逻辑及对应新增测试；不涉及数据迁移。
