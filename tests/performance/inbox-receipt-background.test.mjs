import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const project = path.resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
require(path.join(project, "tests/fixtures/offline-only.cjs"));
const bundle = buildSync({ stdin: { resolveDir: project, contents: `
  export { Repository } from './src/core/database';
  export { InboxReceiver } from './src/core/inbox/receiver';
  export { InboxService } from './src/core/inbox/service';
` }, platform: "node", bundle: true, format: "cjs", packages: "external", write: false });
const output = { exports: {} };
new Function("module", "exports", "require", "__dirname", bundle.outputFiles[0].text)(output, output.exports, require, project);
const { Repository, InboxReceiver, InboxService } = output.exports;
const fixturePrefix = "rainfall-core-perf-fixture-";
const example = JSON.parse(fs.readFileSync(path.join(project, "docs/integrations/dot-minimal-inbox-example.json"), "utf8"));

function setup(t) {
  const root = createPerformanceFixture(fixturePrefix);
  const repo = new Repository(path.join(root, "test.sqlite"));
  t.after(() => { repo.close(); removePerformanceFixture(root, fixturePrefix); });
  const artistId = randomUUID();
  repo.save("artists", { id: artistId, name: "Offline fixture", revision: 1 });
  const channel = { id: "scope-receipts", workspaceId: "fixture", workspaceRef: example.targetWorkspaceRef,
    artistRefs: { [example.items[0].artistRef]: artistId }, seriesRefs: {} };
  const service = new InboxService(repo, channel);
  return { root, repo, channel, service, makeReceiver: checkpoint => new InboxReceiver(service, root, checkpoint) };
}

function receiptSyncCounter(t, beforeSync) {
  let count = 0;
  const open = fs.promises.open;
  t.mock.method(fs.promises, "open", async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).endsWith(".partial")) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        count++;
        if (beforeSync) await beforeSync();
        return sync();
      };
    }
    return handle;
  });
  return () => count;
}

test("1,000 retained receipts are checked in bounded channel pages without rewriting saved bytes", async t => {
  const { root, repo, channel, makeReceiver } = setup(t);
  const output = path.join(root, "receipts");
  fs.mkdirSync(output);
  const seed = (index, channelId) => {
    const batchId = `batch-${index}`;
    const id = `receipt-${index}`;
    const receipt = { receiptVersion: 1, batchId, packageHash: "0".repeat(64), workspaceId: channel.workspaceId,
      importedAt: "2026-12-08T00:00:00Z", status: "imported", items: [] };
    repo.save("inboxReceipts", { id, receiptKey: id, channelId, receipt });
    return { filename: path.join(output, batchId + ".json"), content: JSON.stringify(receipt, null, 2) };
  };
  const onDisk = [];
  repo.transaction(() => {
    for (let n = 0; n < 1_000; n++) onDisk.push(seed(n, channel.id));
    for (let n = 1_000; n < 1_030; n++) seed(n, "other-channel");
  });
  for (const { filename, content } of onDisk) fs.writeFileSync(filename, content);

  const synchronizations = receiptSyncCounter(t);
  const originalPage = repo.inboxReceiptRowsForChannel.bind(repo);
  const pages = [];
  t.mock.method(repo, "inboxReceiptRowsForChannel", (...args) => {
    const rows = originalPage(...args);
    pages.push({ id: args[0], after: args[1], through: args[2], size: rows.length });
    return rows;
  });
  const originalAll = repo.all.bind(repo);
  t.mock.method(repo, "all", (table, ...args) => {
    assert.notEqual(table, "inboxReceipts", "the receiver must not decode the whole table");
    return originalAll(table, ...args);
  });
  const receiver = makeReceiver();
  t.after(() => receiver.stop());
  const times = [];
  for (let i = 0; i < 8; i++) {
    const start = performance.now();
    await receiver.scanOnce();
    times.push(performance.now() - start);
    assert.equal(receiver.lastError, null);
  }
  assert.equal(synchronizations(), 0);
  assert.deepEqual(pages.map(page => page.size), [128, 128, 128, 128, 128, 128, 128, 104]);
  assert.equal(new Set(pages.map(page => page.through)).size, 1);
  assert.ok(pages.every(page => page.id === channel.id));
  assert.equal(fs.readdirSync(output).length, 1_000);
  times.sort((left, right) => left - right);
  t.diagnostic(`1,000 unchanged receipts: max ${times.at(-1).toFixed(1)}ms per bounded scan, 0 fsyncs`);

  fs.unlinkSync(onDisk[0].filename);
  // In-place, same-length edit still gets repaired by the byte comparison.
  fs.writeFileSync(onDisk[1].filename, onDisk[1].content.replace('"imported"', '"modified"'));
  const restarted = makeReceiver();
  t.after(() => restarted.stop());
  await restarted.scanOnce();
  assert.equal(restarted.lastError, null);
  assert.equal(synchronizations(), 2);
  assert.equal(fs.readFileSync(onDisk[0].filename, "utf8"), onDisk[0].content);
  assert.equal(fs.readFileSync(onDisk[1].filename, "utf8"), onDisk[1].content);
});

