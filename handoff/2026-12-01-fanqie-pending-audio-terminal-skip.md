# 番茄未决音频批次处理

> 此记录描述的“受保护歌曲跳过后批次可完成”行为，已被用户“所有歌曲都需要上传”的要求取代。当前实现以[未决投稿核对与重试](2026-12-01-fanqie-pending-audio-song-title.md)为准：未决歌曲保持待核对，正常歌曲继续处理；确认最终投稿未发生后才可单首重试。

## 原因

目录批次在材料预检发现音频已有未决上传任务时，将该歌曲改为 `needs_review` 并设置批次级 issue。随后“没有成功进入表单的歌曲”分支返回，批次虽仍有其他 `queued` 歌曲，整轮也会结束为 `needs_review`，因此不会处理后续歌曲。

## 改动

- `src/main/fanqie/directory-run.ts`：`FANQIE_AUDIO_JOB_PENDING` 和 `FANQIE_DUPLICATE_AUDIO_PENDING` 标记为单曲跳过；保留 item 的 issue 和诊断 trace，不设置 batch issue，不将错误抛出为整批待核对。批次 while 循环会继续下一首；没有下一首时走原有完整收尾。
- `src/main/fanqie/plan-directory-publisher.ts`：批次完成、没有其他失败或待核对且存在上述受保护跳过时，报告 `completed` 并保留原因。全数受保护跳过也不会再被误报为“目录无歌曲”。清理待重试和其它错误仍优先显示。

## 影响与兼容

- 不解除重复投稿保护、不重试未决上传，也不更换歌名/路径或创建新的上传任务。
- 被保护歌曲在逐首明细中为“跳过”且保留原原因；其余歌曲继续按每批上限上传。没有其他待处理歌曲时批次正常完成。
- `FANQIE_UPLOAD_EDITOR_OPEN`、`FANQIE_RECONCILIATION_REQUIRED`、官网目录异常、登录失效及其他未知状态仍按待核对处理。
- 仅修改 Main 番茄目录批次 runner 与计划发布结果映射；浏览器预览与 Windows Electron 共用该 Main 逻辑。没有迁移或改写旧批次记录。

## 验证

- `node node_modules/typescript/bin/tsc --noEmit`：通过。
- `Start-Rainfall-Browser.bat -BuildOnly`：通过，完整构建指纹 `b14235576ae7704a14982d14a33e8a4e4fe9e3d276e75dae62ff717b9222d12c`，Main/preload/Core/Renderer 均成功。
- 本轮涉及文件 `git diff --check`：通过。
- 未运行测试套件；未访问真实账号、生产数据库或启动客户端。

## 未验证与回退

- 未用真实番茄账号复现“同一音频存在未决任务”；需在隔离数据中确认逐首明细为 skipped、后续歌曲继续、全数受保护跳过后批次 completed。
- 回退时移除 `directory-run.ts` 的受保护原因跳过分支及 `plan-directory-publisher.ts` 的 protectedSkip completed 分支即可；不得回退整文件，以免覆盖其他改动。
