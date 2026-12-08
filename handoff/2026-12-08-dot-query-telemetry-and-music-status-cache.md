# 性能治理续轮：DOT 批读观测与音乐任务状态缓存

日期：2026-12-08。范围：RF-032，全平台性能治理。此轮只用隔离合成数据和无头页面，未操作正式作品库、账号或桌面入口。

## 原因与改动

- DOT 活动文件桥已经按请求集合批读运行状态，但 SQL 直接写在桥内，没有进入 Repository 的查询耗时统计。本轮把批读封装为 `planDotRunSettingsByIds`，按 SQLite 主键映射，逐行解析并容忍一条旧运行 JSON 损坏，记录 SQL、JSON 与行数。批量查询异常时保留原逐条兼容回退。涉及 `src/core/database.ts`、`src/core/inbox/plan-dot-bridge.ts`、`tests/performance/plan-dot-active-bridge.test.mjs`。
- 平台管理页同时挂载谱乐和苏诺面板。此前即使面板关闭，两张卡也每 1.2 秒读取状态；Main 每次枚举、stat 并排序全部历史任务文件。Renderer 现将关闭空闲巡检调至 5 秒，面板展开或有活动任务时保持 1.2 秒；隐藏页暂停，展开和恢复可见立即强制核对。Main 缓存最近 20 条状态，目录变化或内部持久化会更新/失效，外部原位改写最多 30 秒再核对，活动任务取内存最新状态；完整执行记录仍按需读取全量。涉及 `src/renderer/components/PuleBrowserGeneration.tsx`、`src/shared/pule-browser.ts`、`src/main/bootstrap.ts`、`src/main/pule-browser.ts`、`tests/performance/pule-status-poll-scope.test.mjs`、`tests/performance/pule-status-history.test.mjs`。
- 两个平台共用协议和组件，Browser 与 Windows 客户端通过相同的 Renderer 状态逻辑、Main 方法和共享 schema。`status` 仅新增可选 `force`，旧 `{}` 调用兼容。

## 验证

- DOT 专项 5/5、既有 DOT 回归 36/36 通过；1,000 和 10,000 条请求分别零次运行点查、一次批读，旧损坏行和主键/JSON ID 不一致语义通过。
- 音乐状态三个新专项 3/3、合并 DOT 八项 8/8 通过。隔离 10,000 条历史、连续 30 次状态调用约 200ms，历史文件 stat 10,000 次；旧版约 6,416ms、300,000 次。前端关闭卡片 3.7 秒窗口内谱乐/苏诺状态请求各由 4 次变 1 次；5 秒巡检、展开/恢复立即核对、活动 1.2 秒和隐藏暂停由无头用例覆盖。
- Main 专项另覆盖外部新增、原位改写的 `force=true`、30 秒重扫、重启、完整历史及活动任务覆盖。既有谱乐历史定向用例 1/1 通过；整份旧 `tests/pule-browser.test.mjs` 为 61/73，首个失败定向复现为封面复用路径使 `coverAttempts` 实际仅 A、旧断言期望 A/B，位于本轮未改的封面生成逻辑；其他失败包含 CRLF 文本和旧字段断言，因此未将旧整份测试算作通过。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false`、隔离 Desktop Main/preload/Core/Renderer 构建、10 倍 Browser HTTP 和隐藏 Electron 完整旅程通过。报告在源码同级的 `rainfall-studio-build/performance-20261208-dot-pule-status/`，两端各有 JSON 报告且 `passed=true`。隐藏 Electron 使用临时库、`windowVisible=false`；这不等于可见桌面验收。

## 边界与后续

- DOT v2 外部协议要求投影保留全部历史请求和关联，10,000 条大清单仍可能触及 8 MiB 上限；安全扩容需要生产者和消费者共同升级分页协议，不能在本端直接截断历史。
- 本阶段发现谱乐/苏诺执行记录弹窗仍全量读取与渲染；后续已在 `2026-12-08-pule-history-pagination.md` 完成分页。外部原位改写文件在面板关闭且未强制核对时最多 30 秒可见；面板展开与页面恢复会立即强制核对。当前用户的已验收桌面指针缺失，正式库、可见 Windows 客户端、真实账号和托管 GitHub Actions 尚未验证。
- 回退方式：撤回上述 DOT Repository/桥封装及状态缓存/轮询/`force` 协议改动，并移除两个新性能用例；保留旧业务记录和作品文件。更改前须在共享工作树核对其他未提交改动，不能整体重置。
