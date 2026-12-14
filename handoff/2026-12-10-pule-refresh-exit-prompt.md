# 谱乐启动校验遇到离开提示时刷新（2026-12-10）

## 原因

用户要求遇到截图中的“你真的要离开吗？”积分弹窗时刷新谱乐页面，再进行校验。此提示的标题文字可能烘焙在图片中，页面可访问文本不一定包含标题；既有页面 HTML 则提供了稳定的 `img[alt="新用户登录即送积分"]` 标记。

## 改动

- `src/main/pule-session.ts`：新增启动恢复检查，同时识别可见“你真的要离开吗？”文字和可见积分提示图片；每个 Page 最多刷新一次。刷新后等待完整 load、页面内容以及登录/账号控件外壳重新就绪。若弹窗仍在，记录“刷新后仍可见”，然后交回现有安全弹窗关闭逻辑处理。
- `src/main/task-music-windows.ts`：在读取谱乐登录快照和隔离任务页会话校验前执行该检查。
- `src/main/pule-browser-page.ts`：在打开并刷新创作页后、清理启动弹窗前执行该检查，并记录刷新开始、完成、仍可见或失败的阶段诊断。
- 只在启动/会话校验阶段刷新；歌曲生成提交后的轮询、结果读取和下载阶段不会因此刷新。

## 验证与限制

- `node node_modules/typescript/bin/tsc --noEmit` 通过；`git diff --check` 通过。
- 未运行测试、未打开官网浏览器、未执行真实计划或收费生成。官网重新挂载该弹窗时的真实行为仍需使用已交付版本验收。
- 桌面交付指针仍缺失，工作树包含大量未提交改动；本轮未构建或更新安装版。源码修改尚未部署到用户运行版本。

## 后续与回退

- 可见模式复现时，预期日志为 `PULE_EXIT_PROMPT_REFRESH_STARTED` 后接 `PULE_EXIT_PROMPT_REFRESHED`；若重载后仍显示，则记录 `PULE_EXIT_PROMPT_STILL_VISIBLE`，并继续已有安全关闭流程。刷新失败会记录 `PULE_EXIT_PROMPT_REFRESH_FAILED` 并停止该次校验。
- 按当前 Windows 交付指针生成并验收候选后再更新入口；不为验证而重新提交歌曲。
- 回退时移除 `refreshPulePageForExitPrompt` 及其调用，并移除本文件和 `PROJECT-HANDOFF.md` 中对应交接条目。
