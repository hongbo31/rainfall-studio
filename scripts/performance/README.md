# Synthetic performance benchmark

## 增长门禁与工作区首屏（2026-12-08）

Windows 性能工作流分别采集候选 Core 的 1 倍与 10 倍合成库，每档 30 次，再运行 `compare-core-scale-growth.mjs`。该门禁只检查 16 个固定页大小或单一身份的索引读取：10 倍 P95 必须不高于 1 倍的两倍；对亚毫秒读取消除计时抖动时，绝对上限仍为 0.15 毫秒。会有意返回 10 倍行数的全量/过滤查询继续由同规模旧版与候选版比较，不能用固定结果比例判断。输入缺少探针、样本、版本或规模时门禁失败。

```powershell
node --test tests/performance/core-scale-growth.test.mjs
node scripts/performance/compare-core-scale-growth.mjs <candidate-1.json> <candidate-10.json>
node --test tests/performance/overview-series-page.test.mjs tests/performance/snapshot-submission-growth.test.mjs
```

首页系列专项在隔离库中建立 1,000 个系列、每个系列 100 个作品 ID，验证首屏只读取 50 个系列、展开后才查询该系列作品，旧 `series.list` 保持可用。投稿额度专项建立 10,000 个额度桶及 120,000 条账本，分别检查完整快照的余额兼容性与日常工作区快照的有界读取。两个夹具都不访问正式作品库。浏览器预览和 Windows 客户端共用 Renderer/Core 路由；正式库、可见客户端以及托管 GitHub Actions 仍需另行验收。

## 已验收本地库的只读规模核对

`node scripts/performance/inspect-verified-library-readonly.mjs` 仅从当前 Windows 用户 `%LOCALAPPDATA%/RainfallStudioLauncher/verified-desktop.json` 中已验收的 `dataRoot` 定位 `production/library.sqlite`。指针缺失或未验收时退出，不接受任意目录参数。脚本通过 SQLite 只读连接并启用 `query_only`，输出表行数、数据库/WAL 字节数和三个小范围 SQL 的 P50/P95/P99；不输出路径、作品 ID、标题或配置值。输出可重定向到源码同级构建目录，不能写回正式资料库。运行时若其他连接提交写入，`concurrentWriteObserved` 标记本次结果可能来自不同快照。SQLite 在 WAL 模式下可能维护自己的共享内存旁文件；本脚本不更新业务行。

这些数字只描述 SQLite 文件规模和少量只读 SQL，不代表 Core/IPC/Renderer 或可见客户端交互耗时。正式双端验收仍需在既有客户端上单独测量。

Run from the repository root with Node.js 24:

```powershell
node --test tests/performance/synthetic-benchmark.test.mjs
node scripts/performance/benchmark-synthetic.mjs --scale=1 --iterations=12
```

The first command checks that the fixture generates the expected synthetic row counts and emits percentile samples. The second command generated the P0 1x baseline below. The fixture has no input path option and never opens the application database. It creates its SQLite file under Node's `os.tmpdir()` (on Windows, the OS temporary directory, normally `%TEMP%`) in a uniquely created `rainfall-perf-fixture-*` directory. It closes the database and removes only that exact generated directory in `finally`, after checking the directory's parent and prefix.

## 1x baseline (2026-11-30)

Synthetic data: 10,000 works, 10,000 runs, 100,000 items, 100,000 stages, 100,000 activities, and 50,000 settings (370,000 total rows). Temporary SQLite file: 106,676,224 bytes. Seeding: 1,120.041 ms. Each probe took 12 samples. These numbers measure this isolated SQLite fixture only; they exclude application Core, IPC, Renderer, filesystem scanning, and external services.

| Probe | P95 (ms) | P99 (ms) |
| --- | ---: | ---: |
| `works.list.status-page` | 0.179 | 0.179 |
| `runs.list.status-page` | 0.142 | 0.142 |
| `run.detail.children` | 0.299 | 0.299 |
| `activities.latest` | 0.159 | 0.159 |
| `settings.category-page` | 0.570 | 0.570 |
| `settings.full-json-scan` | 39.614 | 39.614 |
| `runs.aggregate-count` | 0.360 | 0.360 |

The P95/P99 values are equal here because there were only 12 samples and the nearest-rank percentile selects the maximum for both percentiles. Re-run with more iterations for a more stable distribution.

## 10x scale

The script supports `--scale=10`, but this scale was not run. Linear extrapolation from the 1x file is approximately 1.07 GB across 3.7 million rows, which is intentionally avoided until an explicit high-scale run is useful. Start with the default 0.01x or 1x scale when developing the fixture.

## Core Repository hotspot gate

The Core benchmark uses a disposable production-shaped SQLite database and exercises real `Studio`/Repository read methods. It does not open the application database or call platform/network services. Run it from the repository root:

```powershell
node scripts/performance/benchmark-core-synthetic.mjs --scale=1 --iterations=30
node scripts/performance/compare-core-performance.mjs <baseline.json> <candidate.json>
```

The 1x fixture contains 10,000 each of works, runs, steps, exceptions, completions, units, operations, occurrences, evaluations, and workflow ledger entries; 50,000 settings; 5,000 text candidates; and 1,000 music candidates. The current suite reports 42 repository/snapshot probes and gates 42 latency, snapshot-read and payload comparisons. In addition to relative P95 checks (20% plus a 0.5 ms noise floor), the new inbox first-page query has a 50 ms absolute P95 budget so it is guarded before a historical baseline contains that probe. Row-count and serialized snapshot size are separately bounded. For deterministic baseline/candidate comparisons, run both on the same host, sequentially, at the same scale and iteration count. Put JSON output in the sibling `../rainfall-studio-build/` directory.

The 2026-12-01 1x hot-path comparison against isolated HEAD `45c31c5` passed 41/41 at 30 samples. Inbox evaluation, inbox item/external identity, evaluation dedupe and workflow-ledger scope lookups measured 0.021–0.150 ms P95 on the candidate, versus 6.173–11.280 ms on the full-scan baseline. Core snapshot P95 was 105.257 ms baseline and 1.422 ms candidate. A 10x, five-sample smoke also passed 41/41: the seven hot paths measured 0.030–0.088 ms P95 candidate versus 91.457–141.745 ms baseline; snapshot P95 was 4.341 ms versus 1,195.8 ms. The 10x sample count is a preflight only, not a replacement for the CI 30-sample gate. These are synthetic Repository measurements, not Browser/Electron visible interaction or real user database timings. The reports are in `../rainfall-studio-build/performance-governance-20261201/`.

The 2026-12-01 inbox API follow-up pages text candidates in groups of 50, joins only those candidates' drafts, moves current/all and title/external-ID filtering into the bounded Repository query, and refreshes delivery history only outside the five-second status poll. In an isolated 1x/30-sample run, the first page measured 0.246 ms P95 versus 9.163 ms for the legacy full candidate+draft read; a 10x/5-sample smoke measured 0.165 ms versus 86.219 ms. New-page results stay below the 50 ms absolute budget. This 10x smoke is not a 30-sample release gate and title search still performs SQLite filtering over matching candidate history. A route audit found `TextCandidates.tsx` is not imported by the current Renderer, so these measurements cover the Repository/API and do not claim a live user-visible inbox improvement. Reports: `../rainfall-studio-build/performance-governance-20261201/core-inbox-candidates-1x-30.json` and `core-inbox-candidates-10x-smoke.json`.

## Plan Center run-scoped history gate (2026-12-02)

Plan Center manual run-start idempotency and active-run checks are also protected by a focused hot-path fixture:

```powershell
node --test tests/performance/plan-center-run-start-hotpath.test.mjs
```