test("pause after database commit preserves ingress and retires the partial receipt before restart", async t => {
  const { root, repo, makeReceiver } = setup(t);
  const incoming = path.join(root, "incoming");
  fs.mkdirSync(incoming);
  const source = path.join(incoming, example.batchId + ".json");
  fs.writeFileSync(source, JSON.stringify(example));
  const atSync = Promise.withResolvers(), release = Promise.withResolvers();
  let first = true;
  receiptSyncCounter(t, async () => {
    if (!first) return;
    first = false;
    atSync.resolve();
    await release.promise;
  });
  const receiver = makeReceiver();
  const scan = receiver.scanOnce();
  let candidateId;
  try {
    assert.equal(await Promise.race([atSync.promise.then(() => true), delay(2_000, false, { ref: false })]), true);
    assert.equal(repo.all("textCandidates").length, 1);
    candidateId = repo.all("textCandidates")[0].id;
    receiver.stop();
  } finally { release.resolve(); await scan; }
  assert.ok(fs.existsSync(source), "must retain input if the durable receipt was not published");
  const output = path.join(root, "receipts");
  assert.deepEqual(fs.readdirSync(output), []);
  const restarted = makeReceiver();
  t.after(() => restarted.stop());
  await restarted.scanOnce();
  assert.equal(restarted.lastError, null);
  assert.equal(repo.all("textCandidates").length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(output, example.batchId + ".json"), "utf8")).items[0].candidateId, candidateId);
  assert.equal(fs.existsSync(source), false);
});

test("a queued writer checkpoint rejects a replaced incoming file without archiving it", async t => {
  const { root, repo, makeReceiver } = setup(t);
  const incoming = path.join(root, "incoming");
  fs.mkdirSync(incoming);
  const file = path.join(incoming, example.batchId + ".json");
  fs.writeFileSync(file, JSON.stringify(example));
  const changed = structuredClone(example);
  changed.items[0].draft.title = "后来写入的歌名";
  let first = true;
  const receiver = makeReceiver(async step => {
    if (first) {
      first = false;
      const replacement = path.join(incoming, "replacement.partial");
      fs.writeFileSync(replacement, JSON.stringify(changed));
      fs.renameSync(replacement, file);
    }
    return step();
  });
  t.after(() => receiver.stop());
  await receiver.scanOnce();
  assert.equal(receiver.lastError, "INBOX_FILE_CHANGED");
  assert.equal(repo.all("textCandidates").length, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).items[0].draft.title, changed.items[0].draft.title);
  await receiver.scanOnce();
  const [candidate] = repo.all("textCandidates");
  assert.equal(repo.get("drafts", candidate.draftId).draft.title, changed.items[0].draft.title);
  assert.equal(fs.existsSync(file), false);
});

test("a transient SQLite checkpoint failure leaves the valid package ready for the next scan", async t => {
  const { root, repo, makeReceiver } = setup(t);
  const incoming = path.join(root, "incoming");
  fs.mkdirSync(incoming);
  const file = path.join(incoming, example.batchId + ".json");
  fs.writeFileSync(file, JSON.stringify(example));
  let blocked = true;
  const receiver = makeReceiver(async step => {
    if (blocked) {
      blocked = false;
      throw Object.assign(Error("database is locked"), { code: "SQLITE_BUSY" });
    }
    return step();
  });
  t.after(() => receiver.stop());
  await receiver.scanOnce();
  assert.equal(receiver.lastError, "SQLITE_BUSY");
  assert.equal(repo.all("textCandidates").length, 0);
  assert.ok(fs.existsSync(file));
  assert.deepEqual(fs.readdirSync(path.join(root, "rejected")), []);
  await receiver.scanOnce();
  assert.equal(repo.all("textCandidates").length, 1);
  assert.equal(fs.existsSync(file), false);
});
