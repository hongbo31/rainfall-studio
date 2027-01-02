import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: [
    "export { Repository } from './src/core/database';",
    "export { DoubaoLyrics } from './src/core/doubao-lyrics';",
    "export { recentEngineTitles } from './src/core/doubao-lyrics-history';",
    "export { LyricReferenceHistory } from './src/core/lyric-reference-history';",
  ].join("\n"), resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, DoubaoLyrics, recentEngineTitles, LyricReferenceHistory } = compiled.exports;
const newAccount = (repo, provider = "doubao_web") => {
  const id = randomUUID();
  repo.save("accounts", { id, name: "测试账号", provider });
  return id;
};
function setup(t, content = "根据灵感写歌", filename = ":memory:") {
  const repo = new Repository(filename);
  t.after(() => repo.close());
  const accountId = newAccount(repo), promptTemplateId = randomUUID();
  repo.save("promptTemplates", { id: promptTemplateId, name: "测试引擎", content });
  const core = new DoubaoLyrics(repo);
  const start = (input = {}, owner) => core.start({
    accountId, promptTemplateId, mode: "expert", maxRounds: 3, targetScore: 90, requestId: randomUUID(), ...input,
  }, owner);
  return { repo, core, start, accountId, promptTemplateId };
}
const rawLyrics = " [Verse 1 | 中阮·弱]\n篱前青苔~\n\n> 你回来‿\n（收声）\n";
const draft = (overrides = {}) => ({ kind: "vocal", style: "国风、叙事；中阮与骨笛。", lyrics: rawLyrics, ...overrides });
function send(core, job, value) {
  const turn = core.next(job.requestId);
  assert.ok(turn, "应有一个可认领的网页对话轮");
  return core.answer(job.requestId, JSON.stringify(value), turn.turnId);
}
function exclusions(prompt, label) {
  return JSON.parse(prompt.split(label)[1].split("\n")[0]);
}
const duplicateReferences = "借鉴蓝本需要排除的歌名：";
const duplicateTitles = "需要排除的歌名：";

test("人声稿完成一次优化评分后进入命名，结果保留完整歌词符号和空行", t => {
  const f = setup(t, "完整引擎\n原创故事；风格由用户指定");
  const requested = f.start({ maxRounds: 1 });
  const first = f.core.next(requested.requestId);
  assert.equal(first.accountId, f.accountId);
  assert.equal(first.mode, "expert");
  assert.match(first.prompt, /完整引擎\n原创故事；风格由用户指定\s+借鉴蓝本需要排除的歌名：/u);
  assert.equal(f.core.next(requested.requestId), null);
  let run = f.core.answer(requested.requestId, JSON.stringify(draft()), first.turnId);
  assert.equal(run.phase, "review");
  const review = f.core.next(run.requestId);
  assert.ok(review.prompt.includes("歌词：\n" + rawLyrics));
  const finalLyrics = rawLyrics + "窗外雪深∧ …\n";
  run = f.core.answer(run.requestId, JSON.stringify({ analysis: "补足尾段", lyrics: finalLyrics, score: 65 }), review.turnId);
  assert.equal(run.phase, "rewrite");
  const rewrite = f.core.next(run.requestId);
  assert.ok(rewrite.prompt.includes(rawLyrics));
  assert.equal(rewrite.prompt.includes(finalLyrics), false);
  run = f.core.answer(run.requestId, finalLyrics, rewrite.turnId);
  assert.equal(run.phase, "review");
  run = send(f.core, run, { score: 90, analysis: "达标" });
  assert.equal(run.targetMet, true);
  assert.equal(run.phase, "title");
  const titleTurn = f.core.next(run.requestId);
  assert.ok(titleTurn.prompt.includes(finalLyrics));
  run = f.core.answer(run.requestId, JSON.stringify({ title: "青·苔", alternateTitle: "窗 外 雪 深" }), titleTurn.turnId);
  assert.equal(run.state, "completed");
  assert.deepEqual(run.reviews.map(x => [x.round, x.analysis, x.score]), [[1, "补足尾段", 65], [2, "达标", 90]]);
  assert.deepEqual({ ...run.result, blueprints: run.result.blueprints ?? [] },
    { title: "青苔", alternateTitle: "窗外雪深", style: draft().style, lyrics: finalLyrics, blueprints: [] });
  assert.equal(f.core.ready().length, 0);
  assert.equal(f.core.status({ accountId: f.accountId }).requestId, run.requestId);
});

