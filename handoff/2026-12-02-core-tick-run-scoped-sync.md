# Core tick 改为 run-scoped 同步

日期：2026-12-02  
项目：Rainfall Studio  
状态：实现与隔离验证完成；整体性能治理继续

## 根因

10 倍隔离 Electron 旅程使用 10,000 条合成计划、10,000 条任务与 30,000 条跨平台发布回执。优化前 Core tick P95/P99 为 238.3/262.9ms；`planCenter` 阶段 P95 为 220.5ms。`tickPlanCenter` 每秒在主处理后分别调用 Plan Publication、Fanqie 和 Workflow Publication 同步；三条路径都会再调用 `PlanCenterService.list()`，全量解析历史 runs/items/stages。Fanqie 和 Workflow 路径还对每个 run 重复过滤 item/stage 数组。

## 实施

- `PlanCenterService.synchronizationSnapshot(runIds)` 通过现有索引按显式 run ID 重读 run/item/stage，不扫描 plan 定义和终态历史。
- Core tick 在本轮歌曲/阶段推进后，以 scheduler 选出的 run ID 集合重读最新状态。若 run 在这轮刚完成或停止，仍会包含在收尾快照中。
- `syncPlanPublications`、`syncPlanFanqie`、`syncWorkflowPublications` 接受可选的 run-scoped snapshot。tick 传入该快照；原有显式全量调用不传参数，保留既有语义。
- 三个同步路径将逐 run/items 重复过滤改为 run→items 分组；Fanqie/workflow 的 materials-ready 检查改用 item ID 集合。
- 有 scope 时，Plan Publication 只返回这些 run 的链接，避免本地 tick 为未使用的返回值扫描完整链接前缀。
- 新增 10,000 条历史 run 的性能夹具，拒绝计划、run、item、stage 全前缀读取；新增 Plan Publication scope 回归，禁止 scoped 调用回退到全量 `list()`。

## 验证

- 原始 Electron 合成报告：`../rainfall-studio-build/performance-core-tick-20261202/electron-task-page-10x-diagnostic.json`。
- 优化后的 Electron 10x 合成报告：`../rainfall-studio-build/performance-core-tick-scoped-20261202/electron-core-tick-scoped-10x.json`。
- 同一 10x 夹具的 Core tick P95/P99 从 238.3/262.9ms 降至 28.5/44.9ms，分别约改善 88%/83%；67 个 tick 中错误为 0，没有产生 ≥100ms 的 tick 慢阶段样本，Core tick 绝对预算通过。
- 全部性能测试：59 项，58 通过、1 项因 Windows 主机策略禁止创建文件 symlink 跳过，0 失败。
- Plan Publication 集成：19/19 通过。
- `node node_modules/typescript/bin/tsc --noEmit --pretty false` 通过。
- 隔离 Desktop build 通过，产物位于 `../rainfall-studio-build/performance-core-tick-scoped-20261202/desktop`。
- Electron 完整 journey 未全绿：`publish.history` 冷 bridge 1,331.2ms，超过当前 1,000ms 绝对门槛。其他 Main/Core RPC 和 tick 门槛通过。隐藏窗口的页面点击/渲染耗时受 frame throttling 影响，不作为可视交互结论。

## 影响与边界

- 只改本地读取范围和聚合方式，不改 SQLite schema、作品/任务记录、调度顺序、发布/上传行为或外部请求。
- 没有读取或写入正式作品库、真实账号/配置或用户数据目录。当前 `%LOCALAPPDATA%\RainfallStudioLauncher\verified-desktop.json` 不存在，因此没有切换桌面入口或运行客户端。
- 未运行可视 Browser/Electron 验收，也未触发 GitHub Actions。对真实 dataRoot、不同真实历史分布和用户可见延迟的结论仍待合规验收。
- 冷发布历史瓶颈属于后续独立工作；不要通过放宽其门槛来标记本轮全流程通过。

## 回退

若线上出现链接状态未刷新的回归，可先将 tick 末尾三处同步调用改回无 snapshot 的全量兼容路径，保留 `synchronizationSnapshot` API 供进一步定位。若需整体回退，再移除 `PlanCenterService.synchronizationSnapshot` 和三处可选参数/映射逻辑，并撤下本 handoff 对应性能断言。此次没有数据迁移，不需要对用户数据库做回滚。

## 后续

继续拆解 30,000 回执下冷 `publish.history` 1,331.2ms 的 Renderer→preload→Main→Core 路径，重点核对 cold file-history scan、source merge、sorting/page costs；使用同口径 10x Electron 数据验证，保留全跨平台来源和去重语义。之后再进行 GitHub CI 与有授权的 Windows 可视客户端验收。