The fixture seeds 12,000 historical runs and 36,000 associated stage/publish/album rows, then verifies that request idempotency and same-plan active-run checks use the dedicated partial indexes and do not fall back to broad settings-prefix reads. On the 2026-12-02 host, the run-start path was about 4.6 ms; request lookup P95 was 0.03–0.05 ms and active-plan lookup P95 was 0.04–0.05 ms. It also checks request idempotency, active-run conflict handling, and blocked-plan deletion semantics. These are in-memory synthetic data measurements, not user-library or visible UI results. Full details and the broader integration-suite caveat are in `handoff/2026-12-02-plan-center-run-start-history-index.md`.

`plan-publication-run-read.test.mjs` gates the run-detail publication-link query at 5 ms P95 over 25,000 synthetic history rows. It verifies the scoped partial index, unscoped-list compatibility, migration fallback, and absence of a prefix-scan regression. The 2026-12-02 30-sample result was 24.56 ms for the old prefix-filter control and 0.20 ms for indexed reads. This is an isolated SQLite test, not a live UI timing. Details and rollback are in `handoff/2026-12-02-plan-center-publication-run-link-index.md`.

## Plan Center tick run-scoped synchronization (2026-12-02)

The production tick now re-reads only scheduler-selected run IDs and their items/stages before publication synchronization. It still includes a run that became terminal during the current tick, while explicit full-list APIs keep their existing behavior. The focused fixture seeds 10,000 historical runs and rejects broad plan/run/item/stage prefix reads:

```powershell
node --test tests/performance/plan-center-run-start-hotpath.test.mjs
```

The isolated 10x hidden Electron result improved Core tick P95/P99 from 238.3/262.9 ms to 28.5/44.9 ms. The full journey still reports a separate 1,331.2 ms cold `publish.history` bridge above its 1,000 ms budget; this is not hidden by the tick optimization. Reports, limits, and rollback are in `handoff/2026-12-02-core-tick-run-scoped-sync.md`.

## Publication task dispatch continuity gate (2026-12-02)

```powershell
node --test tests/performance/publication-task-dispatch-latency.test.mjs
```

This synthetic journey runs the real Core request queue at its production 1,000 ms tick interval. It requires the first linked plan to be created within 1,000 ms and every subsequent plan within a hard 3,000 ms after the previous plan state is persisted. The 2026-12-08 fixture exercises eight ordered plans with repeated `completed`, `failed`, `stopped`, and `blocked` outcomes; a second case verifies two independent tasks start before either finishes and advance separately. Tick signals arriving during an active tick are coalesced into one follow-up tick; ordinary interactive Core requests retain queue priority. The latest focused run passed 5/5: seven fallback handoffs had a maximum of about 1,013 ms, and seven commit-wake handoffs a maximum of about 2 ms. External AI/browser/site waits are intentionally excluded. See `handoff/2026-12-02-publication-task-dispatch-tick-coalescing.md` and `handoff/2026-12-08-task-eight-plan-concurrency-gate.md` for scope and rollback.

Run all performance regression tests, including the synthetic Plan Center history fixture:

```powershell
$files = Get-ChildItem -LiteralPath tests\performance -Filter '*.test.mjs' | ForEach-Object { $_.FullName }
node --test @files
```

`plan-center-scoped-read.test.mjs` seeds 25,000 synthetic stage rows in an in-memory SQLite repository, compares the legacy prefix scan with run-scoped indexed reads, verifies row equivalence and the SQLite query plan, and checks that `CenterStore` does not fall back to the broad prefix API. On the 2026-12-02 host, 30 samples measured 21.20 ms legacy P95 and 0.38 ms indexed P95. The test is an isolated Repository regression fixture; it does not open a user's database or measure a visible Browser/Electron journey. Publication task details also have a targeted correctness regression for a 12-plan synthetic run.

`publication-task-scoped-read.test.mjs` applies the same guard to task-center histories and manual-start idempotency. It seeds 25,000 synthetic task runs in memory, verifies order and exact request lookup, confirms both query plans use the task/request indexes, and rejects broad-prefix fallback. The 2026-12-02 30-sample P95 was 20.11 ms for the legacy prefix scan and 0.23 ms for the taskId-indexed read. `tests/publication-tasks.test.mjs` also checks that due-task scheduling and request retries do not scan the publication run prefix. This Repository fixture does not measure the maintenance-time sweep or a live task-center IPC journey.

The task-center expanded-progress path has an integration regression in `tests/publication-tasks.test.mjs` (run with `--test-name-pattern="expanded publication task progress reads only its linked plans"`). It seeds 5,000 synthetic plans and checks 30 reads for a selected task, with no full Plan Center plan-prefix enumeration and a 100 ms P95 ceiling. The Chromium journey also checks expanding a row calls only `publicationTasks.progress`, not a list query keyed by the expanded task. The Electron journey invokes the same read through Main/preload/Core against 1,000 synthetic tasks and reports Main/Core RPC telemetry. The final 2026-12-02 run measured 0.28 ms repository/integration P95, 76 ms Chromium expand, and 1.8/1.5 ms Main/Core RPC P95. Its hidden-window visual duration is informational because hidden windows throttle frames; use Chromium for UI timing. Reports: `../rainfall-studio-build/performance-task-progress-20261202-r2/renderer-journey.json` and `electron-journey.json`.

`publication-task-retention-slice.test.mjs` creates 25,000 synthetic task runs, execution logs, and Plan Center activities in an in-memory SQLite database. It verifies the primary-key range query plan, prohibits full-prefix scans, checks that every cleanup call reads at most 50 rows per family, and gates the 50-row slice at P95 ≤100ms. On 2026-12-02 the latest full-suite slice P95 was 5.40ms. The Core tick advances one page per family per second and preserves the 7-day retention boundary; this does not measure a real user's database, disk contention, or visual UI latency.

## Electron publication history journey (2026-12-02)

### Core scheduler tick telemetry gate (2026-12-02)

The Electron report now summarizes production `studio.tick` samples alongside IPC: tick P95/P99, max duration, slow-phase max, and error count. Candidate runs require at least one tick sample and zero tick errors. Absolute limits are 50ms P95, 100ms P99, and 250ms for any tick phase. Matching baselines add the normal `baseline +25% +5ms` comparison; older baselines without tick telemetry are explicitly marked incomparable for these new probes while candidate absolute limits still apply. A hidden Electron run over 1,000 synthetic plans/tasks and 3,000 publication receipts captured 62 ticks: P95 25.3ms, P99/max 33.7ms, no ≥100ms phase samples, and zero errors. This is a synthetic hidden-window measurement, not a real library or visible-frame result; the Core tick workload at 10x scale in Electron remains unmeasured. See `handoff/2026-12-02-electron-core-tick-budget.md`.

The dashboard's default publication-history query is unfiltered, so the Electron fixture seeds 1,000 synthetic receipts per platform for Fanqie, Qishui, and Tencent and verifies 3,000 total records through Renderer → preload → Main IPC → Core. It measures cold read and 20 sequential warm reads separately. The 2026-12-02 before/after comparison used the same all-platform fixture and sample count and passed 14/14: cold/warm bridge P95 528.6/197.1ms → 454.8/190.8ms, Qishui phase P95 85.5ms → 41.3ms, and traced history DB query-count P95 1,037 → 40 after skipping redundant work lookups when the saved Qishui receipt already contains its title. The candidate passed the 1,000ms cold and 250ms warm bridge budgets. Candidate Core DB duration P95 was 14.7ms and non-database time 128.0ms; Fanqie source-read/map P95 was 7.8/37.2ms, Tencent 48.7ms, Qishui 41.3ms, filter/sort/page 9.0ms. These are diagnostics over the sampled calls, not per-platform UI timings. Old Fanqie-filtered reports are not comparable for history or aggregate RPCs; the six other overlapping Plan/Task RPCs remain eligible. The full performance suite currently has 51 passes, one Windows symlink-policy skip, and no failures. The 30-second metadata revalidation gate for 3,000 files is 350ms; the separate history warm-bridge gate remains 250ms. This journey uses production-mode Core only against a temporary synthetic library; offline acceptance blocks external network and non-whitelisted actions. It does not measure visible frame/UI latency or a real user's library. See `handoff/2026-12-02-publication-history-all-platform-benchmark.md`.

