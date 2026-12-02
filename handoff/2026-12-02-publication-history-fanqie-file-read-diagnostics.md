# Fanqie publication-history cold file diagnostics (2026-12-02)

## Cause and change

The 10x default publication-history journey showed the Fanqie filesystem stage as the largest cold-read cost. `src/core/fanqie-publication-history.ts` now reports fixed-name timings for root/directory reads, folder identity/enumeration, receipt-batch wall time, and aggregate lstat/content-read/JSON-parse/schema-validation operations. `src/core/publication-history.ts` correlates them with the current Core request trace through `Studio.recordCorePerformancePhase`; the sample includes only stage names, durations, and counts, never paths, titles, or receipt contents. Per-file operation durations are summed across concurrent workers, so those values can exceed the batch wall-clock time.

The cold read remains bounded at 128 concurrent file workers. A 64-worker trial lowered summed lstat/read latency but did not lower wall time, so it was not kept.

## Measurements

- 3,000 synthetic files, final 128-worker regression run: cold 230.25ms; summed lstat work 7,413.89ms; summed content-read work 17,144.54ms; JSON parse 4.16ms; schema validation 7.27ms; warm P95 23.65ms; 30-second revalidation 65.56ms.
- 10,000 synthetic Fanqie + 10,000 Qishui + 10,000 Tencent receipts, hidden Electron at 128 workers: cold bridge 1,138.2ms; Fanqie receipt batch wall 557.2ms; file-source wall 596.9ms; mapping 91.8ms; JSON parse work 21.3ms; schema validation work 37.0ms. The paired comparison against the same 10x unique-timestamp profile passed 21/21.
- 64-worker paired run: cold bridge 1,169.5ms, receipt batch wall 574.3ms, Fanqie file-source wall 612.8ms; same-profile comparison passed 21/21. This single observation was 31.3ms slower at the bridge and 17.0ms slower in the receipt batch than 128 workers, so the existing 128 setting remains.
- `node --test --test-concurrency=1 tests/performance/*.test.mjs tests/publication-history.test.mjs tests/core-performance.test.mjs tests/renderer-query-scheduler.test.mjs tests/snapshot-refresh.test.mjs`: 119 total, 118 passed, one skipped because this Windows host disallows file-symlink creation, zero failed.
- `node_modules/.bin/tsc.cmd --noEmit`: passed. Isolated Desktop build: `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-fanqie-read-phases`.

Reports: 128-worker journey `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-unique-fanqie-read-phases.json`; its same-profile paired comparison passed 21/21 in `../rainfall-studio-build/performance-governance-continued-20261202/electron-comparison-10x-unique-fanqie-read-phases.json`. The 64-worker comparison is in `../rainfall-studio-build/performance-governance-continued-20261202/electron-comparison-10x-unique-fanqie-read64.json` with candidate `electron-journey-10x-unique-fanqie-read64.json`.

These are synthetic temporary files and a hidden Electron window. The 64 vs 128 result is one paired observation; no stable cold-read speedup is claimed. No production dataRoot or visible client was accessed; GitHub Actions was not run. The verified desktop pointer is absent on this host.

## Rollback

Remove the optional reporter/profile accumulator from `fanqie-publication-history.ts`, remove the callback in `publication-history.ts`, and restore the two-argument `recordCorePerformancePhase` method in `studio.ts`. The existing cache, file identity checks, 128-worker limit, and receipt semantics are unchanged. Remove the associated phase assertions/diagnostics in `tests/performance/publication-history-fanqie-filesystem.test.mjs` if the telemetry is rolled back.
