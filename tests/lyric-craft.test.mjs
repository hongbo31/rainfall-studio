import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { LyricWritingService } from './src/core/lyric-writing';`, resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, LyricWritingService } = compiled.exports;
const craftRuleV1 = /歌词创作准则 v1/u;
const craftRuleV2 = /歌词创作准则 v2/u;
const draft = { title: "留灯", alternateTitle: "归途", style: "粤语民谣", language: "粤语", lyrics: "门边留着一盏灯" };
const review = { rubric: { styleFit: 16, narrative: 16, naturalness: 16, singability: 16, hook: 16 },
  languageMatches: true, findings: ["保留门边的灯，补充人物的动作"] };

function setup(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const profileId = randomUUID(), artistId = randomUUID();
  repo.save("settings", { id: `api-profile:${profileId}`, kind: "text", providerId: "deepseek", label: "隔离用例",
    modelId: "mock-model", revision: 1, executionEnabled: false,
    textPricing: { currency: "USD", modelId: "mock-model", inputMicrosPerMillionTokens: 1_000_000,
      outputMicrosPerMillionTokens: 1_000_000, source: "fixture", version: "fixture", responseModelIds: ["mock-model"] } });
  repo.save("accountLocalArtists", { id: artistId, name: "隔离艺人", revision: 1, defaults: { language: "粤语", genre: "民谣" } });
  const input = { id: randomUUID(), profileId, profileRevision: 1, mode: "musician", inspiration: "",
    artistId, templateId: null, maxRewrites: 2, consent: true };
  const service = new LyricWritingService(repo, () => new Date("2026-11-28T08:00:00Z"));
  function record(request, data, overrides = {}) {
    return service.record({ id: request.jobId, operationId: request.operationId, result: {
      operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
      providerRequestId: "fixture", providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
      usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 }, content: JSON.stringify(data),
      status: "complete", reason: null, ...overrides,
    } });
  }
  return { repo, input, service, record };
}

test("new vocal jobs use neutral guidance across generate, score, rewrite and reload, but not prompt suggestions", t => {
  const { repo, input, service, record } = setup(t);
  const specified = "用户明确要求写信，并保留补衣这一动作。指定风格允许 DJ 使用完整唱段，粤语可以使用自然书面语。";
  const templateId = randomUUID();
  repo.save("promptTemplates", { id: templateId, name: "指定内容引擎", revision: 1, content: specified });
  repo.save("accountLocalArtists", { ...repo.get("accountLocalArtists", input.artistId), promptTemplateId: templateId });
  const started = service.start(input);
  assert.equal(repo.get("lyricJobs", input.id).lyricCraftVersion, 2);
  for (const visible of [started, service.read(input.id), service.list()[0], service.context(input.id).job]) {
    assert.equal(Object.hasOwn(visible, "lyricCraftVersion"), false);
  }
  const generate = new LyricWritingService(repo).claim(input.id);
  assert.match(generate.messages[0].content, craftRuleV2);
  assert.doesNotMatch(generate.messages[0].content, /用具体动作和自然口语|用动作、物件、对话或感官细节承载内容|alternateTitle 从同一首歌词中的另一处具体场景/u);
  assert.match(generate.messages[0].content, /不预设标题必须来自人物动作/u);
  assert.match(generate.messages[1].content, /写信，并保留补衣这一动作/u);
  assert.match(generate.messages[1].content, /DJ 使用完整唱段，粤语可以使用自然书面语/u);
  record(generate, draft);
  const score = service.claim(input.id);
  assert.match(score.messages[0].content, craftRuleV2);
  assert.match(score.messages[0].content, /不因细节的具象或抽象、物件和动作的数量.*单独加分或扣分/u);
  assert.match(score.messages[0].content, /hook 表示全曲记忆点.*不要求出现副歌/u);
  assert.doesNotMatch(score.messages[0].content, /hook 表示副歌记忆点/u);
  assert.match(score.messages[0].content, /styleFit.*风格贴合/u);
  assert.match(score.messages[0].content, /引用具体词句.*影响指定风格.*最值得先修的问题/u);
  record(score, review);
  const rewrite = service.claim(input.id);
  assert.match(rewrite.messages[0].content, craftRuleV2);
  assert.match(rewrite.messages[0].content, /关键问题/u);
  record(rewrite, { lyrics: "你收起伞，把灯留在门边" });
  const done = record(service.claim(input.id), { ...review, rubric: undefined, score: 95 });
  assert.equal(done.state, "complete");
  assert.equal(done.rewrites, 1);
  assert.equal(done.versions.length, 2);
  assert.equal(Object.hasOwn(done, "lyricCraftVersion"), false);
  service.suggest({ id: input.id, requestId: randomUUID(), consent: true });
  assert.doesNotMatch(service.claim(input.id).messages[0].content, craftRuleV2);
});

for (const kind of ["instrumental", "inspiration"]) test(`${kind} jobs use neutral titles without lyric craft rules`, t => {
  const { repo, input, service, record } = setup(t);
  let table = "lyricJobs";
  if (kind === "instrumental") {
    repo.save("accountLocalArtists", { id: input.artistId, name: "器乐艺人", defaults: { voice: "instrumental" } });
    service.start(input);
  } else {
    table = "inspirationJobs";
    const accountId = randomUUID();
    repo.save("accounts", { id: accountId, provider: "fanqie" });
    repo.save("accountLocalArtists", { ...repo.get("accountLocalArtists", input.artistId), accountId });
    service.startInspiration({ id: input.id, profileId: input.profileId, profileRevision: 1,
      platform: "fanqie", accountId, artistId: input.artistId, artistRevision: 1, consent: true });
  }
  const stored = repo.get(table, input.id);
  assert.equal(stored.lyricCraftVersion, 2);
  const generate = service.claim(input.id);
  assert.doesNotMatch(generate.messages[0].content, craftRuleV1);
  assert.doesNotMatch(generate.messages[0].content, craftRuleV2);
  assert.doesNotMatch(generate.messages[0].content, /title 从核心场景提炼|alternateTitle 从另一处动作或情绪转折提炼|alternateTitle 从另一处声音细节或情绪转折提炼/u);
  const outcome = record(generate, kind === "instrumental"
    ? { title: "留灯", alternateTitle: "归途", style: "助眠纯音乐" }
    : { title: "留灯", alternateTitle: "归途", inspiration: "雨夜归家的场景" });
  if (kind === "instrumental") assert.equal(outcome.state, "complete");
  else assert.doesNotMatch(service.claim(input.id).messages[0].content, craftRuleV1);
});

test("idempotent start and stored legacy stages never backfill craft rules", t => {
  const { repo, input, service, record } = setup(t);
  service.start(input);
  const stored = repo.get("lyricJobs", input.id);
  delete stored.lyricCraftVersion;
  repo.save("lyricJobs", stored);
  assert.deepEqual(service.start(input), service.read(input.id));
  assert.equal(repo.get("lyricJobs", input.id).lyricCraftVersion, undefined);
  const generate = service.claim(input.id);
  assert.doesNotMatch(generate.messages[0].content, craftRuleV1);
  assert.match(generate.messages[0].content, /用具体动作和自然口语/u, "legacy jobs retain the original generic quality wording");
  record(generate, draft);
  const score = service.claim(input.id);
  assert.doesNotMatch(score.messages[0].content, craftRuleV1);
  record(score, review);
  const rewrite = service.claim(input.id);
  assert.doesNotMatch(rewrite.messages[0].content, craftRuleV1);
  assert.match(rewrite.messages[0].content, /用具体动作和自然口语/u, "legacy rewrite requests keep the original shared quality wording");
});

function blockedSource(fixture, version, phase) {
  const { repo, service, input, record } = fixture;
  const attemptId = randomUUID();
  service.startForPlan(input, attemptId);
  if (phase !== "generate") record(service.claim(input.id), draft);
  if (phase === "rewrite") record(service.claim(input.id), review);
  const stored = repo.get("lyricJobs", input.id);
  const source = { ...stored, state: "blocked", reason: "TEXT_CONTENT_INVALID", reservedMicros: 0, lyricCraftVersion: version };
  repo.save("lyricJobs", source);
  return { source, retrySource: { jobId: input.id, attemptId } };
}

for (const version of [undefined, 1, 2]) for (const phase of ["generate", "score", "rewrite"]) {
  test(`blocked ${phase} retry inherits ${version ?? "legacy"} rules before estimation`, t => {
    const fixture = setup(t);
    const { repo, service, input } = fixture;
    const { retrySource } = blockedSource(fixture, version, phase);
    const id = randomUUID();
    const retried = service.startForPlan({ ...input, id }, randomUUID(), retrySource);
    assert.equal(retried.phase, phase);
    assert.equal(repo.get("lyricJobs", id).lyricCraftVersion, version);
    assert.equal(Object.hasOwn(retried, "lyricCraftVersion"), false);
    const request = service.claim(id);
    assert.equal(craftRuleV1.test(request.messages[0].content), version === 1);
    if (version === 2) {
      assert.match(request.messages[0].content, craftRuleV2);
      assert.doesNotMatch(request.messages[0].content, /用具体动作和自然口语/u);
    } else if (phase !== "score") assert.match(request.messages[0].content, /用具体动作和自然口语/u);
  });
}

for (const version of [undefined, 1]) test(`completed rejected-draft retry also inherits ${version ?? "legacy"} rules`, t => {
  const fixture = setup(t);
  const { repo, input, service } = fixture;
  const { source, retrySource } = blockedSource(fixture, version, "rewrite");
  repo.save("lyricJobs", { ...source, state: "rejected", rewrites: source.maxRewrites });
  const id = randomUUID();
  const retried = service.startForPlan({ ...input, id }, randomUUID(), retrySource);
  assert.equal(retried.state, "complete");
  assert.equal(repo.get("lyricJobs", id).lyricCraftVersion, version);
  assert.equal(Object.hasOwn(retried, "lyricCraftVersion"), false);
  assert.throws(() => service.claim(id), /LYRIC_STATE_NOT_READY/u);
});

for (const version of [undefined, 1, 2]) test(`title repair uses the ${version ?? "legacy"} prompt version`, t => {
  const { repo, input, service } = setup(t);
  service.start(input);
  const job = repo.get("lyricJobs", input.id);
  repo.save("lyricJobs", {
    ...job,
    ...(version === undefined ? { lyricCraftVersion: undefined } : { lyricCraftVersion: version }),
    state: "ready",
    phase: "generate",
    pendingTitleRepair: {
      draft: { ...draft, id: randomUUID(), review: null },
      retained: { title: "已保留歌名" },
      rejected: [],
      attempts: 1,
    },
  });
  const request = service.claim(input.id);
  const prompt = request.messages[0].content;
  if (version === 2) {
    assert.match(prompt, /不预设须从具体人物动作、场景或物件取材/u);
    assert.doesNotMatch(prompt, /多个采用不同人物动作、场景或情绪转折|此前不常作为歌名的细节、动作或情绪转折/u);
  } else {
    assert.match(prompt, /多个采用不同人物动作、场景或情绪转折/u);
    assert.match(prompt, /细节、动作或情绪转折/u);
  }
});

for (const phase of ["generate", "score", "rewrite"]) test(`${phase} automatic budgets use the selected prompt version`, t => {
  const fixture = setup(t);
  const { repo, service, input } = fixture;
  const { source, retrySource } = blockedSource(fixture, undefined, phase);
  const legacyId = randomUUID();
  const legacy = service.startForPlan({ ...input, id: legacyId }, randomUUID(), retrySource);
  const legacyRequest = service.claim(legacyId);
  repo.save("lyricJobs", { ...source, lyricCraftVersion: 2 });
  const modernId = randomUUID();
  const modern = service.startForPlan({ ...input, id: modernId }, randomUUID(), retrySource);
  const modernRequest = service.claim(modernId);
  assert.notEqual(modern.budgetMicros, legacy.budgetMicros);
  if (phase === "generate") {
    const fresh = service.startForPlan({ ...input, id: randomUUID() }, randomUUID());
    assert.equal(fresh.budgetMicros, modern.budgetMicros, "new jobs must select their rule version before initial estimation");
  }

  // Confirm that later phase requests use the selected prompt version and that the V2 text is budgeted.
  const fragments = {};
  for (const nextPhase of ["score", "rewrite"]) {
    const id = randomUUID();
    const versionId = randomUUID();
    const baseline = { ...source, id, state: "ready", phase: nextPhase, budgetMicros: 1_000_000_000,
      versions: [{ ...draft, id: versionId, review: { ...review, revisionId: versionId, score: 80 } }], lyricCraftVersion: undefined };
    repo.save("lyricJobs", baseline);
    const oldRequest = service.claim(id);
    repo.save("lyricJobs", { ...baseline, lyricCraftVersion: 2 });
    const newRequest = service.claim(id);
    fragments[nextPhase] = Buffer.byteLength(JSON.stringify(newRequest.messages), "utf8") - Buffer.byteLength(JSON.stringify(oldRequest.messages), "utf8");
    assert.ok(fragments[nextPhase] > 0);
  }
  assert.ok(modern.budgetMicros > legacy.budgetMicros, "new prompt rules must be included in the plan reserve");
  assert.notDeepEqual(modernRequest.messages, legacyRequest.messages, "the claimed request must carry the selected prompt version");
});

test("budget rejection and stop preserve the persisted craft version without dispatching another request", t => {
  const { repo, input, service } = setup(t);
  service.start({ ...input, budgetMicros: 1 });
  assert.throws(() => service.claim(input.id), /TEXT_BUDGET_INSUFFICIENT/u);
  assert.equal(service.read(input.id).state, "blocked");
  assert.equal(repo.get("lyricJobs", input.id).lyricCraftVersion, 2);
  const id = randomUUID();
  service.start({ ...input, id });
  assert.equal(service.stop(id).state, "stopped");
  assert.equal(repo.get("lyricJobs", id).lyricCraftVersion, 2);
  assert.throws(() => service.claim(id), /LYRIC_STATE_NOT_READY/u);
});