test("评分格式不合规时留在评审，取得有效结果才生成歌名", t => {
  const f = setup(t);
  let run = send(f.core, f.start({ maxRounds: 2, targetScore: 75 }), draft());
  run = send(f.core, run, { score: "100?", lyrics: "无效" });
  assert.equal(run.round, 0);
  assert.equal(run.phase, "review");
  run = send(f.core, run, { score: 75, analysis: "保留本轮", lyrics: "有效原文~\n" });
  assert.equal(run.round, 1);
  assert.equal(run.phase, "title");
  run = send(f.core, run, { title: "青石", alternateTitle: "远村" });
  assert.equal(run.score, 75);
  assert.equal(run.result.lyrics, rawLyrics);
  assert.deepEqual(run.reviews.map(x => x.score), [75]);
});

test("评分只用于诊断，达标保留本轮原稿、忽略夹带改稿和风格判定", t => {
  const f = setup(t);
  const run = send(f.core, f.start(), draft());
  const review = f.core.next(run.requestId);
  for (const item of [draft().style, rawLyrics, "意境契合度", "段落逻辑", "只做问题诊断打分"]) assert.ok(review.prompt.includes(item));
  const passed = f.core.answer(run.requestId, JSON.stringify({ analysis: "通过", score: 100, lyrics: "评分中夹带的改稿",
    styleMatches: false, themeMatches: false }), review.turnId);
  assert.equal(passed.phase, "title");
  assert.equal(passed.reviews[0].lyrics, rawLyrics);
  const final = send(f.core, passed, { title: "山风", alternateTitle: "雨后" });
  assert.equal(final.result.lyrics, rawLyrics);
});

test("配置的目标分控制低分改写与提前命名", t => {
  const f = setup(t);
  for (const [maxRounds, targetScore, score] of [[4, 99, 94], [2, 60, 70]]) {
    let run = send(f.core, f.start({ reviewPolicy: "configured", maxRounds, targetScore }), draft());
    run = send(f.core, run, { analysis: "核查尾声", score });
    assert.equal(run.phase, score >= targetScore ? "title" : "rewrite");
    assert.deepEqual(run.reviews.map(r => [r.round, r.score]), [[1, score]]);
  }
});

test("纯音乐、灵感跳过评审；无蓝本的引擎可省略该字段；明确禁用时不登记参考", t => {
  const f = setup(t, "原创灵感，无需任何蓝本。");
  new LyricReferenceHistory(f.repo).accept(f.promptTemplateId, randomUUID(), ["此引擎曾使用的旧蓝本"]);
  for (const kind of ["instrumental", "inspiration"]) {
    let run = f.start();
    const generation = f.core.next(run.requestId);
    assert.deepEqual(exclusions(generation.prompt, duplicateReferences), []);
    run = f.core.answer(run.requestId, JSON.stringify(draft({ kind, lyrics: null, blueprints: ["不应采用"] })), generation.turnId);
    assert.equal(run.phase, "generate");
    run = send(f.core, run, { kind, style: "弦乐和中阮" });
    assert.equal(run.phase, "title");
    run = send(f.core, run, kind === "instrumental" ? { title: "南岸", alternateTitle: "翠羽" } : { title: "微风", alternateTitle: "澄明" });
    assert.equal(Object.hasOwn(run.result, "lyrics"), false);
    assert.equal(run.round, 0);
    assert.equal(run.score, undefined);
  }
});

test("蓝本按采纳曲数滚动500首，501次仍排除第一首，提交新曲后第502次释放第一首", t => {
  const f = setup(t, "选择2首蓝本，原创纯音乐。");
  for (let i = 0; i < 250; i++) {
    const job = f.start();
    let run = send(f.core, job, draft({ kind: "instrumental", lyrics: "", blueprints: ["原曲" + (2*i), "原曲" + (2*i+1)] }));
    assert.equal(run.phase, "title");
    f.core.stop({ accountId: f.accountId, requestId: run.requestId });
  }
  let run = f.start();
  let pending = f.core.next(run.requestId);
  const before = exclusions(pending.prompt, duplicateReferences);
  assert.equal(before.length, 500);
  assert.equal(before[0], "原曲0");
  assert.equal(before.at(-1), "原曲499");
  run = f.core.answer(run.requestId, JSON.stringify(draft({ kind: "instrumental", lyrics: "", blueprints: ["《原曲０》", "新曲"] })), pending.turnId);
  assert.equal(run.phase, "generate");
  run = send(f.core, run, draft({ kind: "instrumental", lyrics: "", blueprints: ["原曲500", "原曲501"] }));
  assert.equal(run.phase, "title");
  const following = f.start();
  pending = f.core.next(following.requestId);
  const after = exclusions(pending.prompt, duplicateReferences);
  assert.deepEqual(after, [...before.slice(2), "原曲500", "原曲501"]);
  assert.equal(f.core.answer(following.requestId, JSON.stringify(draft({ blueprints: ["原曲0", "原曲1"] })), pending.turnId).phase, "review");
});

