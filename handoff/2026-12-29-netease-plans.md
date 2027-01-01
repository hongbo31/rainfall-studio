# 2026-12-29 网易云音乐计划发布

## 目标和边界

独立网易云音乐发布节点使用本机歌曲上传地址，继承发布账号和专辑风格模板。批次上限 50。模板和归属核对后才开始。音乐生成联动时根据网易云模板的 A/B 名称归档，只筛选本轮生成、路径及摘要匹配的素材。生成阶段跳过单曲图片。新专辑缺少模板封面时需在发布节点明确允许调用图片模型。官网签约、协议和验证由用户本人逐批确认。有待核实的记录须人工核对。清理成功上传的文件会影响其他发布节点，因此同一批禁止与其他平台并发发布。

## 涉及文件与执行路径

- src/renderer/components/PlanWorkflowForm.tsx、src/renderer/pages/PlanCenter.tsx、src/renderer/plan-execution-labels.ts，配置、编辑回填、执行阶段和回执进度。
- src/shared/plan-center.ts、src/shared/plan-workflow-graph.ts、src/shared/qishui.ts，增加网易发布目标、目录和模板快照、妙响归档目标与逐批结果。历史计划的这些字段都可缺省。
- src/core/plan-workflow.ts、plan-qishui-studio.ts、plan-center/index.ts、plan-workflow-publication.ts、publication-task-integration.ts，校验模板版本、账号、发布授权，汇总各歌曲并等待回执。src/core/download-archive.ts、download-filenames.ts 处理网易 A/B 目录、歌曲及同名歌词。
- src/core/plan-netease-directory.ts 经 src/core/index.ts 内部 RPC 对接 src/main/netease/plan-directory-publisher.ts。src/main/bootstrap.ts 在工作区可用时轮询，传入官网执行器并记录回执。账号忙释放本次占用，停止后拒绝迟到状态，重启后核对已接手的批次。任务中心和计划中心共享数据库结果。
- 旧正式库、账号、个人浏览器、作品及桌面指针均未用于测试。若要回退，先停止相关计划并核对官网草稿、提交记录和本地历史，保留上传账本。成组撤回上述网易计划字段、执行器、入口和专属测试，不回放旧任务。

## 验证

- node node_modules/typescript/bin/tsc --noEmit --pretty false 通过。
- node --test tests/netease-scheduled-plan.test.mjs，7 项通过。内存 SQLite 和模拟 Main 覆盖节点保存重开、授权、模板修订、账户等待、停止、重试、中断核对、官网成功回执、A/B 同轮归档。只在源码同级构建目录生成测试目录。
- node --test tests/migu-scheduled-plan.test.mjs tests/plan-workflow-refactor.test.mjs tests/download-archive.test.mjs tests/migu-plan-directory-publisher.test.mjs，合计 200 项回归通过。
- node --test tests/plan-workflow-ui.test.mjs tests/plan-workflow-ai-song-ui.test.mjs，34 项通过。隔离临时目录，Windows 无头 Chromium 测试 React 表单，测试节点模板、目录、保存重开及妙响连线。真实浏览器版入口、Windows 原生窗口、生产账户、官网上传、签约与线上回执待实测。

## QA 复查

1. 隔离库添加网易账号并保存模板。新建独立网易云计划，核对目录必填与保存后重开。变更模板后旧任务应提示复核。
2. 妙响生成连接网易发布节点，发布账号及模板选择与生成节点一致，音乐生成无需图像模型。检查 A/B 版本及同名 TXT，仅本轮进入队列。
3. 用受控模拟端检查占用、停止、部分回执及重启。本人确认前保持待签约，不确认成功不完成。正式官网验收需用户本人核对签约和批次结果。
