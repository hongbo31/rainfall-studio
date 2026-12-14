import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: "export { Repository } from './src/core/database'; export { listAccountLocalArtists } from './src/core/account-local-artists';", resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
const { Repository, listAccountLocalArtists } = compiled.exports;

function percentile95(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

test("account-scoped artist reads use a partial index and keep legacy fallback", t => {
  const samples = [];
  const repo = new Repository(":memory:", sample => samples.push(sample));
  t.after(() => repo.close());
  const accountId = randomUUID();
  const otherAccountId = randomUUID();
  const count = 20_000;
  assert.equal(repo.hasAny("artists"), false);
  repo.save("settings", { id: "account-local-artists:imported-v1", complete: true, readyForWorks: true });
  repo.transaction(() => {
    for (let index = 0; index < count; index++) {
      const row = { id: `artist-${String(index).padStart(5, "0")}`, accountId: index < 3 ? accountId : otherAccountId,
        revision: 1, name: `合成艺人 ${index}`, profile: { singer: `艺人 ${index}` }, defaults: {} };
      repo.save("accountLocalArtists", row);
    }
    repo.save("accountLocalArtists", { id: "global-artist-no-account", revision: 1, name: "全局艺人", profile: { singer: "全局" }, defaults: {} });
    repo.save("artists", { id: randomUUID(), name: "存在性探针" });
  });
  assert.equal(repo.hasAny("artists"), true);
  assert.equal(samples.filter(sample => sample.name === "has-any.artists").at(-1).jsonMs, 0, "startup presence checks must not parse the full artist table");

  const index = "account_local_artists_account_idx";
  const queryPlan = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM accountLocalArtists INDEXED BY ${index}
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END=? ORDER BY rowid`).all(accountId)
    .map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(index));

  const indexedTimings = [];
  const fullScanTimings = [];
  for (let iteration = 0; iteration < 30; iteration++) {
    let startedAt = performance.now();
    assert.equal(listAccountLocalArtists(repo, accountId).length, 3);
    indexedTimings.push(performance.now() - startedAt);
    startedAt = performance.now();
    assert.equal(repo.all("accountLocalArtists").filter(artist => artist.accountId === accountId).length, 3);
    fullScanTimings.push(performance.now() - startedAt);
  }
  const indexedP95Ms = percentile95(indexedTimings);
  const fullScanP95Ms = percentile95(fullScanTimings);
  t.diagnostic(`20,001 synthetic account-local artists: full scan P95 ${fullScanP95Ms.toFixed(2)}ms; account-index P95 ${indexedP95Ms.toFixed(2)}ms (3 matching rows; budget 50ms)`);
  assert.ok(indexedP95Ms <= 50, `account-scoped artist read P95 exceeded 50ms: ${indexedP95Ms.toFixed(2)}ms`);

  repo.db.exec(`DROP INDEX ${index}`);
  repo.deferredIndexes.add(index);
  assert.deepEqual(listAccountLocalArtists(repo, accountId).map(artist => artist.id), ["artist-00000", "artist-00001", "artist-00002"]);
  repo.deferredIndexes.delete(index);
  repo.db.exec(`CREATE INDEX ${index} ON accountLocalArtists(CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END)
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.accountId') END IS NOT NULL`);

  assert.equal(listAccountLocalArtists(repo).length, count + 1, "unscoped UI calls retain the complete roster");
  assert.ok(samples.some(sample => sample.name === "account-local-artists.for-account" && sample.rows === 3));
});
