# 计划列表显示画布流程

计划中心在「名称」右侧显示「画布流程」。列表读取已保存的画布，用与运行详情一致的节点名称按连线顺序展示。单节点显示节点名，旧计划没有画布时显示「无画布」。长流程自动换行，窄窗口可在表格内横向滚动。

改动位于 `src/renderer/pages/PlanCenter.tsx` 和 `src/renderer/plan-center.css`。两端共用该列表和已保存的计划结构，无需迁移数据。列表测试覆盖连线顺序、单节点、旧计划以及窄屏布局。

计划列表回归、TypeScript 和 Windows 后台构建通过。浏览器 HTTP 和 Windows 隐藏 Electron 均通过真实 Core 与隔离 SQLite 验证。画布编辑器扩展套件在原始检出和修改后均复现汽水上游字段、旧艺人字段和谱乐上游选项的既存失败。可见窗口和正式安装包待验。

回退时恢复上述两个界面文件及 `tests/plan-center-list-ui.test.mjs`、`tests/plan-workflow-ui.test.mjs` 中对应的列断言。
