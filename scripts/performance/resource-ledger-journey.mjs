import assert from "node:assert/strict";

const samples = 10;
const budgetMs = 250;
const submissionBuckets = 30;

export function seedResourceLedger(studio, historicalRows) {
  const history = studio.ensureBucket("cost", "synthetic-resource-history", "2026-01-01", historicalRows);
  const submissions = Array.from({ length: submissionBuckets }, (_, index) =>
    studio.ensureBucket("submission_target", `synthetic-resource-${index}`, "2026-01-01", 10));
  const insert = studio.db.prepare("INSERT INTO ledger(id,data,operationId,bucketId,eventKey) VALUES(?,?,?,?,?)");
  const save = (id, bucketId, kind, amount, reservedAmount) =>
    insert.run(id, JSON.stringify({ id, operationId: id, bucketId, eventKey: id, kind, amount, reservedAmount }), id, bucketId, id);
  studio.repo.transaction(() => {
    for (let i = 0; i < historicalRows; i++) save(`synthetic-resource-history-${i}`, history.id, "settle", 1, 0);
    for (const [index, bucket] of submissions.entries()) {
      save(`synthetic-resource-charge-${index}`, bucket.id, "settle", 2, 0);
      save(`synthetic-resource-hold-${index}`, bucket.id, "reserve", 1);
    }
  });
  return { historicalRows, submissionBuckets };
}

export async function exerciseResourceLedger(page, fixture) {
  const durations = [];
  for (let i = 0; i < samples; i++) {
    const { durationMs, submissions } = await page.evaluate(async () => {
      const start = performance.now();
      const snapshot = await window.rainfall.call("snapshot", {});
      const durationMs = performance.now() - start;
      if (!snapshot?.ok) throw Error("RESOURCE_LEDGER_SNAPSHOT_FAILED");
      return { durationMs, submissions: snapshot.value.resources.submissions };
    });
    assert.equal(submissions.length, fixture.submissionBuckets);
    for (const [index, bucket] of submissions.entries()) {
      assert.deepEqual([bucket.scope, bucket.reserved, bucket.spent, bucket.available],
        [`synthetic-resource-${index}`, 1, 2, 7]);
    }
    durations.push(durationMs);
  }
  durations.sort((left, right) => left - right);
  const p95Ms = Number(durations[Math.ceil(samples * 0.95) - 1].toFixed(1));
  return { ...fixture, samples, p95Ms, budgetMs, failures: p95Ms <= budgetMs ? [] :
    [{ name: "snapshot.resourceLedger.p95Ms", measured: p95Ms, budget: budgetMs }] };
}
