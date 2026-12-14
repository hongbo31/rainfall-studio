# Fanqie Prepared Materials Seven-Day Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bound app-owned Fanqie upload derivatives to seven days without losing original songs, receipts, or safe recovery.

**Architecture:** A material manifest records creation and identity. A background Main sweeper reconciles durable job references and active leases before bounded deletion. Job metadata survives expired derivatives; recovery rechecks the official site and original source before any new upload.

**Tech Stack:** TypeScript, Node filesystem, existing Fanqie Main broker, SQLite-backed Studio data, Node tests.

**Spec:** [Seven-day design](../../../handoff/2026-12-03-fanqie-prepared-seven-day-design.md)

**Implementation status (2026-12-03):** Core cleanup, Main scheduler, broker reconciliation, same-process WAV reuse and read-only audit are implemented in the current worktree. Focused tests, typecheck and background build pass. The live E data root and visible Windows client have not been switched or cleaned; see [implementation handoff](../../../handoff/2026-12-03-fanqie-prepared-seven-day-implementation.md). The checklist below retains the original work breakdown rather than representing current completion.

## Global Constraints

- Delete only direct UUID children of the configured data root's `prepared/fanqie` folder; refuse links and unexpected contents.
- TTL is seven 24-hour periods from derivative creation, not from the last journal update.
- Preserve original media, configured download folders, job JSON, receipts, hashes, and pending official-site verification.
- Never automatically resubmit a song because its derivative expired.
- Both browser and Windows clients use the same cleanup and recovery logic; tests run headlessly.

## Review Focus

- Activity at the seven-day boundary: lease and browser I/O finish before deletion.
- Old unknown submission at or after final confirmation: receipt verification precedes any new preparation.
- Corrupt or missing journal: no outside-root deletion, diagnostic recorded.
- Repeated same WAV across jobs: cleanup of one derivative does not break another.
- Restart and workspace switch mid-sweep: no wrong-root or double deletion.

---

### Task 1: Durable manifest and file ownership

**Files:** Modify `src/main/fanqie/materials.ts`; create `src/main/fanqie/prepared-retention.ts`; test `tests/fanqie-prepared-retention.test.mjs`.

**Interfaces:** `prepareFanqieWorkMaterials` records UUID, creation time, source/derivative digest. New module exports `inspectPreparedFolder(root, id)` and refuses any path outside the canonical prepared root.

- [ ] Write failing tests for new manifest, existing files, links, unexpected entries and path traversal; run to RED.
- [ ] Add manifest creation after successful material preparation and cleanup on preparation failure; run to GREEN.
- [ ] Test browser and Windows data-root resolution without hard-coded drive letters.

### Task 2: Receipt-safe lifecycle and expiry state

**Files:** Modify `src/main/fanqie/upload-broker.ts`, `src/main/fanqie/directory-run.ts`, shared Fanqie status types and UI labels as needed; extend retention tests.

**Interfaces:** Broker exposes active prepared-directory leases; job readback reports derivative availability separately from external submission outcome.

- [ ] Write failing tests for `uploading`, pre-confirmation `unknown`, final-confirmation `unknown`, `contract_pending`, `recorded`, and stopped runs.
- [ ] Keep durable job evidence when derivatives expire; require official-site reconciliation and original-source re-preparation before retry.
- [ ] Verify no expired derivative causes automatic submission or a false success.

### Task 3: Bounded background sweeper

**Files:** Implement `src/main/fanqie/prepared-retention.ts`; wire into the Main lifecycle near existing diagnostic retention; add restart/concurrency tests.

**Interfaces:** `previewPreparedRetention(root, now)` reports counts/bytes by reason. `sweepPreparedRetention(root, now, limit)` processes a bounded batch; scheduler runs after Core is ready and at Beijing midnight daily, guarded by workspace generation.

- [ ] Write RED tests for 7-day boundary, active lease, symlink/junction, damaged manifest, cross-root path, cancellation and idempotence.
- [ ] Implement referenced-path snapshot, final recheck and bounded deletion outside Core's write queue; run tests to GREEN.
- [ ] Record removed bytes, skipped reasons and failures; verify 4,000+ synthetic folders do not stall interactive Core queries.

### Task 4: Legacy inventory and controlled rollout

**Files:** Add an audit/preview CLI under `scripts/` and tests; update `handoff/`, `docs/project/board.md` and the desktop release notes.

- [ ] Classify old folders by reference, official receipt and in-use state; use latest file mtime only as conservative legacy age evidence.
- [ ] Run read-only preview against the actual E data root and record candidate IDs/counts/bytes without credentials or song content.
- [ ] Trial cleanup only after path ownership, current process, backup and rollback pointers are checked; compare bytes and job-state snapshots before/after each small batch.
- [ ] Run focused Fanqie tests, TypeScript, browser background build, hidden Windows gate and release candidate verification. Keep original data untouched.

### Task 5: Duplicate-byte reduction within seven days

**Files:** Extend `src/main/fanqie/materials.ts` and retention module; add duplicate-content tests.

- [ ] Add RED test: two identical source audios generate two distinct job paths but only one physical derivative payload; different conversion settings remain separate.
- [ ] Implement content-keyed reuse only after SHA and byte validation, with safe same-volume linking or fallback copy.
- [ ] Verify one job's expiry does not invalidate the other's file or journal; measure physical disk usage and runtime on a synthetic batch.
