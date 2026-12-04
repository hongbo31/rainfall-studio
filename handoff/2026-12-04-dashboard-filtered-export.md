# 数据看板查询结果导出

## 使用方式

在「数据看板 → 歌曲上传记录」设置查询条件后，点击「导出查询结果」，下载 `歌曲上传记录-日期.xlsx`。文件包含点击时筛选条件命中的所有记录，顺序与看板一致。番茄作品 ID 按文本保存，咪咕结果保留歌曲、发布平台和北京时间上传时间三列。

## 实现与影响

- `src/renderer/components/PublicationHistory.tsx` 增加导出入口，并在筛选加载、空结果或已有导出请求时禁用按钮。浏览器版与 Windows 客户端均使用浏览器下载机制。
- `src/shared/publication-history.ts` 和 `src/shared/schemas.ts` 增加无分页的导出查询结构。`src/core/publication-history.ts` 复用列表的来源、查询条件、排序和结果投影。导出读取一次完整匹配结果，列表继续按页读取。
- `src/core/publication-history-export.ts` 使用现有 ZIP 写入器生成 Excel 工作簿。文本输入按内联字符串写入，包括长数字 ID 和形似公式的歌名。[Excel 内联字符串格式](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.spreadsheet.cell)
- `src/core/studio.ts` 与 `src/core/index.ts` 接入共享查询。`src/main/bootstrap.ts` 校验请求期间的工作区，`src/shared/offline-acceptance.ts` 允许隔离环境验证本地导出。无需修改数据库结构。

## 验证与回退

- 20 项看板、作品 ID 和相关性能回归通过。专项覆盖 123 条记录中筛出 100 条时全量导出、咪咕三列、空结果及 Browser HTTP 无头下载。
- Windows 隐藏 Electron 实测从第 2 页下载。用独立的 XLSX 读取器核对 55 条匹配结果、列名、19 位作品 ID 的文本类型及形似公式的歌名。TypeScript、差异检查及浏览器后台构建通过，并核对了候选源码哈希。
- 正式作品库及 Windows 可见窗口未验收。本机缺少正式桌面版本指针，原桌面入口保留。
- 回退时移除上述导出按钮、接口及工作簿生成代码，再使用同一预览入口构建。已下载文件可独立使用。
