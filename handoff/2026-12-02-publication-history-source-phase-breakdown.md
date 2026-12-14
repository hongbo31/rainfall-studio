# Publication history source phase breakdown (2026-12-02)

## Cause and change

After reducing repeated timestamp formatting, the 30,000-receipt hidden Electron journey still spent about 1.08 seconds in cold history assembly. The aggregate `tencent` and `qishui` phase labels did not show whether the time was spent in SQL/JSON reads, schema validation, joins, or mapping. `src/core/publication-history.ts` now emits fixed-name, content-free subphase timings for Tencent account indexing, client submission read/validation, unified publication link read, client receipt mapping, external receipt read/mapping, and Qishui submitted-job read/mapping. Existing aggregate phase durations still cover their whole source.

The Tencent link map now aggregates by the composite submission ID + work ID while rows are read. It avoids allocating/filtering a linked-row array for each submission and only joins exact-work links; account attribution continues to use the first exact-work link and destinations retain their link order. Existing tests cover a mismatched-work link and multiple channel targets.

## Measurements

On the 10x unique-timestamp fixture (10,000 plans, 10,000 tasks, and 30,000 publication receipts):

- Before the link-map adjustment, Tencent client-receipt map was 114.47 ms and total Tencent source was 242.83 ms.
- After the adjustment, the map was 105.99 ms and total Tencent was 233.67 ms. This is one run per build and should be read as a modest directional change, not a stable UX claim.
- The final breakdown reported Tencent client-row read 55.80 ms, schema validation 61.02 ms, link query/read 10.20 ms, and client map 105.99 ms.
- Qishui submitted-job SQL/JSON read was 115.27 ms and receipt mapping 76.01 ms.
- Fanqie cold file read was 550.28 ms and file receipt mapping was 89.12 ms.
- Whole cold history bridge was 1,080.9 ms; the same-profile Electron comparator passed 21/21.

The full workflow-equivalent serial test set passed: 110 passed, one skipped because this Windows host disallows file symlinks, zero failed. Publication history tests passed 8/8; `node_modules/.bin/tsc.cmd --noEmit` and isolated Desktop build passed at `../rainfall-studio-build/performance-governance-continued-20261202/desktop-build-history-link-map`.

Reports: `../rainfall-studio-build/performance-governance-continued-20261202/electron-journey-10x-unique-history-subphases.json`, `electron-journey-10x-unique-history-link-map.json`, and `electron-comparison-10x-unique-history-link-map.json`.

All rows/files were synthetic and temporary; Electron was hidden; no production dataRoot, visible UX, or GitHub Actions was used. The verified desktop pointer is absent on this host.

## Next work and rollback

The report points to Qishui's JSON-array query/read (115 ms) and Fanqie file I/O (550 ms) as the largest remaining source costs; Tencent read and schema validation are separate remaining stages. Next, inspect whether a bounded revision-aware derived source cache or a transactionally maintained Qishui receipt projection can remove repeated JSON expansion without losing historical submissions or compatibility with old databases. Do not discard unindexed history or change result ordering/receipt semantics.

To roll back this iteration, restore the old `Map<string, Row[]>` plus per-job workId filter in `publication-history.ts`, and remove the added `endPhase()` source subphase calls. Keep the minute-offset cache and prior unique-timestamp optimization unless separately rolled back. No user records or schema rows are changed.
