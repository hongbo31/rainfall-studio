import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: {
    resolveDir: project,
    contents: [
      "export { Repository } from './src/core/database';",
      "export { LyricReferenceHistory } from './src/core/lyric-reference-history';",
      "export { lyricBlueprintSchemas } from './src/shared/lyric-blueprints';",
      "export { readLyricBlueprintSettings, requestedLyricReferenceCount, saveLyricBlueprintSettings } from './src/core/lyric-blueprints';",
    ].join("\n"),
  },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project,
);
const { Repository, LyricReferenceHistory, lyricBlueprintSchemas, readLyricBlueprintSettings,
  requestedLyricReferenceCount, saveLyricBlueprintSettings } = compiled.exports;

function template(repo, content) {
  const id = randomUUID();
  repo.save("promptTemplates", { id, name: "测试引擎", content });
  return id;
}

test("自动按完整引擎判断参考数量，手动指定可保存 0、1、2 或恢复自动", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const prompt = "为国风歌选择两首蓝本，保留曲风和编曲特征。";
  const id = template(repo, prompt);
  assert.deepEqual(readLyricBlueprintSettings(repo, id), { count: null, effectiveCount: 2, recent: 0, recentTitles: [] });
  for (const count of [0, 1, 2, null]) {
    const saved = saveLyricBlueprintSettings(repo, { id, count });
    assert.equal(saved.count, count);
    assert.equal(saved.effectiveCount, count ?? 2);
    assert.equal(requestedLyricReferenceCount(repo, id, prompt), count ?? 2);
  }
  const automatic = template(repo, "按本次主题创作。");
  assert.equal(readLyricBlueprintSettings(repo, automatic).effectiveCount, null);
  assert.equal(requestedLyricReferenceCount(repo, null, null), 0);
  assert.equal(requestedLyricReferenceCount(repo, id, "独立生成，无需借鉴歌曲蓝本。"), 0);
  assert.throws(() => readLyricBlueprintSettings(repo, randomUUID()), /NOT_FOUND/u);
  assert.deepEqual(Object.keys(lyricBlueprintSchemas).sort(), ["promptLibrary.blueprints.read", "promptLibrary.blueprints.save"]);
});

test("参考窗口随作品库重开保留，最近 500 个规范化曲名跨作词入口共享", t => {
  const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "rainfall-reference-window-"));
  const filename = path.join(root.path, "test.sqlite");
  let repo = new Repository(filename);
  t.after(() => { repo.close(); root.remove(); });
  const engine = template(repo, "参考歌曲。");
  const other = template(repo, "不同风格。");
  const history = new LyricReferenceHistory(repo);
  assert.equal(history.accept(engine, "independent", []), true);
  assert.equal(repo.maybe("settings", "lyric-reference-window:template:" + engine), undefined);
  for (let index = 1; index <= 500; index++) {
    assert.equal(history.accept(engine, "job-" + index, ["曲名" + index]), true);
  }
  assert.equal(history.accept(engine, "duplicate", ["《曲名１》"]), false);
  assert.equal(history.accept(other, "different-engine", ["曲名1"]), true);
  assert.equal(history.accept(engine, "same-job", ["第501首"]), true);
  assert.equal(history.accept(engine, "same-job", ["第501首"]), true);
  assert.equal(history.recent(engine).at(0), "曲名2");
  repo.close();
  repo = new Repository(filename);
  assert.equal(readLyricBlueprintSettings(repo, engine).recent, 500);
  const reopened = new LyricReferenceHistory(repo);
  assert.deepEqual(reopened.recent("template:" + engine).slice(-2), ["曲名500", "第501首"]);
  assert.equal(reopened.accept(engine, "job-502", ["曲名1"]), true);
  assert.equal(reopened.recent(engine).at(-1), "曲名1");
  assert.deepEqual(reopened.recent(other), ["曲名1"]);
});

test("同一响应的多个蓝本一起登记，重名或外层任务失败时保留原窗", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const one = new LyricReferenceHistory(repo), two = new LyricReferenceHistory(repo);
  assert.equal(one.accept("engine", "first", ["榕树"]), true);
  assert.equal(two.accept("engine", "second", ["清风", "榕 树"]), false);
  assert.deepEqual(two.recent("engine"), ["榕树"]);
  assert.equal(two.accept("engine", "third", ["桂花", "〈桂 花〉"]), false);
  assert.throws(() => repo.transaction(() => {
    assert.equal(two.accept("engine", "retry", ["桂花", "清风"]), true);
    throw Error("保存作词任务失败");
  }), /保存作词任务失败/u);
  assert.deepEqual(one.recent("engine"), ["榕树"]);
  assert.equal(two.accept("engine", "retry", ["桂花", "清风"]), true);
  assert.deepEqual(one.recent("engine"), ["榕树", "桂花", "清风"]);
});

test("旧蓝本迁移只读已使用记录，保留最近展示名并排除重复", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const engine = template(repo, "借鉴蓝本。");
  const other = template(repo, "另一个引擎。");
  const saved = { id: "doubao-lyrics:blueprints:" + engine, sequence: 2, names: ["历史蓝本", "老桥"] };
  repo.save("settings", saved);
  repo.db.exec("CREATE TABLE lyric_blueprint_usage(sequence INTEGER PRIMARY KEY, engineId TEXT, trackId INTEGER);" +
    "CREATE INDEX history_by_engine ON lyric_blueprint_usage(engineId, sequence DESC);" +
    "CREATE TABLE lyric_blueprint_evidence(trackId INTEGER, imported INTEGER, data TEXT)");
  const use = repo.db.prepare("INSERT INTO lyric_blueprint_usage VALUES (?,?,?)");
  const evidence = repo.db.prepare("INSERT INTO lyric_blueprint_evidence VALUES (?,1,?)");
  for (const [trackId, title] of [
    [1, "已记账淘汰记录"], [2, "老桥"], [3, "《老 桥》"], [4, "近期蓝本"], [5, "从未使用的候选"], [6, "独立引擎曲"],
  ]) evidence.run(trackId, JSON.stringify({ title }));
  for (const sequence of [1, 2, 3, 4]) use.run(sequence, engine, sequence);
  use.run(6, other, 6);
  const history = new LyricReferenceHistory(repo);
  assert.deepEqual(history.recent(engine), ["历史蓝本", "《老 桥》", "近期蓝本"]);
  assert.equal(history.accept(engine, "result", ["新蓝本"]), true);
  assert.deepEqual(readLyricBlueprintSettings(repo, engine).recentTitles, ["历史蓝本", "《老 桥》", "近期蓝本", "新蓝本"]);
  assert.deepEqual(history.recent(other), ["独立引擎曲"]);
  assert.deepEqual(repo.get("settings", saved.id), saved);
});
