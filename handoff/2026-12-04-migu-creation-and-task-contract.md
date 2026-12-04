# 咪咕模板创作与任务签约设置继承

## 咪咕模板创作

AI 作词在两种模式下都可选择咪咕音乐、发布账号和发布模板。计划中心新增和编辑时，咪咕为主发布平台的生成计划使用模板的提示词引擎、语种、曲风和创作类型，隐藏艺人字段。切换账号后重新选择模板。模板或引擎版本不符时重新读取资料和确认模型调用。其他平台仅归档到咪咕时继续使用该平台的艺人规则。

`src/renderer/pages/LyricWriting.tsx`、`src/renderer/components/PlanWorkflowForm.tsx` 和 `MiguTemplateSelection.tsx` 提供两端共用的模板入口。`src/shared/migu.ts`、`lyric-writing.ts`、`plan-center.ts` 与 `src/core/migu-templates.ts`、`lyric-writing.ts`、`plan-workflow.ts` 校验模板归属和配置版本，新建运行冻结引擎内容及 A/B 目录。既有艺人计划的执行记录可读。咪咕主平台的旧计划重新保存后按模板创作。同次执行重试沿用原快照。

`src/core/migu-creation-work.ts`、`studio.ts`、`plan-pule.ts`、`plan-center-assets.ts`、`plan-center-music-stages.ts` 允许经过校验的咪咕计划把 `artistId` 保存为 SQL NULL，并按账号、模板、运行和子项核对作品归属。`cover-handoff.ts`、`cover-inbox.ts`、`assets.ts` 和 `src/shared/cover-handoff.ts` 支持无艺人封面请求、恢复与导出。`download-archive.ts` 在补归档时复用运行目录或冻结模板，A/B 共用一张已核验封面。咪咕纯音乐归档 WAV 和封面，风格保存到作品记录。带词作品另归档同名 TXT，正式上传仍执行咪咕平台的材料检查。

## 任务中心继承计划签约设置

任务新增和编辑省去「是否签署合同」。`src/renderer/components/PublicationTaskEditor.tsx`、`PublicationTaskHistory.tsx`、`src/shared/publication-tasks.ts` 和 `src/core/publication-tasks.ts` 使用新的输入和执行快照。旧客户端提交的任务级选项可读入并丢弃。未重新编辑的旧任务在新执行时也由关联计划各自决定签约流程。升级前已启动的任务及历史日志继续用当时的快照。

`src/core/publication-task-integration.ts` 区分已核对的番茄待签合同和结果未知的任务。已核对待签的子计划继续等相应回执，条件满足后再推进。`src/core/plan-fanqie-directory.ts` 与 `src/main/fanqie/directory-run.ts` 在恢复时核对本次计划配置、账号、批次及原回执。实际电子签署和验证码仍由用户完成。

## 验证及回退

- 咪咕作品及发布、计划调度、AI 作词界面、任务签约界面和番茄批次检查共 78 项通过。两条作词入口和计划重试另有 3 项专项通过。集成用例使用真实 SQLite、模拟苏诺音频回执和封面文件，核对空艺人库的 A/B 入库、共享封面、归档、作品编辑及封面导出。
- 任务、批次检查点、咪咕和无头编辑回归 117 项通过，涉及番茄计划各自签约、历史任务恢复及回执推进的定向复核 19 项通过。上述套件存在重叠。仓库默认测试 3 项、TypeScript 和现有浏览器入口的后台构建通过，已核对候选源码哈希。
- 扩大套件仍有既有失败。作词的前后对照均有同样的 9 项旧失败。番茄目录、旧计划工作流和平台管理的扩大套件比对后，原有失败减少 1 项，剩余 58 项与改动前同名。隔离构建目录保留对照记录。真实付费生成、正式投稿、电子签和可见 Windows 客户端未验收。本机当前用户目录缺少已验收桌面指针。
- SQLite 表结构无需迁移。旧版本的计划读取器无法解析新保存的无艺人生成计划。回退时保留当前库和所有材料，使用改动前的隔离备份验证旧程序。新保存的无艺人计划及其执行记录继续用新版读取。

原始需求与验收清单见[优化方案](2026-12-03-migu-creation-task-contract-proposal.md)。
