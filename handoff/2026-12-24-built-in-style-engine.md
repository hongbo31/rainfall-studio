# 发布账号风格模块内置与随机作词

用户指定的 `output/output` 下有 53 个一级分类、1,349 个子目录。每个子目录都有非空的「风格描述词.txt」与「歌词分析.txt」。例「粤语流行·46-60岁」共 5 组。

## 交付内容

- `scripts/pack-lyric-styles.mjs` 从源目录按文件夹读取配对的 UTF-8 资料，生成 `src/core/lyric-style-pairs.json`。后者作为 Core 构建输入随浏览器和桌面端打包，运行时无需原路径或手动导入。资料变化后在源码目录执行 `node scripts/pack-lyric-styles.mjs` 再构建。
- `src/core/lyric-styles.ts`、`src/shared/lyric-styles.ts` 与 `LyricStyleLibrary.tsx` 提供内置库、文件预览、导入合并及取样。原 ZIP 重新导入时补全汇总信息，保留所有内置子目录及配对。旧 ZIP 中仅保存作词规则的同名记录复用对应内置资料。其他旧库仅有规则的条目仍可手动查看，重新导入成对原文后才可抽样。
- `src/core/plan-workflow.ts`、`plan-qishui-studio.ts`、`migu-templates.ts` 与共享快照记录选择的分类。番茄发布艺人、咪咕模板、汽水风格模板以及通用发布艺人均解析自身选中的来源。随机抽样发生在每首作词任务创建时。分类与系统自定义引擎分别解析，旧自定义模板继续按原版本生效。
- `src/core/lyric-writing.ts`、`plan-doubao-lyrics.ts`、`doubao-lyrics.ts`、`plan-tianyin-lyrics.ts` 使用同一组文件正文。AI 作词与豆包网页版沿用歌词初稿、评审与两个歌名的输出协议。相同作词任务重读及修稿沿用原参考。纯音乐仍不要求唱词。网易天音直接选用引擎时只抽取符合 3,000 字上限的完整资料，全部超长则明确停止，直连网页沿用原有标题处理。需要两个独立命名时使用上游 AI 作词。
- `PlanWorkflowForm.tsx`、`use-plan-workflow-artists.ts`、`LyricWriting.tsx`、`QishuiStudioAutomation.tsx`、`LyricStyleSourceSelect.tsx` 展示分类和作词方式。原有豆包及天音手动补充作词规则的入口保持独立。

## 验证与回退

隔离目录为源码同级构建目录内的 `lyric-style-pairs-20261224-210815`。类型检查和桌面共享构建通过。原 ZIP、风格模块、无头表单与作词流程 25/25，计划引擎定向复验 9/9。覆盖示例目录成对抽取、番茄发布账号优先级、咪咕和汽水计划快照、豆包、天音、任务重读及双歌名模拟回包。没有调用真实模型、音乐生成或发布。

扩大回归时，7 个测试文件共 193 项中有 44 个失败。与本轮改动前的隔离源码对照，同名失败 44 个，涉及历史流程连线、旧界面期望和输出格式等。日志位于隔离目录中的 `baseline.log`、`final-suite.log`、`styles.log`、`focused.log`。Windows 原生窗口与真实模型效果尚未验收，现用客户端及正式库未切换。

回退时先将使用新风格的模板切回已保存的自定义提示词，再按本轮修改范围撤回相应差异。保留原资料、已导入设置和运行记录。旧版无法解析含新增风格来源字段的计划快照，切回旧版本前保留可还原的库备份。
