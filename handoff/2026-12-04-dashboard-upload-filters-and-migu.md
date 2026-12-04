# 数据看板上传记录筛选与咪咕统计

## 实现

- `src/renderer/components/PublicationHistory.tsx` 初始化和清空筛选时选择番茄音乐。账号选项来自账号管理配置，按发布平台筛选。切换平台时清空前一个平台的账号和作品 ID。番茄显示作品 ID 查询项和结果列，选择咪咕时仅显示歌曲、发布平台和北京时间上传时间三列。`src/renderer/publication-history.css` 调整咪咕三列表的最小宽度。
- `src/shared/publication-history.ts` 和 `src/core/publication-history.ts` 接收账号 ID 和番茄官方作品 ID，在排序分页前组合过滤，保留完整字符串的精确匹配。番茄沿用原来浏览器及计划回执合并规则，其他发布平台也可用本地账号 ID 过滤。
- `src/main/migu/publication.ts` 在官网逐首结果已确认后，将当前批次的成功歌名和确认时间交给 Core 持久化。`src/main/bootstrap.ts`、`src/core/index.ts`、`src/core/migu-publication-history.ts` 和 `src/core/database.ts` 负责内部调用、幂等写入、旧批次兼容及查询缓存失效。手动和计划发布共用这条记录链路。数据写入现有设置库，无需迁移表结构。
- 仍在本地的旧咪咕批次可按已确认的歌名查到，旧时间优先用批次结束时间，缺少结束时间时用开始时间。批次状态已覆盖或清理的早期结果没有可供读取的逐首回执。旧文件和新记录的同一批次只统计一次。

## 验证

- `tests/publication-history.test.mjs` 验证番茄默认平台、长作品 ID 精确匹配、账号与其他条件组合、咪咕三列及旧批次去重。`tests/migu-publication.test.mjs` 验证投稿确认后累计记录且不统计被拒歌曲。连同 `tests/migu-plan-directory-publisher.test.mjs` 共 36 项通过，包含实际无头浏览器与模拟批次。
- TypeScript 检查和浏览器后台构建通过。两端共用查询和渲染代码。未操作正式数据、真实平台或可见的 Windows 客户端。本机缺少正式桌面版本指针，桌面交付待验收。

## 回退

回退上面列出的源码改动和对应测试，重新构建现有浏览器入口。保留 `migu-upload-history:` 下已保存的记录及原批次状态文件。
