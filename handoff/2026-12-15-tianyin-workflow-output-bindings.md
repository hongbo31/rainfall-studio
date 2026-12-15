# 网易天音结果和生成节点上游字段（2026-12-15）

## 改动

- 网易天音从本轮新出现的作品卡和歌词面板读取同一首的歌名和歌词，等待内容稳定后一起保存。计划中心和平台管理显示「网易天音-歌名」「网易天音-歌词」。旧回执继续可读，既有历史歌名保持原记录。涉及 `src/main/netease/tianyin.ts`、`tianyin-lyric-runner.ts`、`src/core/index.ts`、`tianyin-lyrics.ts`、`plan-tianyin-lyrics.ts` 及相关结果界面。
- 妙响、苏诺之音、谱乐 AI 的输入下拉列出当前节点连线能追溯到的上游字段。可混用网易天音歌名、歌词和 AI 作词的歌名一、歌名二、风格描述、歌词。若天音使用自定义文案，但生成节点引用了更早的 AI 作词结果，系统也会先执行该作词节点。只接天音的画布仍有作词人曲风和 B 版歌名作为默认输入。涉及 `src/shared/plan-workflow-{graph,fields}.ts`、`platform-directory.ts`、`src/core/generation-config.ts`、`plan-workflow.ts`、`plan-pule.ts`、`plan-qishui-studio.ts` 和 `src/renderer/components/PlanWorkflowForm.tsx`。

## 验证

- TypeScript、差异检查和 15 项定向用例通过。覆盖新旧结果卡切换、标题先到而歌词稍后刷新的场景、三个生成节点的下拉选项和混合绑定后的实际输入。画布无头测试整套 17 项通过。工作流全量 105 项通过、33 项失败，失败名称与既有基线相同。
- Windows 后台构建候选 `source-8dcfbe8b` 包含 Main、preload、Core 和 renderer。真实网易账号生成、原生窗口及桌面入口切换待验收。

## 回退

保留账号库、作品和执行历史。需要回退代码时，先把使用跨节点返回字段的计划调整为旧版能读取的单节点绑定，再回退本轮改动。历史执行记录保留本轮获取的天音歌名和歌词。

