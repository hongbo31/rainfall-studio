import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { resolveDir: process.cwd(), contents: `export { createFanqieWorkIdRunner } from './src/main/fanqie/work-id-runner'` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(mod, mod.exports, createRequire(import.meta.url));
const { createFanqieWorkIdRunner } = mod.exports;

const accountKey = "a".repeat(64);
const candidate = (title, more = {}) => ({ key: title, title, fingerprint: "b".repeat(64), ...more });
const row = (id, title, createdAtText = "2026-12-04 08:02") => ({ id, title, createdAtText });

function setup(candidates, search, overrides = {}) {
  const saved = [];
  const options = {
    available: () => true, generation: () => 1,
    list: async () => candidates,
    save: async input => { saved.push(input); return "saved"; },
    withPage: async (_accountId, _runId, _check, action) => action({ accountKey, search, verify: async () => {} }),
    ...overrides,
  };
  const runner = createFanqieWorkIdRunner(options);
  const wait = async (accountId, phase) => {
    for (let attempts = 0; attempts < 200; attempts++) {
      const status = runner.status(accountId);
      if (status?.phase === phase) return status;
      await delay(5);
    }
    assert.fail(JSON.stringify(runner.status(accountId)));
  };
  return { runner, wait, saved };
}

test("matches exact titles and a trusted timestamp without rounding IDs or claiming unmatched rows", async () => {
  const id = "7715212457572076569";
  const adjacent = "7715212457572076570";
  const seen = [];
  const { runner, wait, saved } = setup([
    candidate("甲", { baselineIds: [adjacent] }), candidate("乙"), candidate("丙", { submittedAt: "2026-12-04T00:02:00.000Z" }),
    candidate("重名本地", { ambiguous: true }), candidate("未找到"),
  ], async title => {
    seen.push(title);
    if (title === "甲") return [row(id, "甲"), row(adjacent, "甲"), row("7715212457572076571", "甲的翻唱")];
    if (title === "乙") return [row(id, "乙"), row(adjacent, "乙")];
    if (title === "丙") return [row(id, "丙", "2026-12-02 19:04"), row(adjacent, "丙")];
    return [];
  });
  runner.start("account-1");
  const result = await wait("account-1", "completed");
  assert.deepEqual(saved.map(item => [item.accountId, item.officialWorkId]), [["account-1", id], ["account-1", adjacent]]);
  assert.deepEqual([result.total, result.checked, result.filled, result.notFound, result.needsReview], [5, 5, 2, 1, 2]);
  assert.deepEqual(seen, ["甲", "乙", "丙", "重名本地", "未找到"]);
});

test("no candidates opens no browser, and a login pause resumes the same run from the next unchecked title", async () => {
  const empty = setup([], async () => assert.fail("unexpected browser search"), {
    withPage: async () => assert.fail("unexpected browser launch"),
  });
  empty.runner.start("empty");
  assert.equal((await empty.wait("empty", "completed")).total, 0);
  let needsLogin = true;
  const { runner, wait, saved } = setup([candidate("先完成"), candidate("待登录")], async title => {
    if (title === "待登录" && needsLogin) throw Error("FANQIE_LOGIN_REQUIRED");
    return [row(title === "先完成" ? "7715212457572076569" : "7715212457572076570", title)];
  });
  const initial = runner.start("account-1");
  assert.equal(runner.start("account-1").runId, initial.runId);
  assert.equal((await wait("account-1", "login_required")).filled, 1);
  needsLogin = false;
  assert.equal(runner.resume("account-1").runId, initial.runId);
  assert.equal((await wait("account-1", "completed")).filled, 2);
  assert.deepEqual(saved.map(item => item.candidate.title), ["先完成", "待登录"]);
});

test("stop or workspace change while a search is pending prevents its write", async () => {
  for (const workspaceChange of [false, true]) {
    const ready = Promise.withResolvers();
    const answer = Promise.withResolvers();
    let generation = 1;
    const { runner, wait, saved } = setup([candidate("待查询")], async () => {
      ready.resolve();
      return answer.promise;
    }, { generation: () => generation });
    runner.start("account-1");
    await ready.promise;
    if (workspaceChange) generation++;
    else runner.stop("account-1");
    answer.resolve([row("7715212457572076569", "待查询")]);
    if (!workspaceChange) assert.equal((await wait("account-1", "stopped")).checked, 0);
    else {
      await delay(20);
      assert.equal(runner.status("account-1"), null);
    }
    assert.deepEqual(saved, []);
  }
});

test("broad searches stay under review while another account can finish its own lookup", async () => {
  const { runner, wait, saved } = setup([], async () => [], {
    list: async accountId => accountId === "wide"
      ? ["甲", "乙", "丙", "丁"].map(title => candidate(title)) : [candidate("另一账号")],
    withPage: async (accountId, _runId, _check, action) => action({ accountKey, verify: async () => {}, search: async title => {
      if (accountId === "wide") throw Error("FANQIE_WORK_ID_SEARCH_TOO_BROAD");
      return [row("7715212457572076569", title)];
    } }),
  });
  runner.start("wide");
  runner.start("other");
  assert.equal((await wait("other", "completed")).filled, 1);
  const wide = await wait("wide", "completed");
  assert.deepEqual([wide.checked, wide.needsReview, wide.failed], [4, 4, 0]);
  assert.deepEqual(saved.map(item => item.accountId), ["other"]);
});
