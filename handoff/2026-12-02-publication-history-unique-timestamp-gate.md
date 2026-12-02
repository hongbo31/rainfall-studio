# Publication history unique-timestamp performance gate (2026-12-02)

## Cause and changes

The 10x dashboard-default history journey covers 10,000 plans, 10,000 tasks, and 30,000 cross-platform receipts. A cold read with unique timestamps took about 1.756 s, while the previous 1 s absolute cold-read budget was calibrated on smaller or repeated-timestamp cases. The unique profile exposed two repeated costs: each ISO timestamp went through Luxon parsing/formatting, and Tencent receipts repeatedly searched the account list.

`src/core/publication-history.ts` now has a validated ISO fast path with a cached Shanghai formatter; uncommon ISO forms retain the Luxon fallback. Tencent accounts are grouped by remote subject before receipt mapping. Invalid calendar dates still produce the prior unknown-date behavior. No publication or receipt semantics were intentionally changed.

The 10x Electron comparison retains a same-profile relative guard of baseline P95 +25% +5 ms. The absolute cold bridge ceiling is now 2,000 ms to cover the measured 30,000-receipt unique-timestamp cold case; warm bridge remains 250 ms. The Browser renderer journey now accepts scale 1 or 10 and the comparator rejects mismatched scales. Windows CI pairs Browser 1x/10x journeys and Electron 1x/10x journeys under both repeated and unique timestamps. Focused performance tests run serially to reduce CPU-contention false failures.

## Files

- `src/core/publication-history.ts`
- `tests/publication-history.test.mjs`
- `scripts/performance/benchmark-electron-journey.mjs`
- `scripts/performance/compare-electron-journey.mjs`
- `scripts/performance/benchmark-renderer-journey.mjs`
- `scripts/performance/compare-renderer-journey.mjs`
- `tests/performance/renderer-journey-gate.test.mjs`
- `.github/workflows/performance-regression.yml`
- `scripts/performance/README.md`
- `docs/superpowers/plans/2026-11-30-platform-performance-governance.md`
- `docs/project/board.md`
- `handoff/PROJECT-HANDOFF.md`

## Validation

- Publication history and related gate tests: 30/30 passed.
- Electron and Renderer gate tests: 21/21 passed.
- Full workflow-like set (`tests/performance/*.test.mjs`, Core performance, query scheduler, snapshot refresh): 110 passed, 1 skipped by Windows symlink host policy, 0 failed.
- `node_modules/.bin/tsc.cmd --noEmit`: passed.
- Prettier YAML parse/format check for `.github/workflows/performance-regression.yml`: passed.
- Isolated Desktop Main/preload/Core/Renderer build: passed at `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-final`.
- Headless Chromium synthetic journeys: 1x and 10x candidate absolute budgets passed. 10x contains 10,000 plans/tasks; Plan/Task ready P95 was 409.8/364.8 ms.
- Hidden Electron 10x repeated-timestamp candidate: cold bridge 974 ms, warm P95 1.8 ms, Main/Core aggregate RPC P95 33/32.5 ms, queue wait P95 0 ms, Core tick P95/P99 38.2/52 ms. Same-profile comparison passed 21/21 against 983.5 ms cold baseline.
- Hidden Electron 10x unique-timestamp candidate: cold bridge 1,380.8 ms (Core history duration 1,378.98 ms), warm P95 1.6 ms, Main/Core aggregate RPC P95 30.1/29.5 ms, queue wait P95 0 ms, Core tick P95/P99 36.6/52.6 ms. Same-profile comparison passed 21/21 against 1,755.8 ms cold baseline (about 21.4% lower).
- `pnpm exec tsc --noEmit` could not start because pnpm attempted an install and rejected ignored dependency build scripts; the already-installed local TypeScript binary completed successfully.

Reports are under `../rainfall-studio-build/performance-governance-continued-20261202/`. Electron windows were hidden, all databases/files were synthetic and temporary, and no external network or production dataRoot was used.

## Not verified and next steps

GitHub Actions has not run. No visible Browser/Electron interaction, verified desktop pointer, production dataRoot, or installed client was available for acceptance. The absolute 2 s cold ceiling should be reviewed against a clean independent Windows host; same-profile relative checks remain enabled meanwhile. Continue investigating synchronous Core/tick and storage growth outside the measured history/dashboard paths.

## Rollback

Revert the ISO fast-path and Tencent subject-grouping change together with its timestamp tests to restore the previous history mapper. Revert the 2 s cold budget and 1x/10x/profile CI matrix only if the corresponding 30,000-receipt fixture is also removed or replaced with a separately budgeted profile. Rollback touches code and synthetic gates only; it does not alter any user library.
