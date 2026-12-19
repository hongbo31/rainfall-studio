# 妙响经典编辑器确认本次原音轨

## 现场记录

《大锅热气》于 13:28:07 发起生成，13:30:08 核实生成完成。之后首次打开编辑器和三次从原候选重开都停在 `editor-switch-dialog-or-target-editor`，每次约 90 秒。13:36:43 报 `QISHUI_EXPORT_EDITOR_TIMEOUT`。附件中未出现分轨或确认导出的记录。任务详情显示「等待导出回执」源于通用导出检查点覆盖了阶段记录里的具体失败原因。

本机生产库未找到这首原候选，也未找到该时段的原始官网诊断截图。隔离复制「汽水音乐-素素」的已有会话，只读打开该账号的另一个已保存工程。官网返回 200，识别到三个轨道头、三个重命名控件和三个音频片段。旧代码要求整个编辑器只有一个重命名控件。用同样结构的无头回放证实旧代码在编辑器校验处超时。此回放确认了代码的兼容缺口，原执行的官网页面状态仍待核实。[官网结构记录](../../rainfall-studio-build/qishui-editor-readonly-7ePiEF/editor-structure.json)

## 修改范围

- `src/main/qishui-studio-page.ts` 用本次候选或其导出歌名识别唯一原轨，检查旧工程轨道身份，三轨场景另核对该原轨自己的波形。重命名只操作已识别原轨。已有双轨结果时复用原有导出逻辑，仍等待音频加载。确认失败时记录轨道未出现、歌名未确认、仍为旧轨或本轨波形未确认等检查状态。
- `src/renderer/components/QishuiStudioAutomation.tsx` 在通用导出检查点与已保存的编辑器错误同时存在时，优先展示实际的阶段错误。配置和历史数据格式无需迁移。

## 验证和回退

无头回放覆盖普通经典导出、已分轨工程、误入其他歌曲的三轨工程、旧任务详情及空工程按原候选恢复。测试以本地页面模拟分轨和导出。TypeScript 与 Windows 后台构建通过，快照 `source-5f4ee125`。浏览器工作台和 Windows 客户端共用编辑器执行逻辑，本轮未重跑《大锅热气》、未执行实际导出或发布，未切换桌面入口。

回退时撤销上述两处源码及 `tests/qishui-studio-page.test.mjs`、`tests/qishui-ai-song-ui.test.mjs` 中对应修改后重新构建。

## 官网实际导出验收

使用「汽水音乐-素素」已有会话，在隔离无头浏览器打开《留一纸相思》的现有工程。候选 `source-5f4ee125` 的原轨验证逻辑在官网的三轨页面匹配到唯一同名原轨，并核实该轨自身的波形。已有的人声和伴奏轨保留，未再次分轨。

智能混音与母带的请求已进入官网导出状态，验收等待窗口内未取得该次回执，重开原工程只核实到历史结果。随后用同一工程的「轨道合并」完成实际导出，官网同名结果卡显示「导出成功」和 04:48。下载 MP3 为 9,218,304 字节，48 kHz 双声道，FFmpeg 全量解码通过。全程没有重新生成歌曲，也没有打开发布表单或提交发布。测试用账号副本已移除，桌面入口沿用现有版本。[官网导出回执](../../rainfall-studio-build/qishui-three-track-live-yX0ohV/03-export-receipt.png) [实际导出文件](../../rainfall-studio-build/qishui-three-track-live-yX0ohV/qishui-exported-audio.mp3) [验收数据](../../rainfall-studio-build/qishui-three-track-live-yX0ohV/acceptance.json)

## 智能混音与母带补验

上轮的验收脚本从原轨核对阶段就开始计时，四分钟后关闭会话。官网已接收混音请求，但在该时间窗内仍显示导出中。同平台近期本地完成日志显示，等待导出回执可用时四至六分钟以上。本轮修正验收等待方式，点击确认导出后沿用工作坊已有的十五分钟回执窗口，持续保留同一项目页面并等待一次提交。源码已有这个时间窗口，未更改工作台。

使用「汽水音乐-素素」和《留一纸相思》原三轨工程，核对同名原轨及其波形，选择「智能混音与母带」及「标准」。官网一次接收混音任务，返回 HTTP 200、业务码 0 和任务标识。从点击导出到出现本次同名成功弹窗约 4 分 51 秒，从官网接收混音任务到回执约 4 分 15 秒。下载的 WAV 为 50,805,544 字节，44.1 kHz 双声道，时长 04:48，FFmpeg 全量解码通过。沿用已有分轨，未生成歌曲、再次分轨或提交发布，临时测试账号副本已清理。[导出设置](../../rainfall-studio-build/qishui-smart-export-live-Ub3VRB/02-export-dialog.png) [真实回执](../../rainfall-studio-build/qishui-smart-export-live-Ub3VRB/03-export-receipt.png) [WAV 成品](../../rainfall-studio-build/qishui-smart-export-live-Ub3VRB/qishui-exported-audio.wav)
