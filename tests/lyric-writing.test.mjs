import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { LyricWritingService } from './src/core/lyric-writing';
    export { lyricResultText, lyricResultVersion } from './src/shared/lyric-writing';
    export { prepareCreationTask, startCreationTask, materializeCreationTaskWork } from './src/core/creation-tasks';
    export { PlanCenterService } from './src/core/plan-center';
    export { executePlanCenter, tickPlanCenter } from './src/core/plan-center-integration';
    export { planPuleAction } from './src/core/plan-pule';
    export { YourMusicAdapter } from './src/core/workflow/yourmusic';
    export { createPlanPuleRunner } from './src/main/plan-pule';
    export { ProviderTextAdapter } from './src/core/workflow/provider-text';
    export { ApiCredentials } from './src/main/api-credentials';
    export { saveGenerationConfig } from './src/core/generation-config';
    export { createProviderTextBroker } from './src/main/provider-text';`, resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, LyricWritingService, lyricResultText, lyricResultVersion, ProviderTextAdapter, ApiCredentials, saveGenerationConfig, createProviderTextBroker } = compiled.exports;

test("a submitted creation draft waits for an explicit run or one-time schedule", t => {
  const { prepareCreationTask, startCreationTask, materializeCreationTaskWork, PlanCenterService } = compiled.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  let clock = new Date("2026-11-19T08:00:00Z");
  const center = new PlanCenterService(repo, { now: () => clock });
  const artist = { id: randomUUID(), name: "歌手", revision: 1, defaults: { voice: "female" } };
  repo.save("accountLocalArtists", artist);
  repo.save("artists", artist);
  const studio = { repo, now: () => clock, mode: "production", planCenterService: () => center,
    saveWork: draft => repo.save("works", { ...draft, id: randomUUID() }) };
  const request = { requestId: randomUUID(), artistId: artist.id, draft: { title: "等灯", alternateTitle: "窗边的光", lyrics: "[主歌]\n窗灯等我", style: "民谣" },
    songType: "vocal", outputs: { cover: false, music: false }, music: { consent: false } };
  const plan = prepareCreationTask(studio, request);
  assert.equal(prepareCreationTask(studio, request).id, plan.id);
  assert.throws(() => startCreationTask(studio, request), /CREATION_TASK_ALREADY_STAGED/);
  assert.equal(center.list().runs.length, 0);
  assert.equal(center.listCreationTasks()[0].state, "pending");
  const preview = center.preview({ id: plan.id });
  const run = center.run({ id: plan.id, expectedRevision: preview.planRevision, summaryHash: preview.summaryHash, requestId: randomUUID(), source: "manual" });
  const item = center.list().items[0];
  assert.equal(center.listCreationTasks()[0].state, "running");
  assert.equal(center.next({ runId: run.id }).stage, "materials");
  materializeCreationTaskWork(studio, run, item);
  materializeCreationTaskWork(studio, run, item);
  assert.deepEqual(repo.all("works").map(({ title, alternateTitle, lyrics, prompt }) => ({ title, alternateTitle, lyrics, prompt })),
    [{ title: request.draft.title, alternateTitle: "窗边的光", lyrics: request.draft.lyrics, prompt: request.draft.style }]);
  assert.equal(center.listCreationTasks()[0].workId, repo.all("works")[0].id);
  const materials = center.claim({ runId: run.id, itemId: item.id, stage: "materials" });
  center.record({ attemptId: materials.id, status: "succeeded", evidenceId: "fixture-work" });
  assert.equal(center.listCreationTasks()[0].state, "completed");
  assert.throws(() => center.scheduleCreation({ id: plan.id, expectedRevision: plan.revision,
    schedule: { kind: "once", date: "2026-11-19", localTime: "15:59" } }), /CREATION_SCHEDULE_IN_PAST/);
  center.scheduleCreation({ id: plan.id, expectedRevision: plan.revision, schedule: { kind: "once", date: "2026-11-19", localTime: "17:00" } });
  assert.equal(center.read({ id: plan.id }).schedule.localTime, "17:00");
  assert.equal(center.listCreationTasks()[0].schedule, undefined);
  clock = new Date("2026-11-19T09:00:01Z");
  center.tick();
  center.tick();
  const rows = center.list();
  const scheduledRuns = rows.runs.filter(row => row.source === "scheduled");
  assert.equal(scheduledRuns.length, 1);
  assert.equal(rows.plans[0].enabled, false);
  const scheduledItem = rows.items.find(row => row.runId === scheduledRuns[0].id);
  const scheduledMaterials = center.claim({ runId: scheduledItem.runId, itemId: scheduledItem.id, stage: "materials" });
  center.record({ attemptId: scheduledMaterials.id, status: "unknown", reason: "FIXTURE_PENDING" });
  assert.equal(center.listCreationTasks()[0].runId, scheduledItem.runId);
  assert.equal(center.listCreationTasks()[0].state, "unknown");
  center.reconcile({ attemptId: scheduledMaterials.id, status: "failed", evidenceId: "fixture-checked", reason: "FIXTURE_FAILED" });
  assert.equal(center.listCreationTasks()[0].state, "failed");
});

test("creating a music task starts its API run once and submits the saved content", async t => {
  const { startCreationTask, PlanCenterService, planPuleAction, YourMusicAdapter, createPlanPuleRunner } = compiled.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  let archiveUnavailable = true;
  const center = new PlanCenterService(repo, { capabilities: { music: { available: true } }, prepareDownloads() {
    if (archiveUnavailable) throw Error("DOWNLOAD_ROOT_UNAVAILABLE");
    return [];
  } });
  const artist = { id: randomUUID(), name: "歌手", revision: 1, defaults: { voice: "female", duration: 165 } };
  repo.save("accountLocalArtists", artist);
  repo.save("artists", artist);
  const profileId = randomUUID(), modelId = "chirp-v6";
  repo.save("settings", { id: "api-profile:" + profileId, kind: "music", providerId: "yourmusic", executionEnabled: false, label: "谱乐", revision: 1, modelId });
  saveGenerationConfig(repo, { role: "music", profileId, expectedRevision: 0 });
  const studio = { mode: "production", repo, now: () => new Date(), planCenterService: () => center };
  const input = { requestId: randomUUID(), artistId: artist.id, songType: "vocal", outputs: { cover: false, music: true },
    draft: { title: "等灯", lyrics: "[主歌]\n\n窗灯等我\n[副歌]\n灯亮了", style: "民谣、木吉他", vocalGender: "male" },
    music: { consent: true, profileId, profileRevision: 1, modelId } };
  const calls = [];
  const adapter = new YourMusicAdapter({ source: "fixture", credential: async () => "fixture", request: async request => {
    await request.assertDispatch();
    calls.push({ url: request.url, body: request.body });
    return { status: 202, body: { task_id: "fixture-tracking", status: "pending",
      songs: [{ id: "fixture-a", status: "pending", audio_url: null, duration: null },
        { id: "fixture-b", status: "pending", lyric: null, title: null }] } };
  } });
  const runner = createPlanPuleRunner({ available: () => true, generation: () => 1,
    rpc: async (method, raw) => ({ ok: true, value: await planPuleAction(studio, method.split(".").at(-1), raw) }),
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withMusicAdapter: async (_, run) => run(adapter) } });
  await runner.pump();
  assert.equal(calls.length, 0);
  assert.throws(() => startCreationTask(studio, input), /DOWNLOAD_ROOT_UNAVAILABLE/);
  assert.equal(center.list().plans.length, 0);
  assert.equal(center.list().runs.length, 0);
  archiveUnavailable = false;
  const { plan, run } = startCreationTask(studio, input);
  assert.equal(center.listCreationTasks()[0].state, "running");
  assert.equal(run.planId, plan.id);
  assert.equal(startCreationTask(studio, input).run.id, run.id);
  assert.equal(center.list().runs.length, 1);
  await runner.pump();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/suno\/generate\/custom$/u);
  assert.deepEqual(calls[0].body, { title: input.draft.title, lyrics: input.draft.lyrics, tags: input.draft.style,
    negative_tags: "", model: modelId, instrumental: false, duration: 165, is_max_mode: false, vocal_gender: "male" });
  assert.equal(center.next({ runId: run.id }).stage, "music_assets");
  assert.equal(center.list().stageAttempts.filter(attempt => attempt.stage.startsWith("text")).length, 0);

  center.stop({ runId: run.id });
  const { run: instrumentalRun } = startCreationTask(studio, { ...input, requestId: randomUUID(), songType: "instrumental" });
  await runner.pump();
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/v1\/suno\/generate\/custom$/u);
  assert.deepEqual(calls[1].body, { title: input.draft.title, lyrics: "", tags: input.draft.style,
    negative_tags: "vocals, spoken word", model: modelId, instrumental: true, duration: 165, is_max_mode: false });
  assert.equal(center.next({ runId: instrumentalRun.id }).stage, "music_assets");
});

test("a lost custom receipt is recovered from exactly matching history without submitting again", async t => {
  const { startCreationTask, PlanCenterService, planPuleAction, YourMusicAdapter, createPlanPuleRunner } = compiled.exports;
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  let time = Date.parse("2026-11-19T12:36:37Z");
  const now = () => new Date(time);
  const center = new PlanCenterService(repo, { now, capabilities: { music: { available: true } } });
  const artist = { id: randomUUID(), name: "歌手", revision: 1, defaults: { voice: "female" } };
  repo.save("accountLocalArtists", artist);
  repo.save("artists", artist);
  const profileId = randomUUID(), modelId = "chirp-v6";
  repo.save("settings", { id: "api-profile:" + profileId, kind: "music", providerId: "yourmusic", executionEnabled: false,
    label: "谱乐", revision: 1, modelId });
  saveGenerationConfig(repo, { role: "music", profileId, expectedRevision: 0 });
  const studio = { mode: "production", repo, now, planCenterService: () => center };
  const request = { requestId: randomUUID(), artistId: artist.id, songType: "vocal", outputs: { cover: false, music: true },
    draft: { title: "雨夜", lyrics: "[主歌]\n灯亮了", style: "民谣与钢琴", vocalGender: "female" },
    music: { consent: true, profileId, profileRevision: 1, modelId } };
  const { run } = startCreationTask(studio, request);
  let submissions = 0, historyCalls = 0;
  const remote = { title: request.draft.title, lyric: request.draft.lyrics.replace("\n", "\r\n"), tags: request.draft.style,
    instrumental: false, model_name: modelId, created_at: new Date(time + 3000).toISOString(), status: "succeeded" };
  const pair = [{ id: "song-a", ...remote }, { id: "song-b", ...remote }];
  const adapter = new YourMusicAdapter({ source: "fixture", credential: async () => "fixture", request: async req => {
    if (req.method === "POST") {
      submissions++;
      await req.assertDispatch();
      throw Error("HTTP_TIMEOUT");
    }
    assert.match(req.url, /\/v1\/music\/generations\/history\?page=1&size=100$/u);
    historyCalls++;
    return { status: 200, body: { data: historyCalls === 1 ? [{ ...pair[0], tags: "曲风不同" }, pair[1]] : pair, total: 2 } };
  } });
  const runner = createPlanPuleRunner({ available: () => true, generation: () => 1,
    rpc: async (method, raw) => ({ ok: true, value: await planPuleAction(studio, method.split(".").at(-1), raw) }),
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withMusicAdapter: async (_, send) => send(adapter) } });
  await runner.pump();
  assert.equal(center.listCreationTasks()[0].state, "unknown");
  assert.equal(center.list().stageAttempts[0].reason, "MUSIC_SUBMISSION_TIMEOUT");
  time += 10_000;
  await runner.pump();
  assert.equal(center.list().stageAttempts[0].state, "unknown");
  assert.equal(historyCalls, 1);
  await runner.pump();
  assert.equal(historyCalls, 1);
  time += 120_000;
  await runner.pump();
  assert.equal(submissions, 1);
  assert.equal(historyCalls, 2);
  assert.equal(center.list().stageAttempts[0].state, "succeeded");
  assert.deepEqual(center.list().stageAttempts[0].result, { songIds: ["song-a", "song-b"] });
  assert.equal(center.next({ runId: run.id }).stage, "music_assets");
});

function setup(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const profileId = randomUUID();
  const modelId = "mock-model";
  repo.save("settings", { id: `api-profile:${profileId}`, kind: "text", providerId: "deepseek", label: "隔离用例", modelId,
    revision: 1, executionEnabled: false, textPricing: { currency: "USD", modelId, inputMicrosPerMillionTokens: 10_000,
      outputMicrosPerMillionTokens: 10_000, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
  const service = new LyricWritingService(repo, () => new Date("2026-11-19T08:00:00Z"));
  const input = { id: randomUUID(), profileId, profileRevision: 1, mode: "inspiration", inspiration: "雨夜回家",
    artistId: null, templateId: null, budgetMicros: 100_000, maxRewrites: 10, consent: true };
  const result = (request, data) => ({ operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
    providerRequestId: "fixture", providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 }, content: JSON.stringify(data), status: "complete", reason: null });
  const record = (request, data) => service.record({ id: input.id, operationId: request.operationId, result: result(request, data) });
  return { repo, service, input, record, result };
}

test("the lyrics TXT starts with both titles, then the style and lyrics", () => {
  assert.equal(lyricResultText({ title: "等灯", alternateTitle: "夜归", style: "民谣", lyrics: "窗灯等我\n已经秋天" }),
    "等灯、夜归\r\n民谣\r\n窗灯等我\r\n已经秋天");
});

test("the automatic response retry stops when the settled call leaves insufficient budget", t => {
  const { repo, service, input, result } = setup(t);
  const artistId = randomUUID();
  repo.save("accountLocalArtists", { id: artistId, name: "歌手" });
  service.startForPlan({ ...input, artistId }, randomUUID());
  const request = service.claim(input.id);
  // Leave one micro after settlement, independently of the current version's system prompt size.
  const claimed = repo.get("lyricJobs", input.id);
  const budgetMicros = claimed.reservedMicros;
  repo.save("lyricJobs", { ...claimed, budgetMicros });
  const outcome = service.record({ id: input.id, operationId: request.operationId, result: {
    ...result(request, null), status: "invalid", content: null, finishReason: "length", reason: "TEXT_RESPONSE_METADATA_INVALID",
    usage: { promptTokens: (budgetMicros - 1) * 100 - request.maxOutputTokens, completionTokens: request.maxOutputTokens, cachedTokens: 0 },
  } });
  assert.equal(outcome.state, "blocked");
  assert.equal(outcome.reason, "TEXT_OUTPUT_TRUNCATED");
  assert.equal(outcome.spentMicros, budgetMicros - 1);
  assert.equal(outcome.reservedMicros, 0);
  assert.deepEqual(service.ready(), []);
});

for (const reason of ["content_filter", null]) test(`a plan does not recover automatically from ${reason ?? "an unknown outcome"}`, t => {
  const { repo, service, input, record, result } = setup(t);
  const artistId = randomUUID();
  repo.save("accountLocalArtists", { id: artistId, name: "歌手" });
  service.startForPlan({ ...input, artistId }, randomUUID());
  record(service.claim(input.id), { style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const scored = record(service.claim(input.id), { score: 76, analysis: "保留副歌", lyrics: "雨停在窗边" });
  const request = service.claim(input.id);
  const response = result(request, null);
  const outcome = service.record({ id: input.id, operationId: request.operationId, result: reason
    ? { ...response, content: null, status: "invalid", finishReason: reason, reason: "TEXT_RESPONSE_METADATA_INVALID" }
    : { ...response, content: null, status: "unknown", finishReason: null, httpStatus: null, usage: null, reason: "TEXT_OUTCOME_UNKNOWN" } });
  assert.equal(outcome.state, reason ? "blocked" : "unknown");
  assert.equal(outcome.reason, reason ? "TEXT_CONTENT_FILTERED" : "TEXT_OUTCOME_UNKNOWN");
  assert.deepEqual(outcome.versions, scored.versions);
  assert.deepEqual(service.ready(), []);
});

test("budget, model revision and interrupted dispatch prevent unapproved retries", t => {
  const { repo, service, input } = setup(t);
  service.start({ ...input, budgetMicros: 1 });
  assert.throws(() => service.claim(input.id), /TEXT_BUDGET_INSUFFICIENT/);
  assert.equal(service.read(input.id).state, "blocked");
  const profileKey = `api-profile:${input.profileId}`;
  const profile = repo.get("settings", profileKey);
  const changed = { ...input, id: randomUUID() };
  service.start(changed);
  repo.save("settings", { ...profile, revision: 2 });
  assert.throws(() => service.claim(changed.id), /TEXT_PROFILE_REVISION_CHANGED/);
  assert.equal(service.read(changed.id).state, "blocked");
  repo.save("settings", profile);
  const next = { ...input, id: randomUUID() };
  service.start(next);
  service.claim(next.id);
  const reopened = new LyricWritingService(repo);
  assert.equal(reopened.read(next.id).state, "unknown");
  assert.notEqual(reopened.read(next.id).reservedMicros, 0);
  assert.throws(() => reopened.claim(next.id), /LYRIC_STATE_NOT_READY/);
});

test("the text adapter retries one confirmed pre-dispatch DNS failure", async t => {
  const { service, input } = setup(t);
  service.start(input);
  const request = service.claim(input.id);
  let attempts = 0;
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async () => {
    attempts++;
    const error = Error("temporary DNS failure");
    error.code = "EAI_AGAIN";
    throw error;
  } });
  const result = await adapter.invoke(request);
  assert.equal(attempts, 2);
  assert.equal(result.status, "confirmed_unsent");
  assert.equal(result.reason, "TEXT_DNS_TEMPORARY_FAILURE");
});

test("lyrics follow the configured text API using its model, price and saved credential", async t => {
  const { repo, service, input } = setup(t);
  assert.throws(() => service.start({ ...input, followDefault: true }), /LYRIC_DEFAULT_PROFILE_CHANGED/);
  saveGenerationConfig(repo, { role: "text", profileId: input.profileId, expectedRevision: 0 });
  const original = service.start({ ...input, followDefault: true });

  const profileId = randomUUID();
  const modelId = "doubao-seed-2-1-pro-260915";
  repo.save("settings", { id: `api-profile:${profileId}`, kind: "text", providerId: "doubao", label: "新默认豆包", modelId,
    revision: 1, executionEnabled: false, textPricing: { currency: "CNY", modelId, inputMicrosPerMillionTokens: 10_000,
      outputMicrosPerMillionTokens: 20_000, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
  saveGenerationConfig(repo, { role: "text", profileId, expectedRevision: 1 });
  assert.equal(service.start({ ...input, followDefault: true }).id, original.id);
  assert.throws(() => service.start({ ...input, id: randomUUID(), followDefault: true }), /LYRIC_DEFAULT_PROFILE_CHANGED/);
  assert.equal(service.claim(original.id).providerId, "deepseek");

  const next = service.start({ ...input, id: randomUUID(), profileId, followDefault: true });
  const credentials = new Map();
  const calls = [];
  const serviceCredentials = new ApiCredentials({
    vault: { isAvailable: () => true, has: binding => credentials.has(binding.accountId),
      put: (binding, secret) => credentials.set(binding.accountId, secret), get: binding => credentials.get(binding.accountId) },
    getProfile: async id => ({ ...repo.get("settings", `api-profile:${id}`), id }),
    context: () => ({ mode: "production", generation: 1 }),
    textRequest: async request => {
      calls.push(request);
      return { status: 200, body: { id: "fixture-reply", model: modelId, choices: [{ finish_reason: "stop", message: { content:
        JSON.stringify({ style: "民谣", language: "中文" }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 0 } } } };
    },
  });
  await serviceCredentials.writeApiCredential({ profileId, expectedRevision: 1, secret: "fixture-doubao-key" });
  assert.equal(calls.length, 0);
  assert.equal(next.currency, "CNY");
  const request = service.claim(next.id);
  await serviceCredentials.withProviderTextAdapter({ profileId, expectedRevision: request.profileRevision }, async adapter => {
    const result = await adapter.invoke(request);
    service.record({ id: next.id, operationId: request.operationId, result });
  });
  assert.equal(calls[0].url, "https://ark.cn-beijing.volces.com/api/v3/chat/completions");
  assert.equal(calls[0].headers.Authorization, "Bearer fixture-doubao-key");
  assert.equal(calls[0].body.model, modelId);
  assert.equal(service.read(next.id).spentMicros, 5);
  assert.doesNotMatch(JSON.stringify(service.read(next.id)), /fixture-doubao-key/);
});
