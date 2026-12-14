# 数据看板查询与导出（2026-12-03）

## 背景与原因

「数据看板 → 歌曲上传记录」原先默认全部平台、只提供单日筛选。Core 的 `publish.history` 已对所有来源计算完整匹配总数，但界面每页仅展示 50 条，没有导出入口，用户无法直接拿到跨页的全部结果。

## 本轮改动

- 查询新增 `fromDay`、`toDay`，以已归一化的北京时间上传日期为依据，含开始与截止两天；保留旧 `day` 单日参数兼容旧客户端和调用。倒置范围在界面提示，在 Core 拒绝。
- 看板首次进入和「重置筛选」默认选中番茄音乐。歌名、歌手、提示词引擎、平台、状态与日期范围可组合筛选；准确总数继续基于全部匹配记录，列表仍分页显示。用户可以逐页查看全部结果。
- 新增「导出全部数据」和「导出筛选结果」。Core `publish.history.export` 与列表共用来源、筛选和排序，一次读取后导出所有匹配行，不受当前页影响。「全部」忽略当前筛选；「筛选」应用当前条件。CSV 含 UTF-8 BOM、列名、账号、来源、北京时间与记录 ID，并对分隔符、引号、换行和公式开头做转义。浏览器和 Windows Renderer 共用同一 Core/界面逻辑，前端以 Blob 触发 CSV 下载。
- 涉及 `src/shared/publication-history.ts`、`src/shared/schemas.ts`、`src/shared/offline-acceptance.ts`、`src/core/publication-history.ts`、`src/core/studio.ts`、`src/renderer/components/PublicationHistory.tsx`、`src/renderer/publication-history.css`；新增/扩展 `tests/publication-history.test.mjs`、`tests/publication-history-export-ui.test.mjs`。

## 验证

- 后端 `node --test tests/publication-history.test.mjs`：10/10。覆盖多来源回执、组合查询、北京时间边界、旧单日参数、跨 50 行分页导出、全部导出、倒置范围和 CSV 转义。
- 无头 Chromium `node --test tests/publication-history-export-ui.test.mjs`：1/1。真实下载中筛选结果 52 条跨两页、全部 55 条；核对默认/重置番茄、异常提示、重试及窄屏。
- `tsc --noEmit` 与 `node scripts/build-desktop.mjs` 后台构建通过，包含 Main、preload、Core 和 Renderer。未打开可见 Windows 客户端，未连接正式账号或改正式数据。

## 影响与后续

新增 RPC 方法供浏览器和 Windows 客户端共用。既有 `publish.history` 和 `day` 行为保留；旧查询不需要数据迁移。CSV 目前在 Core 一次组装并经 IPC 作为字符串返回；现有规模和 55 条实际下载已验证，十万级以上历史的内存与耗时尚未压力测试。若规模增长，可把该导出改为受控文件流式写入。可见 Windows 原生下载保存行为及安装包仍待新版验收。

回退时仅撤销上述文件中本轮日期范围、导出 API 和 UI 相关差异及专项测试；不需修改 SQLite 或作品数据。
