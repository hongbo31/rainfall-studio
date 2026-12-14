# Upload unit lifecycle reads by state, binding, batch, and kind (2026-12-02)

## Root cause and changes

Several reachable lifecycle paths loaded every upload `unit` row and parsed its JSON before filtering: startup recovery, shutdown pause, binding revocation, simulation publishing tick/batch controls, and the first TME UI API call. As the archive grows, unrelated submitted works made these operations progressively slower.

- `src/core/database.ts` adds rebuildable partial indexes `units_recovery_state_idx`, `units_binding_revocable_idx`, and `units_tme_batch_idx`; adds instrumented `unitsNeedingRecovery()`, `unitsForBindingRevocation()` and `tmeUiaUnits()` reads.
- `src/core/studio.ts` uses scoped reads during recovery, close and binding revocation.
- `src/core/publishing.ts` uses the existing indexed `rowsForBatch()` for batch actions/results and the active-state index for simulation tick selection.
- `src/core/tme-drafts.ts` restricts batch unit reads to `kind='tme_uia'`, using the TME partial index for both global TME lifecycle recovery and batch details.
- `tests/performance/unit-recovery-scoped-read.test.mjs` seeds over 20,000 synthetic units; it checks query plans, index-building fallback, existing state transitions, and TME/binding routes through `Studio.call`.

Behavior is preserved: `COMMITTING → SUBMISSION_UNKNOWN`; `READY/PREPARING/UPLOADING/UPLOADED/RETRY_WAIT → PAUSED` with `previousState`; binding revocation leaves `SUBMITTED`, `SUBMISSION_UNKNOWN` and `CANCELLED` unchanged, and blocks other matching rows (including legacy rows with no state). Batch operations still filter to the requested batch and previous state predicates.

## Measurement and validation

The complete serial performance suite's synthetic fixture contained 20,011 unit rows:

- Startup/close recovery: full table parse P95 **15.48ms** → indexed P95 **0.08ms** (6 matching rows).
- Binding revoke: full table filter P95 **11.13ms** → indexed P95 **0.07ms** (2 matching rows).
- TME lifecycle list: full table filter P95 **11.21ms** → TME partial-index P95 **0.22ms** (2 matching rows).

Validation:

- Final combined workflow-equivalent performance/Core/Renderer command after adjacent account-local artist and creation-status query work: 128 tests, **127 passed, 0 failed, 1 skipped** because the Windows host disallows creating a file symlink.
- `node node_modules/typescript/bin/tsc --noEmit` passed.
- Isolated Desktop Main/preload/Core/Renderer build passed after all changes in this continuation at `../rainfall-studio-build/performance-governance-final-20261202/desktop-build`.
- Existing `tests/integration/queue.test.cjs` and `studio.test.cjs` did not start because `csv-parse/sync` is missing from this working tree. The new isolated Core fixture exercised binding revoke and `tme.batches` through `Studio.call`; those two legacy CJS suites are not counted as passing.

## Impact and remaining verification

These changes narrow database reads and JSON parsing; they do not remove or migrate user records. The indexes are rebuildable. Existing databases with large tables use deferred index creation; reads strip `INDEXED BY` while the index is pending, and the regression verifies the fallback. All measurement data lived in temporary synthetic SQLite files. No verified desktop pointer, user library, account data, or production dataRoot was read. No visible client, GitHub Actions run, or visual Windows acceptance was performed. Synthetic query P95 does not equal real-library cold startup or visible UI response.

Continue the full performance-governance audit; remaining startup initializers, history sources, and visible Browser/Electron journeys still need evidence.

## Rollback

Restore the previous full `units` scans in `Studio`, `publishing.ts`, and `TmeDraftService.batchUnits()`. Remove the three Repository helpers, their partial indexes, and this regression test. The indexes are disposable SQLite structures; no user data rollback is needed.
