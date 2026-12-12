# 汽水经典模式导出弹窗类名变化（2026-12-12）

## 原因与证据

用户提供的截图中，编辑器导出表单已完整显示，但歌名仍为“新项目”，模式仍选“轨道合并”。浏览器预览数据中的本次步骤日志 `qishui--3f4911af-f027-4448-8737-aa81d0bd67bd.jsonl` 显示：12:13:14（北京时间）点击编辑器“发布”成功（105 毫秒）；通用可见弹窗检查 3 毫秒通过；随后 `QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE` 单次等待 90,277 毫秒后失败，没有进入 `export-filling-settings`。源码中该错误码连续用于两个等待；日志只有一次开始与失败、没有中间成功，因此失败点是第一道 `[role="dialog"][aria-modal="true"][class*="exportModal"]` 类名定位，尚未运行表单字段校验。官网当前弹窗可见，但外层类名已不符合这条硬编码选择器。

## 改动

`src/main/qishui-studio-page.ts` 经典导出路径在通用可见弹窗唯一时，直接用弹窗内的导出标题、歌名输入、模式按钮和最终导出按钮确认其身份与就绪；不再依赖 `exportModal` 类名。多弹窗仍明确停止，表单控件不齐仍等待并超时报错，不会误点页面其他按钮。`tests/qishui-studio-page.test.mjs` 新增弹窗类名变化的隔离场景。

此执行器由浏览器预览和 Windows 客户端共用。只改自动化代码，不改用户数据、歌曲、配置、正式桌面入口或 AI 写歌导出路径。

## 验证与后续

- 汽水导出弹窗相关无头测试 5/5 通过；包含类名变化、按钮延迟、分步加载、重复弹窗和旧按钮兼容。
- `node node_modules/typescript/bin/tsc --noEmit` 通过。
- `scripts/Start-Rainfall-Browser.ps1 -BuildOnly` 后台构建通过；候选快照 `source-4d01b2cb`，运行中快照未切换。
- 旧的真实页面 HTML 离线运行当前字段就绪函数可在约 1.3 秒通过；本次官网的实时 DOM 没有保存，因此无法记录新类名的具体字符串。
- 当前运行中的预览快照仍为 `source-7c1ca7b2`；源码修复未热载入，需在新预览/客户端版本中按已有歌曲身份接续导出并观察 `export-filling-settings`、`export-confirming`、导出回执。不要重新提交歌曲生成。正式桌面入口只在验收后更新。

回退只撤销 `findQishuiExportDialog` 与经典导出调用处以及对应测试；保留诊断日志、作品和数据目录。
