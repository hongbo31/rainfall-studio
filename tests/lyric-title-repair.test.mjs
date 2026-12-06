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
  stdin: { resolveDir: project, contents: "export { Repository } from './src/core/database';"
    + " export { LyricWritingService } from './src/core/lyric-writing';" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project,
);
const { Repository, LyricWritingService } = compiled.exports;

const vocalDraft = {
  title: "窗边纸月", alternateTitle: "衣角上的夏天", language: "中文", style: "缓慢民谣，稀疏的原声吉他",
  lyrics: "[Verse]\r\n旧雨伞挂在门边\r\n你留下半截星光\r\n\r\n[Chorus]\r\n等纸做的月亮落下",
  creativeSummary: "用雨伞和纸月亮写分别后的留恋",
};
const instrumentalDraft = { title: vocalDraft.title, alternateTitle: vocalDraft.alternateTitle, style: vocalDraft.style };

function fixture(t, { instrumental = false, persistent = false, language = "中文" } = {}) {
  const temp = persistent ? fs.mkdtempDisposableSync(path.join(os.tmpdir(), "rainfall-title-repair-")) : null;
  const dbPath = temp ? path.join(temp.path, "fixture.sqlite") : ":memory:";
  const now = () => new Date("2026-12-04T01:00:00Z");
  let repo = new Repository(dbPath);
  let service = new LyricWritingService(repo, now);
  t.after(() => {
    repo.close();
    temp?.remove();
  });
  const artistId = randomUUID(), accountId = randomUUID(), profileId = randomUUID(), templateId = randomUUID();
  const modelId = "fixture-title-repair";
  const engineId = "template:" + templateId;
  repo.save("settings", { id: "api-profile:" + profileId, kind: "text", label: "模拟文本配置", providerId: "deepseek",
    modelId, revision: 1, executionEnabled: false, textPricing: { source: "fixture", version: "fixture",
      currency: "USD", modelId, inputMicrosPerMillionTokens: 1_000_000, outputMicrosPerMillionTokens: 1_000_000, responseModelIds: [modelId] } });
  repo.save("promptTemplates", { id: templateId, revision: 1, name: "夜间风格", content: "围绕夜里的生活细节创作" });
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "离线账号" });
  repo.save("accountLocalArtists", { id: artistId, accountId, accountLocalArtist: true, revision: 1, name: "离线艺人", promptTemplateId: templateId,
    defaults: { voice: instrumental ? "instrumental" : "female", language, genre: "民谣" },
    profile: { singer: "离线歌手", contractMode: "exclusive" } });
  const seed = (title, alternateTitle, promptEngineId = engineId) => repo.save("lyricJobs", {
    id: randomUUID(), promptEngineId, createdAt: "2026-12-03T01:00:00Z", state: "complete", phase: "generate",
    songType: "instrumental", inspiration: "", versions: [{ title, alternateTitle, id: randomUUID(), style: "安静钢琴", review: null }],
  });
  const start = (budgetMicros = 1_000_000_000, attemptId) => {
    const input = {
      id: randomUUID(), profileId, profileRevision: 1, artistId, mode: "musician", inspiration: "", maxRewrites: 0,
      budgetMicros, consent: true,
    };
    return attemptId ? service.startForPlan(input, attemptId) : service.start(input);
  };
  const startInspiration = () => service.startInspiration({ id: randomUUID(), profileId, profileRevision: 1,
    platform: "fanqie", accountId, artistId, artistRevision: 1, consent: true });
  return {
    get repo() { return repo; },
    get service() { return service; },
    start, startInspiration, seed, artistId,
    reopen() {
      repo.close();
      repo = new Repository(dbPath);
      service = new LyricWritingService(repo, now);
    },
  };
}

function record(service, request, output, overrides = {}) {
  return service.record({ id: request.jobId, operationId: request.operationId, result: {
    operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
    providerRequestId: "fixture-" + request.operationId, providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 }, content: JSON.stringify(output),
    status: "complete", reason: null, ...overrides,
  } });
}

function checkedRepair(service, jobId, requestedTitles, retainedTitles) {
  const request = service.claim(jobId);
  assert.equal(request.phase, "generate");
  assert.equal(request.jobId, jobId);
  const payload = JSON.parse(request.messages[1].content);
  assert.equal(payload.purpose, "title_repair");
  assert.deepEqual(payload.requestedTitles.slice().sort(), requestedTitles.slice().sort());
  assert.deepEqual(payload.retainedTitles, retainedTitles);
  return { request, payload };
}

