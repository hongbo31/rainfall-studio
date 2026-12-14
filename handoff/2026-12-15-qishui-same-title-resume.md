# 妙响历史同名候选续发

2026-12-15，Windows 检出。浏览器工作区只读核对。

01:24:12 已打开保存的妙响对话。01:24:42 的 `ai-locate-release-candidate` 以 `QISHUI_AI_CANDIDATE_IDENTITY_CHANGED` 结束，未进入发行按钮操作。运行中的浏览器快照 `source-ba78d68d` 与上轮 `source-4ef40aea` 的 `build/main.cjs` 哈希一致。该请求的检查点仍是 `conversation-ready`，两个候选标题都是「好运来好运常在」。上轮 Chrome 实测只确认了已选歌曲可以打开官网表单，未跑应用里的历史候选核对。

旧代码只允许不同歌名使用有序双歌名回退。同名组合缺少可接受的原回复 ID 证据时，仅靠两个同名卡片无法通过检查。旧明细未保存重新打开后的实际回复 ID 或完整候选信息，具体哪一项证据未对上仍有待官网重试确认。

- `src/main/qishui-ai-song-page.ts` 在有时长检查点时通过两首不同时长识别原版本，兼容卡片换序。同名历史检查点缺少时长时，要求原对话只有一组成品回复、两首歌名完全匹配且时长可区分，沿用官网首卡作为 A 版，并在点击发行前再次核对右侧详情时长。有多组候选或两首无法区分时保留核对提示。
- `src/main/qishui-studio.ts`、`src/shared/qishui.ts`、`src/core/qishui-studio.ts` 保存、读取并沿用新的同名候选时长，历史记录可继续读取，无库迁移或批量回写。
- `tests/qishui-ai-song-page.test.mjs`、`tests/plan-workflow-refactor.test.mjs` 覆盖历史同名候选打开模拟发行表单、换序后的时长匹配、多个批次拒绝、时长不足拒绝，以及原请求检查点续发。

14 项定向回归、TypeScript 检查和 Windows 后台构建通过。浏览器工作台与 Windows 客户端共用修改。Windows 后台候选 `source-a3674b20`，运行中的浏览器和正式桌面入口未切换。未重新生成、提交发行或重放真实任务。回退可继续沿用先前入口，原检查点和作品保留。
