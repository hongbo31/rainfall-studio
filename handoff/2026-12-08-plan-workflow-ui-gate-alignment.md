# 计划编辑器性能回归门禁对齐（2026-12-08）

## 原因与范围

全平台性能工作流的 `Verify task scheduling, controls and linked plan reads` 会运行 `tests/plan-workflow-ui.test.mjs`。AI 作词节点现已改为新版流程，不再提供旧的目标评分、最多改写次数控件；旧断言使主流程用例失败，无法用该套件判断性能改动是否回归。本轮只调整此测试中与当前界面不符的操作和结果预期，不改产品源码、运行数据或发布入口。

涉及文件：`tests/plan-workflow-ui.test.mjs`、`tests/performance/publication-history-fanqie-filesystem.test.mjs`、`docs/superpowers/plans/2026-11-30-platform-performance-governance.md`、`handoff/PROJECT-HANDOFF.md`、`docs/project/board.md` 和本交接。计划编辑器测试改为检查文本 API 配置入口、保存后 `maxRewrites: 0`、当前作词记录及重试文案，同时继续验证节点连线、账号与艺人选择、字段映射、保存、执行和发布流程。

性能聚合回归还暴露一个 Windows 测试夹具问题：临时目录以 `ADMINI~1` 短路径创建，番茄历史读取则用 `Administrator` 长路径。两处文件监听比较因此误报，后一处会无限等待计数。测试现在将监听目标目录转换为规范物理路径，再比较文件路径；番茄产品代码没有变更。

## 验证

- 主流程定向无头 UI：2/2 通过。
- 完整 `plan-workflow-ui` 无头 UI：11/11 通过。
- 番茄文件路径专项：2/2 通过。
- 性能工作流的聚合 Core/Renderer 套件：328 项中 327 通过、0 失败、1 项因本机无法创建 symlink 跳过；日志：`../rainfall-studio-build/performance-gate-ui-alignment-20261208/focused-performance-test.log`。
- `tsc --noEmit`：通过。

浏览器与 Windows 客户端共用同一 Renderer 组件和测试目标，本轮没有端侧功能差异。先前十倍 Browser 和隐藏 Electron 旅程报告仍位于源码同级构建目录 `performance-hidden-progress-poll-20261208`；本轮未重测桌面包，因为只修改测试。

## 未验证与后续

GitHub 托管 CI、正式作品库和可见 Windows 客户端未验；旧版截图或旧计划数据不作为本轮测试依据。下次运行性能工作流时确认该 UI 门禁在托管环境通过。若测试对齐需回退，仅撤销本轮对 `tests/plan-workflow-ui.test.mjs` 中旧作词控件和重试文案预期，以及番茄性能测试中的规范路径比较，保留其他并行改动。
