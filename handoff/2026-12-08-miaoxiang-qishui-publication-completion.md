# 妙响汽水发布节点完成后计划仍等待

## 原因

`music:qishui_studio` 的 `music_submit` 阶段不只是提交生成：汽水目标时执行器还会选取候选、打开发行流程并完成授权提交审核。阶段成功即表示这个工作流的汽水发布节点已经完成。

计划中心此前仍根据 `publish:qishui` 创建通用发布准备状态，等待每首歌出现 `workId` 和 `materials` 成功阶段。妙响直接汽水发行没有这组本地归档记录，状态因此卡在 `WORKFLOW_PUBLICATION_PENDING`。

## 改动

- `src/core/plan-center/index.ts`：妙响图中汽水发布目标由生成节点内执行；当全部必需阶段成功时，条目直接完成，不再等待通用发布准备状态或旧发布目标回执。
- `src/core/plan-workflow-publication.ts`：通用发布准备扫描跳过妙响直发汽水的计划，避免创建永远缺少归档素材的等待状态。

## 影响

修正了妙响→汽水发布计划的完成判定。妙响→咪咕/番茄仍需要本地音频归档，因此继续使用通用发布准备流程。汽水候选待授权时阶段仍保持等待；只有妙响执行器最终报告汽水流程完成，计划才结束。

旧运行的本地执行数据不会被直接改写；新版发布同步器识别旧的 `WORKFLOW_PUBLICATION_PENDING` 后会触发一次状态重算，根据已成功的阶段转为完成。没有重放歌曲或提交新的发布。

## 验证

- `npm run typecheck`：通过。
- 未运行自动化测试、打包、真实生成/发行或客户端验收。

## 回退

回退 `src/core/plan-center/index.ts` 与 `src/core/plan-workflow-publication.ts` 中汽水内嵌发布分支，并同步撤销本交接记录中的改动说明。
