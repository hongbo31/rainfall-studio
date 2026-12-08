# 任务中心搜索响应（2026-12-08）

## 原因与修改

十倍合成数据的任务中心查询接口 P95 只有数毫秒，但搜索结果仍需约 300ms 才出现。`src/renderer/pages/PublishCenter.tsx` 过去对每次输入固定等待 250ms 再更新查询条件；现在非空输入等待 120ms，清空搜索立即提交。`useCenterQuery` 按查询 key 取消旧读取并只显示当前 key 的结果，保留这一机制。浏览器和 Windows 客户端共用该 React 页面与 Core 分页 API，数据格式未变。

`scripts/performance/README.md` 更新测量口径；项目台账、治理方案和项目交接同步记录。未改 Core、数据库、生产任务或作品。

## 验证

- 全仓 TypeScript 与隔离 Desktop 构建通过。
- 以前一轮同源构建的 UI 作为 250ms 基线，以本轮 UI 作为候选，十倍 Chromium Renderer 旅程各执行一次。30 个不同标题搜索的 P95 为 284.1→151.2ms，结果恢复到未过滤列表；七项相对比较通过。候选报告 `../rainfall-studio-build/performance-task-search-20261208/renderer-10x.json`，基线及比较文件同目录。
- 新构建的十倍 Browser HTTP 与隐藏 Electron 旅程均通过，0 项失败。隐藏 Electron 的任务中心单次搜索 323.5→211.5ms，两次来自先后隔离运行，不能当作严格配对 P95。报告同目录 `browser-10x.json`、`electron-10x.json`。

## 未验与回退

合成数据不代表正式作品库、可见 Windows 首帧或托管 GitHub CI；未打开在用客户端，也未修改桌面入口。实际网络慢时 120ms 可能发出更多中间查询，旧查询仍由现有 key/调度机制隔离。若正式场景出现请求拥塞，将 `PublishCenter.tsx` 的非空搜索延迟恢复为 250ms；不需要数据迁移。
