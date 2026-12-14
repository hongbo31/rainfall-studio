# Publication history filesystem thread-pool experiment (2026-12-02)

## Question and result

The remaining cold all-platform publication-history cost included a 10,000-file Fanqie receipt scan. Before changing the runtime, compare Node's default filesystem worker-pool size (4) with 8 and 16 workers in the existing isolated Electron 10x unique-timestamp journey.

Across three runs at 4 workers, two runs at 8, and three runs at 16, all reports passed the existing absolute budgets. Cold bridge medians were 541.6 ms (4), 722.55 ms (8), and 653.8 ms (16). Receipt-batch wall medians were 262.4 ms, 430.4 ms, and 361.4 ms respectively. The higher worker-pool sizes were slower on this host; keep the default and the existing 128 bounded file workers. These measurements do not establish a universal Windows result, but they provide no evidence to increase the global pool.

## Scope and verification

- Reports and per-run logs: `../rainfall-studio-build/performance-threadpool-20261202/`.
- The fixture used temporary synthetic data (10,000 plans, 10,000 tasks, 30,000 publication receipts) and a hidden Electron window. The parent process passed `UV_THREADPOOL_SIZE` to the Electron child through the benchmark environment.
- No production code, database schema, user data, or runtime configuration changed. No formal dataRoot, visible client, GitHub Actions, or desktop entry was used.
- The benchmark's hidden DOM timing is not visible desktop acceptance. Sample counts are exploratory and do not support changing the default.

## Rollback and next step

To retract this record, remove this handoff and its references from `handoff/PROJECT-HANDOFF.md`, `docs/project/board.md`, and the governance plan. No application rollback is needed. Continue with the next measured bottleneck; do not tune the global thread pool based on this fixture.
