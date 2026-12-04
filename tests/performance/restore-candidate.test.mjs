import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const project = path.resolve(import.meta.dirname, "../..");
const bundle = buildSync({
  stdin: { contents: `
    export { Repository, hash } from "./src/core/database";
    export { prepareRestoreCandidate } from "./src/core/restore-candidate";
  `, resolveDir: project },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const compiled = { exports: {} };
compileFunction(bundle.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project,
);
const { Repository, hash, prepareRestoreCandidate } = compiled.exports;

test("restore revision ignores local search projections and still detects business writes from either connection", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const directory = createPerformanceFixture(prefix);
  const filename = path.join(directory, "versions.sqlite");
  const live = new Repository(filename);
  t.after(() => {
    live.close();
    removePerformanceFixture(directory, prefix);
  });
  const oldGeneralVersion = live.changeVersion();
  const oldRestoreVersion = live.restoreChangeVersion();
  await live.waitForWorkSearchIndex();
  assert.notEqual(live.changeVersion(), oldGeneralVersion);
  assert.equal(live.restoreChangeVersion(), oldRestoreVersion);
  live.save("settings", { id: "user-edit", value: "local" });
  const afterLocal = live.restoreChangeVersion();
  assert.notEqual(afterLocal, oldRestoreVersion);
  const other = new Repository(filename);
  try {
    other.save("settings", { id: "user-edit", value: "external" });
    assert.notEqual(live.restoreChangeVersion(), afterLocal);
  } finally { other.close(); }
});

test("restore candidate records original evidence and separately scrubs the staged database", async t => {
  const prefix = "rainfall-core-perf-fixture-";
  const directory = createPerformanceFixture(prefix);
  const filename = path.join(directory, "candidate.sqlite");
  const original = new Repository(filename);
  let open = original;
  t.after(() => {
    open?.close();
    removePerformanceFixture(directory, prefix);
  });
  const now = () => new Date("2026-12-03T00:00:00.000Z");
  const assetHash = "a".repeat(64);
  const add = (id, value) => original.save("settings", { id, value });
  const grant = add("tme-ai-prepare:grant:test", { suspended: false });
  const preparing = add("tme-ai-prepare:job:preparing", { state: "preparing", revision: 3 });
  const terms = add("tme-ai-prepare:job:terms", { state: "awaiting_terms_review", revision: 2 });
  const run = add("production-flow:run:test", { state: "running", candidateApproved: true, publicationApproval: true });
  const planRun = add("plan-center:run:test", { state: "running" });
  add("plan-center:stage:test", { state: "dispatching" });
  add("publication-task:definition:test", { enabled: true });
  add("publication-task:run:test", { state: "running", logs: [] });
  original.save("settings", { id: "inbox-channel", enabled: true });
  const observation = original.save("settings", { id: "arbitrary-old-id", kind: "tme-official-observation", receipt: "frozen" });
  const draft = original.save("settings", { id: "draft", kind: "tme-draft", draft: { state: "UPLOADING", identity: "saved" } });
  const operation = original.save("operations", { id: "remote", kind: "tme_ai_prepare", state: "dispatching" });
  const ledger = original.save("workflowLedger", { id: "ledger", eventKey: "event", kind: "reserve", amount: 7 });
  const receipt = original.save("inboxReceipts", { id: "receipt", receiptKey: "receipt-key" });
  original.save("assets", { id: "legacy-asset", sha256: assetHash, ext: "wav" });
  original.save("approvals", { id: "approval", allowed: true });
  original.save("accounts", { id: "account", authStatus: "connected", scopes: ["publish"] });
  original.save("accounts", { id: "hidden-account", authStatus: "connected", deleted: true });
  original.db.pragma("user_version=1");
  original.close();
  open = undefined;

  await assert.rejects(prepareRestoreCandidate(filename, now, new Set(), directory), /ASSET_NOT_IN_MANIFEST/);
  const media = new Set([`media/sha256/aa/${assetHash}.wav`]);
  const evidence = await prepareRestoreCandidate(filename, now, media, directory);
  assert.equal(fs.existsSync(filename + "-wal"), false, "prepared database is standalone");
  assert.equal(fs.existsSync(filename + "-shm"), false, "prepared database connections are closed");
  assert.equal(evidence.tmePrepare.get(grant.id), hash(grant));
  assert.equal(evidence.tmePrepare.get(preparing.id), hash(preparing));
  assert.equal(evidence.tmePrepareOperations.get(operation.id), hash(operation));
  assert.equal(evidence.productionFlow.get(run.id), hash(run));
  assert.equal(evidence.planCenter.get(planRun.id), hash(planRun));
  assert.equal(evidence.tmeObservations.get(observation.id), hash(observation));
  assert.equal(evidence.tmeDrafts.get(draft.id), hash(draft));
  assert.equal(evidence.inboxReceipts.get(receipt.id), hash(receipt));
  assert.equal(evidence.workflowLedger.has(hash([ledger.eventKey, ledger])), true);

  const prepared = new Repository(filename);
  open = prepared;
  assert.deepEqual(prepared.all("approvals"), []);
  assert.equal(prepared.get("settings", grant.id).value.suspended, true);
  assert.equal(prepared.get("settings", preparing.id).value.revision, 4);
  assert.deepEqual(prepared.get("settings", terms.id), terms);
  assert.equal(prepared.get("settings", run.id).value.state, "blocked");
  assert.equal(prepared.get("settings", planRun.id).value.state, "stopping");
  assert.equal(prepared.get("settings", "plan-center:stage:test").value.state, "unknown");
  assert.equal(prepared.get("settings", "publication-task:definition:test").value.enabled, false);
  assert.deepEqual(prepared.get("settings", "publication-task:run:test").value, {
    state: "stopped", logs: [{ at: now().toISOString(), state: "stopped", detail: "RESTORED_REQUIRES_REVIEW" }],
    detail: "RESTORED_REQUIRES_REVIEW", updatedAt: now().toISOString(),
  });
  assert.equal(prepared.get("settings", "inbox-channel").enabled, false);
  assert.deepEqual(prepared.get("settings", draft.id).draft, {
    state: "RECONCILE_REQUIRED", identity: null, reason: "RESTORED_REQUIRES_ACCOUNT_REVIEW",
  });
  assert.equal(prepared.get("operations", operation.id).state, "unknown");
  assert.equal(prepared.get("accounts", "account").authStatus, "reauth_required");
  assert.deepEqual(prepared.get("accounts", "account").scopes, []);
  assert.equal(JSON.parse(prepared.db.prepare("SELECT data FROM accounts WHERE id='hidden-account'").get().data).authStatus, "connected");
});
