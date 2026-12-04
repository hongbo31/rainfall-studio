# Runtime Artifact Retention Implementation Plan

> **For agentic workers:** Use the existing isolated worktree and implement task by task with failing tests first.

**Goal:** Run safe seven-day cleanup at startup and Beijing midnight in both BAT and installed EXE, including sleep recovery.

**Architecture:** Keep the BAT workspace cleanup in its PowerShell owner script; it already resolves paths from its own source, protects active snapshots, and uses a 30-second date check. Main schedules data-root cleanup through the existing Beijing midnight heartbeat and only deletes explicitly app-owned diagnostic and crash artifacts. Formal media, login profiles, installed packages, rollback packages, and unmarked build QA folders remain protected.

**Tech Stack:** PowerShell 7, Electron Main, Node filesystem, Node test runner.

## Task 1: Verify BAT artifact retention

- [x] Inspect current BAT script and its retention helper in the actual E source.
- [x] Run the isolated PowerShell fixture.
- [x] Check the current process and path boundaries before any further live cleanup.

## Task 2: EXE data-root retention

- [x] Write a failing test for expired app-owned runtime diagnostics and active/session protection.
- [x] Implement bounded seven-day cleanup using the resolved data root.
- [x] Replace the diagnostic hourly timer with the startup, Beijing midnight, 30-second heartbeat scheduler.
- [x] Verify the same Main path is used by BAT and EXE, without a hard-coded drive.

## Task 3: Delivery

- [x] Run targeted tests, TypeScript, and a hidden desktop build.
- [x] Port only the reviewed changes to the actual E BAT source; preserve its newer unrelated edits.
- [x] Update handoff with scope, validation, limitations, and rollback.
