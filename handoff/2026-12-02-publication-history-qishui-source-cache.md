# Qishui publication-history source cache (2026-12-02)

## Change

Filtering or paging the publication-history view can require a new page result even when the submitted Qishui receipt source has not changed. `src/core/publication-history.ts` now keeps one bounded, in-memory derived Qishui source snapshot per `Studio` instance for up to 10 seconds. Automatic reads (`fresh: false`) may reuse it across different filters. The cache is keyed by `publicationHistoryRevision`, which changes when receipt-related settings or Plan Center run/item records are saved. High-frequency unrelated settings and task/run state writes do not invalidate it.

An explicit refresh (`fresh: true`) always re-reads the source and replaces the cached snapshot if the revision stayed stable during the read. Snapshots with more than 50,000 submitted jobs are not retained. No database schema or persisted data was changed. Browser and Electron use this shared Core path.

## Verification

- `node --test tests/publication-history.test.mjs`: 8 passed. The source-read counter verifies reuse across changed automatic filters, explicit refresh bypass, unrelated-write retention, and invalidation after a Qishui receipt update; the test also checks the updated receipt appears after invalidation.
- `node_modules/.bin/tsc.cmd --noEmit`: passed.
- Workflow-equivalent serial performance suite: 111 total, 110 passed, one skipped because Windows host policy disallows file symlink creation, zero failed.
- Isolated Desktop build: `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-qishui-source-cache`.
- Hidden Electron 10x unique-timestamp journey: passed, same-profile comparator 21/21. Cold bridge 1,158.3ms, warm P95 1.5ms. The first cold query does not benefit from the new cross-filter cache; this result only confirms no measured regression in the existing journey. Report: `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-unique-qishui-source-cache.json`; comparison: `../rainfall-studio-build/performance-governance-continued-20261202/electron-comparison-10x-unique-qishui-source-cache.json`.

The cold source phase was 121.5ms read + 86.0ms receipt mapping on this run; Fanqie file phase was 685.9ms. The run varied from the prior single run, so no cold-read UX improvement is claimed. All fixture data was temporary and synthetic, Electron was hidden, and the verified desktop pointer was absent. No production data or visible client was accessed; GitHub Actions was not run.

## Rollback

Remove `qishuiSourceCacheLimit`, `qishuiSourceCache`, the cache selection/store block around `submittedWorkflowQishuiJobs()`, and the `reuseAutomaticSources` parameter. Restore the previous Qishui repository call. Retain the regression test only if its assertions are moved to a replacement cache implementation; no database rollback is needed.
