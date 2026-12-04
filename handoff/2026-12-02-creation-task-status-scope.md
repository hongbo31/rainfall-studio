# Creation Workspace task-status scoped reads (2026-12-02)

## Cause and changes

Creation Workspace polls `creationTasks.taskStatus` every four seconds. `PlanCenterService.listCreationTasks()` used to decode every Plan Center plan, every Plan Center run, every item, and every cover inbox record on every poll, then discard all but creation plans, their latest creation run, its item, and a waiting cover error. This made a small status card depend on unrelated publication history.

- `src/core/database.ts`: added rebuildable partial indexes and instrumented reads for creation-draft plans, the latest creation run for selected plan IDs, and waiting cover inbox entries for selected item IDs. Index hints are removed automatically while background index creation is pending.
- `src/core/plan-center/storage.ts`: added validated `creationPlans()` and `latestCreationRuns()` reads.
- `src/core/plan-center/index.ts`: task status now reads only creation plans, each plan's latest creation run, items for those run IDs, and waiting cover entries attached to those item IDs. Existing creation state, reason precedence, plan ordering, and legacy values remain intact.
- `tests/performance/creation-task-status-scope.test.mjs`: creates 20,001 synthetic records in each unrelated history domain and checks result semantics, index query plans, deferred-index fallback, telemetry and P95.

## Verification

- Focused synthetic regression: **1/1 passed**. At 20,001 records per history domain, final full-history emulation P95 **71.65ms**; scoped status P95 **0.91ms** (50ms budget).
- `node node_modules/typescript/bin/tsc --noEmit` passed.
- Isolated Desktop Main/preload/Core/Renderer build passed at `../rainfall-studio-build/performance-governance-final-20261202/creation-task-build`.
- Existing `tests/lyric-writing.test.mjs` was also run: 24/34 passed, 10 failed on known lyric formatting, prompt/rubric expectations (e.g. bracketed section markup, title spacing, and malformed-review status). This query change does not touch those implementations; the failures are outside this performance scope and match the previously noted lyric-writing test failures.
- Final full workflow-equivalent performance/Core/Renderer collection: 128 tests, **127 passed, 0 failed, 1 skipped** (Windows host policy blocks creating a file symlink).

## Impact and remaining verification

Only status-query reads changed; database rows and task lifecycle semantics are unchanged. Creation plans and run histories still remain available through the existing full-detail APIs. Measurements use in-memory synthetic SQLite and are not a production cold-start or visible UI measurement. No user dataRoot, verified desktop pointer, or visible client was accessed; GitHub Actions and visual Windows acceptance remain unverified.

## Rollback

Restore the former `listCreationTasks()` all-history reads, remove the three Repository methods and their partial indexes, remove `CenterStore.creationPlans()` / `latestCreationRuns()`, and delete the focused performance test. The added SQLite indexes are rebuildable and no user-data rollback is needed.