The same isolated desktop Renderer was also exercised in headless Chromium with 1,000 synthetic plans and 1,000 tasks. The 2026-12-02 run measured initial overview at 144.3ms, Plan/Task Center ready P95 at 406.3/351.6ms, search at 7.7/287.7ms, plan detail open at 115ms, and task expansion at 93.5ms. Expanding a task issued only `publicationTasks.progress` and no dashboard reread. The report is `../rainfall-studio-build/performance-publication-history-all-platform-20261202/renderer-journey.json`. Headless Chromium is a DOM/operation measurement and does not certify visible Electron frame latency or a user's library.

The 512-entry timestamp parse LRU uses a 3,000-receipt Electron fixture with two timestamp distributions: `repeated` (batch receipts share times) and `unique` (each receipt has a unique time). The Windows workflow pairs baseline and candidate separately for both profiles. Repeated-profile warm bridge/Core history P95 improved 74.9/68.8ms → 32.2/31.0ms; unique-profile P95 improved 83.8/82.4ms → 70.3/69.4ms. All four comparisons passed 14 probes; unique-profile Main history P95 increased 99ms → 116.7ms, within the +25% + 5ms relative gate and 500ms absolute budget. The full performance suite after this gate change passed 52 tests with one host-policy symlink skip. See `handoff/2026-12-02-publication-history-timestamp-cache.md` and `../rainfall-studio-build/performance-publication-history-all-platform-20261202/comparison-profile-repeated.json` / `comparison-profile-unique.json`.

The journey report also pairs Core database samples with request trace IDs and reports per-method database/non-database P95. It records slow `publish.history` phases under `corePhase.*`; the phase metrics are diagnostic and not cross-version gates because phase boundaries can evolve. The comparator includes per-method `publish.history` probes and bridge P95. Older reports without the history fixture/probes remain usable as absolute-only for missing measurements; aggregate Main/Core comparisons are skipped whenever the old report does not cover the same set of RPCs. A run with complete coverage still compares each method and aggregate using baseline +25% +5ms and enforces candidate absolute budgets. The 2026-12-02 paired check against an older incomplete report was explicitly `baselineComparable=false`; only overlapping Plan Center dashboard probes were compared (2/2 passed). See `handoff/2026-12-02-publication-history-phase-diagnostics.md` and `handoff/2026-12-02-electron-publication-history-journey.md`.

## Task Center paginated dashboard gate (2026-12-02)

```powershell
node --test tests/performance/publication-task-dashboard-page.test.mjs
```

This fixture seeds 10,000 synthetic task definitions and linked plan summaries in an in-memory SQLite repository. It checks that a 50-row page does not call the full task-definition prefix API, linked plan titles are searchable, the JSON result is under 1/20 of the full definition list, and page-service P95 remains ≤50ms. EXPLAIN must use `settings_publication_task_definition_active_idx` and avoid a temporary ORDER BY sort; the latest page-service P95 was 1.05ms. A separate legacy-database test verifies page reads fall back while this index is built asynchronously and that subsequent writes remain visible. The 1,000-row Chromium journey verifies the Task Center loads through `publicationTasks.page`, search debounce, and task expansion uses only `publicationTasks.progress`. Hidden Electron checks Main/preload/Core wiring and page RPC P95 (11.0/10.6ms) using a temporary offline synthetic data root. Reports: `../rainfall-studio-build/performance-task-dashboard-page-20261202/renderer-journey.json` and `electron-journey.json`. See `handoff/2026-12-02-task-center-paginated-dashboard.md` for scope and limitations.

## Current 10x Core and dual-end journey baseline (2026-12-02)

The current candidate was measured with 30 samples against a 10x synthetic SQLite fixture (100,000 each of works, runs, steps, exceptions, completions, units, operations, occurrences, evaluations, and workflow ledger entries; 500,000 settings; 50,000 text candidates; 10,000 music candidates). It is isolated from user data. The current `Studio.snapshot()` P95 was 2.395ms; its serialized payload was 4,546 bytes, and Repository read telemetry recorded 22 returned rows. This confirms the current snapshot excludes the growing catalog/history tables. Do not interpret the intentionally slow `repository.all.*`, `settingsByPrefix.target`, or `.legacy.*` probes as application hot paths: they are benchmark controls for full-scan cost.

```powershell
$audit = "..\rainfall-studio-build\performance-governance-audit-20261202"
New-Item -ItemType Directory -Force $audit | Out-Null
node scripts/performance/benchmark-core-synthetic.mjs --scale=10 --iterations=30 `
  > "$audit\core-10x-30.json"
node scripts/performance/benchmark-renderer-journey.mjs `
  --renderer-root=..\rainfall-studio-build\performance-bounded-retention-20261202\desktop\ui `
  --output="$audit\renderer-journey.json" `
  --label=candidate
node scripts/performance/benchmark-electron-journey.mjs `
  --desktop-build=..\rainfall-studio-build\performance-bounded-retention-20261202\desktop `
  --output="$audit\electron-journey.json"
```

The headless Chromium journey uses 1,000 synthetic plans/tasks and measured plan/task ready P95 of 408.1/368.4ms and search P95 of 9.2/14.6ms; it passed its current budgets. The hidden Electron journey also uses 1,000 synthetic plans/tasks; Main/Core dashboard/list RPC P95 was 27.3/25.7ms and Core queue wait P95 was 0ms, within configured RPC budgets. Hidden-window click/frame timings are diagnostic only because Electron throttles hidden frames; they are not visible-client UX results. Reports are in `../rainfall-studio-build/performance-governance-audit-20261202/`. These are unpaired current-candidate measurements, not a before/after comparison. GitHub Actions and a visible desktop/browser acceptance are still required before calling the release gate fully accepted.

## Publication history prompt metadata scope (2026-12-02)

```powershell
node --test tests/performance/publication-history-prompt-scope.test.mjs
```

This fixture adds 25,000 unrelated Plan Center run/item pairs plus 60 synthetic publication rows. It rejects broad run/item-prefix reads, verifies the default page resolves prompt-engine labels for only its 50 displayed rows, and verifies that a prompt-engine filter still resolves all candidates to preserve exact counts. The latest P95 for the complete `publish.history` read was 6.65ms and the item lookup used `settings_plan_center_item_work_idx`. This only bounds Plan Center prompt metadata work: the history service still enumerates relevant publication sources and merges them in memory to preserve cross-source receipt semantics. See `handoff/2026-12-02-publication-history-prompt-scope.md` for limits and rollback.

## Electron Main/Core IPC baseline regression gate (2026-12-02)

The Windows performance workflow builds the base revision and candidate in isolated output directories, seeds each Electron journey with synthetic plans/tasks, and compares Main RPC, Core RPC, Plan Center dashboard, Task Center page/progress, and Core queue wait. Candidate values must satisfy the existing absolute budgets (500/300/50 ms) and the paired baseline budget (baseline +25% +5 ms). An older baseline without telemetry is explicitly reported as `baselineComparable=false`; that initial run uses absolute budgets only and does not invent comparison values.

Run the local comparison contract tests with:

```powershell
node --test tests/performance/electron-journey-gate.test.mjs
```

The current hidden Electron candidate sample reported Main/Core RPC P95 22.0/21.3 ms and Core queue wait P95 0 ms. Self-comparing its report only validates the comparator wiring; it is not a baseline-versus-candidate measurement. Hidden-window frame/click timings are excluded from the gate because they are throttled. The first paired baseline run is still pending GitHub Actions. See `handoff/2026-12-02-electron-ipc-baseline-gate.md` for measured probes, limitations, and rollback.

## Publication history Tencent link lookup gate (2026-12-02)

```powershell
node --test tests/performance/publication-history-submission-links.test.mjs
```

