# 任务中心苏诺原 WAV 恢复交接（2026-11-30）

## 原因

任务中心把苏诺生成请求与原 WAV 准备放在同一个 `music_submit` 阶段。生成两首歌并保存回执后，只要 WAV 转换、下载或页面操作失败，异常处理仍会把 `music_submit` 记为 `unknown`，于是用户看到“请求可能已发送”，尽管代码已经识别到两首原歌。另一个恢复缺口是 WAV 下载失败后任务页关闭，旧回执只保存了内部请求 ID。两份用户提供的当前作品列表 DOM 都没有 `data-id`，但 `.song-item` 中有歌名和精确到秒的创建时间；缺少平台 ID 时需要依靠可验证的可见行信息续取。

## 改动

- `src/main/plan-pule.ts`：苏诺 `music_submit` 现在只负责提交并识别两首歌；识别后立刻保存回执并完成该阶段。WAV 提取和归档改由 `music_assets` 执行，失败只会落在“下载歌曲”，不会要求用户核对一个已经识别的生成请求。
- `src/main/suno-cn-browser-page.ts`、`src/main/pule-browser-page.ts`、`src/shared/plan-pule.ts`：回执保存苏诺列表行的 `data-id`（若可用），否则保存可见歌名与 `.song-meta` 创建时间。续取时按平台 ID 或“歌名 + 创建时间”找回原行，候选必须唯一且再次核对标题、时间和更多操作控件；无法唯一定位时安全失败。用户提供的 DOM 中 `.create-list-panel` / `.create-list-scroll` 仍存在，列表行没有 `data-id`，同名版本用不同创建时间区分。恢复分支不填写或点击生成控件。每次 WAV 保存后向当前素材阶段写入哈希检查点，后续重试复用已验证的本地 WAV。
- `src/core/plan-pule.ts`：提交回执不再要求 WAV 已完成；新增素材回执检查点，并将最近有效检查点与提交回执合并用于重试。
- `src/core/plan-center/index.ts`：升级后，带有已识别歌曲回执的旧 Suno `music_submit` unknown 会在恢复时安全转为成功，再进入 WAV 阶段。已停止或终止的 run 不会被自动推进。
- `src/renderer/plan-execution-labels.ts`：未能唯一确认列表原作品时显示“暂时无法唯一确认原作品，WAV 下载未完成，请核对作品列表”，不重新生成；清除该文件原有的重复下载目录状态键，避免重复键的 TypeScript 错误。

## 影响与边界

- 新执行的生成和 WAV 阶段状态相互独立；同账号仍由队列锁串行访问作品列表。
- 旧回执没有作品行信息时，提交状态仍可从误报 unknown 中恢复，但素材阶段会安全失败并要求核对原歌。现有回执使用精确标题和创建时间组合，不以标题单独匹配；如果该组合重复、缺失或页面显示内容变化则停止，不会再次扣费生成。
- 当前没有本次任务执行日志，且 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失。因此未读取正式数据库/日志、未确认第几次执行具体停在哪个 WAV 子步骤；未打开浏览器、未重跑任务或更新桌面客户端。用户提供的 DOM 是静态证据，不代表已验证真实浏览器续取。
- 未运行测试或构建。本轮仓库本地 `tsc --noEmit --pretty false` 退出码 1；苏诺续取与 WAV 阶段目标代码无诊断。全仓 7 项诊断为 `provider-text.ts` TS2448、`directory-run.ts` 原有第 698/701 行素材类型问题、`native-upload.ts` TS2322，以及 `reflect-metadata`、`@peculiar/x509`、`qrcode-generator` 缺失。苏诺/番茄目标文件的定向 `git diff --check` 退出码 0。真实站点对“歌名 + 创建时间”唯一定位、旧任务恢复和 WAV 下载仍待隔离环境/桌面验收。

## 回退

撤销本轮在上述七个代码文件中的对应差异，并一并撤销本交接记录与 `PROJECT-HANDOFF.md` 顶部摘要。不要重置这些文件的全部本地改动；工作区在本轮开始前已有其他未提交修改。
