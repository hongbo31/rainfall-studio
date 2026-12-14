# Owned Disk Artifact Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop unbounded growth of Rainfall Studio's rebuildable runtime and temporary artifacts.

**Architecture:** Keep cleanup scoped to the BAT's resolved private workspace and the build system's recorded artifacts. Each cleaner validates ownership and liveness before deletion. Startup and Beijing midnight invoke the same idempotent sweep.

**Tech Stack:** PowerShell 7, Node.js test runner, Windows process inspection.

**Spec:** `docs/superpowers/specs/2026-12-03-owned-disk-artifact-retention.md`

## Global Constraints

- No hardcoded drive or username; preserve verified desktop data root, current package, rollback package, works, configuration, and browser sessions.
- No visible app launch or restart during verification. Never delete live E workspace artifacts during development.
- Update `handoff/` with evidence and rollback.

## Review Focus

- Active `source-*` snapshot remains intact even when older than seven days.
- Snapshot junction cannot cause cleanup of shared media tools.
- Process inspection failure causes a safe skip.
- Unknown build directories without ownership records remain untouched.
- Sleep past Beijing midnight runs one catch-up sweep.

### Task 1: BAT runtime and owned temp cleanup

**Files:** `scripts/Start-Rainfall-Browser.ps1`, a focused helper in `scripts/`, a dedicated test in `tests/`, and a handoff entry.

- [ ] Write failing tests in a temporary workspace for age boundary, active snapshot, junction and midnight behavior.
- [ ] Run them and confirm the expected failures.
- [ ] Implement a guarded sweep that receives the resolved BAT workspace and current snapshot.
- [ ] Run tests, PowerShell parse and background `-BuildOnly` check; verify no real E deletion occurred.

### Task 2: Build artifact policy

**Files:** existing `scripts/Build-ArtifactRetention.ps1`, dedicated tests and handoff only if audit establishes a safe new boundary.

- [ ] Classify current build folders by ownership record, process use and desktop pointer.
- [ ] Add an automatic rule only for confidently owned, ended temporary runs or caches; keep unattributed history.
- [ ] Test and verify with temporary roots, then report reclaimable amount separately from retained unknowns.

### Task 3: Integration

- [ ] Port exact compatible changes between the isolated worktree and active E source without overwriting unrelated edits.
- [ ] Run tests, TypeScript/build gates where affected, and read-only audit of active roots.
- [ ] Update `handoff/PROJECT-HANDOFF.md` and report which changes require next BAT launch or installed-client update.
