# 汽水经典模式导出标题定位与就绪诊断（2026-12-12）

## 原因和证据

12:48 的「番茄音乐_妙响_东北土嗨曲」预览运行使用 `source-e83c1ec4`，已包含上一轮去除外层 `exportModal` 类名依赖的修复。步骤日志 `rainfall-studio-browser-dev/data/diagnostics/automation/steps/qishui--d43a05eb-757b-4e56-85c3-1e8fccac66fd.jsonl` 显示歌曲已生成、首个候选已进入编辑器并完成重命名；点击“发布”成功，可见弹窗 2 毫秒内通过，然后内层 `QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE` 等待 90,091 毫秒后失败。没有进入 `export-filling-settings`，所以没有填写歌名或点击最终导出。界面看似“打开即失败”，实际等满了 90 秒。

用户提供的导出弹窗 HTML 中，弹窗为 `agentDialog-…`，标题是 `h2.dialogTitle-…`，而当前内层门控只查 `[class*="exportTitle"]`，命中 0。这是本轮确定的阻塞点。新页面最终按钮仍带 `aria-label="确认导出"`，原代码据此误判旧布局并跳过时间、去静音和模式区域的完整加载检查，也一并修正。

## 改动与影响

- `src/main/qishui-studio-page.ts`：导出标题优先用弹窗内可访问标题“导出”，保留旧 `exportTitle` 回退；用 `data-export-stage="settings"` 判定新版设置表单，按钮仍带旧确认标签时也必须等待时间输入、去静音复选框和模式区域。等待仍按控件状态稳定三轮，最多 90 秒。
- 同文件在就绪等待超时后追加 `export-dialog-blocked-control` 步骤，目标记录第一个未就绪字段（如 `title`、`song-name`、`time-inputs`），避免下次只有笼统的“窗口结构不可用”。日志不记录歌名、歌词或页面内容。
- `tests/qishui-studio-page.test.mjs`：新增新版 `h2` 标题、旧确认标签和延迟挂载完整表单的组合回归；保留旧布局兼容。

该 Main 执行器同时供浏览器预览和 Windows 客户端使用，数据格式和既有记录不变。已生成的候选应按原歌曲身份接续导出，不能重跑生成画布。

## 验证、限制与回退

- 相关无头测试 6/6 通过，TypeScript `--noEmit` 通过。
- 用户第一份真实弹窗 HTML 在阻断网络的无头 Chromium 中回放当前 `findQishuiExportDialog`，约 1.64 秒通过，歌名输入保留“新项目”，最终按钮正确识别。
- `Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过，新候选快照 `source-0eb5fcea`。运行中的 `source-e83c1ec4` 未热切换；没有启动窗口、重新生成歌曲或触发真实导出。
- 静态 HTML 不含 React 事件处理，智能模式切换后的母带风格区域及官网真实导出、下载、番茄上传仍待在新版接续验证。若后续另有定位变化，新日志会指出阻塞字段。
- 回退本轮标题、布局判定和诊断补充及对应测试即可；保留上一轮外层弹窗修复、作品和预览数据目录。
