# 谱乐与苏诺执行记录分页

日期：2026-12-08。范围：RF-032 性能治理。此前打开执行记录会枚举、stat、解析、通过 IPC 传输并渲染全部历史 JSON；历史增长会拖慢平台管理页。

## 改动

- `src/main/pule-browser.ts` 新增 50 条一页的 `historyPage`。首次读取仍需按现有 mtime 顺序 stat 历史文件，但只解析第一页；后续游标复用最多 4 份、5 分钟有效的排序快照。mtime 相同保留原 readdir 顺序，损坏文件在所属页明确报错。运行中任务可用最新内存状态覆盖。原 `history()` 全量接口保持兼容。
- `src/shared/pule-browser.ts` 与 `src/main/bootstrap.ts` 增加谱乐、苏诺共用的可选游标 schema 和 Main 路由。Browser 与 Windows 客户端使用同一协议和业务组件。
- `src/renderer/components/PuleBrowserGeneration.tsx` 的执行记录弹窗首次只显示 50 条，按需“加载更多”；同一时刻重复点击合并，实时活动任务按 ID 去重，刷新重新从第一页读取，游标过期时重新读取第一页。
- `tests/performance/pule-history-page.test.mjs` 和 `tests/performance/pule-history-page-ui.test.mjs` 覆盖 10k 分页、坏页/过期游标、50→更多、实时覆盖与刷新。`tests/platform-management-ui.test.mjs` 的历史 mock 改为分页协议。

## 验证

- 10,000 条隔离历史：首/次页约 207/7ms；前两页合计 stat 10,000 文件、读取 JSON 100 条。旧全量接口、坏页失败和快照过期专项通过。
- 新分页 UI 专项 1/1、Main 分页专项 2/2；与本轮 DOT 和状态缓存最终合并定向运行 11/11。TypeScript、隔离 Desktop Main/preload/Core/Renderer 构建、10 倍 Browser HTTP 与隐藏 Electron 完整旅程通过，均零失败；独立 QA 复核通过。报告位于源码同级 `rainfall-studio-build/performance-20261208-pule-history-final/`。Browser 计划/任务首访 391.1/352.8ms、隐藏 Electron 计划/任务 P95 390.0/355.9ms；这些是无头/隐藏隔离样本，不是可见桌面首帧。
- `tests/platform-management-ui.test.mjs` 整份测试在到达分页断言前，被既有“平台数 6”预期与当前包含咪咕的 7 平台拦住；本次入口另有独立真实组件无头用例验证。旧谱乐浏览器整份测试 61/73 的差异在相邻交接另记。

## 边界与回退

- 第一页仍扫描目录文件元数据，规模进一步增长时需要建立持久索引；固定快照建立后新增历史可由刷新或重开弹窗纳入。单快照最多保留 5 分钟，过期自动从第一页重新读取。
- 当前用户的 `verified-desktop.json` 缺失，未读正式库、未打开可见客户端或真实账号；托管 GitHub Actions 仍未验证。
- 回退时撤销上述 `.historyPage` 路由、协议、Main/Renderer 和两个分页专项，恢复弹窗原 `.history` 调用；保留所有历史文件和作品数据。共享工作树有其他未提交变更，不能整体 reset。
