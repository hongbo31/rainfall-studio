# 谱乐计划生成提交流程修复

日期：2026-12-09

## 原因

`runPuleBrowser()` 的 `submit()` 原先在开始提交前把生成按钮转成 Playwright `ElementHandle` 并持有到点击。计划提交在实际点击之前会准备歌曲列表基线、执行 `check()`、检查登录状态并清理弹窗；这些动作可能让谱乐 SPA 重绘并替换按钮 DOM。旧句柄会指向分离节点，导致已通过表单填写和按钮定位的任务仍在派发前失败。计划的 `beforeCharge` 还会等待状态核对和本地 RPC，因此闸门返回后也应重新解析按钮。

计划提交没有外围自动重试生成；失败发生在实际官网点击之前时不会产生生成回执。`paid` 标记仅在 `beforeCharge` 内、真实点击前写入，所以若闸门后点击失败，持久层可能保守地留下“可能已收费/需核对”状态。该边界仍然必要，不能因按钮异常而重发生成。

## 改动

- 修改 `src/main/pule-browser-page.ts` 的共享 `submit()`：保留提交前 trial click；准备和 `check()` 完成后重新从原 locator 唯一定位按钮，复核可见、启用和（如适用）积分文本；调用 `beforeCharge` 一次；闸门返回后再次重新定位并复核，再执行一次实际点击。
- 使用 Playwright `Locator` 而非跨准备阶段持有 `ElementHandle`，让 locator 在 DOM 重绘后重新解析当前按钮。
- 覆盖共用该提交器的谱乐页面流程；计划路径本轮只授权 generation，不更改本地核心持久化 schema、IPC 协议或外部回执格式。候选确认仍沿用官网双歌提示一次确认、生成后识别两首新歌曲的既有逻辑。
- 创作页标签水合等待保留在 `waitForCreate()` 和 `enterCustomMode()`；当前检查没有发现该路径绕过等待。弹窗关闭和页面恢复沿用同日谱乐弹窗修复。

## 影响与验证

- 修改文件：`src/main/pule-browser-page.ts`、本 handoff 和 `handoff/PROJECT-HANDOFF.md`。
- 根因依据：源码中 `submit()` 旧路径在 `prepare()` 和 `check()` 前缓存 ElementHandle，准备后仍对原句柄做 trial 和正式点击；`plan-pule.ts` 的 `beforeCharge` 会再 await 检查与 `rememberBrowserSubmission` RPC。
- 本机 PowerShell 找不到 `npm` 命令；改用随仓库安装的编译器执行 `node node_modules/typescript/bin/tsc --noEmit`，通过。`git diff --check` 对本轮目标文件通过。尚未做浏览器隔离模拟、测试或构建。
- 未打开可见客户端/浏览器、未连接真实账户、未触发谱乐生成、签约或收费服务。未验证官网按钮状态与计划候选确认回执。

## 后续与回退

后续可在隔离页面 fixture 中让每次检查重绘替换按钮节点，并断言闸门调用次数为 1、正式按钮点击次数为 1、禁用或价格变化时无派发；不使用真实服务。回退时仅恢复 `src/main/pule-browser-page.ts` 本轮 `submit()` 的修改，并移除此 handoff 与 `PROJECT-HANDOFF.md` 对应条目；保留文件内其他并行改动。
