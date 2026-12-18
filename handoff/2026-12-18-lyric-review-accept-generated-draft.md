# AI 作词取消优化稿风格与主题拦截（2026-12-18）

旧作词流程把模型返回的 `styleMatches` 和 `themeMatches` 当作成功条件。任一为 `false`，就会重试评审并可能以 `LYRIC_STYLE_OR_THEME_MISMATCH` 阻断计划。

- `src/core/lyric-pipeline.ts` 的评审提示词只约定分析、完整优化稿和评分字段。风格、主题、引擎及本轮蓝本继续作为创作参考。新评审解析兼容旧模型仍返回匹配标记的情况，也会略过历史任务保存的旧匹配纠正提示。
- `src/core/lyric-writing.ts` 与 `src/core/doubao-lyrics.ts` 接受格式有效的优化稿，继续评分流程或进入命名，最终把已返回的风格与歌词交给下游。必填字段、歌词长度、平台输入校验与歌名处理继续执行。已有失败记录可走原有「重试歌词优化和评分」入口，复用保存的稿件。这次没有重新提交历史任务。

## 验证与回退

作词流水线、豆包与计划接续共 44 项定向用例通过，覆盖模型额外字段为 `false` 或非布尔值、历史失败接续、格式错误处理，以及歌词和风格进入谱乐、苏诺和妙响节点。`tests/plan-workflow-refactor.test.mjs` 的测试夹具同步把步骤日志 RPC 交给计划服务。TypeScript 和 Git 差异检查通过。浏览器预览和 Windows 客户端共用 Core，Windows 后台构建 `lyric-review-no-scope-gate-214709b4` 已核对 Main、preload、Core 和界面文件。真实模型和可见窗口待验收，桌面入口未切换。回退时可恢复本轮评审提示词、解析和拦截分支，旧库数据无需迁移。
