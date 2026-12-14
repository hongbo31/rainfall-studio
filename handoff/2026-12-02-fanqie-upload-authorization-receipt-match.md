# 番茄上传签约前回执匹配修复

日期：2026-12-02

## 现象与日志

用户提供的执行日志中，上传确认、授权页读回和目录回执都完成：`first-step:authorization-readback` 为成功，`directory:receipts` 显示 `batchSize: 1`、`submittedCount: 1`。之后 `authorization:check-receipts` 在 2 秒内报 `FANQIE_AUTHORIZATION_WORK_MISMATCH`，并向 `directory:contract` 传播。此时尚未进入 `authorization:mode`，因此签约卡片和身份框都维持未选择的页面初始状态。截图反映的是校验失败后的停留状态，自动化还没有执行签约模式选择。

现有 trace 没有保存 `authorization:check-receipts` 内部哪条断言触发，不能据日志证明用户账号一定存在同名待授权作品。代码核对发现一个与该失败相符的过度限制：`verifyPending` 对直接从本批上传页进入签约的流程，也要求全账号目录中同名待授权记录唯一。若之前有另一首同名待授权作品，即使刚上传的回执已经由精确作品 ID 识别，仍会误报批次不匹配。

## 修复

文件：`src/main/fanqie/authorize-records.ts`

- `uploadedPage` 路径依靠本批已核实的作品 ID，并继续逐项校验 ID 唯一、作品标题一致、作品状态为待授权；随后还会核对上传页签约信息中的本批歌曲清单。
- 只有需要从目录作品选择器按标题添加作品的路径，才要求标题在待授权目录中唯一，因为该选择器不能按 ID 选歌。
- `verifyPending` 的 ID、标题和状态核验仍适用于两条路径；没有跳过合同作品清单核对，也没有改变独家模式、签约身份或平台的既有设置流程。
- `authorization:check-receipts` 的失败日志现在附上固定 `authorizationCheck` 阶段和 `authorizationDuplicateTitleCount`，区分作品 ID、标题、状态和同名作品数量，不写入 ID 或账号凭据。

## 安全边界与验证

- 不读取或修改该执行的本地 journal、番茄生产数据或作品素材；保留原执行记录。
- 没有重新上传或请求合同生成，没有确认合同或执行签署。
- 静态审阅代码流程并检查 `git diff --check`；未运行测试、类型检查、构建或实际浏览器操作。
- 修复目前只在源码工作区，未更新已安装客户端。

## 回退

将 `verifyPending` 恢复为不带 `requireUniqueTitle` 参数的原实现，并将三个调用恢复为 `verifyPending(pending, latest)`；同步撤回本文件和 `handoff/PROJECT-HANDOFF.md` 新增摘要即可。