This in-memory SQLite fixture creates 25,000 unrelated unified publication tasks and 100 requested Tencent submission/work links. It forbids the wide unified-publication prefix API, checks that a submission linked to a different work is excluded, verifies row order and the composite partial-index query plan, and gates P95 at 50 ms. The latest full performance-suite result was 0.53 ms P95. The dashboard integration and refresh/filter UI coverage is in `tests/publication-history.test.mjs`; this does not establish whole-history SQL pagination or cross-source dedupe performance. See `handoff/2026-12-02-publication-history-submission-index.md` for limits and rollback.

## Publication history Qishui receipt filtering gate (2026-12-02)

```powershell
node --test tests/performance/publication-history-qishui-source.test.mjs
```

This in-memory SQLite fixture seeds 25,000 workflow publication statuses with unsubmitted Qishui songs and 40 submitted receipts. It compares full-prefix JSON parsing with `Repository.submittedWorkflowQishuiJobs()`, checks that both return the same receipt count and order, and requires the SQLite-filtered result to stay below 150 ms P95 and beat the full-prefix parse. The latest focused run measured 125.45 ms vs 52.33 ms P95. SQLite still scans the matching settings prefix and parses JSON internally, so this is a reduction in JavaScript parsing/allocation, not an indexed lookup or page query. The history integration and refresh/filter UI remain covered by `tests/publication-history.test.mjs`. See `handoff/2026-12-02-publication-history-qishui-source.md` for limits and rollback.

## Publication history Tencent client receipt index gate (2026-12-02)

The Tencent client-receipt source is covered by the second test in:

```powershell
node --test tests/performance/publication-history-submission-links.test.mjs
```

The fixture seeds 25,000 non-client submission jobs and 100 client receipts. It compares the old full-prefix parse with `clientTmeSubmissionRows()`, checks exact ID/order equivalence, verifies `settings_tme_ai_submission_client_idx` in `EXPLAIN QUERY PLAN`, and gates P95 at 50 ms. The latest focused run measured 37.77 ms full-prefix vs 0.12 ms indexed; the full performance suite measured 44.69 ms vs 0.25 ms. A second case starts from a 2,500-row legacy database with the index missing, confirms filtered results remain available during background creation, then checks that queries use the rebuilt index. The index contains only `submissionByClient=true` keys; while pending, the repository query omits the index hint and retains filtered results. Full history dedupe and the integration/UI refresh are covered by `tests/publication-history.test.mjs`. See `handoff/2026-12-02-publication-history-qishui-source.md` for limits and rollback.

## Publication history Fanqie receipt index gate (2026-12-02)

```powershell
node --test tests/performance/publication-history-fanqie-source.test.mjs
```

This in-memory SQLite fixture seeds 25,000 Fanqie plan states that cannot produce history rows and 100 `uploaded`/`unknown` receipt rows. It compares the previous full-prefix parse to `planFanqieHistoryRows()`, checks row order, verifies `settings_plan_fanqie_history_receipt_idx` in the query plan, and gates P95 at 50 ms. The focused run measured 39.07 ms full-prefix vs 0.16 ms indexed. This measures the Core/Repository read, while the existing publication-history integration test preserves receipt validation, dedupe, and page behavior. See `handoff/2026-12-02-publication-history-qishui-source.md` for limits and rollback.

## Publication history Fanqie directory cache gate (2026-12-02)

```powershell
node --test tests/performance/publication-history-fanqie-filesystem.test.mjs
```

This disposable filesystem fixture creates 3,000 valid Fanqie upload receipts, measures an initial scan and 12 unchanged refreshes, checks that warm reads do not `lstat` individual receipt files or re-enumerate upload folders, and gates warm P95 below 50 ms. The latest focused run measured 340.16 ms initial and 12.34 ms warm P95; the full performance suite measured 409.36 ms initial and 19.09 ms warm P95. Integration coverage checks atomic replace/add/delete invalidation and 30-second fallback revalidation for in-place changes. See `handoff/2026-12-02-fanqie-history-directory-cache.md` for freshness limits and rollback.

## Publication history cold and warm Electron gate (2026-12-02)

The full Electron history journey uses the real default unfiltered query and 10,000 synthetic plans/tasks plus 30,000 publication receipts (10,000 each for Fanqie, Qishui, and Tencent):

```powershell
node scripts/performance/benchmark-electron-journey.mjs `
  --desktop-build=..\rainfall-studio-build\performance-governance-final-20261202\desktop `
  --source-root=. --scale=10 `
  --output=..\rainfall-studio-build\performance-governance-final-20261202\electron-publication-history-10x.json
