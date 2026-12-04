# 苏诺之音已有生成任务等待

## 原因

`src/main/suno-cn-browser-page.ts` 在提交前检测作品列表的「进行中」「排队中」「生成中」「正在生成」。旧流程只要检测到已有任务，就立即抛出 `SUNO_CN_EXISTING_GENERATION`。歌名本身被排除，但歌名内部的元素仍能匹配状态文字。错误发生在提交与计费记录之前。当前没有本次执行的页面证据，无法判断触发的是已有任务还是同名歌名。

## 改动与范围

- `src/main/suno-cn-browser-page.ts` 在提交前限时观察列表，最长 5 分钟。等待期间检查停止和登录状态。列表空闲后重新记录现有作品并验证提交按钮，再进入原提交路径。歌名元素及其子元素排除在状态检测之外。超时沿用原错误码。
- `src/shared/pule-browser.ts` 和 `src/core/publication-task-integration.ts` 记录等待阶段。`src/renderer/plan-execution-labels.ts` 和 `src/renderer/components/PuleBrowserGeneration.tsx` 提供中文提示。
- Windows 桌面和浏览器入口共用苏诺执行器。影响苏诺新生成的文生音乐和自定义模式。计划沿用已有同账号锁，等待期间该账号的其他计划生成或 WAV 阶段可能排队。其他账号、谱乐及苏诺原 WAV 恢复流程沿用原逻辑。进程内等待以当前作品列表为依据，列表若一直显示占用，仍需核对官网后重试。历史失败记录没有改写。

## 验证与回退

`tests/suno-cn-browser.test.mjs` 的四项新增用例在修复前复现失败。修复后与已有待生成和未登录用例合计 6 项通过，覆盖清除占用后只提交一次、保留上一批基线、超时和停止时未提交、歌名误判。测试在同级构建目录运行无头 Chromium，拦截页面和网络。全仓 TypeScript 检查通过。真实苏诺账号、可视客户端和打包交付未验收。

回退时撤销对应源码、测试和交接记录中的本次改动。作品、凭据和执行记录无需变更。
