# 计划工作流编辑器刷新艺人资料（2026-12-03）

## 原因和改动

计划中心停用工作区快照轮询后，工作流编辑器仍只使用初始快照的艺人资料。打开编辑器期间，新歌手名和账号改绑不会更新。现在编辑器打开或聚焦艺人选择框时调用 `accountLocalArtist.list` 读取候选项，指定发布账号时使用账号范围。已选艺人通过 `accountLocalArtist.read` 按 ID 读取，编辑器可见时每四秒复核。选项列表按需更新，编辑器关闭或仅配置本地发布步骤时停止艺人复核。

- `src/renderer/components/PlanWorkflowForm.tsx`、`src/renderer/use-plan-workflow-artists.ts` 接入两种艺人读取，保留生成次数、封面和画布草稿。资料读取成功后才允许保存生成计划。账号改绑时提示重新选择，读取失败时可重试。指定发布账号的旧计划仍可保留原来引用的未绑定艺人。
- `src/renderer/use-center-query.ts` 增加保留错误到读取成功的选项，艺人复核启用该选项。显式重试处于等待时保留失败状态。清空再选同一个艺人会重新核对，之前的读取结果只用于显示候选项。
- `src/core/studio.ts`、`src/shared/schemas.ts` 增加 `accountLocalArtist.read { id }`。Core 按主键读取当前艺人库，已删除时返回 `null`，历史作品所用艺人快照继续用于原有历史展示。
- `src/renderer/query-scheduler.ts`、`src/shared/offline-acceptance.ts` 将两种查询接入 Renderer 调度和离线验收。
- `tests/plan-workflow-ui.test.mjs` 核对已选艺人刷新期间的读取范围、账号改绑、草稿保留和旧计划引用。测试夹具补齐任务中心的展开进度查询，并对未知计划 ID 返回 `NOT_FOUND`，以覆盖从任务中心打开关联执行的正常路径。

## 验证和范围

原始 `node --test tests/plan-workflow-ui.test.mjs` 在 `新歌手名` 超时。修复后，完整旅程中的艺人刷新子用例通过，刷新期间只调用所选艺人的 ID 查询，工作区快照和艺人列表的请求数保持不变。独立编辑器门禁 `node --test '--test-name-pattern=^the workflow editor can create and edit a plan at the 100-round limit$' tests/plan-workflow-ui.test.mjs` 覆盖生成次数上限、艺人改名和改绑、保留草稿、旧计划引用未绑定艺人和复核失败后重试。原轮艺人、提示词、Renderer 调度和快照相关测试共 27 项通过，`node --test tests.mjs` 三项通过。内存 Core 实测按 ID 返回当前行、缺失返回 `null`、历史保留行与现存艺人隔离，并拒绝非法 ID 和多余字段。原轮隔离 Desktop Main / preload / Core / Renderer 构建通过。

完整计划操作旅程随后进入既有的作词重试场景。该旅程预期点击列表的「立刻执行」会弹出「继续本次执行？」确认框，当前界面会发起开始请求。在执行详情点击「采用最高分稿并继续」也会直接发起重试。该断言保留供后续核对。

复核时用挂起的查询复现了两个保存窗口。显式重试开始后，以及清空再选择同一个艺人后，旧读回曾使保存按钮提前启用。两个用例分别产生失败日志 `artist-retry-red.log`、`artist-reselect-red.log`。修复后独立编辑器及通用查询共 6 项通过，调度与快照 16 项通过，全仓 TypeScript 通过。复核日志见 `artist-retry-green.log`。

报告和构建位于 `../rainfall-studio-build/plan-workflow-artist-refresh/`。界面回归使用无头 Chromium 和本地合成数据。Windows 原生可视验收、真实资料库和桌面入口切换仍待单独验收。当前 Windows 用户的 `verified-desktop.json` 不存在。

## 回退

按本交接列出的改动回退工作流编辑器依赖、选中艺人读取路由及对应测试。此改动无需回退数据库或用户资料。