test("并发账号同一引擎的草稿原子登记，只要求冲突任务重选；迟到和重复回执不再次入窗", t => {
  const f = setup(t, "选择1首蓝本歌曲");
  const a = f.start(), b = f.start({ accountId: newAccount(f.repo) });
  const aTurn = f.core.next(a.requestId), bTurn = f.core.next(b.requestId);
  const song = draft({ blueprints: ["星 河"] });
  assert.equal(f.core.answer(a.requestId, JSON.stringify(song), aTurn.turnId).phase, "review");
  assert.equal(f.core.answer(a.requestId, JSON.stringify(song), aTurn.turnId).phase, "review");
  assert.equal(f.core.answer(b.requestId, JSON.stringify(draft({ blueprints: ["《星河》"] })), bTurn.turnId).phase, "generate");
  const retry = f.core.next(b.requestId);
  assert.deepEqual(exclusions(retry.prompt, duplicateReferences), ["星 河"]);
  assert.equal(f.core.answer(b.requestId, JSON.stringify(song), bTurn.turnId).phase, "generate");
  assert.equal(f.core.answer(b.requestId, JSON.stringify(draft({ blueprints: ["木窗"] })), retry.turnId).phase, "review");
  const otherEngine = randomUUID();
  f.repo.save("promptTemplates", { id: otherEngine, name: "独立引擎", content: "借鉴歌曲" });
  assert.deepEqual(exclusions(f.core.next(f.start({ promptTemplateId: otherEngine }).requestId).prompt, duplicateReferences), []);
});

test("同引擎500首作品的双歌名提前排除，定名时并发复核；只更换冲突歌名，保留已评审稿", t => {
  const f = setup(t);
  f.repo.transaction(() => {
    for (let i = 0; i < 500; i++) f.repo.save("lyricJobs", {
      id: "classic" + i, promptEngineId: "template:" + f.promptTemplateId, createdAt: new Date(1_700_000_000_000 + i).toISOString(),
      versions: [{ title: "历史甲" + i, alternateTitle: "历史乙" + i }],
    });
  });
  let a = send(f.core, f.start(), draft());
  let b = send(f.core, f.start({ accountId: newAccount(f.repo) }), draft());
  a = send(f.core, a, { score: 95, analysis: "已达标", lyrics: rawLyrics });
  b = send(f.core, b, { score: 95, analysis: "已达标", lyrics: rawLyrics });
  const aTurn = f.core.next(a.requestId), bTurn = f.core.next(b.requestId);
  const seen = exclusions(aTurn.prompt, duplicateTitles);
  assert.equal(seen.length, 1000);
  assert.ok(seen.includes("历史乙0") && seen.includes("历史甲499"));
  a = f.core.answer(a.requestId, JSON.stringify({ title: "雨夜初晴", alternateTitle: "春山" }), aTurn.turnId);
  assert.equal(a.state, "completed");
  b = f.core.answer(b.requestId, JSON.stringify({ title: "雨夜 初晴", alternateTitle: "落雪" }), bTurn.turnId);
  assert.equal(b.phase, "title");
  const fix = f.core.next(b.requestId);
  assert.ok(fix.prompt.includes("落雪"));
  const latest = exclusions(fix.prompt, duplicateTitles);
  assert.ok(latest.includes("春山") && !latest.includes("历史甲0") && !latest.includes("历史乙0"));
  b = f.core.answer(b.requestId, JSON.stringify({ title: "长风", alternateTitle: "擅自重命名" }), fix.turnId);
  assert.equal(b.result.title, "长风");
  assert.equal(b.result.alternateTitle, "落雪");
  assert.equal(b.result.lyrics, rawLyrics);
  assert.ok(recentEngineTitles(f.repo, "template:" + f.promptTemplateId, f.promptTemplateId, null).includes("落雪"));
});