const qualify = (service, job) => {
  const score = service.claim(job.id);
  assert.equal(score.phase, "score");
  const version = job.versions[0] ?? job.inspirationResult;
  assert.equal(score.revisionId, version.id);
  return record(service, score, { revisionId: version.id, score: 99, languageMatches: true, findings: ["歌名符合内容"] });
};

test("an unused title pair goes directly to scoring after the only generation", t => {
  const x = fixture(t);
  x.seed(vocalDraft.title, vocalDraft.alternateTitle, "template:" + randomUUID());
  const initial = x.start();
  const accepted = record(x.service, x.service.claim(initial.id), vocalDraft);
  assert.equal(accepted.phase, "score");
  assert.notEqual(accepted.titleRepaired, true);
  assert.equal(accepted.versions[0].title, vocalDraft.title);
  assert.equal(accepted.versions[0].alternateTitle, vocalDraft.alternateTitle);
  assert.equal(qualify(x.service, accepted).state, "complete");
});

test("a plan checks earlier output titles and artist works locally", t => {
  const x = fixture(t, { instrumental: true });
  const [runId, priorItemId, itemId, attemptId] = Array.from({ length: 4 }, () => randomUUID());
  const at = "2026-12-04T00:00:00Z";
  x.repo.save("settings", { id: "plan-center:item:" + priorItemId, value: {
    id: priorItemId, runId, ordinal: 1, material: { title: instrumentalDraft.title },
  } });
  x.repo.save("settings", { id: "plan-center:item:" + itemId, value: { id: itemId, runId, ordinal: 2 } });
  x.repo.save("settings", { id: "plan-center:stage:" + attemptId, value: { id: attemptId, runId, itemId,
    stage: "lyric_write", ordinal: 1, idempotencyKey: attemptId, requestHash: attemptId, state: "waiting",
    createdAt: at, updatedAt: at,
  } });
  x.repo.save("artists", { id: x.artistId, name: "离线艺人" });
  x.repo.save("works", { id: randomUUID(), artistId: x.artistId, title: instrumentalDraft.alternateTitle, createdAt: at });
  const job = x.start(undefined, attemptId);
  const initial = x.service.claim(job.id);
  assert.doesNotMatch(JSON.stringify(initial.messages), /窗边纸月|衣角上的夏天/u);
  assert.equal(record(x.service, initial, instrumentalDraft).titleRepairPending, true);
  const { request } = checkedRepair(x.service, job.id, ["title", "alternateTitle"], {});
  assert.doesNotMatch(JSON.stringify(request.messages), /窗边纸月|衣角上的夏天/u);
  const result = record(x.service, request, {
    title: [instrumentalDraft.title, "潮退之岸"], alternateTitle: [instrumentalDraft.alternateTitle, "盘旋灰鸥"],
  });
  assert.equal(result.state, "complete");
  assert.equal(result.versions[0].title, "潮退之岸");
  assert.equal(result.versions[0].alternateTitle, "盘旋灰鸥");
});

