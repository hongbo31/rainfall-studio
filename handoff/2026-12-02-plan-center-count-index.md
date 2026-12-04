# Plan Center dashboard total-count index (2026-12-02)

## Finding and change

The 10,000-plan Electron dashboard journey reports the Plan Center definition-page phase at roughly 44 ms P95, close to its 50 ms synthetic Core page gate. The count query used the general settings primary-key range although a plan-only partial index already existed for dashboard ordering. `Repository.planCenterDefinitionPage()` now explicitly selects `settings_plan_center_definition_created_idx` for the exact-count scan. The existing `prepare()` compatibility logic strips `INDEXED BY` while this index is pending asynchronous creation in a large legacy database.

The focused 10,000-plan test now checks that the count plan uses this index and simulates the pending-index fallback by dropping it and marking it deferred. The page remains correct through fallback and after index recreation. The focused full-page Core P95 was 19.01 ms; an earlier run before the hint measured 20.67 ms, but this is not a paired clean baseline. A small isolated SQLite probe measured count P95 at 0.281 ms through the primary-key range and 0.167 ms through the partial index.

## Validation

- `node --test tests/performance/plan-center-dashboard-page.test.mjs`: passed; 10,000 synthetic plans, exact search/count, page ordering, count/page index plans, and deferred-index fallback.
- Hidden Electron 10x unique-timestamp journey: passed; Main/Core dashboard P95 65.5/45.4 ms, queue wait 0/0.1 ms, Plan Center definition phase 44.6 ms. Relative comparison against the preceding candidate passed 21/21. The definition phase was effectively unchanged from 44.4 ms, so no end-to-end speedup is claimed.
- Full Windows workflow-equivalent serial test set: 110 passed, 1 skipped by host symlink policy, 0 failed.
- `node_modules/.bin/tsc.cmd --noEmit`: passed.
- Isolated Desktop build: passed at `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-plan-count-index`.

Reports are under `../rainfall-studio-build/performance-governance-continued-20261202/`, including `electron-journey-10x-unique-count-index.json` and `electron-comparison-10x-unique-count-index.json`. All data were synthetic and temporary; Electron was hidden. No production dataRoot or user library was accessed.

## Limits and rollback

This narrows the count query to the plan-only index, but the full Electron phase did not measurably improve and remains near its 50 ms focused budget under this synthetic workload. The CI suite and report should continue to track it. Revert the `INDEXED BY` hint and the count-plan/fallback assertions to restore the previous optimizer-selected query; no user records or schema data are changed by this code path.