test("请求幂等，发出轮次后重启不重复提交；上轮已接收和未开始的任务可以续取", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "rainfall-doubao-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, "test.sqlite");
  const f = setup(t, "初始引擎", filename);
  const queued = f.start(), pending = f.start();
  const owner = { runId: randomUUID(), itemId: randomUUID(), attemptId: randomUUID(), kind: "vocal", templateContent: "冻结的引擎", theme: "旧巷" };
  const plan = f.start({}, owner);
  const first = f.core.next(plan.requestId);
  assert.ok(first.prompt.includes("冻结的引擎") && first.prompt.includes("旧巷"));
  f.core.answer(plan.requestId, JSON.stringify(draft()), first.turnId);
  const inflight = f.core.next(pending.requestId);
  assert.ok(inflight);
  assert.equal(f.start({ requestId: pending.requestId }).requestId, pending.requestId);
  assert.throws(() => f.start({ requestId: pending.requestId, mode: "fast" }), /DOUBAO_REQUEST_CONFLICT/u);
  assert.equal(f.core.status({ accountId: f.accountId }).requestId, pending.requestId);
  f.repo.close();
  const repo = new Repository(filename), core = new DoubaoLyrics(repo);
  try {
    core.recover();
    assert.equal(core.status({ accountId: f.accountId, requestId: pending.requestId }).reason, "DOUBAO_REPLY_INTERRUPTED");
    assert.equal(core.answer(pending.requestId, JSON.stringify(draft()), inflight.turnId).state, "failed");
    assert.equal(core.next(queued.requestId).phase, "generate");
    assert.equal(core.next(plan.requestId).phase, "review");
    core.stop({ accountId: f.accountId, requestId: plan.requestId });
    assert.equal(core.status({ accountId: f.accountId, requestId: plan.requestId }).state, "stopped");
    assert.equal(core.fail(plan.requestId, "DOUBAO_REPLY_INVALID").state, "stopped");
    assert.equal(core.next(plan.requestId), null);
  } finally { repo.close(); }
});

test("旧版已保存的初稿从评审续取，保留蓝本和此前的音乐材料", t => {
  const f = setup(t, "选取1首借鉴歌曲。");
  const initial = send(f.core, f.start(), draft({ blueprints: ["旧回执"] }));
  const key = "doubao-lyrics:job:" + initial.requestId;
  const row = f.repo.get("settings", key);
  delete row.job.workflow;
  delete row.job.referenceTitles;
  row.job.draft.blueprints = ["旧回执"];
  f.repo.save("settings", row);
  f.core.recover();
  const review = f.core.next(initial.requestId);
  assert.equal(review.phase, "review");
  assert.ok(review.prompt.includes(rawLyrics));
  const named = f.core.answer(initial.requestId, JSON.stringify({ lyrics: rawLyrics, analysis: "达标", score: 90 }), review.turnId);
  const done = send(f.core, named, { title: "书页", alternateTitle: "雪细" });
  assert.deepEqual(done.result.blueprints, ["旧回执"]);
  assert.equal(done.result.lyrics, rawLyrics);
  assert.deepEqual(new LyricReferenceHistory(f.repo).recent(f.promptTemplateId), ["旧回执"]);
});

test("旧任务已有与稿件一致的评分时接续命名，不再要求评分", t => {
  const f = setup(t);
  const initial = send(f.core, f.start({ maxRounds: 4 }), draft());
  const reviewed = send(f.core, initial, { score: 75, analysis: "已完成评审", lyrics: rawLyrics });
  const key = "doubao-lyrics:job:" + initial.requestId;
  const legacy = f.repo.get("settings", key);
  delete legacy.job.workflow;
  legacy.job.phase = "review";
  f.repo.save("settings", legacy);
  f.core.recover();
  const naming = f.core.next(initial.requestId);
  assert.equal(naming.phase, "title");
  assert.ok(naming.prompt.includes(rawLyrics));
  const final = f.core.answer(reviewed.requestId, JSON.stringify({ title: "小巷", alternateTitle: "炉火" }), naming.turnId);
  assert.equal(final.round, 1);
  assert.equal(final.result.lyrics, rawLyrics);
});