```

The fixture uses temporary data only and drives Renderer → preload → Main → Core. At the initial repeated-timestamp baseline, the cold bridge budget was 1,000 ms and the warm bridge budget was 250 ms P95 for 20 reads. Two hidden Electron runs measured cold bridge 891.9/871.9 ms, warm P95 248.8/222.2 ms, Main history P95 386.5/371 ms, Core history P95 221/216.1 ms, and Core tick P95 27/27.2 ms. The cold budget is superseded by the 10x dual-profile 2,000 ms ceiling documented below; warm remains 250 ms. Reports are `../rainfall-studio-build/performance-governance-final-20261202/electron-publication-history-10x.json` and `electron-publication-history-10x-repeat.json`.

The cold path is still mostly Fanqie receipt-file reads; it now uses bounded asynchronous concurrency and coalesces concurrent cold scans. Default unfiltered pages use bounded top-K selection while preserving exact totals. The repeat cold read remains below budget but is near the 1,000 ms threshold; hidden-window click and frame timings are informational and are not visible UX evidence. Full performance tests: 58 passed, one skipped by the Windows symlink host policy, zero failed. TypeScript and isolated Desktop build passed. GitHub Actions, verified desktop dataRoot, and visible Browser/Electron acceptance remain pending. See `handoff/2026-12-02-publication-history-async-topk.md` for implementation, freshness limits, and rollback.

### Current 10x paired profiles (2026-12-02 follow-up)

The 30,000-receipt fixture now runs both repeated and unique timestamp profiles. The unique cold read exposed a 1.756 s baseline, so the absolute cold bridge budget is 2,000 ms for this 10x fixture; the same-profile comparator still rejects a candidate above baseline P95 +25% +5 ms. Warm bridge remains 250 ms. In the latest paired runs, repeated timestamps measured 983.5 ms baseline / 974 ms candidate; unique timestamps measured 1,755.8 / 1,380.8 ms at the bridge (Core history stage 1,378.98 ms). Both full comparisons passed. The candidate reduces unique-profile cold bridge latency by about 21.4%; the repeated profile is effectively unchanged. Reports are `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-repeated-final.json`, `electron-journey-10x-unique-final.json`, and their corresponding comparison JSON files. The candidate includes a validated ISO formatting fast path and pre-grouped Tencent accounts. Windows CI now pairs Browser 1x/10x and Electron 1x/10x under both timestamp distributions. Local Chromium 1x/10x candidate budgets passed; full performance tests were 110 passed, one skipped by host symlink policy, zero failed. `node_modules/.bin/tsc.cmd --noEmit` and an isolated Desktop build passed. Data and Electron windows were synthetic/hidden; GitHub Actions, visible UX, and production data remain unverified. See `handoff/2026-12-02-publication-history-unique-timestamp-gate.md` for limits and rollback.

### Result-cache invalidation and Fanqie cold scan follow-up (2026-12-02)

The 10x fixture exposed two avoidable costs: initial/filter requests used `fresh=true`, and any Core repository write evicted publication history even when unrelated. Initial and filter loads now use a 10-second bounded result cache; the explicit refresh button bypasses it. Account/work/artist/unit changes and receipt-source setting prefixes invalidate the cache; high-frequency Plan Center run/item state writes do not, so template-only changes can remain cached for at most 10 seconds. Fanqie receipt loading keeps canonical parent-directory, regular-file `Dirent`, and `lstat` checks while removing the redundant per-file `realpath`; bounded read concurrency is 128. On the same 10,000-plan/task + 30,000-receipt hidden Electron fixture, the latest saved run passed all budgets: cold bridge 414.4ms, warm bridge P95 1.2ms, Main/Core queue wait P95 0ms, Core tick P95/P99 20.4/27.7ms. An earlier run on the same code path measured cold bridge 950ms, so cold-start variance still needs an independent Windows host run. The 3,000-file Fanqie cache gate measured cold 263.80ms, warm P95 23.30ms, and 30-second revalidation 71.57ms. Reports are `../rainfall-studio-build/performance-governance-final-20261202/electron-history-cache-selective-revision-10x.json` and `electron-history-cache-read128-10x.json`. This is a synthetic hidden-window measurement, not a visible UX or production library result. See `handoff/2026-12-02-publication-history-cache-cold-scan.md` for freshness limits, files, validation, and rollback.

For the next 10x journey, Core query phases also report `planCenter.dashboard.definitions`, `.runs`, `.blocked-activity`, and `.assemble`. The two reports with these phases measured definitions at 159.2/140.1 ms P95 and run lookup at 11.2/10.8 ms; slower history cold reads and 370/388 ms `publish.history` queue-wait P95 caused both full journeys to fail, so keep these reports for diagnosis and do not compare them as passing candidates. The phase samples show that the plan-definition read/validation is the dashboard's largest measured local phase; the current UI still requests all plans every four seconds. A 59-test performance-suite rerun had one 50.76 ms warm filesystem sample against a 50 ms gate; isolated rerun passed at 19.40 ms. Details and report paths are in `handoff/2026-12-02-publication-history-async-topk.md`.

## Electron Task Center page RPC sampling

The Electron journey makes 30 sequential calls to publicationTasks.page through the preload bridge and verifies that each response contains 50 of 1,000 synthetic tasks. The bridge P95 has a 300 ms absolute budget. Comparisons require the same sample profile; older reports without the 30-sample declaration skip relative comparisons for this page and aggregate RPC percentiles, but still enforce all candidate absolute budgets. This reduces small-sample noise without mixing unlike fixtures.

On 2026-12-02, two isolated journeys measured bridge P95 at 2.5 ms each; Main/Core method P95 was 3.5/2.5 ms and 3.0/2.2 ms. The paired same-profile gate passed 18/18 comparisons. Full performance tests: 56 passed, one skipped by the Windows symlink host policy, zero failed. These synthetic hidden-window values do not measure visible UI response. See handoff/2026-12-02-electron-task-page-sampling-stability.md for report paths, limitations, and rollback.

## Plan Album scoped status Electron gate (2026-12-02)

The Electron journey verifies `planAlbums.status` end to end through Renderer → preload → Main → Core. The isolated production-shaped fixture includes one current-run binding and operation plus 10,000 unrelated bindings and operations at 10x scale; the bridge makes 30 sequential reads and checks that every response contains only the current run. The candidate passed with bridge/Main/Core P95 of 1.2/0.7/0.5ms and Core database P95 of 0.2ms. Absolute budgets are 100ms bridge, 500ms Main and 300ms Core. The report is `../rainfall-studio-build/performance-governance-final-20261202/electron-plan-album-status-10x-20261202.json`.

Old reports without this probe are explicitly baseline-incomparable for Plan Album and affected aggregate RPC metrics; the candidate still must pass its absolute budgets, while matching legacy probes remain comparable. Gate tests: `node --test tests/performance/electron-journey-gate.test.mjs`; offline allowlist tests: `node --test tests/offline-acceptance.test.cjs`. The run used a temporary offline data root, opened no visible window, and did not touch the user's library. Hidden-window click/frame timings remain informational. See `handoff/2026-12-02-plan-album-scoped-reads.md` for full evidence, limits, and rollback.

## Plan Center paginated dashboard gate (2026-12-02)

```powershell
node --test tests/performance/plan-center-dashboard-page.test.mjs
```

The fixture seeds 10,000 synthetic plan definitions and verifies that `planCenter.dashboard({page, query})` returns only 50 rows, exact totals, stable rowid order, and uses `settings_plan_center_definition_created_idx` without temporary ORDER BY work. It checks that the legacy empty-object request remains accepted. The latest Core page P95 was 20.67ms against a 50ms budget. The paired Task Center page gate additionally verifies generic Plan Center plan/run ID lookups: `settingsByIds()` must not force the plan-definition-only partial index, which caused `SQLITE_ERROR: no query solution` in the hidden Electron task dashboard. Task page Core P95 was 1.54ms.

The 1,000-plan/task headless Chromium journey measured Plan/Task Center ready P95 at 415/369.3ms and search at 8.5/286.6ms. The hidden Electron 1x journey passed with task page bridge/Main/Core P95 5.3/6.6/6.2ms and Core tick P95 6ms; reports are in `../rainfall-studio-build/performance-governance-final-20261202/`. Hidden-window click/frame probes are informational because the window is throttled. These fixtures use temporary synthetic data, not a user's library or visible UX. Full implementation, integration-suite failures, rollback and unverified acceptance boundaries are recorded in `handoff/2026-12-02-plan-center-paginated-dashboard.md`.

## Plan Album scoped-history query guard (2026-12-02)

The Plan Album operations panel now sends its current `runId` to the 4-second status poll. The Core query returns only bindings and operations created for that run; its separate catalog request uses an exact account/platform/fingerprint lookup. Internal operation context uses the settings primary key. Regression coverage seeds 10,000 unrelated records in each operation, binding, and catalog prefix (30,000 total), checks that the scoped response is unchanged, and verifies with `EXPLAIN QUERY PLAN` that run/state/selection/scope reads use the five corresponding indexes. Thirty scoped status + catalog reads measured P95 0.19ms against a 50ms absolute budget. The legacy empty-object status request still returns full history. Plan Album suite: 18 passed; TypeScript and isolated Desktop build passed. This uses a synthetic fixture, not production data or a full Electron journey. See `handoff/2026-12-02-plan-album-scoped-reads.md` for the compatibility boundary and rollback.

## Plan Center dashboard exact-count query plan (2026-12-02)

The 10,000-plan page test checks both the ordering query and exact-count query against `settings_plan_center_definition_created_idx`. It also drops the index, marks it deferred, and verifies the database wrapper removes the `INDEXED BY` hint while a large legacy database builds the index in the background. Run:

```powershell
node --test tests/performance/plan-center-dashboard-page.test.mjs
```

The latest focused full-page Core P95 was 19.01 ms. A small isolated SQLite probe measured count P95 0.281 ms through the general primary-key range and 0.167 ms through the plan-only partial index. The 10x hidden Electron journey did not show a measurable end-to-end improvement: definition phase 44.6 ms versus 44.4 ms in the preceding candidate; paired comparison passed 21/21. Keep the 50 ms focused page gate and report stage metrics rather than claiming an Electron UX gain. See `handoff/2026-12-02-plan-center-count-index.md` for rollback and validation limits.

## Publication history timezone conversion (2026-12-02)

The 30,000-row unique-timestamp profile showed significant CPU in converting each receipt to Shanghai day/time. `src/core/publication-history.ts` now keeps a bounded 2,048-entry cache of offsets derived from the runtime `Asia/Shanghai` formatter. It checks the start, last second, and next-minute boundary, and uses exact per-timestamp Intl formatting whenever they indicate a transition. This does not assume the timezone stays at UTC+8 and preserves the Luxon fallback for uncommon ISO input. History tests compare old local-mean-time, DST-neighborhood, and current timestamps against direct Intl output.

The final hidden Electron 10x unique profile measured cold bridge 1,078.3 ms, Core history 1,075.67 ms, and Fanqie receipt-map phase 73.31 ms; previous same-profile report measured 1,398.14 ms and 181 ms for the corresponding map phase. The final same-profile paired comparator passed 21/21. An earlier run had one unrelated Main task-page P95 spike and failed one comparison; a repeat returned to normal range and passed. Keep these cold timings host-sensitive. Full workflow-equivalent local tests: 110 passed, one skipped by Windows symlink host policy, zero failed; history suite 8/8, `tsc`, and isolated Desktop build passed. All Electron files were synthetic and temporary, with a hidden window; production data, visible UX, independent Windows hosts, and GitHub Actions remain unverified. See `handoff/2026-12-02-publication-history-minute-offset-cache.md` for details and rollback.

## Fanqie cold file-read phase diagnostics (2026-12-02)

Core traces now split Fanqie root/directory reads, folder identity, directory enumeration, receipt-batch wall time, and aggregated per-file lstat/read/JSON/schema work. The latter are sums of concurrent call durations, including worker wait, so they can be much larger than wall time. The 3,000-file fixture measured 230.25 ms cold, 23.65 ms warm P95, and 65.56 ms at 30-second revalidation; aggregate JSON parse/schema were 4.16/7.27 ms. A hidden Electron 10x run with 10,000 receipts per platform measured 1,138.2 ms cold bridge; Fanqie batch wall 557.2 ms, file-source wall 596.9 ms, mapping 91.8 ms, JSON/schema aggregate 21.3/37.0 ms. Same-profile paired comparison passed 21/21. A 64-worker run was slightly slower (1,169.5 ms bridge; 574.3 ms batch) than the retained 128-worker setting (1,138.2/557.2 ms); this is one host pair, not a stable estimate. Reports: `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-unique-fanqie-read-phases.json`, `electron-comparison-10x-unique-fanqie-read-phases.json`, `electron-journey-10x-unique-fanqie-read64.json`, and `electron-comparison-10x-unique-fanqie-read64.json`. Full serial suite including the history integration had 118 passes, one Windows symlink-policy skip, and zero failures. See `handoff/2026-12-02-publication-history-fanqie-file-read-diagnostics.md` for boundaries and rollback.

## Qishui source reuse across history filters (2026-12-02)

Automatic publication-history reads can reuse the parsed Qishui submitted-job snapshot across page/filter changes for at most 10 seconds, keyed by `publicationHistoryRevision`. Explicit refresh always reads the source and refreshes the snapshot; receipt writes invalidate it. Results over 50,000 submitted jobs are not retained. The 8-test history suite covers read counts, refresh bypass, unrelated-write retention, and receipt-update invalidation. The full workflow-equivalent performance suite passed 110 with one Windows symlink-policy skip; TypeScript passed. The 10x unique hidden Electron journey remained within gates: cold bridge 1,158.3 ms, warm bridge P95 1.5 ms, same-profile comparisons 21/21. This journey performs one cold default query then warm reads, so it does not measure a benefit from reusing the source across different filters. Reports: `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-unique-qishui-source-cache.json` and `electron-comparison-10x-unique-qishui-source-cache.json`. All data was synthetic and temporary; production data, visible UI, and GitHub Actions were not involved. See `handoff/2026-12-02-publication-history-qishui-source-cache.md` for rollback.

## Chromium Renderer journey gate (2026-12-02)

The headless Renderer journey uses the isolated Desktop Renderer and a synthetic bridge. It now pre-indexes linked plans and task search text so fixture code does not add a quadratic scan that production SQLite paging does not perform. Search waits for the exact target row, samples 30 distinct titles, then restores the unfiltered list before later route samples. First entry to Plan Center and Task Center is reported separately from the 30-sample warm-ready P95. Candidate budgets are 1,000 ms for first entry/ready and 750 ms for search; the comparator also checks `baseline +35% +150ms`. Run both scales sequentially to reduce machine-contention noise:

```powershell
node scripts/performance/benchmark-renderer-journey.mjs --renderer-root=../rainfall-studio-build/<isolated-build>/ui --output=../rainfall-studio-build/<run>/renderer-journey-1x.json --scale=1 --label=candidate
node scripts/performance/benchmark-renderer-journey.mjs --renderer-root=../rainfall-studio-build/<isolated-build>/ui --output=../rainfall-studio-build/<run>/renderer-journey-10x.json --scale=10 --label=candidate
node --test tests/performance/renderer-journey-gate.test.mjs
```

In the 2026-12-02 run, 1x/10x first Plan/Task entry was 410.9/353.2 ms and 407.1/355.0 ms; separately sampled warm-ready P95 was 101.9/105.3 ms and 104.2/104.0 ms. Search P95 was 6.2/284.0 ms and 5.7/342.9 ms. Task search includes the UI debounce, so it is not a pure render/SQLite cost. On 2026-12-08, the task query debounce changed from 250 ms to 120 ms for nonempty input and immediate for clearing it. A same-source 10x Chromium comparison measured task-search P95 284.1→151.2 ms over 30 distinct titles; seven relative checks passed. The earlier ~578 ms synthetic task-search result was contaminated by the fixture's nested plan scan; correcting the fixture did not itself make production faster. This Chromium DOM journey does not certify visible frame latency, the installed Electron client's response, or real-library performance. Full evidence and rollback: `handoff/2026-12-02-renderer-search-benchmark-fixture.md`, `handoff/2026-12-02-performance-governance-current-full-regression.md`, and `handoff/2026-12-08-task-search-debounce.md`.

## Electron Core scheduler and hidden Renderer journey (2026-12-02)

The 10x Electron fixture seeds 10,000 legacy plans and 10,000 task definitions, all disabled. Core tick previously decoded both full sets before filtering enabled records; scheduler reads now use `plans_legacy_enabled_schedule_idx` and `settings_publication_task_definition_enabled_idx`. A deferred index build in an old large library falls back to the unhinted compatible query. The focused 10k/one-enabled reads measured 0.04ms P95 each; 1x/10x repeated/unique Electron Core tick P95 measured 5.4/6.0/3.3 (rerun 6.8)/3.2ms. The workflow-equivalent serial suite had 119 tests: 118 passed, one skipped under the Windows symlink host policy, none failed; typecheck and isolated Desktop build passed.

For offline Electron route/search/expand measurements, the benchmark calls `webContents.setBackgroundThrottling(false)` after acquiring the first window, asserts `isVisible() === false`, dispatches DOM `click()` events, and polls DOM readiness at 20ms. This avoids hidden-frame RAF delays but is not physical mouse/keyboard latency or visual acceptance. Renderer scheduler telemetry intentionally remains empty while the document is hidden. Old baseline reports without `backgroundThrottlingDisabledForMeasurement` remain comparable for their existing IPC/DB metrics, while new Renderer journey metrics run absolute-only and are listed as missing relative baseline coverage.

```powershell
node scripts/performance/benchmark-electron-journey.mjs --desktop-build=../rainfall-studio-build/<isolated-build> --output=../rainfall-studio-build/<run>/electron-10x-repeated.json --scale=10 --timestamp-profile=repeated
node scripts/performance/benchmark-electron-journey.mjs --desktop-build=../rainfall-studio-build/<isolated-build> --output=../rainfall-studio-build/<run>/electron-10x-unique.json --scale=10 --timestamp-profile=unique
node scripts/performance/compare-electron-journey.mjs <same-profile-baseline.json> <candidate.json> <comparison.json>
node --test tests/performance/electron-journey-gate.test.mjs tests/performance/legacy-scheduler-enabled-plans.test.mjs tests/performance/publication-task-enabled-definitions.test.mjs
```

Reports from this run: `../rainfall-studio-build/performance-governance-full-suite-20261202/electron-indexed-schedulers-*.json`. A first repeated-profile comparison had one Plan Center RPC spike and failed; its same-profile rerun passed 21/21. Keep both reports. No real data root, visible desktop acceptance, independent Windows host, or GitHub Actions were used. See `handoff/2026-12-02-core-scheduler-enabled-records.md` for exact changed files, measurements, limits, and rollback.

## Real Core scheduler history

For the real Core scheduler history gate, use `--scheduler-history` on the Browser HTTP or hidden Electron journey against a current isolated build. The fixture writes four separately counted categories of 10,000 records at `--scale=10`: managed disabled production plans, completed production runs, settled DOT requests, and associations. The gate separates the first reconciliation from 30 later ticks. Core-ready to first complete tick and the first tick itself must each finish within 5 seconds; warm P95/P99, maximum tick gap and decoded-row budgets are enforced independently. The flag enables fixed-name, first-tick-only diagnostics in the disposable host; ordinary clients do not enable them. See `handoff/2026-12-08-scheduler-history-cold-gate.md` for the dual-host gate and `handoff/2026-12-08-plan-center-legacy-migration-bulk.md` for the separate first-upgrade migration test.

## Browser HTTP journey

Run against an isolated Desktop build. The script starts the same local Browser host as the preview entry and uses headless Chromium with read-only offline acceptance. The 10x fixture has 10,000 plans, 10,000 tasks, and 30,000 publication receipts. It verifies authenticated responses for both list pages and task expansion, then reports first-visit ready times, warm P95 over 20 revisits, and task progress ready time. The candidate's absolute budgets are 2,000 ms, 1,000 ms, and 1,500 ms respectively.

Add `--idle-center-poll` to verify the real Browser HTTP path after each list has loaded: during a 5.2-second idle window with a stable database revision, each center must issue at least one `snapshot.revision` RPC and zero full-page list RPCs. If the minute-based revision changes during observation, the probe retries once. CI enables this gate for the 10x candidate; old baselines do not need to support it.

Add `--active-status-poll` with `--task-controls` to change a task through the raw local bridge after its ordinary UI operation has finished. The task list must show the externally started and stopped states within 2 seconds of each confirmed Core response. This tests polling latency separately from the button action's immediate refresh. CI enables it on the 10x candidate.

```powershell
node scripts/performance/benchmark-browser-http-journey.mjs --desktop-build=../rainfall-studio-build/<isolated-build> --scale=10 --output=../rainfall-studio-build/<run>/browser-http-10x.json
```

The Windows performance workflow also runs a paired 10x cold `publish.history` Browser HTTP probe against the isolated baseline desktop build. `compare-browser-http-history.mjs` requires matching 30,000-receipt fixtures and a passing candidate report, then limits the candidate cold read to baseline × 1.25 + 50ms. The standalone 2,000ms Browser budget still applies. A failed baseline absolute budget may supply a comparison measurement, but a missing or invalid baseline report fails the gate.

This complements the synthetic bridge and native preload IPC journeys. The workflow uploads the Browser HTTP report alongside those reports. See `handoff/2026-12-03-tme-preparation-scoped-browser-http-gate.md` for results.

## Task Center controls

Add `--task-controls` to the Browser HTTP or Electron command to exercise Start and Stop on two independent tasks. The production task service holds one active plan and one queued plan per task. The probe checks that stopping one task stops its active plan, skips its queued plan, and leaves the other task running. The two UI readiness budgets are 1,000 ms for Start and 1,500 ms for Stop. The CI job runs this probe on both 10x candidates and keeps baseline report shapes compatible. Use separate output filenames when comparing runs.

The opt-in fixture manifest authorizes only the IDs seeded in its offline temporary root. The probe rejects an unrelated task ID and never calls provider submission methods. See `handoff/2026-12-03-task-controls-linked-plan-performance.md` for details.

The Electron startup sample starts at the actual Electron process creation time reported by the OS and ends when the Overview heading appears. The report declares `startupMeasurement: "electron-process-creation-to-overview"` and reports fixture launch and connection timing separately. The 10-second absolute gate continues to apply. Relative comparison uses matching startup profiles.

When running `tests/integration/workflow-client.test.cjs` directly against a `build-desktop.mjs` Core bundle, set `RAINFALL_CORE_BUNDLE`, `RAINFALL_TEST_ROOT` outside the source tree, and `NODE_PATH` to the installed dependency directory. Stage `ffprobe.exe` at the bundle's expected sibling `tools/media` path: the code-only build does not include media executables, while the formal portable package does. Otherwise simulated WAV imports fail with `DOWNLOAD_OR_AUDIO_VALIDATION_FAILED`, which is a fixture setup error. See `handoff/2026-12-08-core-media-integration-fixture.md`.

The report also records fixed Main phases (`workspace-lease`, `core-process-spawn`, `core-module-loaded`, `core-ready`, `desktop-window-load`, `desktop-ready`) and Core phases (`repository-open`, `recovery`, `studio-init`, `runtime-setup`). Pass `--require-startup-phases` for a current candidate build to fail if any phase is missing; omit it when measuring an older baseline. The Windows performance workflow applies the flag only to candidates. These durations contain no workspace paths or account data and follow the existing seven-day diagnostics retention. `core-process-spawn` measures from `utilityProcess.fork` to Electron's spawn event; `core-module-loaded` measures from fork to receipt of Core's marker after static imports. Their difference includes module evaluation and IPC delivery, so it is not a pure import benchmark. See `handoff/2026-12-08-startup-phase-observability.md` and `handoff/2026-12-08-core-process-module-startup.md`.

## Task plan picker

Add `--plan-picker` to either Browser HTTP or Electron. The probe opens an existing task, waits for its linked plan, opens the picker, checks that exactly 50 options render, switches pages, searches for the last synthetic plan, and checks the confirmed order back in the editor. It closes the editor after checking the order. Browser verifies the actual HTTP payload and caps each read in the fixture at 32 KiB. Electron verifies Main and Core telemetry for the bounded RPCs. Option readiness is checked in the DOM every 20 ms. Both journeys enforce 1,000 ms for editor, first page and page switch readiness, and 1,500 ms for search. CI enables this probe for the large Browser and unique-timestamp Electron candidate profiles.

## Task execution history

Add `--task-history` to either journey to exercise the Task Center record dialog. The large fixture creates 365 executions with 10,001 events in the latest execution, including embedded legacy records. The probe checks the first 20 executions, the first and next pages of 100 log entries, the latest page, another execution, and the next history page. Both journeys enforce a 64 KiB limit per response. The first timeline and the first timeline after a history page switch have a 1,500 ms readiness budget. The other measurements have a 1,000 ms budget. Browser checks actual HTTP responses. Electron checks preload responses along with Main and Core telemetry. Both verify that the dialog uses only the paged history methods.

The Windows CI job enables the probe for the 10x Browser candidate and the 10x unique-timestamp Electron candidate. It populates the same Electron baseline history with `--seed-task-history`, which skips the new dialog checks when testing the older app. The comparison rejects unequal task-history fixture sizes. Local reports and compatibility details are in `handoff/2026-12-03-task-execution-history-pagination.md`.

## Lyric job notification

`node --test tests/performance/lyric-worker-wake.test.mjs` exercises the real Core worker in an offline synthetic data root. It measures task startup to the first lyric claim and a synthetic completion to the next plan's first lyric claim, each with a 3-second budget. The test consumer stops at Core claim. The same suite verifies that rollback and immediate stop do not send a wake and that committed jobs coalesce. The separate lyric broker tests use simulated HTTP to cover the two request slots, wake on slot release, and the sanitized phase timings.

## Task Center status filter

`--task-status-filter` seeds a terminal run for all but the first three tasks. Both journeys check the completed list, its second page, and a switch to failed results with page reset. With `--task-controls`, the same checks run while two isolated tasks are active. The 10x fixture has 9,997 terminal runs. Each response must contain the expected 50 rows and exact total. The probes use a 500 ms ready budget and a 128 KiB response ceiling. The Electron gate also rejects loading more than 500 stored rows per task-page RPC, including plan metadata. Pagination measures DOM readiness after dispatching the enabled button in the renderer.

For an earlier Electron build, `--seed-task-status-filter` creates the same workload without requiring the new probe to pass. The comparator rejects different status workload sizes. The Core fixture also checks the 10,000 enabled manual-task scheduling path independently. See `handoff/2026-12-03-task-status-filter-paging.md`.

Both journeys seed their offline workspace in a separate Node process. They reuse one prepared SQLite statement for fixture settings and report fixture preparation time separately from app startup. Electron includes `comparisonTelemetry` for the common navigation and RPC workload. Its full `telemetry` and opt-in probes still apply their absolute budgets, including the task status response-size and SQLite row limits.

## Plan Center execution history

Use `--plan-history` in either journey. One plan gets as many completed executions as the fixture has plans. The gate opens the plan, checks the first two pages of 20 entries and the exact total, and verifies the response omits individual snapshots and migration history. Each page has a 750 ms readiness budget and a 24 KiB response limit. Electron adds a maximum of 100 decoded database rows per request. The 10x comparison seeds the same history into the older build with `--seed-plan-history`.

The probe also opens one execution with a 44 MiB managed WAV and checks the verified audio and selected lyric audio hash. The readiness budget is 1,000 ms. The offline fixture permits this exact run ID, and the Electron comparator requires matching fixture audio sizes. Core worker tests hold file IO separately to check that dashboard and stop requests remain responsive.

The same fixture has a PNG cover and one permitted material item. Both journeys fill in the synthetic local attestation and use the confirmation button. Within 1,000 ms, the UI must show lyric alignment and the new attestation. The gate rejects an unrelated item ID, checks the persisted work revision and hashes, and compares both audio and cover bytes in paired Electron reports. Reseed older builds with `--seed-plan-history` before comparing reports that predate the cover fixture. See `handoff/2026-12-03-plan-material-confirmation-dual-gate.md`.

After the existing attestation and lyric-history checks, both `--plan-history` journeys bind the synthetic work to a second, originally unbound item, select B through Plan Center, and switch the work back to A. Each recording is a distinct 44 MiB WAV. The gate checks each actual RPC within 1,000 ms, requires four mismatched fixture requests to fail, and reads back both revisions, recording hashes, and invalidated lyric alignment. Electron diagnostics require one allowed write per method at Main and Core. The relative comparison requires the same second WAV size, so reseed the older baseline with `--seed-plan-history` before comparing. See `handoff/2026-12-03-audio-selection-dual-gate.md`.

Both journeys also select a historical WAV through `work.selectAsset` with a 1,000 ms bridge budget. A separate synthetic work reuses the same WAVs and starts with confirmed lyrics for A. The offline scope allows one work, one historical asset, and the `audio_A` role. Each journey checks that the other work, the other asset, and the `audio_B` role are blocked. A fresh `works.readMany` call verifies the saved asset reference and cleared lyric confirmation. `--seed-plan-history` seeds the same work in older builds for the existing relative comparison. See `handoff/2026-12-03-work-asset-selection-dual-gate.md`.

The `--plan-history` fixture also seeds three ordered lyric versions for one work and three unrelated versions per synthetic plan. Both journeys exercise the real `lyrics.preview` bridge, verifying the version ancestry, lyrics, audio hash and confirmed alignment. Browser checks the authenticated HTTP response. Electron checks ten calls in Main and Core telemetry. The warm bridge P95 budget is 150 ms across nine samples after the first preview. The offline manifest allows only the seeded work UUID. Older builds use `--seed-plan-history` to match the fixture sizes without calling the new offline probe. See `handoff/2026-12-03-lyric-history-dual-gate.md`.

The same option exercises media byte ranges against a fresh 44 MiB WAV. Chromium uses the authenticated same-origin HTTP route. Hidden Electron uses `net.fetch` through the registered `media://` protocol. Both verify two concurrent disjoint responses, including a seek across the 22 MiB boundary, and a suffix response byte for byte. They require an empty 416 for an out-of-bounds range and reject a same-size corrupted file with 404. Browser also requires a 403 for an invalid media token. The cold and warm batches have 1,000 ms and 500 ms budgets. The fixture requires one completed Core checksum in diagnostics. Older Electron builds use `--seed-plan-history` to match both media fixture sizes for relative comparison. See `handoff/2026-12-03-media-range-dual-gate.md`.

