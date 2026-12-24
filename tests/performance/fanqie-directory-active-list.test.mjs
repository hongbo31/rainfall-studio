import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const project = path.resolve(import.meta.dirname, "../..");
const { outputFiles } = buildSync({
  stdin: { resolveDir: project, contents: `
    export { Repository } from "./src/core/database";
    export { PlanCenterService } from "./src/core/plan-center";
    export { planFanqieDirectoryAction } from "./src/core/plan-fanqie-directory";
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), project,
);
const { Repository, PlanCenterService, planFanqieDirectoryAction } = mod.exports;

test("Fanqie directory polling returns eligible active runs in insertion order without decoding finished history", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = () => new Date("2026-12-22T09:34:38Z");
  const center = new PlanCenterService(repo, { now, recoverDispatching: false });
  const studio = { repo, now, mode: "production", planCenterService: () => center };
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, name: "Fixture Fanqie", provider: "fanqie" });
  const plan = center.save({ expectedRevision: null, plan: {
    id: randomUUID(), title: "Fixture directory", artistId: "", count: 1,
    material: { source: "workflow" }, schedule: { kind: "daily", localTime: "09:00" },
    outputs: { lyrics: false, music: false, cover: false }, text: {}, music: { route: "manual" },
    workflow: { accountId, platform: "fanqie", graph: { nodes: ["publish:fanqie"], edges: [] },
      mode: "musician", inspiration: "", maxRewrites: 0, publications: [{ platform: "fanqie", accountId }] },
  } });
  const active = center.run({
    id: plan.id, expectedRevision: plan.revision, summaryHash: center.preview({ id: plan.id }).summaryHash,
    requestId: randomUUID(), source: "manual", confirmPublication: true,
  });
  const save = (run, extras) => {
    const id = randomUUID();
    repo.save("settings", { id: `plan-center:run:${id}`, value: { ...run, id, requestId: id, ...extras } });
    return id;
  };
  const nextId = save(active, { state: "running", planId: "first-by-index", prepareContract: true });
  save(active, { state: "waiting", stopRequested: true });
  save(active, { state: "blocked" });
  save(active, { state: "stopping" });
  save(active, { state: "waiting", snapshot: { ...active.snapshot,
    authorization: { ...active.snapshot.authorization, publish: false } } });
  const legacySnapshot = { ...active.snapshot };
  delete legacySnapshot.authorization;
  const insert = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  repo.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const id = `fixture-history-${i}`;
      const key = `plan-center:run:${id}`;
      insert.run(key, JSON.stringify({ id: key, value: {
        ...active, id, requestId: id, state: ["completed", "stopped", "failed"][i % 3],
        snapshot: i % 2 ? active.snapshot : legacySnapshot,
      } }));
    }
  });

  const fullRead = t.mock.method(repo, "settingsByPrefix");
  const indexedRead = t.mock.method(repo, "activePlanCenterRuns");
  const samples = [];
  for (let index = 0; index < 30; index++) {
    const start = performance.now();
    const result = planFanqieDirectoryAction(studio, "list", {});
    samples.push(performance.now() - start);
    assert.deepEqual(result, [
      { id: active.id, state: active.state, reconcile: false,
        target: active.snapshot.workflow.publications[0], prepareContract: active.prepareContract },
      { id: nextId, state: "running", reconcile: false,
        target: active.snapshot.workflow.publications[0], prepareContract: true },
    ]);
  }
  samples.sort((a, b) => a - b);
  const scanned = fullRead.mock.calls.filter(call => call.arguments[0] === "plan-center:run:");
  t.diagnostic(`10,000 terminal runs, 30 polls, P95 ${samples[28].toFixed(2)} ms, max ${samples.at(-1).toFixed(2)} ms, ` +
    `history-scan calls ${scanned.length}, indexed result rows ${indexedRead.mock.calls[0]?.result.length ?? 0}`);
  assert.equal(scanned.length, 0, "polling must not scan the run history");
  assert.equal(indexedRead.mock.callCount(), 30);
  assert.ok(indexedRead.mock.calls.every(call => call.arguments[0] === true && call.result.length === 6),
    "each poll must only read the six active-state records, ordered by insertion");
});
