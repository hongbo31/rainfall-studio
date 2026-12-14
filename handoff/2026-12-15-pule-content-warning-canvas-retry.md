# 谱乐内容审核提示触发画布重跑（2026-12-15）

用户提供的页面 HTML 显示，谱乐将「导致内容审核失败无法生成歌曲。建议使用同义词替换」放在音乐风格输入区域的普通 `span`，前面还有触发原因，后面有示例。旧执行器只检查了账户、协议、积分和常规失败提示，未将这个表单提示交给画布调度。

- `src/main/pule-browser-page.ts` 在本首创作的表单填写、提交及等待结果阶段检查可见提示，命中时记录 `PULE_CONTENT_REJECTED`。点击「立即制作」前已经出现时，直接停止本次提交。
- `src/main/plan-pule.ts` 将此提示交回计划中心作为明确失败。`src/core/plan-center/index.ts`、`src/core/plan-pule.ts` 和 `src/core/plan-workflow.ts` 复用浏览器音乐的重跑逻辑，使当前歌曲从画布的作词节点重新执行一次，用新作词结果及新的提交尝试继续生成。再次出现相同提示时结束该次执行，保留两次失败记录。已完成歌曲无须重跑。
- `src/shared/pule-browser.ts` 和两处任务界面提示显示明确原因。浏览器预览与 Windows 客户端使用同一执行器和计划调度。
- `tests/pule-browser.test.mjs`、`tests/fixtures/pule-browser.html` 和 `tests/plan-workflow-refactor.test.mjs` 的两项官网提示模拟、两项正常谱乐生成下载、五项计划回归通过。原有新版表单的两条声线用例等待完成超时，在运行快照 `source-ef8bcd2e` 和本次源码中均复现。TypeScript 和后台构建通过，候选 `source-ba65f653`。
- 未操作真实谱乐账号或重启当前版本，原生窗口待验。回退时撤销谱乐提示识别、计划重跑分支和对应界面提示与测试，无需迁移数据。
