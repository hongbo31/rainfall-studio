# 苏诺原 WAV 准备失败诊断

日期：2026-11-30（北京时间）

## 用户提供的运行记录

任务“苏诺之音_东北土嗨曲”显示作词完成、苏诺提交生成阶段完成；“下载歌曲”素材阶段失败，外部任务为 `suno-cn:f3259274-6ad3-4f90-ae5f-0f34b0a7c3d0`，A/B 作品歌名分别为“蹲在玄关吃完”和“饺子凉了灯还亮着”。错误为 `SUNO_CN_WAV_PREPARE_FAILED`。

“距阶段开始 2小时39分钟”由界面使用当前时间减阶段 attempt 的 `createdAt` 实时计算；“本地记录更新 14:19”独立显示 `updatedAt`。attempt 失败后记录没有再更新，计时仍继续增长。因此 2小时39分是记录年龄，不代表下载自动化连续等待了 2小时39分钟。用户给出的时间不能定量确定 WAV 阶段实际运行时长或错误分支。

当前 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 缺失，未从猜测路径读取运行日志、截图或生产数据库。旧错误只持久化通用码，无法辨别具体弹窗、下载事件和转换提示情况。

## 源码触发条件与本轮调整

旧码可能来自：多个可见 WAV 下载弹窗、下载弹窗关闭后没有捕获浏览器下载或新转换提示、或转换失败提示在重试预算耗尽后仍存在。源码无法反推这次命中哪个分支。

- `src/main/suno-cn-browser-page.ts`：为上述三个分支分别记录 `SUNO_CN_WAV_MULTIPLE_DIALOGS_A/B`、`SUNO_CN_WAV_DOWNLOAD_HANDOFF_MISSING_A/B`、`SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_A/B`。原因码同时标明作品版本，不将转换等待超时归入“原歌不存在”。旧通用错误码仍用于兼容已有记录。
- `src/renderer/plan-execution-labels.ts` 与 `src/renderer/components/PuleBrowserGeneration.tsx`：将新原因码显示为对应的中文诊断。
- 苏诺生成与 WAV 素材阶段分离；原素材重试复用已保存回执并拦截重新生成入口，不会重发生成请求。

## 验证与边界

- 未新增或运行测试。定向 TypeScript 检查和 `git diff --check` 的结果见交付说明；未构建、未打开浏览器或官网、未更新桌面客户端。
- 本轮区分原因码只对新执行生效；用户提供的旧记录仍只有 `SUNO_CN_WAV_PREPARE_FAILED`。尚未证明三个具体分支在真实苏诺页面上的表现，也未确认本次具体失败原因。
- 用户可在确认原作品列表后用“重试此阶段”；素材阶段读取既有作品回执，不会重新生成。登录/回执不匹配时仍会安全停止并提示核对。

## 回退

恢复 `src/main/suno-cn-browser-page.ts` 中三个细分原因码为旧 `SUNO_CN_WAV_PREPARE_FAILED`；同时撤销两个 renderer 文件对应新码映射，以及本交接、`handoff/PROJECT-HANDOFF.md` 摘要和 `docs/project/board.md` 的 RF-027。保留文件中其他未提交修改和用户数据。
