import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: 'export { Repository } from "./src/core/database";' },
  platform: "node", packages: "external", bundle: true, format: "cjs", write: false,
});
const runtime = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  runtime, runtime.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository } = runtime.exports;

test("legacy and DOT receipt pages keep channel, workspace, row order, and fixed sweep bounds", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const channel = "fixture-channel", workspace = "fixture-workspace";
  const saved = (id, channelId, batchId = id) => ({ id, receiptKey: id, channelId, receipt: { batchId } });
  const dot = (id, channelId, workspaceId) => ({ id: `dot-delivery-receipt:${id}`, channelId, workspaceId });
  const insert = repo.db.prepare("INSERT INTO inboxReceipts(id,data,receiptKey) VALUES(?,?,?)");
  const insertSetting = repo.db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
  repo.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const legacy = saved(`unrelated-${i}`, "unrelated-channel", "Exact-batch");
      insert.run(legacy.id, JSON.stringify(legacy), legacy.receiptKey);
      const modern = dot(i, i % 2 ? channel : "unrelated-channel", "unrelated-workspace");
      insertSetting.run(modern.id, JSON.stringify(modern));
    }
    repo.save("inboxReceipts", saved("selected-a", channel, "Exact-batch"));
    repo.save("inboxReceipts", saved("selected-b", channel, "exact-batch"));
    repo.save("settings", dot("a", channel, workspace));
    repo.save("settings", dot("b", channel, workspace));
  });
  const legacyEnd = repo.inboxReceiptScanEndRowId(), dotEnd = repo.dotDeliveryReceiptScanEndRowId();
  repo.save("inboxReceipts", saved("after-snapshot", channel));
  repo.save("settings", dot("after-snapshot", channel, workspace));
  samples.length = 0;
  const first = repo.inboxReceiptRowsForChannel(channel, 0, legacyEnd, 1);
  assert.deepEqual(first.map(row => row.receipt.batchId), ["Exact-batch"]);
  assert.deepEqual(repo.inboxReceiptRowsForChannel(channel, first[0].rowId, legacyEnd, 50).map(row => row.receipt.batchId), ["exact-batch"]);
  assert.equal(repo.inboxReceiptByBatch(channel, "Exact-batch").batchId, "Exact-batch");
  assert.equal(repo.inboxReceiptByBatch(channel, "EXACT-BATCH"), null);
  const dotFirst = repo.dotDeliveryReceiptRows(channel, workspace, 0, dotEnd, 1);
  assert.deepEqual(dotFirst.map(row => row.row.id), ["dot-delivery-receipt:a"]);
  assert.deepEqual(repo.dotDeliveryReceiptRows(channel, workspace, dotFirst[0].rowId, dotEnd, 50).map(row => row.row.id), ["dot-delivery-receipt:b"]);
  assert.deepEqual(samples.map(sample => [sample.name, sample.rows]), [
    ["inbox-receipts.channel-page", 1], ["inbox-receipts.channel-page", 1],
    ["inbox-receipts.by-batch", 1], ["inbox-receipts.by-batch", 0],
    ["dot-delivery-receipts.scope-page", 1], ["dot-delivery-receipts.scope-page", 1],
  ]);

  const plan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM inboxReceipts
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.channelId') END=?
      AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`).all(channel, 0, legacyEnd, 1);
  assert.ok(plan.some(row => /inbox_receipts_channel_idx .*rowid/.test(row.detail)), JSON.stringify(plan));
  assert.ok(!plan.some(row => row.detail.includes("TEMP B-TREE")), JSON.stringify(plan));
});
