import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Studio } from './src/core/studio';
    export { listFanqieWorkIdCandidates, saveFanqieWorkId } from './src/core/fanqie-work-id-backfill';
    export { createFanqieWorkIdRunner } from './src/main/fanqie/work-id-runner';
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Studio, listFanqieWorkIdCandidates, saveFanqieWorkId, createFanqieWorkIdRunner } = mod.exports;
const now = "2026-12-04T01:00:00.000Z";
const accountKey = "c".repeat(64);
const firstId = "7715212457572076569";
const secondId = "7715212457572076570";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-rf041-"));
  const studio = new Studio(root, "production", { now: () => new Date(now) });
  t.after(() => studio.repo.close());
  const repo = studio.repo;
  const pins = {};
  const account = (provider = "fanqie", pin = accountKey) => {
    const id = repo.save("accounts", { id: randomUUID(), provider, name: randomUUID() }).id;
    if (provider === "fanqie") {
      pins[id] = pin;
      const directory = path.join(root, "production", "fanqie");
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, "account-pins.json"), JSON.stringify(pins));
    }
    return id;
  };
  const writeJob = (accountId, data) => {
    const directory = path.join(root, "production", "fanqie", "accounts", accountId, "uploads");
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${data.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ accountKey, phase: "unknown", updatedAt: now,
      input: { workId: randomUUID(), authors: { singer: "测试歌手" } }, ...data }));
    return file;
  };
  const saveUnit = (accountId, title, remoteId, other = {}) => repo.save("units", {
    id: randomUUID(), accountId, workId: randomUUID(), remoteOutcome: "submitted", state: "SUBMITTED",
    snapshot: { title }, receipt: { source: "user_report", remoteId, acceptedAt: now },
    destinations: [{ target: "fanqie", accountId }], ...other,
  });
  return { studio, repo, account, writeJob, saveUnit };
}

test("collects positively submitted legacy records under the selected Fanqie account", async t => {
  const { studio, repo, account, writeJob, saveUnit } = fixture(t);
  const owner = account(), unrelated = account(), tme = account("tme");
  writeJob(owner, { id: "a".repeat(64), title: "已归档", archiveObservedAt: now, baselineIds: [firstId] });
  writeJob(owner, { id: "b".repeat(64), title: "只有提交意图", pending: "first-step:confirm-upload" });
  writeJob(owner, { id: "d".repeat(64), title: "已有回执", officialRecord: { id: firstId, title: "已有回执", stage: "reviewing" } });
  saveUnit(owner, "旧人工号", "旧回执号", { accountId: tme });
  saveUnit(unrelated, "另一个账号", undefined);
  saveUnit(owner, "模拟", "sim:fake");
  repo.save("settings", { id: "plan-fanqie:" + randomUUID(), value: {
    state: "uploaded", accountId: owner, workId: randomUUID(), accountKey, uploadedAt: now, updatedAt: now,
    record: { title: "计划早期回执", stage: "reviewing" },
  } });
  const candidates = await listFanqieWorkIdCandidates(studio, owner);
  assert.deepEqual(candidates.map(row => row.title).sort(), ["已归档", "旧人工号", "计划早期回执"].sort());
  assert.deepEqual(candidates.find(row => row.title === "已归档").baselineIds, [firstId]);
  assert.deepEqual((await listFanqieWorkIdCandidates(studio, unrelated)).map(row => row.title), ["另一个账号"]);
  await assert.rejects(listFanqieWorkIdCandidates(studio, tme));
});

test("keeps the original record and binds a string ID only once in the selected account", async t => {
  const { studio, repo, account, saveUnit } = fixture(t);
  const owner = account(), unrelated = account();
  const a = saveUnit(owner, "待回填", "旧占位号");
  saveUnit(owner, "不能复用", undefined);
  saveUnit(unrelated, "其它歌曲", undefined);
  const candidates = await listFanqieWorkIdCandidates(studio, owner);
  const request = { accountId: owner, accountKey, candidate: candidates.find(row => row.title === "待回填"), officialWorkId: secondId };
  assert.equal((await studio.call("publish.history", { platform: "fanqie", accountId: owner, fresh: false })).total, 2);
  assert.equal(await saveFanqieWorkId(studio, { ...request, accountId: unrelated }), "conflict");
  assert.equal(await saveFanqieWorkId(studio, request), "saved");
  assert.equal(await saveFanqieWorkId(studio, request), "already_saved");
  assert.equal(await saveFanqieWorkId(studio, { ...request, candidate: candidates.find(row => row.title === "不能复用") }), "conflict");
  assert.deepEqual(repo.get("units", a.id).receipt, a.receipt);
  const history = await studio.call("publish.history", { platform: "fanqie", accountId: owner, fresh: false });
  assert.deepEqual(history.rows.map(row => [row.title, row.officialWorkId]).sort(), [["待回填", secondId], ["不能复用", undefined]].sort());
  const exact = await studio.call("publish.history", { platform: "fanqie", accountId: owner, officialWorkId: secondId });
  assert.equal(exact.rows[0].officialWorkId, secondId);
  repo.save("units", { ...a, publication: "live" });
  const published = await studio.call("publish.history", { platform: "fanqie", accountId: owner, officialWorkId: secondId });
  assert.equal(published.rows[0].status, "published");
  assert.deepEqual((await listFanqieWorkIdCandidates(studio, owner)).map(row => row.title), ["不能复用"]);
});

