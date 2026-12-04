# 任务编辑器计划选择分页

## 改动

编辑任务时只按 ID 查询已关联的计划，新建任务打开时无需读取计划。打开选择器后通过 Core 每次读取和渲染 50 项。SQLite 按计划名称、艺人或 ID 搜索，结果按创建时间和存储顺序稳定分页。计划重名时保留时间和短 ID 提示。跨页选择、搜索、排序和取消保持任务原有语义，确认选择后重新按 ID 校验，保存仍由 Core 校验计划范围。

新增 `publicationTasks.plansPage` 和 `publicationTasks.plansByIds` 两个只读接口。旧计划列表和旧任务读取接口保留兼容。数据库新增两项计划选择专用索引，旧大型库沿用现有后台建索引和过渡查询机制。Browser HTTP 和 Windows Electron 使用同一 Renderer 及 Core，Windows CI 候选性能门禁加入选择器首屏、翻页、搜索与关联顺序验证。

实现涉及 `src/shared/publication-tasks.ts`、`src/core/database.ts` 和 `src/core/publication-task-integration.ts`，读通道及本地离线权限在 `src/core/index.ts` 和 `src/shared/offline-acceptance.ts`。Renderer 主要文件为 `src/renderer/components/PublicationTaskEditor.tsx`、`src/renderer/components/PublicationPlanPicker.tsx` 和 `src/renderer/pages/PublishCenter.tsx`。双端性能探针由 `scripts/performance/publication-plan-picker.mjs` 提供。

任务时间线按执行 ID 归组时逐条追加，保持旧内嵌日志和独立条目的排序及兼容。改动位于 `src/core/publication-tasks.ts`。

## 验证

- 后端的 10,000 条合成计划夹具中，空搜索页每次解析 50 条，样本响应约 8.5KB，单次页面查询中位数 2.19ms，子串搜索中位数 65.48ms。定向验证可关联范围、Unicode 搜索、重复标题跨页、已选顺序、分页上限和旧接口。2,001 条定义的旧库在后台创建索引前后返回相同结果。
- 实际 Browser HTTP 10 倍对照中，旧编辑器读取 10,000 项、约 1.72MB，候选编辑器只读取 2 项、345 字节。旧选择器渲染 10,000 行，候选每页 50 行、约 8.65KB。编辑器约 328→47ms，选择器首次打开约 528→37ms。候选跨页约 30ms，搜索约 332ms，包含 250ms 去抖。选择器就绪探针固定每 20ms 检查 DOM，并保留原 Playwright 自适应等待的早期报告用于诊断。
- 隐藏 Electron 串行复测中，任务编辑器 49.5ms，选择器首屏 40.8ms，跨页 28.2ms，搜索 330.2ms，Core 分页请求 P95 为 53.6ms，旧全量接口调用为零。第一轮相对对照的 Core tick P95/P99 为 10.9ms，超出 10.5ms 相对门槛。串行复测均为 3.7ms，31 项相对对照全部通过，保留首轮报告。
- 无头 Chromium 验证两种 Renderer 入口的分页、查询失败重试、跨页选择、排序、取消和最终保存请求。360px 视口额外验证键盘翻页、搜索焦点和 Esc 关闭后的焦点恢复。任务集成 53 项、范围 UI 7 项、离线权限 4 项通过，性能回归 155 项通过和 1 项因 Windows 文件符号链接策略跳过。TypeScript 和隔离 Desktop 构建通过。扩展 UI 兼容套件另有 3 项失败，同样在上轮隔离源码中复现。
- 在 365 次合成执行及一条长执行的 10,001 条日志下，任务历史读取和归组五次中位数 111.3→27.6ms。时间顺序和 3,585,991 字节的完整结果保持相同。该接口仍传输完整历史，这份测量作为后续历史分页基线。

报告与重现脚本在同级构建目录 `../rainfall-studio-build/performance-governance-task-picker/`。主要报告为 `browser-picker-legacy-10x.json`、`browser-picker-dom-poll-10x.json`、`electron-picker-dom-poll-10x.json`、`electron-picker-dom-poll-comparison.json`、`core-picker-optimized.log`、`performance.log` 和 `history-grouping-green.log`。Windows 桌面交付指针仍缺失，实际作品库、可视安装客户端和托管 GitHub Actions 待验收。

## 回退

同时回退 Renderer 调用、新接口及 SQLite 专用查询，避免接口与客户端错配。新增索引为可重建的 SQLite 派生数据，现有任务定义和计划关联无需修改。时间线归组可独立回退。
