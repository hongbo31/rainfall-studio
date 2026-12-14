# 谱乐AI_国风技法随机结构计划调试追踪

日期：2026-12-09

## 任务入口与计费边界

此工作树源码中未检出该计划标题的活动运行记录或对应的隔离计划数据库；标题只出现在历史交接记录中。因此本轮不能把静态推断冒充为该次真实运行的错误回执或官网状态。

源码任务入口是 Core `planPuleAction` 的 `list` / `claim`，再由 Main `createPlanPuleRunner` 执行。任务带浏览器配置时，执行 `runPage` → `runPuleBrowser`，在生成按钮准备、提交前歌曲 ID 快照后，经 `beforeCharge` 保存提交基线并置 `paid`，最后点击官网生成按钮；官网回执通过新 A/B 歌曲识别后记录成功。没有浏览器配置而配置了音乐 API 时，Main 使用 `adapter.submitCustom` 或 `adapter.submit`，其 `dispatch` 回调同样把提交标为可能已派发。两个分支都可能触发真实生成计费。本轮没有运行上述入口或连接真实服务。

## 代码缺陷与修复

谱乐网页 `submit()` 旧实现先把生成按钮转为 `ElementHandle`，随后等待歌曲列表基线并执行会话/弹窗检查；该期间 SPA 可以替换按钮 DOM。计划 `beforeCharge` 还会等待本地 RPC，使保存的元素句柄在真正点击时更加容易变成分离节点。按钮控制异常发生在支付闸门附近，代码不应盲目重试提交，因为官网是否接受必须以外部回执核对。

`src/main/pule-browser-page.ts` 已在本轮之前修复：准备后及闸门返回后均从原 locator 重新定位按钮，核对唯一、可见、启用和适用的价格，再只调用一次 `beforeCharge` 并执行一次实际点击。该修复能避免 DOM 重绘导致的旧句柄点击失败，同时保留“闸门后异常需核对”的保守状态语义。创作页水合由 `waitForCreate()` / `enterCustomMode()` 等待；计划派发与官网回执格式没有变化。

## 验证与未验证

- 代码路径依据：`src/core/plan-pule.ts` 的计划 list/claim、`src/main/plan-pule.ts` 的浏览器/API 分流与 `beforeCharge`，以及 `src/main/pule-browser-page.ts` 的网页控件定位和候选回执等待。
- `node node_modules/typescript/bin/tsc --noEmit` 在前一轮修改后通过，相关目标差异检查通过。
- 本轮只读追踪测试脚本；没有启动 `tests/pule-browser.test.mjs`，没有启动任务中心计划、浏览器、可见客户端或官网账户，也没有发送生成请求。未验证本任务的特定运行回执、当前官网按钮可用状态、真实收费确认或 A/B 候选回执。
- 本轮未改源代码，复用此前 `submit()` 修复；没有触碰 SQLite、账号库、作品文件、桌面指针或安装版本。

## 后续与回退

若需核定标题对应的具体运行，应从用户确认的数据根或受控隔离数据导出该 run 的 stage attempt / execution log，再按 `runId` 查明其浏览器或 API 分支及提交状态。不能因日志缺失重放生成。若只需回退 locator 竞态修复，按 `handoff/2026-12-09-pule-plan-generation-flow.md` 恢复 `submit()` 的原句柄提交实现并保留其余并行编辑；该回退会重新引入 DOM 重绘风险。
