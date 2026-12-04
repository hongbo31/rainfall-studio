# Plan Album 按 run 与账号读取（2026-12-02）

## 原因

计划专辑操作面板每 4 秒调用一次 `planAlbums.status`，以前会读取并解析全部目录、绑定和操作历史，再由 Renderer 筛选当前 run。`planAlbums.catalog` 也会扫描该前缀下账号所有旧目录快照。内部按 operation ID 查找时同样通过完整状态读取定位。随着执行历史增长，这些交互读会随历史条数线性变慢。

## 改动

- `planAlbums.status` 接受可选 `runId`。旧 `{}` 请求仍返回完整三类历史；专辑操作面板传入当前 run ID，只返回该 run 的绑定和操作，并略过面板不使用的目录集合。
- 新增 settings 部分索引：operation 按 run/state、binding 按创建 run 和 plan/family/selection/account、catalog 按 platform/account/account fingerprint。
- `PlanAlbumService.catalog()` 改为取当前精确账号身份的最新快照；`bindingForRun()` 和 append 回执兼容路径使用选择键索引；恢复扫描只读取 `dispatching` 操作。
- 内部 operation 上下文/append 处理按主键读取 operation，不再扫描状态集合。
- 隔离 Electron journey 增加 `planAlbums.status` preload→Main→Core 读取探针，每次验证 1 个当前 run 绑定/operation；每类数据另放 10,000 条无关 operation 与 binding，连续采样 30 次。
- 离线验收 RPC 白名单只为只读 `planAlbums.status` 开放该入口，写操作仍被拒绝；Electron 报告和比较器新增桥接预算及 Main/Core per-method 观测。旧基线缺探针或 fixture 不同，只对新探针和受影响的聚合指标执行候选绝对门禁。
- 大 settings 表的新索引遵循既有后台索引迁移策略。索引尚未就绪时保留兼容读取行为；迁移完成后使用定向索引。

## 涉及文件

- `src/core/database.ts`
- `src/core/plan-albums.ts`
- `src/core/plan-albums-integration.ts`
- `src/shared/plan-albums.ts`
- `src/shared/schemas.ts`
- `src/renderer/components/PlanAlbumOperations.tsx`
- `tests/plan-albums.test.mjs`
- `src/shared/offline-acceptance.ts`
- `scripts/performance/benchmark-electron-journey.mjs`
- `scripts/performance/compare-electron-journey.mjs`
- `tests/offline-acceptance.test.cjs`
- `tests/performance/electron-journey-gate.test.mjs`
- `scripts/performance/README.md`
- `handoff/PROJECT-HANDOFF.md`
- `docs/project/board.md`
- `docs/superpowers/plans/2026-11-30-platform-performance-governance.md`

## 验证

- Plan Album 定向测试 18/18 通过；operation、binding、catalog 每类历史放入 10,000 条无关记录（共 30,000 条），验证 scoped status 只返回当前 run 数据，并用 `EXPLAIN QUERY PLAN` 确认查询命中指定索引。30 次 status + catalog 组合读取 P95 为 0.19ms，SQLite 门禁为 50ms。
- Electron IPC 门禁 15/15、离线验收白名单 3/3 通过；隐藏 Electron 10x 全链路通过，含 10,000 条无关 operation 与 binding、30 次状态读取。Bridge P95 1.2ms，Main/Core RPC P95 0.7/0.5ms，Core 数据库 P95 0.2ms；桥接/Main/Core 预算分别为 100/500/300ms。每次状态响应只有当前 run 的 1 个 binding、1 个 operation 和 0 个 catalog。
- 与旧 10x Electron 报告兼容比较时，15 个已有可比指标通过；因旧报告没有 Plan Album 探针，比较器标记 baseline 不完整，只对新探针执行候选绝对预算，没有伪造新探针的相对提升。报告与比较结果在 `../rainfall-studio-build/performance-governance-final-20261202/electron-plan-album-status-10x-20261202.json` 与 `electron-plan-album-status-comparison-20261202.json`。
- 当前源码 Desktop Main/preload/Core/Renderer 隔离构建通过，输出位于 `../rainfall-studio-build/performance-governance-final-20261202/desktop-plan-album-status-direct`。通过直接执行构建脚本完成；pnpm wrapper 因依赖 build-script approval policy 在运行应用脚本前终止。
- 全程使用临时离线数据根；报告确认没有生产数据、外部网络或可见窗口。未运行可见桌面、真实 dataRoot 或 GitHub Actions；隐藏 Electron 页面点击/帧时延受节流影响，不作为可视 UX 结论。

## 影响与边界

查询仍返回同一 run 的全部操作和绑定，所以行为语义不变；无 `runId` 的旧状态 API 也保持完整列表。首次创建的新索引可能在大 settings 表上异步构建，期间冷查询性能仍受兼容扫描路径影响。索引会增加少量 SQLite 空间和一次性后台 I/O。

新增 offline-acceptance 白名单仅允许 `planAlbums.status` 只读入口，专辑写操作仍被拒绝。Electron fixture 使用 schema 有效的离线合成记录，不依赖联网账号。

## 回退

恢复 `PlanAlbumOperations.tsx` 的无参数 status 调用，以及 `plan-albums.ts`/`plan-albums-integration.ts` 原有完整状态扫描；删除 `database.ts` 中四个 scoped 查询方法和对应五个索引定义，并将 shared schema 恢复为无参 status。无需修改或删除任何用户数据；不要清理当前数据库、作品、目录快照或执行记录。
