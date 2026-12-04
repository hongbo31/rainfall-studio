# 发布历史冷读异步化与有界分页（2026-12-02）

## 结论

此前 10 倍隔离 Electron 旅程在默认全平台查询下，首个 `publish.history` 请求超过 1 秒；同一旅程的阶段追踪显示番茄上传回执目录读取占绝大多数时间，旧实现同步逐文件 `lstat`/读取会阻塞 Core utility process。聚合命中多条记录后，默认未过滤分页还会对全部结果排序，即使 Renderer 只展示 50 条。

番茄目录扫描现在使用有界 16 并发的异步文件 I/O，并将并发冷读合并为单次目录加载。读取缓存使用单次调用作用域的文件使用集合，避免并发历史查询互相覆盖缓存失效状态。目录级快照继续用目录版本指纹判断变化，并每 30 秒重新验证；真实路径约束和回执 schema 检查保留。默认无 prompt-engine 过滤时，读取仍精确统计匹配总数，但仅用有界 top-K 结构保存所需的最新分页结果；过滤查询保持全候选精确计数和原语义。

## 文件和影响

- `src/core/fanqie-publication-history.ts`：目录枚举、文件 stat/read 改为异步；最多 16 个文件并发；同目录的同版本冷扫描合并；缓存命中与失效跟踪按调用隔离；30 秒周期复验和路径/schema 防护保留。
- `src/core/publication-history.ts`：历史读取改为 async；默认未按 prompt engine 筛选时只保留请求页所需的 top-K 最新记录并仍返回精确 `total`。指定 prompt engine 时仍解析全部必要候选，确保计数兼容。
- `tests/publication-history.test.mjs`：增加 async 查询、跨页顺序/总数和汽水正式标题不触发冗余作品点查的兼容断言。
- `tests/performance/publication-history-fanqie-filesystem.test.mjs`：增加两个并发冷读只扫描一次目录/读取一次文件集的断言。
- `scripts/performance/benchmark-electron-journey.mjs` 与 `tests/performance/electron-health-summary.test.mjs`：输出首次 Core history trace 和分阶段 max 值，便于下一次归因。
- `src/core/plan-center-reads.ts` 与 `src/core/plan-center-integration.ts`：为 Plan Center dashboard 固定阶段增加脱敏计时，拆分定义读取、运行读取、阻塞活动读取和组装，不记录计划正文。

## 验证证据

- `tsc --noEmit --pretty false` 通过；新增 dashboard telemetry 后的隔离 Desktop build 成功：`../rainfall-studio-build/performance-governance-final-20261202/desktop`。
- `plan-center.test.mjs` 全套 31 项：29 通过、2 失败。失败分别是 scheduled occurrence 返回字段断言与 restart reconciliation 仍要求核对；它们没有经过 clean-base 对照，不能归结为既有问题。新增 telemetry 对应的 `scheduler snapshots scope history reads to active plan runs` 定向用例通过。
- 修改 telemetry 前的完整性能套件为 59 项、58 通过、1 项因 Windows symlink 策略跳过；加入 dashboard 计时后的完整复跑为 59 项、57 通过、1 项 symlink 策略跳过、1 项时间门禁失败（缓存历史热读 P95 50.76ms，限值 50ms）。随后单独复跑该文件系统用例通过：冷读 261.73ms、热读 P95 19.40ms、30 秒重验 64.86ms。没有因单次超预算放宽门槛。
- 隔离 Desktop build 未触碰已安装版或正式 library；历史代码也保有一次完整性能套件通过结果，见下列 10x 报告。
- 两次完整、隐藏 Electron 的 10 倍合成旅程都通过。每次使用 10,000 计划、10,000 任务和 30,000 条发布回执（番茄/汽水/腾讯各 10,000），Renderer → preload → Main → Core 调用，临时数据根，无真实作品库、无外网：

| 指标 | 首次 | 重复 | 门槛 |
| --- | ---: | ---: | ---: |
| 发布历史冷读 bridge | 891.9ms | 871.9ms | 1,000ms |
| 发布历史热读 bridge P95 | 248.8ms | 222.2ms | 250ms |
| Main `publish.history` P95 | 386.5ms | 371.0ms | 500ms |
| Core `publish.history` P95 | 221.0ms | 216.1ms | 300ms |
| Core tick P95 | 27.0ms | 27.2ms | 50ms |
| 默认筛选/排序阶段 max | 7.9ms | 6.5ms | 结果页只需 50 条 |

番茄首次冷读文件 read 的观测 max 分别为 708.7/684.2ms；此阶段是剩余冷路径的主要成本。报告：`../rainfall-studio-build/performance-governance-final-20261202/electron-publication-history-10x.json` 和 `electron-publication-history-10x-repeat.json`。

额外加入 dashboard 阶段观测后，两次 10x Electron 全旅程受 Core history 排队/冷读影响而未通过总门槛，报告保留在 `electron-plan-center-phases-10x.json` 与 `electron-plan-center-phases-10x-repeat.json`，不可当作通过报告或新基线。阶段拆分在两次报告中一致：Plan Center 定义读取 P95 159.2/140.1ms，最新/活动 run 查询 11.2/10.8ms；阻塞检查与组装未达到 5ms 采样阈值。dashboard Core RPC P95 212.1/193.9ms，DB SQL 43.2/41.5ms、JSON 30.1/31.9ms、未归入 DB 的总计 143/128.6ms。全旅程失败项包括 history cold 1,269.8/1,226.3ms、warm P95 746.5/779.2ms、Core 总 RPC P95 423.4/420.5ms 以及 Core tick P95 51.8/51.9ms；其中 `publish.history` 记录了 370.1/388.2ms 排队等待。它说明该负载下 history 争用重新出现；其触发因素尚未与并发 tick/其他进程影响分离。

## 限制和未验证事项

- Electron 窗口为隐藏窗口；IPC/Core/数据库和合成文件旅程有效，但 renderer 点击/帧时间不能代表可视客户端。
- 冷读仅证明当前机器上的合成 10k 番茄 receipt 首次扫描低于 1 秒。若缓存未命中且文件系统/磁盘负载更高，仍可能接近门槛；不得用热缓存值代替冷读验收。
- dashboard 阶段证明 10k 行计划定义扫描/校验本身需要约 140–159ms；当前页面仍由全量 dashboard 接口在 4 秒刷新周期内返回计划数据。还没有改分页/API 语义，下一步应先在保持搜索、排序、详情及编辑行为兼容的前提下，设计按页读取，或继续查明定义读取中 SQL/JSON/校验各自成本。
- 加计时后的全旅程两次都未过门槛，且完整性能套件有一次 0.76ms 的边缘失败；必须以受控负载再做 paired candidate 跑分，不把较早两次通过值当作加计时后的持续稳定性证明。
- 已知文件的原位改写在 30 秒复验窗口内可暂时读到缓存版本。目录增删/原子替换仍通过目录 fingerprint 立即失效；30 秒原位改写边界和既有缓存行为保持不变。
- GitHub Actions 实际运行、真实 verified desktop dataRoot、可视 Electron/Browser 验收未做；未读写正式作品库或当前安装版。

## 回退

本轮没有 schema 迁移或正式数据变更。若异步文件扫描出现兼容问题，可逐步恢复 `fanqie-publication-history.ts` 的旧同步扫描实现，再恢复 `publication-history.ts` 全量排序；Plan Center 新增的计时调用可移除而不改读取语义。性能旅程、分阶段诊断、测试和文档可保留作回归门禁。回退文件扫描会重新引入 Core 线程阻塞风险，应以同一 10 倍合成 Electron 旅程确认影响。
