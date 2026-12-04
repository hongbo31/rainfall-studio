# 移除数据看板 CSV 指标报表

2026-12-01

## 改动原因

用户要求删除数据看板的“CSV 指标报表”模块，并确认后台 CSV 导入和查询功能也一并移除，已有数据保留。

## 改动内容

- 数据看板现在只显示“歌曲上传记录”。删除 CSV 报表、筛选汇总、指标明细和导入格式说明。
- 移除 `metrics.read` RPC、CSV 报表导入处理、主进程的 `report` 文件选择角色、离线 RPC 白名单和查询调度注册。
- 移除 CSV 解析器及其直接依赖。
- 保留 SQLite `metrics` 表、唯一索引和既有数据；没有执行删除、清空或迁移。歌曲上传记录查询与筛选不变。
- 浏览器和 Windows 共用这套 Renderer/Core 代码；没有启动或更新任何客户端。

## 涉及文件

- `src/renderer/pages/Insights.tsx`、`src/renderer/insights-summary.ts`、`src/renderer/publication-history.css`
- `src/core/studio.ts`、`src/core/index.ts`、`src/main/bootstrap.ts`
- `src/shared/schemas.ts`、`src/shared/offline-acceptance.ts`、`src/renderer/query-scheduler.ts`
- `package.json`、`package-lock.json`
- `handoff/PROJECT-HANDOFF.md`

## 验证与未验证范围

- `.\node_modules\.bin\tsc.cmd --noEmit --pretty false`：通过，退出码 0。
- 全仓搜索确认没有剩余 CSV 报表 UI、`metrics.read`、`importReport`、CSV 解析器或 `csv_import` capability 注册。只有核心导入路由保留对旧 `report` 角色的明确拒绝，避免旧调用退回通用文件导入。
- 数据库表和索引声明仍在 `src/core/database.ts`；本轮没有连接真实库检查或改写数据。
- 未运行测试、构建、浏览器/Electron 页面验收或桌面验收；不据此宣称运行界面已验收。

## 回退方法

若需要恢复 CSV 指标报表，按本文件涉及范围恢复组件与样式、Renderer 查询和导入入口、Core RPC/解析逻辑、共享校验和 CSV 依赖，再运行相应验证。数据库中保留的历史指标行可供恢复后的功能继续读取；无须恢复或导入旧数据。
