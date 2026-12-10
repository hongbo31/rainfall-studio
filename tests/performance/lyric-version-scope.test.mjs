import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const compiled = { exports: {} };
const contents = `export { Studio } from './src/core/studio';
  export { Repository } from './src/core/database';
  export { publicationPayload } from './src/core/publication-payload';`;
const bundle = buildSync({ stdin: { contents, resolveDir: process.cwd() }, bundle: true, write: false,
  format: "cjs", platform: "node", packages: "external" }).outputFiles[0].text;
compileFunction(bundle, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports,
  createRequire(import.meta.url), process.cwd());
const { Studio, Repository, publicationPayload } = compiled.exports;

const fixturePrefix = "rainfall-core-perf-fixture-";
const indexName = "settings_lyric_version_work_idx";
const title = "隔离歌词版本";
const lyrics = "原版第一句\n原版第二句";
const at = "2026-12-03T00:00:00.000Z";
function lyricVersion(repo, workId, raw, fields = {}) {
  const version = { id: randomUUID(), workId, raw, rawHash: createHash("sha256").update(raw).digest("hex"),
    source: { kind: "manual" }, createdAt: at, ...fields };
  repo.save("settings", { id: "lyrics-version:" + version.id, kind: "lyrics-version", version });
  return version;
}

test("lyrics preview seeks the selected work and preserves its ordered version list and publication draft deduplication", async t => {
  const root = createPerformanceFixture(fixturePrefix);
  const studio = new Studio(root, "production");
  t.after(() => { studio.close(); removePerformanceFixture(root, fixturePrefix); });
  const artistId = studio.all("artists")[0].id;
  const work = studio.saveWork({ artistId, title, lyrics, prompt: "", story: "", parameters: {}, rights: "", ai: "none" });
  studio.repo.transaction(() => {
    const insert = studio.repo.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)");
    for (let number = 0; number < 10_000; number++) {
      const id = `lyrics-version:unrelated-${number}`;
      insert.run(id, JSON.stringify({ id, kind: "lyrics-version", version: { workId: `other-${number}`, raw: lyrics } }));
    }
  });
  const expected = [work.lyricsVersionId];
  expected.push(lyricVersion(studio.repo, work.id, "独立编辑的版本", { parentId: expected[0] }).id);
  studio.save("settings", { id: "lyrics-version:wrong-kind", kind: "other", version: { workId: work.id } });
  const statements = [];
  const prepare = studio.repo.prepare.bind(studio.repo);
  t.mock.method(studio.repo, "prepare", sql => { statements.push(sql); return prepare(sql); });
  const preview = await studio.call("lyrics.preview", { workId: work.id });
  assert.equal(preview.versionId, expected[0]);
  assert.deepEqual(preview.versions.map(version => version.id), expected);
  const lookup = statements.find(sql => sql.includes(indexName));
  assert.ok(lookup, "lyrics.preview must seek the per-work version index");
  const queryPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN ${lookup}`).all(work.id).map(row => row.detail).join(" ");
  assert.match(queryPlan, new RegExp(`SEARCH settings USING INDEX ${indexName}`));
  assert.doesNotMatch(queryPlan, /TEMP B-TREE/u);

  statements.length = 0;
  const result = publicationPayload(studio, work);
  assert.equal(result.lyrics.plainText, lyrics);
  assert.equal(result.lyrics.versionId, expected[0]);
  assert.ok(!statements.some(sql => sql.includes(indexName) || /json_extract\(data, \?\)/u.test(sql)),
    "publication only needs the current version's alignment");

  statements.length = 0;
  const service = studio.lyricService();
  const edited = service.publicationVersion(work, "提交前编辑的歌词");
  assert.equal(edited.parentId, expected[0]);
  assert.equal(edited.source.purpose, "publication_edit");
  assert.equal(service.publicationVersion(work, edited.raw).id, edited.id);
  assert.equal(statements.filter(sql => sql.includes(indexName)).length, 2, "each edit only needs one version lookup");
  assert.deepEqual((await studio.call("lyrics.preview", { workId: work.id })).versions.map(v => v.id), [...expected, edited.id]);
});

test("an old large library reads lyric versions during deferred indexing and keeps later writes in order", async t => {
  const root = createPerformanceFixture(fixturePrefix);
  const filename = path.join(root, "legacy.sqlite");
  t.after(() => removePerformanceFixture(root, fixturePrefix));
  const workId = randomUUID();
  const original = new Repository(filename);
  const before = [];
  try {
    original.db.exec(`DROP INDEX IF EXISTS ${indexName}`);
    before.push(lyricVersion(original, workId, "第一份旧歌词"));
    before.push(lyricVersion(original, workId, "第二份旧歌词"));
    original.db.prepare("INSERT INTO settings(id, data) VALUES (?, ?)").run("lyrics-version:truncated-record", "{");
    original.transaction(() => {
      const insert = original.db.prepare("INSERT INTO settings(id, data) VALUES (?, '{}')");
      for (let index = 0; index < 2_100; index++) insert.run(`unrelated:${index}`);
    });
  } finally { original.close(); }

  const opened = new Repository(filename);
  try {
    assert.ok(opened.deferredIndexes.has(indexName), "large-file index creation must be deferred");
    const read = () => opened.lyricVersionsByWork(workId).map(row => row.version.id);
    assert.deepEqual(read(), before.map(version => version.id));
    const appended = lyricVersion(opened, workId, "迁移期间保存的第三份歌词");
    const deadline = Date.now() + 10_000;
    while (opened.deferredIndexes.has(indexName) && Date.now() < deadline) await delay(20);
    assert.equal(opened.deferredIndexes.has(indexName), false);
    assert.deepEqual(read(), [...before.map(version => version.id), appended.id]);
    // The ready message precedes the worker's SQLite handle closing on Windows.
    await opened.waitForDeferredIndexMigration();
  } finally { opened.close(); }
});