for (const item of [
  { name: "only the primary title collides with a historical alternate", history: ["潮声绕屋", vocalDraft.title],
    draft: vocalDraft, requested: ["title"], retained: { alternateTitle: vocalDraft.alternateTitle },
    replacements: { title: ["雨伞留在门沿"], alternateTitle: ["试图覆盖备选"] },
    accepted: { title: "雨伞留在门沿", alternateTitle: vocalDraft.alternateTitle } },
  { name: "only the alternate title collides", history: [vocalDraft.alternateTitle, "故乡来信"],
    draft: vocalDraft, requested: ["alternateTitle"], retained: { title: vocalDraft.title },
    replacements: { title: ["试图覆盖主名"], alternateTitle: ["雨伞和半截星光"] },
    accepted: { title: vocalDraft.title, alternateTitle: "雨伞和半截星光" } },
  { name: "both titles collide", history: [vocalDraft.title, vocalDraft.alternateTitle],
    draft: vocalDraft, requested: ["title", "alternateTitle"], retained: {},
    replacements: { title: ["门沿的半截星光"], alternateTitle: ["门沿的半截星光", "纸月亮留在雨夜"] },
    accepted: { title: "门沿的半截星光", alternateTitle: "纸月亮留在雨夜" } },
  { name: "the two titles become equal after normalization", history: ["别处的潮声", "树梢上的空杯"],
    draft: { ...vocalDraft, alternateTitle: "窗 边·纸月！" }, requested: ["alternateTitle"], retained: { title: vocalDraft.title },
    replacements: { alternateTitle: ["纸月下的旧雨伞"] },
    accepted: { title: vocalDraft.title, alternateTitle: "纸月下的旧雨伞" } },
]) {
  test("title repair preserves every accepted field when " + item.name, t => {
    const x = fixture(t);
    x.seed(...item.history);
    const job = x.start();
    const initial = x.service.claim(job.id);
    const pending = record(x.service, initial, item.draft);
    assert.equal(pending.state, "ready");
    assert.deepEqual(pending.versions, []);
    const { request, payload } = checkedRepair(x.service, job.id, item.requested, item.retained);
    assert.notEqual(request.operationId, initial.operationId);
    assert.equal(pending.titleRepairPending, true);
    assert.equal(payload.draft.lyrics, item.draft.lyrics);
    assert.equal(payload.draft.style, item.draft.style);
    assert.equal(payload.draft.language, item.draft.language);
    assert.equal(payload.retry, false);
    assert.equal(payload.titleAvoidance, undefined);
    assert.equal(payload.rejectedTitles, undefined);
    const accepted = record(x.service, request, item.replacements);
    assert.equal(accepted.id, job.id);
    assert.equal(accepted.phase, "score");
    assert.equal(accepted.titleRepaired, true);
    assert.equal(accepted.rewrites, 0);
    assert.equal(accepted.versions.length, 1);
    const { title, alternateTitle, lyrics, language, style, creativeSummary } = accepted.versions[0];
    assert.deepEqual({ title, alternateTitle }, item.accepted);
    assert.deepEqual({ lyrics, language, style, creativeSummary },
      { lyrics: item.draft.lyrics, language: item.draft.language, style: item.draft.style, creativeSummary: item.draft.creativeSummary });
    assert.equal(accepted.versions[0].id, request.revisionId);
    assert.equal(qualify(x.service, accepted).state, "complete");
  });
}

test("a persisted instrumental draft resumes only title repair after reopening SQLite", t => {
  const x = fixture(t, { instrumental: true, persistent: true });
  x.seed(instrumentalDraft.title, "另存的副名");
  const job = x.start();
  const initial = x.service.claim(job.id);
  record(x.service, initial, instrumentalDraft);
  x.reopen();
  assert.deepEqual(x.service.ready().map(item => item.id), [job.id]);
  const { request, payload } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: instrumentalDraft.alternateTitle });
  assert.equal(payload.draft.style, instrumentalDraft.style);
  assert.equal(payload.draft.lyrics, undefined);
  const completed = record(x.service, request, { title: ["门内的暮色"] });
  assert.equal(completed.id, job.id);
  assert.equal(completed.state, "complete");
  assert.equal(completed.titleRepaired, true);
  assert.equal(completed.versions[0].title, "门内的暮色");
  assert.equal(completed.versions[0].style, instrumentalDraft.style);
  assert.equal(completed.versions[0].lyrics, undefined);
  assert.deepEqual(x.service.ready(), []);
});

test("inspiration title repair preserves the original concept for scoring", t => {
  const x = fixture(t);
  x.seed(vocalDraft.title, "旧雨声");
  const job = x.startInspiration();
  const inspiration = "深夜最后一班到站时，女孩在空站牌下按着一封未寄出的信。";
  const initial = x.service.claim(job.id);
  const pending = record(x.service, initial, { title: vocalDraft.title, alternateTitle: vocalDraft.alternateTitle, inspiration });
  const { request, payload } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: vocalDraft.alternateTitle });
  assert.equal(pending.inspirationResult, undefined);
  assert.equal(payload.draft.inspiration, inspiration);
  const accepted = record(x.service, request, { title: ["最后班车的信"] });
  assert.deepEqual(accepted.versions, []);
  assert.equal(accepted.inspirationResult.inspiration, inspiration);
  assert.equal(accepted.inspirationResult.title, "最后班车的信");
  assert.equal(accepted.inspirationResult.alternateTitle, vocalDraft.alternateTitle);
  assert.equal(qualify(x.service, accepted).state, "complete");
});