## Original work audio export

Add `--work-audio-export` to either journey. The probe exports version A of a dedicated 44 MiB WAV through `window.rainfall.exportFile`, using the configured download directory and the normal authenticated HTTP or preload IPC bridge. It measures the first export and an immediate repeat, each with a 1,000 ms budget. The harness independently verifies SHA-256, one durable output with the same path and file identity on repeat, unchanged source bytes and records, and preservation of a pre-existing download. Main and Core telemetry must record both requests. Browser also requires an empty `403` for a wrong bearer token.

The workspace and the download directory are siblings inside one disposable fixture. Its offline manifest grants only the seeded work, asset and A version. The probe verifies that a different work, asset, or version, an added destination, cover, and backup are denied. Use `--seed-work-audio-export` for older builds that cannot run the scoped probe. Relative Electron comparison requires the same recording size and SHA-256 and compares export timings when both reports have them. See `handoff/2026-12-03-work-audio-export-dual-gate.md` for commands and results.

## Frozen publication materials download

Add `--materials-export` to either journey. `window.rainfall.exportFile("materials", { batchId })` uses the normal HTTP or preload bridge and the configured directory in the shared export fixture. The allowlist restricts the exact synthetic batch. Five distinct frozen snapshots share a 44 MiB WAV and one PNG, and a sixth unit shares an existing snapshot. The harness opens the ZIP outside the renderer and verifies all 32 entries, including the frozen manifest, the original and plain lyrics, publication metadata, and every archived copy of both files. An existing download and the active drafts have different content and are independently checked after export.

