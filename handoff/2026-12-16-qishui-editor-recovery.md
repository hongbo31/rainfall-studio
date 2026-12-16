# 妙响编辑器入口遮挡与缺失恢复（2026-12-16）

12 月 15 日晚《越到黄昏》的请求 `985af8db` 已生成两首歌，第一首完成导出。第二首详情页显示「编辑器」，初次尝试和三次重试均记录 `QISHUI_SONG_DETAIL_ACTION_POINTER_BLOCKED`。操作明细和截图显示故障发生在打开编辑器阶段。此前的补救只覆盖页面探测不到任何指针落点的情形，Playwright 点击检查超时时仍可能在同一路径循环。

- `src/main/qishui-song-detail-action.ts` 先检查按钮可用性和鼠标命中。确认歌曲详情、排除禁用和模态弹窗后，持续遮挡或命中检查超时时对当前唯一编辑器按钮执行一次页面内点击。操作明细记录 `song-detail-editor-activation`。点击后继续校验切换确认和编辑器就绪。发行仍校验入口并使用真实指针点击。
- `src/main/qishui-ai-song-page.ts` 支持详情底栏缺失。详情入口超时后按原回复、候选位置、歌名和可用的时长从同一首歌的卡片菜单进入。`src/main/qishui-studio-page.ts` 将同一点击策略用于经典模式初次打开和刷新恢复。入口仍不可操作时沿用间隔 5 秒、最多 3 次的重试。
- `src/renderer/plan-execution-labels.ts` 和 `src/shared/qishui.ts` 将生成后入口故障显示为「歌曲已生成 · 编辑器待打开」，将点击后加载故障显示为「歌曲已生成 · 编辑器待核对」。保留结果待核对的任务状态与原任务，避免重复提交生成。

## 验证与回退

`tests/qishui-studio-page.test.mjs`、`tests/qishui-ai-song-integration.test.mjs` 和 `tests/plan-workflow-refactor.test.mjs` 共通过 19 项定向测试。无头集成覆盖同名候选定位、第二首编辑器遮挡、切换确认及两首归档，并校验生成只提交一次。TypeScript 和 Git 差异检查通过。Windows 后台构建 `qishui-editor-entry-1b4529a3` 已检查 Main、preload、Core 和界面文件。

浏览器预览和 Windows 客户端共用上述 Main 逻辑及状态标签。真实账号操作和原生窗口验收待进行，已提交作品未重放。本次只交付源码和后台构建，桌面入口未切换。回退时保留现有数据与任务记录，只撤回本次涉及的点击策略、状态标签和测试。