test("title comparison rejects visual variants and cosmetic year and genre suffixes", t => {
  const x = fixture(t, { instrumental: true });
  x.seed("午夜散步", "BlueMoon");
  const job = x.start();
  record(x.service, x.service.claim(job.id), { ...instrumentalDraft, title: "午夜散步" });
  const { request } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: instrumentalDraft.alternateTitle });
  const accepted = record(x.service, request, { title: ["ＢＬＵＥ － ｍｏｏｎ！", "午夜散步2026年", "午夜散步民谣版",
    instrumentalDraft.alternateTitle, "2002年的第一场雪"] });
  assert.equal(accepted.state, "complete");
  assert.equal(accepted.versions[0].title, "2002年的第一场雪");
});

test("replacement candidates cannot reuse short titles, year versions, or numbered versions", t => {
  const x = fixture(t, { instrumental: true });
  x.seed("潮", "午夜散步");
  const job = x.start();
  record(x.service, x.service.claim(job.id), { ...instrumentalDraft, title: "潮" });
  const { request } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: instrumentalDraft.alternateTitle });
  const accepted = record(x.service, request, { title: ["潮2026年", "午夜散步2026版", "午夜散步第2版",
    "潮民谣版", "潮2", "耳畔的蓝色树影"] });
  assert.equal(accepted.state, "complete");
  assert.equal(accepted.versions[0].title, "耳畔的蓝色树影");
});

test("two claimed generations collide atomically and a retained field is rechecked at repair settlement", t => {
  const x = fixture(t, { instrumental: true });
  const winner = x.service.claim(x.start().id);
  const later = x.service.claim(x.start().id);
  const contender = x.service.claim(x.start().id);
  const duplicate = { ...instrumentalDraft, title: "树影溢过窗", alternateTitle: "空口袋的晴天" };
  assert.equal(record(x.service, winner, { ...duplicate, alternateTitle: "廊灯之间" }).state, "complete");
  assert.deepEqual(record(x.service, later, duplicate).versions, []);
  const first = checkedRepair(x.service, later.jobId, ["title"], { alternateTitle: duplicate.alternateTitle });
  record(x.service, contender, { ...duplicate, title: "风回过柜角" });
  const outcome = record(x.service, first.request, { title: ["沿街的盏灯"] });
  const accepted = outcome.state === "ready"
    ? record(x.service, checkedRepair(x.service, later.jobId, ["alternateTitle"], { title: "沿街的盏灯" }).request,
      { alternateTitle: ["消失在屋檐外"] })
    : outcome;
  assert.equal(accepted.state, "complete");
  assert.equal(accepted.versions[0].title, "沿街的盏灯");
  assert.notEqual(accepted.versions[0].alternateTitle, duplicate.alternateTitle);
  assert.equal(x.service.read(winner.jobId).versions[0].title, duplicate.title);
  assert.equal(x.service.read(contender.jobId).versions[0].alternateTitle, duplicate.alternateTitle);
});

test("a hard budget still allows a local title suited to the selected language", t => {
  const x = fixture(t, { instrumental: true, language: "英语" });
  const draft = { ...instrumentalDraft, style: "长廊尽头有一盏灯，An Old Lantern，soft guitar" };
  x.seed(draft.title, "门牌的余光");
  const priceProbe = x.service.claim(x.start().id);
  const hardBudget = x.repo.get("lyricJobs", priceProbe.jobId).reservedMicros;
  const job = x.start(hardBudget);
  const initial = x.service.claim(job.id);
  const outcome = record(x.service, initial, draft,
    { usage: { promptTokens: hardBudget - 1, completionTokens: 0, cachedTokens: 0 } });
  assert.equal(outcome.state, "complete");
  assert.equal(outcome.titleRepaired, true);
  assert.equal(outcome.budgetMicros, hardBudget);
  assert.equal(outcome.spentMicros, hardBudget - 1);
  assert.equal(outcome.versions[0].style, draft.style);
  assert.equal(outcome.versions[0].alternateTitle, draft.alternateTitle);
  assert.equal(outcome.versions[0].title, "AnOldLantern");
  assert.deepEqual(x.service.ready(), []);
});