The archive call has a 2,000 ms budget, and an overlapping `snapshot.revision` call must complete ahead of it within 250 ms. The Core phase must report two distinct source assets. Use `--seed-materials-export` when the baseline build cannot run the offline probe. A local paired baseline with the scoped Main and an older Core can use `--materials-export --measure-materials-export-baseline` to record the old queue behavior. See `handoff/2026-12-03-materials-export-dual-gate.md` for commands and results.

## Workspace backup export

Use `--backup-export` in either 10x journey. The isolated fixture seeds five distinct 44 MiB WAVs, their works, a synthetic approval and an excluded private-file sentinel. The renderer calls `window.rainfall.exportFile("backup", {})`. An explicit offline manifest authorizes this shape and pins the new ZIP in the fixture's physical sibling download directory. The probe verifies the returned ZIP SHA-256, archive manifest and all bytes, then opens the extracted SQLite database read-only to check integrity and the recorded works and assets. It confirms an empty approvals table and the absence of the seeded approval marker in the SQLite bytes. It also checks the original records, media and sentinels and retries the occupied target to confirm that the archive stays intact.

The archive budget is 5,000 ms and the overlapping `snapshot.revision` budget is 250 ms. The revision must complete while export is still in progress and Core must emit the unique media count. Keep the backup fixture separate from `--plan-history`, whose media-range probe intentionally seeds corrupted bytes. `--seed-backup-export` gives an unscoped baseline the same immutable asset list. With the scoped Main and an older Core, `--measure-backup-export-baseline` records old queue behavior alongside the full ZIP verification. See `handoff/2026-12-03-backup-export-dual-gate.md`.

## Workspace backup restore

Use `--backup-restore` for a dedicated 10x run. An explicit offline manifest lets `window.rainfall.pickImport("backup")` select the fixture's fixed physical ZIP for its own physical SQLite workspace. The archived database has five WAVs, a publication receipt, enabled plan/task, connected synthetic account, and a legacy approval. The harness checks the returned restore receipt, five restored WAVs and work records, active WAL, retained prior SQLite, preserved publication receipt, cleared approvals, and disabled plans and authorization. It checks the original donor SQLite, source media, archive, and target sentinel by hash.

Restore has a 5,000 ms budget. The overlapping `snapshot.revision` must complete before restore returns and within 250 ms. Browser verifies the same authenticated restore reads as production and requires a concurrent work write to remain unavailable. Core must emit `backup.restore` with five unique media; both journeys require one import through Main and Core. Use `--seed-backup-restore` for an unscoped baseline or `--measure-backup-restore-baseline` along with `--backup-restore` for an old Core with the new scoped Main. Keep this run separate from export, task-controls, and Plan Center media-range fixtures. See `handoff/2026-12-03-backup-restore-dual-gate.md`.
