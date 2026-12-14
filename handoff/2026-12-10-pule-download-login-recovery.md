# 谱乐下载阶段登录态与同窗口恢复

## 原因

用户提供的最新执行在“下载歌曲”阶段失败，底层错误已明确为 PULE_LOGIN_REQUIRED。上一轮为下载恢复跳过“自定义模式”标签时，也跳过了原先由 waitForCreate 承担的登录态轮询与登录恢复；页面短暂显示未登录后，后续校验立即失败。

这次补充核对了本机诊断记录：10:17:43 的下载尝试报 `PULE_WAV_LINK_TIMEOUT`，当时有页面截图，页面显示账号仍登录且两首目标歌曲已经出现；10:17:45 的重试报 `PULE_LOGIN_SNAPSHOT_PAGE_UNAVAILABLE`，没有页面可截图。根因是下载重试 `withPuleDownloadRetry` 会再次调用 `withTaskPage`，而窗口管理器在第一次下载错误时按默认策略关闭任务窗口；重试因此重新获取账号登录快照并启动新窗口，快照读取又因找不到已打开的谱乐页失败。故浏览器不是在歌曲刚生成后立刻关闭，而是在首次下载遇到 WAV 链接超时后被错误清理，后续重试丢失了原登录上下文。

## 修改与影响

- src/main/pule-browser-page.ts：将登录态等待拆为 waitForPageSession(tab?)。提交阶段仍等待自定义模式标签；下载阶段刷新同一页面后，只等待创作页及登录态就绪，不切换自定义模式。需要登录时复用既有登录恢复步骤，然后按回执歌曲 ID 与标题继续下载。
- src/main/task-music-windows.ts：保留提交阶段窗口，并允许已保留上下文在标签页关闭后于同一上下文恢复标签。
- src/main/plan-pule.ts：提交和下载重试期间都保留同一浏览器上下文；下载错误保留窗口供 `withPuleDownloadRetry` 重试继续使用。整项下载/归档结束、最终失败或任务停止时仍关闭窗口，不再为一次 WAV 链接超时启动新浏览器和重新读登录快照。
- C 盘共享源码与 E 盘 BAT 实际源码同步修改。生成授权、歌曲回执、下载范围校验均未变；不重提已完成的歌曲。

## 验证

- C 盘与 E 盘 `node node_modules/typescript/bin/tsc --noEmit` 均通过；两边目标文件 `git diff --check` 通过。
- E 盘 `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 成功，构建缓存指纹 `ce05b70c87172fa0d634b8d524e8790fc4e73dbaac9adb32259b93afad409462`；快照为 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-02a89622`。已核对快照源码哈希与 BAT 源码一致，编译产物包含窗口保留逻辑。只构建未启动。未重跑真实浏览器、计划或下载，完整歌曲落盘仍待用户验收。

- 追加修复后的 E 盘 BAT `-BuildOnly` 成功，构建缓存指纹 `fd314fc12f61646f44a2d7127d3a0bf3f68f22ab8b6aeb217763a8abd9b68ac8`；快照为 `E:\WYX\wyx\rainfall-studio-browser-dev\runtime\win32-x64-24.14.0-8f938c343c227724\source-bcc94c9d`。未启动工作台或重跑真实计划/下载。

## 回退

仅回退本说明涉及的谱乐阶段源码改动，并删除本说明及两处 handoff/PROJECT-HANDOFF.md 对应条目。不要重置工作树或清理私有构建快照。
