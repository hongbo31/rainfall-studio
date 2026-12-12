# 计划中心与平台管理执行日志界面（2026-12-12）

## 原因与范围

原界面只展示阶段状态或最后的错误码，排查时无法从同一入口看到等待耗时、点击目标和失败原因。本轮在 `src/renderer/pages/PlanCenter.tsx`、`src/renderer/pages/PlatformManagement.tsx` 增加步骤日志入口，并新增 `src/renderer/components/ExecutionStepLogs.tsx`、`src/renderer/components/AutomationStepLogHistory.tsx`；样式位于两个页面 CSS。底层 Core/Main 埋点分别见本日计划中心、平台浏览器、咪咕/番茄/豆包专项交接。

## 使用与数据影响

- 计划运行详情中，阶段、发布尝试、专辑绑定分别有可展开的步骤列表，显示时间、动作、目标、耗时、结果及原因。对有对应平台记录的阶段还可展开“平台操作明细”。谱乐浏览器采用运行 ID，汽水采用阶段外部任务 ID，因此详情同时查询两者并去重；只查询合法 UUID，避免苏诺的非 UUID 回执号阻断读取。苏诺的阶段记录由 Main 按其独立 requestId 导入 Core。
- 平台管理顶部“执行步骤日志”打开只读面板，可按平台筛选、刷新，并查看本次请求 ID 前缀、步骤、点击目标或等待目标、设定等待上限、实际耗时、脱敏错误原因与错误码。文本和图像 API 也列在筛选中。
- 日志读取按需进行。界面不展示提示词、歌词、密钥、图片内容或文件路径；旧运行没有 `stepLogs` 时不出现空的阶段列表。共享 Renderer 用于浏览器预览与 Windows 客户端，不修改正式数据或桌面入口。

## 验证

- `node --test tests/execution-step-logs-ui.test.mjs`：1/1 通过，覆盖阶段展开、耗时与原因、平台筛选和多 requestId 查询。
- 统一日志、平台/API 写读与界面定向测试合并运行：11/11 通过。
- TypeScript `tsc --noEmit` 与 `git diff --check`：通过。
- `RAINFALL_BUILD_OUTPUT_DIR=../rainfall-studio-build/step-logging-20261212 node scripts/build-desktop.mjs`：通过；Main、Core 与 Renderer 产物写到源码同级隔离构建目录。
- 统一日志 helper、咪咕、番茄、文本/图像 API 的独立测试见各专项交接；本界面测试以模拟 RPC 验证展示，不等同真实官网验收。

## 未验证与回退

尚未打开真实官网或可见 Windows 客户端，未在正式账号执行付费生成或发布。浏览器预览与客户端共用组件和接口，原生视觉、长日志滚动、正式 dataRoot 的历史查询仍待验收。番茄目录表单的部分内部重复定位由外层步骤汇总，具体范围见专项交接。测试留下的一张未跟踪截图 `diagnostics/automation/494a99d5-1b3e-4478-b362-d5a23e6c6600.png` 已确认是本轮产物；删除操作被自动批准审查拒绝，不能纳入提交。若需回退，只撤销上述 Renderer 文件的本轮日志入口及组件；Core/Main 新日志字段为可选，不影响旧记录读取。
