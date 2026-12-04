# Publication history minute-offset cache (2026-12-02)

## Finding and change

The 30,000-receipt unique-timestamp fixture still spent most of its receipt-mapping CPU converting each timestamp through `Intl.DateTimeFormat.formatToParts()`. A bounded 2,048-entry LRU now derives the `Asia/Shanghai` UTC offset from formatted wall time once per UTC minute. It verifies the minute's start, last second, and following minute boundary; any interval that shows an offset transition stays on the exact `Intl` formatting path. Stable minutes use UTC getters after applying the measured offset. The offset is derived from the runtime timezone database rather than assuming a fixed UTC+8 offset. Common ISO validation, output seconds, source provenance, and Luxon fallback behavior remain intact.

`tests/publication-history.test.mjs` now compares results to the runtime Shanghai formatter for old local-mean-time dates, DST transition neighborhoods, and current timestamps. The existing invalid leap-day assertion remains.

## Files

- `src/core/publication-history.ts`
- `tests/publication-history.test.mjs`
- `handoff/2026-12-02-publication-history-minute-offset-cache.md`
- `handoff/PROJECT-HANDOFF.md`
- `docs/project/board.md`
- `docs/superpowers/plans/2026-11-30-platform-performance-governance.md`
- `scripts/performance/README.md`

## Validation and measurements

- `node --test tests/publication-history.test.mjs`: 8/8 passed.
- Workflow-equivalent serial performance regression set: 110 passed, one skipped because this Windows host policy disallows creating a file symlink, zero failed.
- `node_modules/.bin/tsc.cmd --noEmit`: passed.
- Isolated Desktop Main/preload/Core/Renderer build: passed at `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-timezone-cache-final`.
- Hidden Electron 10x unique-timestamp journey (10,000 plans, 10,000 tasks, 30,000 receipts): final cold bridge 1,078.3 ms, Core cold 1,075.67 ms, receipt-map phase 73.31 ms, Core queue wait P95 0 ms, tick P95/P99 34.8/55 ms. Candidate budgets passed.
- A same-profile report before this cache measured cold bridge 1,398.1 ms and receipt-map phase 181 ms. Two earlier cache runs measured the map phase at 90.9 and 87.7 ms. The paired comparator against that report passed 21/21 on the final run. One earlier comparison had a single unrelated Main task-page P95 sampling spike (34 ms vs 7.9 ms); its repeat returned to 6.7 ms and passed. Treat end-to-end cold-read deltas as host-sensitive; the phase samples consistently show lower receipt-map time.
- Reports and comparator outputs are under `../rainfall-studio-build/performance-governance-continued-20261202/`, including `electron-journey-10x-unique-timezone-cache-final.json` and `electron-comparison-10x-unique-timezone-cache-final.json`.

All databases/files were temporary synthetic data; Electron ran hidden; no production dataRoot or visible user client was used. GitHub Actions, visible Browser/Electron UX, and an independent Windows host remain unverified.

## Limits and rollback

This optimization targets timestamp-heavy receipt mapping only; Fanqie filesystem reads and other source queries still contribute most of the remaining cold-read duration. The minute-offset cache is process-local and bounded; transition intervals conservatively use exact formatting. To roll back this slice, remove `timezoneOffsetCache`, `timestampParts`, `wallClockMillis`, `timezoneOffsetForMinute`, and the offset-based branch in `timestampFromMillis()`, then remove the added timezone sample rows. Keep the earlier validated ISO fast path and Tencent account grouping unless those changes are separately rolled back. No user data or database schema is changed.
