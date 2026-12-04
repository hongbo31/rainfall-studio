# 苏诺之音原 WAV 准备超时修复

2026-12-04，北京时间。实施前的两笔现场记录、截图结论及已核验 A 版文件见[排查方案](2026-12-04-suno-wav-preparation-timeout-proposal.md)。

## 改动与影响

- `src/main/suno-cn-browser-page.ts` 分开处理官网获取超时、准备窗口停滞、浏览器下载未开始和文件传输失败。官网明确返回超时时，自动补试最多三次，间隔 30、60、120 秒，期间先接收可能迟到的原 WAV。能观察到进度时继续等待。准备窗持续停滞时，每版最多受控刷新一次并重新核对原曲。菜单、准备和接收各自记数，单版准备总预算为 60 分钟，刷新时按剩余时间查找页面与作品行。
- 独立复核复现 A 版的两个迟到下载先后抵达，第二个曾被保存为 B 版。现在同一页面有重复请求且接下来要下载另一版时，使用同一账号的新标签页，重新匹配原作品后单独接收下载事件。成功后关闭临时标签页。发生失败时抓取当前操作的页面，账号窗口结束时清理临时标签页。已有回执仍先验证分版哈希，只下载缺失版本。
- `src/main/plan-pule.ts`、`src/main/pule-browser.ts`、`src/main/automation-diagnostics.ts` 及 `src/shared/automation-browser.ts` 接入脱敏截图与结构化 WAV 诊断。记录阶段、版本、耗时、各类重试次数和标准化官网提示。文件接收完成后仍走原有 WAV 校验和归档逻辑。下载重试没有音乐生成调用。
- `src/renderer/pages/PlanCenter.tsx`、`src/renderer/plan-execution-labels.ts` 和 `src/renderer/components/PuleBrowserGeneration.tsx` 显示失败版本、歌名和原因。计划和任务详情的苏诺下载失败行用「重试下载原曲」继续同一次执行。平台管理的执行记录显示相同原因。`src/shared/pule-browser.ts` 为新直启记录保存可选的 B 版标题。旧错误码和旧回执继续可读，无 SQLite 迁移。

## 验证与交付

- `tests/suno-cn-browser.test.mjs` 与 `tests/fixtures/suno-cn-browser.html` 模拟官网超时后恢复、次数耗尽、弹窗停滞、进度继续、迟到下载、停止、文件传输超时和诊断截图。跨版回归在旧实现中复现 A、B 都是采样值 100，修复后分别取得 100 和 200，并确认临时标签页关闭。
- `tests/plan-workflow-refactor.test.mjs` 验证 B 版官网超时后 A 哈希保留，重开执行器只续取 B，生成只提交一次。`tests/plan-center-history-ui.test.mjs` 的无头页面验证失败行带 B 版歌名，并将「重试下载原曲」交给原下载阶段。
- 最终苏诺浏览器套件通过 39/50 项。11 项失败均在改动前的套件日志中出现，主要是封面调用次数与作词或风格表单断言。与上一版验证相比，本轮没有新增失败，准备超时、转换拒绝和下载未开始三项调整后的回归均通过。计划、界面和文件传输另外通过 15 项定向检查。
- TypeScript 和 Windows Main、Core、preload、renderer 后台构建通过。现有 `Start-Rainfall-Browser.bat -BuildOnly` 在同级隔离目录完成构建，九个本轮源码文件的阶段副本哈希与正式检出一致，启动所需的构建文件均存在。浏览器版在下次通过原 BAT 正常启动后使用新源码。没有启动可见窗口或重启当前会话。真实官网的超时提示、Windows 可见客户端和正式安装包待验收，当前机器缺少桌面验收指针。
- 构建与测试日志位于同级构建目录 `rainfall-studio-build/suno-wav-prepare-20261204/`。两笔历史运行保留在原记录中，后续可从原下载阶段续取 B 版。涉及已生成歌曲的真实服务验收时，只续取原 WAV。

## 回退

只撤回上述等待、隔离标签页、诊断字段和界面文案改动。保留原作品回执、已归档文件、暂存 A/B WAV 和执行记录。桌面入口与已验收安装包沿用当前交付记录。
