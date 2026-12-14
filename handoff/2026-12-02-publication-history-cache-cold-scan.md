# Publication history cache and cold scan follow-up (2026-12-02)

## Why

The 10x Electron journey had 10,000 plans, 10,000 tasks, and 30,000 publication receipts (10,000 each from Fanqie, Qishui, and Tencent). The all-platform cold bridge read took 1,254.8ms and the warm P95 was 425.3ms. Core tracing showed that only three of 22 requests reached the database, but each reached request still cost about 400ms. The cache was being evicted by every repository write, including unrelated scheduler/tick writes. The Renderer also marked its initial request and filter changes as forced-fresh.

The remaining cold scan was mostly Fanqie: 10,000 per-song JSON files required metadata checks, path resolution, reads, and schema parsing. The previous limited concurrency was safe but underutilized local file read capacity.

## Changes

- Initial page load, filter changes, and automatic polling use a 10-second per-Studio result cache. The explicit “刷新记录” action passes `fresh: true` and bypasses it.
- `Repository.publicationHistoryRevision` advances when accounts, artists, works, units, or receipt-source settings change: `plan-fanqie:`, `plan-workflow-publication:`, `tme-ai-submission:`, and `external-publication:tme:`. Generic Core transactions and high-frequency Plan Center run/item state saves do not evict the cache. Deleting a Plan Center run/item through its store and deleting an artist explicitly invalidate it.
- Fanqie upload folders are still canonicalized and directory snapshots keep the existing 30-second full revalidation. Receipt entries are admitted only when `Dirent.isFile()` is true and still pass `lstat`; a duplicate per-file `realpath` check was removed for these already enumerated regular entries. Batched cold reads use at most 128 concurrent workers. Generic batch metadata reads keep their strict realpath check.
- The Electron benchmark distinguishes the initial cold request (`fresh: true`) from warm requests (`fresh: false`). Browser UI coverage verifies that initial load is cacheable and the explicit refresh forces a fresh request.

## Files

- `src/core/database.ts`
- `src/core/publication-history.ts`
- `src/core/fanqie-publication-history.ts`
- `src/core/local-artists.ts`
- `src/core/plan-center/storage.ts`
- `src/shared/publication-history.ts`
- `src/renderer/components/PublicationHistory.tsx`
- `scripts/performance/benchmark-electron-journey.mjs`
- `tests/publication-history.test.mjs`
- `handoff/PROJECT-HANDOFF.md`
- `docs/project/board.md`
- `docs/superpowers/plans/2026-11-30-platform-performance-governance.md`
- `scripts/performance/README.md`

## Validation and impact

- `node --test tests/publication-history.test.mjs tests/performance/publication-history-fanqie-filesystem.test.mjs`: 8/8 passed. This includes UI cache/manual-refresh behavior, source-aware invalidation, directory refresh and in-place file revalidation.
- `node node_modules/typescript/bin/tsc --noEmit`: passed.
- Isolated desktop build passed to `../rainfall-studio-build/performance-governance-final-20261202/desktop-history-cache-read128`.
- Hidden Electron, temporary synthetic 10x data, all-platform repeated timestamp profile: passed. Latest saved report: cold bridge 414.4ms, warm bridge P95 1.2ms, one full database-traced history query across 21 calls, Main/Core queue wait P95 0ms, Core tick P95/P99 20.4/27.7ms, no tick errors. Report: `../rainfall-studio-build/performance-governance-final-20261202/electron-history-cache-selective-revision-10x.json`. A preceding same-path run measured cold bridge 950ms (`electron-history-cache-read128-10x.json`); the difference indicates host/file-cache variance and merits another Windows host run.
- Fanqie filesystem test with 3,000 receipt files: cold 263.80ms, warm P95 23.30ms, 30-second revalidation 71.57ms. The final full-suite test run for this change covered 8 targeted cases; no full repository suite was run.
- Both 10x runs passed the 1,000ms cold budget, but cold timing varied by 536ms. Hidden-window frame/click timings are throttled and are not visible UX measurements.
- Automatic result cache entries can remain up to 10 seconds. Template-only Plan Center run/item edits do not invalidate them; explicit refresh bypasses this. Fanqie external in-place file changes still follow the existing 30-second directory revalidation boundary, even on explicit result refresh.
- Concurrency 128 is bounded but may change disk pressure on slower disks; no HDD profile or real library was measured.
- No production database or data root was opened, no visible app/browser was launched, and no desktop pointer, artwork, configuration, or GitHub Actions workflow was changed.

## Rollback

1. Restore `PublicationHistory.tsx` to request `fresh: true` for the initial/filter path and remove the per-Studio result cache wrapper in `publication-history.ts`; `fresh` can remain an optional compatible schema field or be removed with the benchmark field.
2. Restore the previous broad revision only if needed, and remove the explicit direct-delete invalidation calls in `local-artists.ts` and `plan-center/storage.ts` together with the revision property.
3. In `fanqie-publication-history.ts`, restore per-file `realpath` in the verified-entry branch and set `uploadReceiptReadConcurrency` back to 16 if the new concurrency causes disk pressure.
4. Keep the 30-second folder snapshot freshness behavior and existing receipt schemas; do not delete or rewrite any publication data.

Avoid whole-worktree reset/revert; the workspace contains unrelated in-progress changes.