test("文本 API 和豆包共享近期蓝本，并兼容旧使用记录", t => {
  const f = setup(t, "参考歌曲。");
  const shared = new LyricReferenceHistory(f.repo);
  f.repo.db.exec("CREATE TABLE IF NOT EXISTS lyric_blueprint_tracks(id INTEGER PRIMARY KEY, engineId TEXT);" +
    "CREATE TABLE IF NOT EXISTS lyric_blueprint_evidence(trackId INTEGER, sourceUrl TEXT, imported INTEGER, data TEXT);" +
    "CREATE TABLE IF NOT EXISTS lyric_blueprint_usage(sequence INTEGER PRIMARY KEY, engineId TEXT, trackId INTEGER)");
  const legacyReceipt = (trackId, title) => f.repo.transaction(() => {
    f.repo.db.prepare("INSERT INTO lyric_blueprint_tracks(id,engineId) VALUES (?,?)").run(trackId, f.promptTemplateId);
    f.repo.db.prepare("INSERT INTO lyric_blueprint_evidence(trackId,sourceUrl,imported,data) VALUES (?,?,1,?)").run(trackId, "fixture", JSON.stringify({ title }));
    f.repo.db.prepare("INSERT INTO lyric_blueprint_usage(engineId,trackId) VALUES (?,?)").run(f.promptTemplateId, trackId);
  });
  legacyReceipt(1, "旧曲");
  const run = f.start(), first = f.core.next(run.requestId);
  assert.deepEqual(exclusions(first.prompt, duplicateReferences), ["旧曲"]);
  f.core.answer(run.requestId, JSON.stringify(draft({ blueprints: ["新曲"] })), first.turnId);
  assert.equal(shared.accept(f.promptTemplateId, randomUUID(), ["新曲"]), false);
  legacyReceipt(2, "旧版并发曲");
  assert.equal(shared.accept(f.promptTemplateId, randomUUID(), ["第三首"]), true);
  assert.deepEqual(exclusions(f.core.next(f.start().requestId).prompt, duplicateReferences), ["旧曲", "新曲", "旧版并发曲", "第三首"]);
});

test("网页逐轮评审最新稿，未达标用最高分歌词命名并返回", t => {
  const f = setup(t);
  const start = f.start({ promptText: "只用这段手动引擎", maxRounds: 2, targetScore: 95 });
  function answer(phase, raw) {
    const turn = f.core.next(start.requestId);
    assert.equal(turn.phase, phase);
    return { run: f.core.answer(start.requestId, raw, turn.turnId), prompt: turn.prompt };
  }
  const initial = answer("generate", "【风格描述】\n国风，木管\n【歌词】\n[主歌]\n第一稿\n\n[副歌]\n原副歌");
  assert.ok(initial.prompt.includes("只用这段手动引擎"));
  assert.ok(!initial.prompt.includes("根据灵感写歌"));
  const { run: scored } = answer("review", "【需要优化内容】\n1. 首段不押韵\n[评分]：72");
  assert.equal(scored.phase, "rewrite");
  const bestLyrics = "[主歌]\n第二稿\n\n[副歌]\n第二版副歌";
  const revision = answer("rewrite", bestLyrics);
  for(const fragment of ["首段不押韵", "国风，木管", "第一稿", "半角方括号", "赛道专属禁词"]) assert.ok(revision.prompt.includes(fragment));
  const latest = answer("review", "【需要优化内容】\n副歌略松\n[89]");
  assert.ok(latest.prompt.includes("第二稿") && !latest.prompt.includes("第一稿"));
  const finalLyrics = "[主歌]\n第三稿\n\n[副歌]\n最终副歌";
  const capped = answer("rewrite", finalLyrics);
  assert.ok(capped.prompt.includes("副歌略松") && capped.prompt.includes("第二稿") && !capped.prompt.includes("首段不押韵"));
  assert.equal(capped.run.phase, "review");
  const last = answer("review", "【需要优化内容】\n仍可改进\n[评分]：82");
  assert.ok(last.prompt.includes(finalLyrics));
  assert.equal(last.run.targetMet, false);
  assert.equal(last.run.score, 89);
  assert.equal(last.run.selectedRound, 2);
  assert.deepEqual(last.run.reviews.map(x => x.score), [72, 89, 82]);
  assert.equal(last.run.reviews.at(-1).lyrics, finalLyrics);
  const named = answer("title", "晚风｜国风，山影｜木管");
  assert.ok(named.prompt.includes(bestLyrics) && !named.prompt.includes(finalLyrics));
  assert.deepEqual(named.run.result, { title: "晚风｜国风", alternateTitle: "山影｜木管", style: "国风，木管", lyrics: bestLyrics });
  assert.equal(f.core.next(start.requestId), null);
});

