# Account-scoped local artist reads (2026-12-02)

## Cause and changes

Account-specific artist list, Fanqie directory scan, and download-archive lookup paths loaded every `accountLocalArtists` JSON record and filtered by `accountId` in JavaScript. A growing artist roster therefore increased work even when one account was selected.

- `src/core/database.ts`: added rebuildable partial index `account_local_artists_account_idx` and measured `accountLocalArtistsByAccount(accountId)`.
- `src/core/database.ts` / `src/core/studio.ts`: added `hasAny(table)` using `SELECT 1 … LIMIT 1`; startup's empty-artist check no longer loads and JSON-parses the entire artist roster.
- `src/core/account-local-artists.ts`: account-scoped list and account detach now query only the selected account. Unscoped list continues returning the complete roster; one-time legacy artist migration remains compatible.
- `src/core/fanqie-downloads.ts`: singer list for a Fanqie account uses the scoped repository read.
- `src/core/download-archive.ts`: account-bound performer/recording folder resolution uses the same scoped read.
- `tests/performance/account-local-artist-scope.test.mjs`: 20,001 synthetic artists; verifies exact matches/order, SQLite query plan, full roster compatibility, deferred-index fallback, query telemetry and P95.

The index only adds a derived SQLite lookup structure; artist records are not rewritten. While a large legacy library builds the index in the background, the existing helper strips `INDEXED BY` and returns compatible results.

## Verification

- Full workflow-equivalent performance/Core/Renderer collection: 127 tests, **126 pass, 0 fail, 1 skipped** (Windows host policy blocks creating a file symlink).
- In the final combined serialized run, 20,001 synthetic artist rows: full scan/filter P95 **17.72ms**, account-index query P95 **0.28ms** (3 matches).
- `node node_modules/typescript/bin/tsc --noEmit` passed.
- Isolated Desktop Main/preload/Core/Renderer build passed after the startup `hasAny` change at `../rainfall-studio-build/performance-governance-final-20261202/desktop-build`.
- The test asserts `hasAny("artists")` correctly distinguishes empty/non-empty tables; its SQL selects only existence and reports `jsonMs: 0`.
- The separate legacy CJS integration harness was not rerun successfully: its existing `build/core.cjs` requests `csv-parse/sync`, which is not declared in the current package manifest. The source-bundled scoped repository regression passed.

## Impact and remaining verification

Only account-scoped reads changed. The global roster still returns all artists because those callers need a full list; first-run compatibility migration still scans the old artist library once. Startup's `hasAny` optimization changes only its existence check, not data behavior. Synthetic results do not measure a real user's disk-backed database. No production dataRoot, desktop pointer, account data, or visible client was accessed; GitHub Actions and visual Windows acceptance were not run.

Next, continue auditing startup migrations and other high-growth history sources for full scans, then collect paired Browser/Electron and real-data evidence with the authorized desktop pointer.

## Rollback

Restore the previous `repo.all("accountLocalArtists")` plus JavaScript account filters in the touched call sites, remove `accountLocalArtistsByAccount()`, its partial index, and this performance test. The index can be safely retained or rebuilt; no user data rollback is needed.
