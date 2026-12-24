# 妙响已下载双曲续归档（2026-12-24）

任务中心「番茄音乐_妙响_东北土嗨曲」的执行 `b41bec3b…94d6` 在浏览器库停于「待处理」。作词成功，原妙响请求 `af8c0136…0d42` 的 A 版「站票到家」和 B 版「酸菜还炖着」均已下载，约 31 MB/版。暂存 WAV 的 SHA-256 与检查点相符。08:17 日志 `DOWNLOAD_SOURCE_INVALID` 发生在 A 版写入番茄之前，目标两个歌手目录均未找到这次的作品归档。现有状态转换在调用归档前记为 `archiving`，所以旧 UI 将该错误归成回执待核对，并且不提供重试。

- `src/core/download-archive.ts` 和 `src/core/index.ts` 为严格归档识别当前数据根中的检查点暂存文件，核对原请求、版本、标题、歌词、准确路径及音频 SHA-256。既有临时目录入口仍供原归档路径使用。
- `src/core/qishui-studio.ts`、`src/core/plan-center/index.ts` 和 `src/shared/qishui.ts` 只在该阶段有明确写入前的来源拒绝记录、检查点状态一致且请求仍可执行时，将对应版本复位为已下载。`src/renderer/components/PublicationTaskProgress.tsx` 为这类记录显示「归档失败，可继续」及「继续归档」。一般的回执不明保持待核对。
- `src/main/qishui-studio.ts` 在两版已保存时直接从原请求继续归档，无需进入妙响官网。已确认归档的版本会跳过。此次现场尚未存下封面，按原配置继续时仍会准备封面。

隔离回放同一 A `archiving`、B `downloaded` 状态，验证越权路径和修改过的音频被拒绝，真实 Core 归档写出 A/B 两组 WAV、JPG、TXT，原阶段与外部请求 ID 沿用，生成窗口打开次数为 0。归档与计划回归、任务中心双端渲染、TypeScript、共享 Windows 和浏览器构建均通过。[隔离日志](E:/WYX/wyx/rainfall-studio-build/qishui-archive-recovery-20261224-100706)

现场浏览器任务仅只读核对，生产库和桌面入口未改，未进行原生窗口验收或对外发布。正式恢复需启用修复版本后在原任务点击「继续归档」。回退时撤回上述代码、`tests/publication-cover.test.mjs`、`tests/doubao-plan.test.mjs`、任务中心测试及夹具的本轮差异，保留暂存音频与任务检查点。
