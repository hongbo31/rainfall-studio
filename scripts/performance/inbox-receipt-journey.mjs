import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { exerciseBackgroundScan } from "./cover-inbox-journey.mjs";

function identity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.size}`;
}

export function seedInboxReceiptHistory(studio, count) {
  const channel = { id: randomUUID(), workspaceId: randomUUID(), workspaceRef: "isolated-inbox", artistRefs: {}, seriesRefs: {} };
  const receipts = path.join(studio.inboxController().root, "receipts");
  fs.mkdirSync(receipts, { recursive: true });
  const before = [];
  let missing;
  studio.repo.transaction(() => {
    studio.save("settings", { id: "inbox-channel", enabled: true, revision: 1, channel });
    const insert = studio.db.prepare("INSERT INTO inboxReceipts(id,data,receiptKey) VALUES(?,?,?)");
    for (let i = 0; i < count; i++) {
      const id = `isolated-inbox-${i}`;
      const receipt = { receiptVersion: 1, batchId: id, packageHash: "a".repeat(64), workspaceId: channel.workspaceId,
        importedAt: "2026-12-08T00:00:00.000Z", status: "imported", items: [] };
      insert.run(id, JSON.stringify({ id, receiptKey: id, channelId: channel.id, receipt }), id);
      const file = path.join(receipts, `${id}.json`);
      if (i === 0) missing = { file, receipt };
      else {
        fs.writeFileSync(file, JSON.stringify(receipt, null, 2), { flag: "wx" });
        before.push({ file, stamp: identity(file) });
      }
    }
  });
  return { count, missing, before };
}

export async function exerciseInboxReceiptHistory(page, { count, missing, before }, readEvents) {
  const result = await exerciseBackgroundScan(page, { historyReceipts: count }, readEvents, { key: "inboxReceipts", phase: "inbox.scan" });
  const rewritten = before.filter(({ file, stamp }) => {
    try { return identity(file) !== stamp; } catch { return true; }
  }).length;
  let restored = false;
  try {
    restored = JSON.stringify(JSON.parse(fs.readFileSync(missing.file, "utf8"))) === JSON.stringify(missing.receipt);
  } catch { /* Report the failed repair along with the timing samples. */ }
  if (rewritten) result.failures.push({ name: "inboxReceipts.unchangedFilesWritten", measured: rewritten, budget: 0 });
  if (!restored) result.failures.push({ name: "inboxReceipts.missingFileRestored", measured: 0, budget: 1 });
  return { ...result, rewritten, restoredMissingReceipt: restored };
}
