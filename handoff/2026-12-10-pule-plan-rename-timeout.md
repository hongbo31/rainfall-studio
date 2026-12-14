# 谱乐 AI 计划下载改名超时

## 现场与原因

只读检查 Windows 浏览器开发数据根 `E:\WYX\wyx\rainfall-studio-browser-dev`。计划运行 `a6a13f74-b61a-48e4-aff1-96cecc3df60b` 的时间线：

- 15:17:55，`music_submit:1` 记录 `PULE_LOGIN_REQUIRED`；同期截图可见《线尾打结》两条候选均在生成中。
- 15:22:05，历史核对通过，回执为 `pule-browser:9966a5cb-b5f5-4b52-aaeb-16efe2a2e757`，确认已提交的两首歌存在。
- 15:22:47，同一计划运行的 `music_assets:1` 在 `rename` 步骤记录 `PULE_BROWSER_CONTROL_TIMEOUT`，没有可读截图；计划项最终只写入通用 `PLAN_MUSIC_FAILED`。
- 运行快照包含谱乐浏览器账号配置，因此这次不是缺少账号上下文。WAV 菜单/链接步骤尚未开始；B 首改名是下载前的阻断点。现存证据无法区分超时发生在打开菜单、填写改名框还是保存确认。

## 实施

- `src/main/pule-browser-page.ts`：按已核验的歌曲 ID 查找歌曲菜单，并使用页面 DOM 点击菜单、改名、保存控件；增加改名菜单和编辑确认的阶段诊断。计划下载中，若仅改名控件超时或不可用，先关闭改名层，再按原歌曲 ID 复读页面，确认 B 首仍是原歌名或备用歌名后继续 WAV 下载。状态不明确或歌曲 ID 不唯一时仍会停止，避免选错歌曲。
- `src/main/plan-pule.ts`：只有 `music_assets` 允许改名失败后继续；归档的 B 版本地歌曲标题使用计划备用歌名。若改名超时未恢复，保存明确原因 `PULE_RENAME_CONTROL_TIMEOUT`，避免显示通用错误。
- `src/renderer/plan-execution-labels.ts`：补充改名控件超时与改名状态不明的可读说明。

## 验证与范围

- C 检出 `tsc --noEmit` 通过，涉及源文件的 `git diff --check` 通过。
- 未运行测试、构建、真实浏览器或真实计划；未重播已生成歌曲；未修改正式数据库、安装客户端或桌面入口。
- `verified-desktop.json` 当前不存在。用户此前要求暂不重启并自行验收；因此改动仅在 C 检出，现有客户端和 E 盘运行包尚未包含本次修复。

## 回退

若不接受“改名失败但按已确认 ID 继续下载”的行为，移除 `PulePageHooks.continueOnRenameFailure` 分支及 `plan-pule.ts` 对该字段的设置即可恢复改名失败即停；页面 DOM 点击与更细的超时码可单独保留。