test("a short request does not consume the remaining budget needed to score the original lyrics", t => {
  const x = fixture(t);
  x.seed(vocalDraft.title, "另存的海港灯");
  const scoreProbe = x.start();
  const scoreDraft = { ...vocalDraft, title: "另存的唱片袖套", alternateTitle: "午夜的彩色明信片" };
  record(x.service, x.service.claim(scoreProbe.id), scoreDraft);
  assert.equal(x.service.claim(scoreProbe.id).phase, "score");
  const scoreReserve = x.repo.get("lyricJobs", scoreProbe.id).reservedMicros;

  const repairProbe = x.start();
  const generation = x.service.claim(repairProbe.id);
  const generationReserve = x.repo.get("lyricJobs", repairProbe.id).reservedMicros;
  record(x.service, generation, vocalDraft);
  checkedRepair(x.service, repairProbe.id, ["title"], { alternateTitle: vocalDraft.alternateTitle });
  const repairReserve = x.repo.get("lyricJobs", repairProbe.id).reservedMicros;
  const available = Math.max(scoreReserve, repairReserve);
  assert.ok(available < scoreReserve + repairReserve);

  const budgetMicros = generationReserve + available;
  const job = x.start(budgetMicros);
  const original = x.service.claim(job.id);
  const result = record(x.service, original, vocalDraft,
    { usage: { promptTokens: generationReserve, completionTokens: 0, cachedTokens: 0 } });
  assert.equal(result.state, "ready");
  assert.equal(result.phase, "score");
  assert.equal(result.versions[0].lyrics, vocalDraft.lyrics);
  assert.notEqual(result.versions[0].title, vocalDraft.title);
  assert.equal(result.versions[0].alternateTitle, vocalDraft.alternateTitle);
  const complete = qualify(x.service, result);
  assert.equal(complete.state, "complete");
  assert.equal(complete.budgetMicros, budgetMicros);
  assert.equal(complete.spentMicros, generationReserve + 20);
});

test("a repair accepts at most six candidates per slot and issues at most two requests", t => {
  const x = fixture(t, { instrumental: true });
  x.seed(instrumentalDraft.title, "沉入半夜的船");
  const draft = { ...instrumentalDraft, style: "♩=60" };
  const job = x.start();
  const original = x.service.claim(job.id);
  record(x.service, original, draft);

  const first = checkedRepair(x.service, job.id, ["title"], { alternateTitle: draft.alternateTitle });
  const crowded = [...Array.from({ length: 6 }, () => draft.title), "列表上限以外的自由歌名"];
  const secondPending = record(x.service, first.request, { title: crowded });
  assert.equal(secondPending.state, "ready");
  assert.deepEqual(secondPending.versions, []);

  const second = checkedRepair(x.service, job.id, ["title"], { alternateTitle: draft.alternateTitle });
  const exhausted = record(x.service, second.request, { title: [draft.title, draft.title + "2026", draft.alternateTitle] });
  assert.equal(exhausted.state, "blocked");
  assert.equal(exhausted.reason, "LYRIC_TITLE_REPAIR_REQUIRED");
  assert.equal(exhausted.titleRepairPending, true);
  assert.deepEqual(exhausted.versions, []);
  assert.deepEqual(x.service.ready(), []);
  assert.equal(exhausted.spentMicros, 60);
});

test("stop settles a dispatched repair response once and never accepts or scores it", t => {
  const x = fixture(t);
  x.seed(vocalDraft.title, "历史备用名");
  const job = x.start();
  const initial = x.service.claim(job.id);
  const pending = record(x.service, initial, vocalDraft);
  const { request } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: vocalDraft.alternateTitle });
  x.service.stop(job.id);
  const response = { title: ["雨声散落以后"] };
  const stopped = record(x.service, request, response);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(stopped.versions, []);
  assert.equal(stopped.spentMicros, pending.spentMicros + 20);
  assert.deepEqual(x.service.ready(), []);
  assert.throws(() => record(x.service, request, response), /LYRIC_OPERATION_SCOPE/);
  assert.equal(x.service.read(job.id).spentMicros, stopped.spentMicros);
});

test("a dispatched title repair with an unknown result keeps its draft without claiming again", t => {
  const x = fixture(t, { persistent: true });
  x.seed(vocalDraft.title, "夜灯里的旧手套");
  const job = x.start();
  record(x.service, x.service.claim(job.id), vocalDraft);
  const { request } = checkedRepair(x.service, job.id, ["title"], { alternateTitle: vocalDraft.alternateTitle });
  const unknown = record(x.service, request, null, { providerRequestId: null, providerModel: null, usage: null,
    content: null, status: "unknown", reason: "TEXT_OUTCOME_UNKNOWN", finishReason: null, httpStatus: null });
  assert.equal(unknown.state, "unknown");
  assert.deepEqual(unknown.versions, []);
  x.reopen();
  assert.equal(x.service.read(job.id).state, "unknown");
  assert.equal(x.service.read(job.id).titleRepairPending, true);
  assert.deepEqual(x.service.ready(), []);
});