test("does not truncate a 1,001-record account and detects stale or ambiguous candidates", async t => {
  const { studio, repo, account, saveUnit } = fixture(t);
  const owner = account();
  let old;
  repo.transaction(() => {
    old = saveUnit(owner, "即将修改", undefined);
    saveUnit(owner, "重复歌名", undefined);
    saveUnit(owner, "重复歌名", undefined);
    for (let index = 0; index < 998; index++) saveUnit(owner, `作品 ${index}`, undefined);
  });
  const candidates = await listFanqieWorkIdCandidates(studio, owner);
  assert.equal(candidates.length, 1001);
  assert(candidates.filter(row => row.title === "重复歌名").every(row => row.ambiguous));
  const candidate = candidates.find(row => row.title === "即将修改");
  repo.save("units", { ...old, snapshot: { title: "已修改" } });
  assert.equal(await saveFanqieWorkId(studio, { accountId: owner, accountKey, candidate, officialWorkId: firstId }), "conflict");
});

test("two accounts can commit independently and one account cannot reuse an official ID", async t => {
  const { studio, account, writeJob, saveUnit } = fixture(t);
  const otherKey = "e".repeat(64);
  const a = account(), b = account("fanqie", otherKey);
  writeJob(a, { id: "a".repeat(64), title: "甲文件", archiveObservedAt: now });
  saveUnit(b, "乙记录", undefined);
  saveUnit(b, "乙记录二", undefined);
  const [left, right] = await Promise.all([listFanqieWorkIdCandidates(studio, a), listFanqieWorkIdCandidates(studio, b)]);
  const first = { accountId: a, accountKey, candidate: left[0], officialWorkId: firstId };
  const second = { accountId: b, accountKey: otherKey, candidate: right[0], officialWorkId: secondId };
  assert.deepEqual(await Promise.all([saveFanqieWorkId(studio, first), saveFanqieWorkId(studio, second)]), ["saved", "saved"]);
  assert.equal(await saveFanqieWorkId(studio, { ...second, candidate: right[1] }), "conflict");
});

test("the real runner and persistence expose the same official string ID through the dashboard", async t => {
  const { studio, account, saveUnit, writeJob } = fixture(t);
  const owner = account();
  const other = account("fanqie", "e".repeat(64));
  saveUnit(owner, "本次歌曲", "原录入号");
  saveUnit(other, "同名以外的账号记录", undefined);
  writeJob(owner, { id: "a".repeat(64), title: "已经归档", archiveObservedAt: now, baselineIds: [firstId] });
  const queried = [];
  const runner = createFanqieWorkIdRunner({
    available: () => true, generation: () => 1,
    list: accountId => listFanqieWorkIdCandidates(studio, accountId), save: input => saveFanqieWorkId(studio, input),
    withPage: async (selectedAccount, _runId, check, action) => {
      assert.equal(selectedAccount, owner);
      check();
      await action({ accountKey, verify: async () => check(), search: async title => {
        queried.push(title);
        if (title === "本次歌曲") return [{ title, id: secondId, createdAtText: "2026-12-04 09:00" }];
        return [{ title, id: firstId, createdAtText: "2026-12-04 09:00" }];
      } });
    },
  });
  runner.start(owner);
  for (let attempt = 0; attempt < 200; attempt++) {
    const phase = runner.status(owner)?.phase;
    if (phase !== "loading" && phase !== "running") break;
    await delay(10);
  }
  const status = runner.status(owner);
  assert.equal(status?.phase, "completed", JSON.stringify(status));
  assert.deepEqual([status.total, status.checked, status.filled, status.needsReview], [2, 2, 1, 1]);
  assert.deepEqual(queried.sort(), ["本次歌曲", "已经归档"].sort());
  const history = await studio.call("publish.history", { platform: "fanqie", accountId: owner, officialWorkId: secondId });
  assert.deepEqual(history.rows.map(row => [row.title, row.officialWorkId]), [["本次歌曲", secondId]]);
});
