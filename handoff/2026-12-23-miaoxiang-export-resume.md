# 妙响双曲分轨导出与补导（2026-12-23）

任务 `3f04…9016` 的 A 版已完成下载，B 版因原回复定位失败而未导出，旧逻辑随失败退出移除了 A 的临时文件。此轮在番茄妙响流程加入分版检查点，任务中心显示「已生成，导出待核对」。

## 操作与兜底

- 展开任务中心的「阶段明细」查看 A/B。状态包括待导出、导出回执待核对、已下载、归档回执待核对、已归档。按钮「从原任务补导」沿用原阶段、原请求和原对话，只导出确认缺失的版本。
- 音频暂存在数据根的 `staging/qishui-exports`。阶段记录绑定原回复、曲序和歌名，存下各自的歌词及音频 SHA-256。再次进入时先验证已下载材料，两版音频和歌词齐备后才依次调用番茄严格归档。
- 已请求导出或归档但回执未落库时，任务停在待核对。用「查看核对详情」获取原会话地址，按原回复的曲序、歌名及可用时长核对官网导出和本地番茄落盘记录。暂存文件缺失或校验失败时也保留待核对。旧任务只有整批 `exporting` 记录，无法重建 A 的下载证据。需从原对话及已保存的导出材料核对后处理旧单。

## 变更与验证

- `src/main/qishui-studio.ts`、`src/main/qishui-ai-song-page.ts` 和 `src/main/bootstrap.ts` 保存并校验暂存材料，接续原对话并调用归档；`src/core/qishui-studio.ts` 和 `src/shared/qishui.ts` 约束检查点与状态迁移。
- `src/core/plan-qishui-studio.ts`、`src/core/plan-center/index.ts` 和 `src/core/publication-task-integration.ts` 让计划和任务中心等待核对，核对后的补导沿用原阶段。`src/shared/publication-tasks.ts`、`src/renderer/plan-execution-labels.ts` 和 `src/renderer/components/PublicationTaskProgress.tsx` 为两端共享进度和操作。
- `tests/qishui-ai-song-integration.test.mjs` 使用隔离浏览器和暂存目录重放 A 已下载、B 定位失败。销毁原运行对象再从检查点恢复，A/B 各导出一次，两版齐备后归档回调收到对应音频与歌词。全程仅一条模拟生成请求，补导阶段生成请求 0，发布请求 0。番茄归档回调使用夹具。
- `tests/doubao-plan.test.mjs` 核查补导前无执行任务、补导沿用原阶段及请求 ID，B 导出回执未知时禁止再次补导。`tests/publication-scope-ui.test.mjs` 与 `tests/fixtures/publication-scope-ui.tsx` 回放 Windows 和浏览器两套渲染模式的 A/B 文案和按钮。导出集成 2/2、计划 9/9、任务中心 15/15。TypeScript 与 Windows Main、preload、Core、渲染器构建通过。[隔离输出](E:/WYX/wyx/rainfall-studio-build/qishui-export-resume-20261223-111225)

真实官网、生产库和旧任务未执行补导，现有 Windows 桌面入口未切换。本轮未做 Windows 原生窗口验收。回退时按本页文件范围撤回本轮差异，保留相关检查点和暂存材料供人工核对。
