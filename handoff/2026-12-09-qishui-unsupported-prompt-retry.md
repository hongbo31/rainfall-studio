# 汽水拒绝提示重跑作词与音乐生成

## 原因与行为

页面明确提示“描述暂不支持生成”时，汽水已经拒绝本次提交。页面检测此前只在点击生成后的 15 秒内把它归为计划中心可重试拒绝；如果提示延迟出现，就按普通失败结束，无法触发画布上游作词节点重跑。

现在不论提示出现时间，只要检测到“描述暂不支持生成”，就记录 `QISHUI_GENERATION_RETRYABLE_REJECTION`。计划中心现有 retry 流程会重新执行 `lyric_write`，再提交 `music_submit`，新歌词/风格由画布上游重新生成；最多重试 3 次。仅针对页面明确拒绝，超时和结果未知不会重发。

## 修改、验证与回退

- 修改：`src/main/qishui-studio-page.ts`。
- 验证：`node_modules/.bin/tsc.cmd --noEmit` 通过；未运行浏览器、真实 AI 服务或客户端。
- 回退：还原 `src/main/qishui-studio-page.ts` 中对 `unsupportedDescription` 的重试判断，并删除本说明及项目交接本节。
