# 汽水音乐发布后审核回执识别

## 2027-01-01 00:31 执行

- 通过 verified-desktop.json 的 browserDataRoot 只读核对本地记录。00:33:57 提交检查点为 submitting，同秒发布点击完成，00:35:27 等待 90,141 ms 后报告 QISHUI_RELEASE_RECEIPT_UNKNOWN，00:35:28 进入待核对。只有第一首到达提交步骤。该账号随后四笔其他候选有 reviewing 记录，不能借给这次任务。
- 同一诊断 aa2014b2-df11-4d7c-9fbd-251cc159aed4 的 waiting-review 脱敏 PNG 和 HTML 显示原发行表单和独立 section，其中 h2 与 p 相邻，另有按钮与图片。没有可核实的官网原文。旧版只匹配完整单行，照此结构用模拟上传完成标题和审核中说明可复现漏判。尚不能据此确认线上标题原文或这首歌的受理结果。

## 修改与保护

- src/main/qishui-studio-page.ts 保留单行回执，兼容可见结果块相邻标题和说明。只认上传或提交完成与明确审核状态同时出现，排除隐藏、冲突和无审核状态的提示。已存在回执时阻止再次点击，等待中优先识别失败标题。继续校验官网域名及弹窗状态，超时维持 unknown，沿用同一失败步骤的脱敏截图和 HTML。
- src/renderer/plan-execution-labels.ts、components/PublicationTaskProgress.tsx、pages/PlanCenter.tsx 显示汽水音乐发布和审核回执待核对，保留原始错误原因和核对入口。原记录直接按原因显示，无数据迁移。
- tests/qishui-studio-page.test.mjs、tests/plan-workflow-refactor.test.mjs、tests/publication-scope-ui.test.mjs 及 tests/fixtures/publication-scope-ui.tsx 覆盖分行回执、旧回执、无明确审核状态、失败与成功提示并存、检查点和双端展示。测试只访问拦截的本地页面。

## 验收与回退

隔离目录 qishui-review-20270101-093918。修复前分行回执在缩短的离线断言期限内未被识别，修复后单次点击通过。汽水页面定向 17/17，补充失败标题后重验 6/6（含前组重叠用例），计划 3/3，任务中心双入口 4/4。既有发布后页面报错用例核对同一诊断 ID 的 PNG、HTML 和脱敏。TypeScript 检查和 Windows 共享主进程、预加载、Core、渲染构建通过。浏览器和 Windows 渲染使用无头页面，未做原生窗口及真实发布，当前预览与安装包未切换。

旧任务需在原账号官网作品管理按作品、提交时间和本次候选核对。未拿到回执前保留原记录，不自动重发，不回放原计划。若官网再次变化，参照脱敏结构及本人核对的审核提示补充离线夹具。回退只撤销上述文件本轮回执判断、标签与对应测试差异，保留原有改动、正式数据及防重复提交检查点。
