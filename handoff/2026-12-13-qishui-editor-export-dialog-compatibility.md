# 妙响经典创作与 AI 作曲共用导出弹窗识别（2026-12-13）

## 原因与行为

- 本次任务在北京时间 01:23:15 完成双轨分离，01:24:45 报 `QISHUI_AI_EXPORT_DIALOG_UNAVAILABLE`。截图和用户提供的 HTML 中弹窗已经打开。AI 流程此前要求弹窗类名包含 `exportModal`，该页面使用 `agentDialog` 和 `dialogContent`。
- 在 `src/main/qishui-editor-export-dialog.ts` 共用导出弹窗识别、表单等待、歌名输入定位与模式名称。新版按「导出」标题和设置区识别，旧版也可凭实际导出模式控件定位。两条创作路径均等弹窗内唯一的歌名、导出模式及确认按钮就绪。新版还核对时间输入、静音开关和轨道合并选项。页面存在其他提示弹窗时，仅定位导出设置。
- `src/main/qishui-studio-page.ts` 和 `src/main/qishui-ai-song-page.ts` 分别保留经典与 AI 的创作、歌曲选择和后续导出结果处理。收到导出回执后的等待、重试和分流沿用各自流程。
- `src/shared/qishui.ts` 和 `src/renderer/plan-execution-labels.ts` 将现有和历史弹窗定位错误显示为「歌曲已生成 · 导出设置待核对」。保留原有执行状态和提交保护。

## 验证与回退

- 经典导出 11 项、AI 导出 10 项、AI 两首下载归档及计划状态文案检查通过。覆盖旧表单、新版分批挂载、导出重试和目标平台分流。TypeScript、Git 差异检查和后台隔离构建通过，候选 `source-17c674c0`。浏览器预览和 Windows 客户端共用执行器。
- 真实官网和 Windows 原生窗口待验。未启动可见客户端、未重跑歌曲、未修改生产数据或桌面入口。
- 回退可使用上一候选，或撤销本条共享弹窗逻辑和对应状态文案。计划与任务数据无需迁移。