test("仅风格的灵感创作直接命名，评分和改写均不派发", t => {
  const f = setup(t);
  const job = f.start({ promptText: "灵感创作，只需要风格描述", targetScore: 100, maxRounds: 10 });
  const first = f.core.next(job.requestId);
  const named = f.core.answer(job.requestId, "安静的弦乐", first.turnId);
  assert.equal(named.phase, "title");
  const naming = f.core.next(job.requestId);
  assert.ok(naming.prompt.includes("安静的弦乐"));
  assert.doesNotMatch(naming.prompt, /歌词：|需要优化的内容/u);
  const complete = f.core.answer(job.requestId, "晚云｜弦乐，山月｜静夜", naming.turnId);
  assert.equal(complete.state, "completed");
  assert.equal(complete.round, 0);
  assert.equal(complete.result.lyrics, undefined);
});

test("超范围评分及空改写只纠正当前步骤，达到目标分直接使用本轮原稿", t => {
  const f = setup(t);
  let run = send(f.core, f.start({targetScore:90,maxRounds:2}), draft());
  run = send(f.core, run, {score:101,analysis:"不要采纳"});
  assert.equal(run.round, 0);
  run = send(f.core, run, {score:0,analysis:"尾句别扭"});
  assert.equal(run.phase, "rewrite");
  run = send(f.core, run, {lyrics:""});
  assert.equal(run.phase, "rewrite");
  assert.equal(run.round, 1);
  const latest = "[Verse]\n合格新稿";
  run = send(f.core, run, {lyrics:latest});
  run = send(f.core, run, {score:90,analysis:"无"});
  assert.equal(run.phase, "title");
  assert.equal(run.targetMet, true);
  run = send(f.core, run, {title:"银杏｜秋天", alternateTitle:"归来｜故园"});
  assert.equal(run.result.lyrics,latest);
  assert.deepEqual(run.reviews.map(row=>row.lyrics),[rawLyrics,latest]);
});

test("纯文本风格由引擎决定，明确要求歌词时不接受缺词结果", t => {
  const f = setup(t, "只需要输出风格描述");
  const owner = { runId: randomUUID(), itemId: randomUUID(), attemptId: randomUUID() };
  const inspiration = f.start({}, { ...owner, kind: "auto" });
  const turn = f.core.next(inspiration.requestId);
  const named = f.core.answer(inspiration.requestId, "缓慢，弦乐", turn.turnId);
  assert.equal(named.phase, "title");
  const naming = f.core.next(inspiration.requestId);
  const done = f.core.answer(inspiration.requestId, "浮云｜安静，\n云影｜安宁。", naming.turnId);
  assert.deepEqual(done.result, { title: "浮云｜安静", alternateTitle: "云影｜安宁", style: "缓慢，弦乐" });
  const vocal = f.start({}, { ...owner, attemptId: randomUUID(), kind: "vocal" });
  assert.equal(send(f.core, vocal, { style: "缓慢，弦乐" }).phase, "generate");
});

test("风格回复带无歌词标记直接命名，标签不合规只补齐缺失歌名", t => {
  const f = setup(t);
  const job = f.start({ promptText: "仅生成风格描述" });
  const names = send(f.core, job, { 风格描述: "器乐，低音", 歌词: "无" });
  assert.equal(names.phase, "title");
  const first = f.core.next(job.requestId);
  assert.ok(first.prompt.includes("歌名1｜标签，歌名2｜标签"));
  const partial = f.core.answer(job.requestId, "远光｜山谷，薄雾｜有 空格", first.turnId);
  assert.equal(partial.phase, "title");
  const retry = f.core.next(job.requestId);
  assert.ok(retry.prompt.includes("远光｜山谷"));
  const done = f.core.answer(job.requestId, "新题｜变动，薄雾｜清晨", retry.turnId);
  assert.deepEqual(done.result, { title: "远光｜山谷", alternateTitle: "薄雾｜清晨", style: "器乐，低音" });
  assert.equal(done.reviews.length, 0);
});
