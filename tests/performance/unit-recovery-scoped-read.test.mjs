import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: "export { Repository } from './src/core/database'; export { Studio } from './src/core/studio';", resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
const { Repository, Studio } = compiled.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("upload lifecycle reads only indexed units and preserves recovery and revocation behavior", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-unit-recovery-"));
  let repository;
  let studio;
  t.after(() => {
    studio?.repo.close();
    repository?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const filename = path.join(root, "production", "library.sqlite");
  repository = new Repository(filename);
  const completedCount = 20_000;
  const recoveryStates = ["COMMITTING", "READY", "PREPARING", "UPLOADING", "UPLOADED", "RETRY_WAIT"];
  const bindingId = randomUUID();
  const tmeBatchId = randomUUID();
  const otherTmeBatchId = randomUUID();
  repository.save("bindings", { id: bindingId, status: "active", targets: [] });
  repository.save("batches", { id: tmeBatchId, kind: "tme_uia", state: "TME_SUBMITTED" });
  repository.save("batches", { id: otherTmeBatchId, kind: "tme_uia", state: "TME_SUBMITTED" });
  repository.transaction(() => {
    for (let index = 0; index < completedCount; index++)
      repository.save("units", { id: `submitted-${String(index).padStart(5, "0")}`, bindingId, state: "SUBMITTED", title: `合成作品 ${index}` });
    for (const state of recoveryStates)
      repository.save("units", { id: `recovery-${state}`, ...(state === "READY" ? { bindingId } : {}), state, title: `待恢复 ${state}` });
    repository.save("units", { id: "terminal-unknown", bindingId, state: "SUBMISSION_UNKNOWN" });
    repository.save("units", { id: "terminal-cancelled", bindingId, state: "CANCELLED" });
    repository.save("units", { id: "legacy-unit-without-state", bindingId });
    repository.save("units", { id: "tme-batch-match", kind: "tme_uia", batchId: tmeBatchId, state: "TME_SUBMITTED" });
    repository.save("units", { id: "tme-other-batch", kind: "tme_uia", batchId: otherTmeBatchId, state: "TME_SUBMITTED" });
  });

  const index = "units_recovery_state_idx";
  const queryPlan = repository.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM units INDEXED BY ${index}
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN
      ('COMMITTING','READY','PREPARING','UPLOADING','UPLOADED','RETRY_WAIT') ORDER BY rowid`).all()
    .map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));

  const timings = [];
  for (let index = 0; index < 30; index++) {
    const startedAt = performance.now();
    const rows = repository.unitsNeedingRecovery();
    timings.push(performance.now() - startedAt);
    assert.equal(rows.length, recoveryStates.length);
  }
  const p95Ms = percentile95(timings);
  const fullScanTimings = [];
  for (let index = 0; index < 30; index++) {
    const startedAt = performance.now();
    const rows = repository.all("units").filter(unit => recoveryStates.includes(unit.state));
    fullScanTimings.push(performance.now() - startedAt);
    assert.equal(rows.length, recoveryStates.length);
  }
  const fullScanP95Ms = percentile95(fullScanTimings);
  t.diagnostic(`20,011 synthetic units: full scan P95 ${fullScanP95Ms.toFixed(2)}ms; indexed recovery query P95 ${p95Ms.toFixed(2)}ms (6 unfinished rows; budget 50ms)`);
  assert.ok(p95Ms <= 50, `recovery query P95 exceeded 50ms: ${p95Ms.toFixed(2)}ms`);

  const revocationIndex = "units_binding_revocable_idx";
  const revocationPlan = repository.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM units INDEXED BY ${revocationIndex}
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.bindingId') END=?
      AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END NOT IN ('SUBMITTED','SUBMISSION_UNKNOWN','CANCELLED'))
    ORDER BY rowid`).all(bindingId).map(row => row.detail).join(" ");
  assert.match(revocationPlan, new RegExp(revocationIndex));
  const revokeTimings = [];
  for (let index = 0; index < 30; index++) {
    const startedAt = performance.now();
    const rows = repository.unitsForBindingRevocation(bindingId);
    revokeTimings.push(performance.now() - startedAt);
    assert.deepEqual(rows.map(unit => unit.id), ["recovery-READY", "legacy-unit-without-state"]);
  }
  const revocationP95Ms = percentile95(revokeTimings);
  const fullRevocationTimings = [];
  for (let index = 0; index < 30; index++) {
    const startedAt = performance.now();
    const rows = repository.all("units").filter(unit => unit.bindingId === bindingId &&
      !["SUBMITTED", "SUBMISSION_UNKNOWN", "CANCELLED"].includes(unit.state));
    fullRevocationTimings.push(performance.now() - startedAt);
    assert.deepEqual(rows.map(unit => unit.id), ["recovery-READY", "legacy-unit-without-state"]);
  }
  const fullRevocationP95Ms = percentile95(fullRevocationTimings);
  t.diagnostic(`20,011 synthetic units: binding revoke full scan P95 ${fullRevocationP95Ms.toFixed(2)}ms; indexed read P95 ${revocationP95Ms.toFixed(2)}ms (2 matching rows; budget 50ms)`);
  assert.ok(revocationP95Ms <= 50, `binding revocation query P95 exceeded 50ms: ${revocationP95Ms.toFixed(2)}ms`);

  const tmeIndex = "units_tme_batch_idx";
  const tmeQueryPlan = repository.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM units INDEXED BY ${tmeIndex}
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_uia'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END=? ORDER BY rowid`).all(tmeBatchId)
    .map(row => row.detail).join(" ");
  assert.match(tmeQueryPlan, new RegExp(tmeIndex));
  assert.deepEqual(repository.tmeUiaUnits(tmeBatchId).map(unit => unit.id), ["tme-batch-match"]);
  assert.deepEqual(repository.tmeUiaUnits().map(unit => unit.id), ["tme-batch-match", "tme-other-batch"]);
  const tmeTimings = [];
  const tmeFullScanTimings = [];
  for (let index = 0; index < 30; index++) {
    let startedAt = performance.now();
    assert.equal(repository.tmeUiaUnits().length, 2);
    tmeTimings.push(performance.now() - startedAt);
    startedAt = performance.now();
    assert.equal(repository.all("units").filter(unit => unit.kind === "tme_uia").length, 2);
    tmeFullScanTimings.push(performance.now() - startedAt);
  }
  const tmeP95Ms = percentile95(tmeTimings);
  const tmeFullScanP95Ms = percentile95(tmeFullScanTimings);
  t.diagnostic(`20,011 synthetic units: TME lifecycle full scan P95 ${tmeFullScanP95Ms.toFixed(2)}ms; indexed read P95 ${tmeP95Ms.toFixed(2)}ms (2 TME rows; budget 50ms)`);
  assert.ok(tmeP95Ms <= 50, `TME lifecycle query P95 exceeded 50ms: ${tmeP95Ms.toFixed(2)}ms`);

  repository.db.exec(`DROP INDEX ${index}`);
  repository.deferredIndexes.add(index);
  assert.equal(repository.unitsNeedingRecovery().length, recoveryStates.length, "legacy databases remain readable while the background index is pending");
  repository.deferredIndexes.delete(index);
  repository.db.exec(`CREATE INDEX ${index} ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END)
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IN
      ('COMMITTING','READY','PREPARING','UPLOADING','UPLOADED','RETRY_WAIT')`);
  repository.db.exec(`DROP INDEX ${revocationIndex}`);
  repository.deferredIndexes.add(revocationIndex);
  assert.equal(repository.unitsForBindingRevocation(bindingId).length, 2, "legacy databases remain readable while the binding index is pending");
  repository.deferredIndexes.delete(revocationIndex);
  repository.db.exec(`CREATE INDEX ${revocationIndex} ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.bindingId') END)
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
      OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END NOT IN ('SUBMITTED','SUBMISSION_UNKNOWN','CANCELLED')`);
  repository.db.exec(`DROP INDEX ${tmeIndex}`);
  repository.deferredIndexes.add(tmeIndex);
  assert.equal(repository.tmeUiaUnits(tmeBatchId).length, 1, "TME reads fall back safely before the partial index is ready");
  repository.deferredIndexes.delete(tmeIndex);
  repository.db.exec(`CREATE INDEX ${tmeIndex} ON units(CASE WHEN json_valid(data) THEN json_extract(data, '$.batchId') END)
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_uia'`);

  repository.close();
  repository = undefined;
  studio = new Studio(root, "production");
  assert.equal(studio.repo.get("units", "recovery-COMMITTING").state, "SUBMISSION_UNKNOWN");
  for (const state of recoveryStates.slice(1)) {
    const recovered = studio.repo.get("units", `recovery-${state}`);
    assert.equal(recovered.state, "PAUSED", `${state} keeps its existing pause-on-restart behavior`);
    assert.equal(recovered.previousState, state);
  }
  assert.equal(studio.repo.get("units", "submitted-00000").state, "SUBMITTED");
  assert.equal(studio.repo.unitsNeedingRecovery().length, 0);
  assert.equal(studio.repo.unitsForBindingRevocation(bindingId).length, 2);
  const allRows = studio.all.bind(studio);
  studio.all = table => {
    assert.notEqual(table, "units", "the TME batch listing must not fall back to a global unit scan");
    return allRows(table);
  };
  const tmeBatches = await studio.call("tme.batches");
  assert.deepEqual(tmeBatches.units.map(unit => unit.id), ["tme-batch-match", "tme-other-batch"]);
  studio.all = allRows;
  await studio.call("binding.revoke", { id: bindingId });
  assert.equal(studio.repo.get("units", "recovery-READY").state, "BLOCKED");
  assert.equal(studio.repo.get("units", "legacy-unit-without-state").state, "BLOCKED", "legacy rows without a state retain the old revoke behavior");
  assert.equal(studio.repo.get("units", "terminal-unknown").state, "SUBMISSION_UNKNOWN");
  assert.equal(studio.repo.get("units", "terminal-cancelled").state, "CANCELLED");
  assert.equal(studio.repo.get("units", "submitted-00000").state, "SUBMITTED");
});
