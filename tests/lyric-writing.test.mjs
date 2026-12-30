import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { LyricWritingService } from './src/core/lyric-writing';
    export { Studio } from './src/core/studio';
    export { lyricResultText, lyricResultVersion, highestScoredLyricVersion } from './src/shared/lyric-writing';
    export { prepareCreationTask, startCreationTask, materializeCreationTaskWork } from './src/core/creation-tasks';
    export { PlanCenterService } from './src/core/plan-center';
    export { saveMiguTemplate } from './src/core/migu-templates';
    export { tickPlanLyrics } from './src/core/plan-workflow';
    export { CenterStore } from './src/core/plan-center/storage';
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
const { Repository, LyricWritingService, lyricResultText, lyricResultVersion, highestScoredLyricVersion, ProviderTextAdapter, ApiCredentials, saveGenerationConfig, createProviderTextBroker } = compiled.exports;

function generationContext(request) {
  const label = "本次创作资料：";
  return JSON.parse(request.messages[1].content.split("\n").find(line => line.startsWith(label)).slice(label.length));
}

test("highest scored lyric fallback only returns a version with a matching, language-compliant review", () => {
  const invalid = { id: "invalid", lyrics: "错语种歌词", review: { revisionId: "invalid", score: 99, languageMatches: false, findings: ["语种不符"] } };
  const stale = { id: "stale", lyrics: "未复核歌词", review: { revisionId: "other", score: 100, languageMatches: true, findings: [] } };
  const valid = { id: "valid", lyrics: "合规歌词", review: { revisionId: "valid", score: 70, languageMatches: true, findings: ["符合语种"] } };
  assert.equal(highestScoredLyricVersion([invalid, stale]), undefined);
  assert.equal(highestScoredLyricVersion([invalid, stale, valid]), valid);
});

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
  assert.deepEqual(calls[0].body, { title: input.draft.title, lyrics: input.draft.lyrics, tags: "民谣 木吉他",
    negative_tags: "", model: modelId, instrumental: false, duration: 165, is_max_mode: false, vocal_gender: "male" });
  assert.equal(center.next({ runId: run.id }).stage, "music_assets");
  assert.equal(center.list().stageAttempts.filter(attempt => attempt.stage.startsWith("text")).length, 0);

  center.stop({ runId: run.id });
  const { run: instrumentalRun } = startCreationTask(studio, { ...input, requestId: randomUUID(), songType: "instrumental" });
  await runner.pump();
  assert.equal(calls.length, 2);
  assert.match(calls[1].url, /\/v1\/suno\/generate\/custom$/u);
  assert.deepEqual(calls[1].body, { title: input.draft.title, lyrics: "", tags: "民谣 木吉他",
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

function setup(t, now = () => new Date("2026-11-19T08:00:00Z"), onReady) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const profileId = randomUUID();
  const modelId = "mock-model";
  repo.save("settings", { id: `api-profile:${profileId}`, kind: "text", providerId: "deepseek", label: "隔离用例", modelId,
    revision: 1, executionEnabled: false, textPricing: { currency: "USD", modelId, inputMicrosPerMillionTokens: 10_000,
      outputMicrosPerMillionTokens: 10_000, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
  const service = new LyricWritingService(repo, now, onReady);
  const input = { id: randomUUID(), profileId, profileRevision: 1, mode: "inspiration", inspiration: "雨夜回家",
    artistId: null, templateId: null, budgetMicros: 100_000, maxRewrites: 10, consent: true };
  const result = (request, data) => ({ operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
    providerRequestId: "fixture", providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 }, content: JSON.stringify(data), status: "complete", reason: null });
  const record = (request, data) => service.record({ id: input.id, operationId: request.operationId, result: result(request, data) });
  return { repo, service, input, record, result };
}

function miguCreationFixture(repo, instrumental = true) {
  const accountId = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "migu", name: "咪咕账号" });
  const prompt = { id: promptTemplateId, revision: 1, name: "咪咕引擎", content: "围绕海边写作" };
  repo.save("promptTemplates", prompt);
  const fields = { accountId, name: "海边模板", promptTemplateId, language: "日语", instrumental, genres: ["古典"],
    copyrightScope: "全球", creatorDeclaration: "AI工具原创生成", aName: "首版", bName: "次版" };
  return { prompt, fields, template: compiled.exports.saveMiguTemplate(repo, fields) };
}

for (const mode of ["musician", "inspiration"]) test(`direct Migu ${mode} starts from an account-scoped template with no artist`, async t => {
  const { repo, service, input, record } = setup(t);
  const studio = Object.assign(Object.create(compiled.exports.Studio.prototype), { mode: "production", lyricWritingService: () => service });
  const start = request => studio.call("lyricWriting.startMigu", request);
  const { template, prompt } = miguCreationFixture(repo);
  const { id, profileId, profileRevision } = input;
  const request = { id, mode, profileId, profileRevision, accountId: template.accountId, templateId: template.id,
    templateRevision: template.revision, promptTemplateRevision: prompt.revision, maxRewrites: 2, consent: true };
  const otherId = randomUUID();
  repo.save("accounts", { id: otherId, provider: "migu", name: "其他咪咕账号" });
  await assert.rejects(() => start({ ...request, accountId: otherId }), /MIGU_TEMPLATE_REQUIRED/);
  await assert.rejects(() => start({ ...request, templateRevision: 2 }), /MIGU_TEMPLATE_CHANGED/);
  await assert.rejects(() => start({ ...request, promptTemplateRevision: 2 }), /MIGU_PROMPT_CHANGED/);
  await assert.rejects(() => start({ ...request, profileRevision: 2 }), /TEXT_PROFILE_REVISION_CHANGED/);
  await assert.rejects(() => start({ ...request, followDefault: true }), /LYRIC_DEFAULT_PROFILE_CHANGED/);
  await assert.rejects(() => start({ ...request, consent: false }), /consent/);
  assert.deepEqual(service.ready(), []);
  const started = await start(request);
  repo.save("promptTemplates", { ...prompt, revision: 2, content: "新版内容" });
  assert.deepEqual(await start(request), started);
  assert.equal(started.songType, "instrumental");
  assert.equal(started.templateName, prompt.name);
  assert.equal(started.miguCreation.templateId, template.id);
  assert.equal(repo.all("accountLocalArtists").length, 0);
  const generate = service.claim(id);
  const context = generationContext(generate);
  assert.deepEqual(context.miguTemplate, { language: "日语", genres: ["古典"], instrumental: true });
  assert.ok(generate.messages[1].content.startsWith(prompt.content + "\n\n"));
  const titles = { title: "海辺の風", alternateTitle: "遠い潮" };
  const generated = record(generate, { style: "古典与弦乐" });
  assert.equal(generated.phase, "title");
  const done = record(service.claim(id), titles);
  assert.equal(done.state, "complete");
  assert.equal(done.versions[0].lyrics, undefined);
  assert.equal(done.versions[0].language, "日语");
});

test("a vocal Migu Suno plan retries from its frozen prompt and later schedules an instrumental run", t => {
  const { repo, service, input, result } = setup(t);
  const { PlanCenterService, CenterStore, saveMiguTemplate, tickPlanLyrics } = compiled.exports;
  const { template, fields, prompt } = miguCreationFixture(repo, false);
  const sunoId = randomUUID(), imageId = randomUUID(), imageModel = "cogview-3-flash";
  let clock = new Date("2026-11-19T00:30:00Z");
  repo.save("accounts", { id: sunoId, provider: "suno_cn", name: "苏诺账号" });
  repo.save("settings", { id: "api-profile:" + imageId, kind: "image", providerId: "zhipu_image", revision: 1,
    label: "封面", modelId: imageModel, executionEnabled: false });
  const center = new PlanCenterService(repo, { now: () => clock,
    capabilities: { text: { available: true }, music: { available: true } },
    prepareDownloads: plan => {
      const migu = plan.workflowSnapshot.miguCreation;
      return [["A", migu.aName], ["B", migu.bName]].map(([audioVersion, name]) => ({
        accountId: migu.accountId, root: "fixture", rootIdentity: "fixture", name, audioVersion,
        parents: ["咪咕音乐", "咪咕账号", migu.templateName],
      }));
    },
  });
  const studio = { repo, mode: "production", lyricWritingService: () => service, planCenterService: () => center };
  const store = new CenterStore(repo);
  const planInput = { id: randomUUID(), title: "咪咕创作", artistId: "",
    schedule: { kind: "daily", localTime: "09:00" }, material: { source: "workflow" },
    outputs: { lyrics: true, cover: true, music: true },
    workflow: { accountId: template.accountId, platform: "migu", mode: "inspiration", inspiration: "海上落日", maxRewrites: 1,
      graph: { nodes: ["lyrics", "music:suno_cn"], edges: [{ from: "lyrics", to: "music:suno_cn" }] },
      browserMusic: { accountId: sunoId, provider: "suno_cn", creationMode: "custom",
        inputs: { title: "title", alternateTitle: "alternateTitle", style: "style", lyrics: "lyrics" },
        coverImage: { profileId: imageId, providerId: "zhipu_image", modelId: imageModel },
      },
      downloadTarget: { platform: "migu", accountId: template.accountId, templateId: template.id },
      miguTemplateRevision: template.revision, miguPromptTemplateRevision: prompt.revision },
    routing: { text: { source: "override", profileId: input.profileId }, image: { source: "override", profileId: imageId },
      music: { source: "default" } },
    text: { consent: true }, music: { route: "suno_cn_browser",
      consent: true, budgetCredits: 1, maxCostPerRequestCredits: 1,
      creditPolicy: { mode: "uncapped_existing_credits", noRecharge: true, actualCostUnknown: true, consent: true } },
    authorization: { text: true, music: true, publish: false },
  };
  assert.throws(() => center.save({ expectedRevision: null, plan: { ...planInput, workflow: {
    ...planInput.workflow, miguTemplateRevision: template.revision + 1,
  } } }), /MIGU_TEMPLATE_CHANGED/);
  const fanqieId = randomUUID();
  repo.save("accounts", { id: fanqieId, provider: "fanqie", name: "番茄账号" });
  assert.throws(() => center.save({ expectedRevision: null, plan: { ...planInput, workflow: {
    ...planInput.workflow, platform: "fanqie", accountId: fanqieId,
  } } }), /ARTIST_REQUIRED/);
  const plan = center.save({ expectedRevision: null, plan: planInput });
  assert.equal(plan.artistSnapshot, undefined);
  assert.equal(plan.workflowSnapshot.artist, undefined);
  assert.equal(plan.workflowSnapshot.miguCreation.bName, "次版");
  const preview = center.preview({ id: plan.id });
  const run = center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash,
    requestId: randomUUID(), source: "debug", confirmGeneration: true });
  assert.equal(run.snapshot.songType, "vocal");
  repo.save("promptTemplates", { ...prompt, revision: 2, content: "新版内容" });
  saveMiguTemplate(repo, { ...fields, expectedRevision: template.revision, templateId: template.id, aName: "新版", language: "中文", instrumental: true });
  assert.equal(center.read({ id: plan.id }).songType, "instrumental");
  const item = center.list().items[0];
  const next = () => center.next({ runId: run.id, itemId: item.id });
  const tick = () => tickPlanLyrics(studio, store.get("run", run.id), item, next());
  tick();
  assert.equal(service.ready().length, 1, JSON.stringify({ next: next(), configuration: run.snapshot.needsConfiguration, attempts: center.list().stageAttempts }));
  const stoppedBeforeDispatch = service.ready()[0].id;
  service.note(stoppedBeforeDispatch, "FIXTURE_PROVIDER_UNAVAILABLE");
  tick();
  const failed = center.list().stageAttempts[0];
  assert.equal(failed.reason, "FIXTURE_PROVIDER_UNAVAILABLE");
  center.retry({ attemptId: failed.id });
  tick();
  const first = service.ready()[0].id;
  assert.notEqual(first, stoppedBeforeDispatch);
  const generation = service.claim(first);
  const context = generationContext(generation);
  assert.deepEqual(context.miguTemplate, { language: "日语", genres: ["古典"], instrumental: false });
  assert.ok(generation.messages[1].content.startsWith(prompt.content + "\n\n"));
  assert.equal(context.theme, "海上落日");
  service.record({ id: first, operationId: generation.operationId, result: result(generation, {
    title: "海の夕日", alternateTitle: "潮の光", style: "古典", language: "日语", lyrics: "海に夕陽が落ちる",
  }) });
  const review = service.claim(first);
  assert.match(review.messages[1].content, /海に夕陽が落ちる/u);
  service.record({ id: first, operationId: review.operationId, result: result(review, {
    score: 99, analysis: "适合演唱", lyrics: "海に夕陽が落ちる",
  }) });
  const naming = service.claim(first);
  service.record({ id: first, operationId: naming.operationId, result: result(naming, {
    title: "海の夕日", alternateTitle: "潮の光",
  }) });
  tick();
  assert.equal(center.list().items[0].material.lyrics, "海に夕陽が落ちる");
  assert.equal(store.get("run", run.id).snapshot.workflowSnapshot.miguCreation.aName, "首版");
  assert.deepEqual(run.downloadFolders.map(folder => folder.name), ["首版", "次版"]);
  assert.equal(center.stop({ runId: run.id }).state, "stopped");
  center.toggle({ id: plan.id, expectedRevision: plan.revision, enabled: true });
  clock = new Date("2026-11-19T01:00:01Z");
  center.tick();
  const scheduled = center.list().runs.find(row => row.source === "scheduled");
  assert.equal(scheduled.snapshot.songType, "instrumental");
  assert.equal(scheduled.snapshot.workflow.browserMusic.inputs.lyrics, undefined);
  const scheduledItem = center.list().items.find(row => row.runId === scheduled.id);
  const tickScheduled = () => tickPlanLyrics(studio, store.get("run", scheduled.id), scheduledItem,
    center.next({ runId: scheduled.id, itemId: scheduledItem.id }));
  tickScheduled();
  const scheduledJob = service.ready()[0].id;
  assert.equal(service.read(scheduledJob).songType, "instrumental");
  center.stop({ runId: scheduled.id });
  const attempt = center.list().stageAttempts.find(row => row.runId === scheduled.id);
  tickPlanLyrics(studio, store.get("run", scheduled.id), scheduledItem, { attemptId: attempt.id, state: attempt.state });
  assert.equal(service.read(scheduledJob).state, "stopped");
  assert.deepEqual(service.ready(), []);
  const taskPreview = center.previewForPublication({ id: plan.id });
  const taskInput = { id: plan.id, expectedRevision: taskPreview.planRevision, summaryHash: taskPreview.summaryHash, requestId: randomUUID() };
  const taskRun = center.runForPublication(taskInput, false);
  assert.equal(taskRun.snapshot.workflowSnapshot.miguCreation.prompt.content, "新版内容");
  assert.equal(center.runForPublication(taskInput, false).id, taskRun.id);
});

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

test("lyric queue tracks each phase readiness and wakes a worker after saving", t => {
  let clock = new Date("2026-11-19T08:00:00Z");
  const notices = [];
  const { service, input, record, repo } = setup(t, () => clock, (id, table) => {
    notices.push([id, table, repo.maybe(table, id)?.state]);
    throw Error("fixture wake unavailable");
  });
  service.start(input);
  assert.deepEqual(notices, [[input.id, "lyricJobs", "ready"]]);
  assert.equal(service.ready()[0].readyAt, clock.toISOString());
  assert.equal(Object.hasOwn(service.read(input.id), "readyAt"), false);
  const request = service.claim(input.id);
  assert.equal(notices.length, 1, "claiming must not request another wake");
  clock = new Date("2026-11-19T08:00:35Z");
  record(request, { style: "民谣", language: "中文" });
  assert.equal(service.read(input.id).phase, "title");
  assert.deepEqual(notices, [[input.id, "lyricJobs", "ready"], [input.id, "lyricJobs", "ready"]]);
  assert.equal(service.ready()[0].readyAt, clock.toISOString());
  const old = { ...repo.get("lyricJobs", input.id) };
  delete old.readyAt;
  repo.save("lyricJobs", old);
  assert.equal(Object.hasOwn(service.ready()[0], "readyAt"), false);
  assert.equal(service.claim(input.id).phase, "title", "ready jobs without timestamps still claim");
});

test("lyric workers fill a second slot for the same profile without replaying stopped requests", async t => {
  const { service, input } = setup(t, () => new Date());
  const sends = [], claims = [], timings = [];
  const jobs = ["雨夜回家", "月下渡口", "雪后山路", "夏至旧信"].map(inspiration => ({
    input: { ...input, id: randomUUID(), inspiration }, send: Promise.withResolvers(), response: Promise.withResolvers(),
  }));
  const [slow, second, beforeSend, queuedStop] = jobs;
  const transportReady = Promise.withResolvers(), continueDispatch = Promise.withResolvers();
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async request => {
    const inspiration = JSON.parse(request.body.messages[1].content.split("\n").find(line => line.startsWith("本次创作资料：")).slice("本次创作资料：".length)).theme;
    const job = jobs.find(job => job.input.inspiration === inspiration);
    assert.ok(job);
    if (job === beforeSend) {
      transportReady.resolve();
      await continueDispatch.promise;
    }
    await request.assertDispatch();
    request.onDispatch();
    sends.push(job.input.id);
    job.send.resolve(performance.now());
    await job.response.promise;
    return { status: 200, body: { id: `receipt-${job.input.id}`, model: "mock-model",
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        style: "民谣", language: "中文" }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 } } };
  } });
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true, generation: () => 1,
    recordTiming: event => timings.push(event),
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withProviderTextAdapter: async (_, run) => run(adapter) },
    rpc: async (method, value) => {
      try {
        switch (method) {
          case "internal.lyricWriting.list": return { ok: true, value: service.ready() };
          case "internal.lyricWriting.claim":
            claims.push(value.id);
            return { ok: true, value: { request: service.claim(value.id) } };
          case "internal.lyricWriting.context": return { ok: true, value: service.context(value.id) };
          case "internal.lyricWriting.record": return { ok: true, value: service.record(value) };
          default: return { ok: true, value: service.note(value.id, value.reason) };
        }
      } catch (error) { return { ok: false, error: { code: error.message } }; }
    },
  });
  const cycles = [];
  const pump = () => { const cycle = broker.pump(); cycles.push(cycle); return cycle; };
  async function waitFor(promise, failure) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(failure)), 1_000); })]);
    } finally { clearTimeout(timer); }
  }
  try {
    service.start(slow.input);
    const first = pump();
    await waitFor(slow.send.promise, "first request did not reach the mock provider");
    for (const job of jobs.slice(1)) service.start(job.input);
    const started = performance.now();
    const next = pump();
    const secondSent = await waitFor(second.send.promise, "same-profile request waited for the first response");
    t.diagnostic(`same-profile second dispatch while first response held: ${(secondSent - started).toFixed(1)} ms`);
    assert.deepEqual(sends, [slow.input.id, second.input.id]);
    assert.equal(timings.filter(event => event.name === "generate.dispatch").length, 2);
    assert.equal(timings.filter(event => event.name === "generate.response").length, 0);
    assert.deepEqual(await pump(), { processed: 0 });
    assert.equal(service.read(beforeSend.input.id).state, "ready");

    service.stop(queuedStop.input.id);
    service.stop(second.input.id);
    service.stop(second.input.id);
    second.response.resolve();
    assert.deepEqual(await next, { processed: 1 });
    const stopped = service.read(second.input.id);
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.spentMicros, 2);
    assert.equal(stopped.reservedMicros, 0);

    const pending = pump();
    await waitFor(transportReady.promise, "free slot did not dispatch while first response remained held");
    assert.equal(service.read(beforeSend.input.id).state, "dispatching");
    service.stop(beforeSend.input.id);
    continueDispatch.resolve();
    assert.deepEqual(await pending, { processed: 1 });
    assert.equal(service.read(beforeSend.input.id).state, "stopped");
    assert.equal(service.read(beforeSend.input.id).spentMicros, 0);
    assert.equal(service.read(beforeSend.input.id).reservedMicros, 0);
    assert.deepEqual(claims, [slow.input.id, second.input.id, beforeSend.input.id]);
    assert.deepEqual(sends, [slow.input.id, second.input.id]);
    slow.response.resolve();
    assert.deepEqual(await first, { processed: 1 });
    const traces = Map.groupBy(timings, event => event.traceId);
    assert.equal(traces.size, 3);
    for (const [traceId, events] of traces) {
      assert.match(traceId, /^[a-f0-9-]{36}$/u);
      assert.ok(!claims.includes(traceId));
      assert.deepEqual(events.map(event => event.name), events.at(-1).name === "generate.unsent"
        ? ["generate.queue", "generate.claim", "generate.unsent"]
        : ["generate.queue", "generate.claim", "generate.dispatch", "generate.response"]);
      for (const event of events) {
        assert.equal(event.kind, "lyric-provider-phase");
        assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
        assert.ok(claims.includes(event.lyricJobId));
        assert.equal(event.lyricJobId, events[0].lyricJobId);
        assert.deepEqual(Object.keys(event).sort(), ["durationMs", "kind", "lyricJobId", "name", "operationId", "traceId"]);
      }
    }
  } finally {
    continueDispatch.resolve();
    for (const job of jobs) job.response.resolve();
    await Promise.allSettled(cycles);
  }
});

test("overlapping lyric pumps do not reclaim a ready job waiting on credentials or send it after a workspace change", async t => {
  const { service, input } = setup(t);
  const checks = Promise.withResolvers(), credentialReady = Promise.withResolvers();
  let generation = 1, credentialReads = 0, lists = 0;
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true, generation: () => generation,
    credentials: {
      apiCredentialStatus: async () => {
        credentialReads++;
        checks.resolve();
        await credentialReady.promise;
        return { configured: true };
      },
      withProviderTextAdapter: async () => assert.fail("must not attempt a claim in the old workspace"),
    },
    rpc: async method => {
      assert.equal(method, "internal.lyricWriting.list");
      lists++;
      return { ok: true, value: service.ready() };
    },
  });
  service.start(input);
  const pending = broker.pump();
  try {
    await checks.promise;
    assert.equal(service.read(input.id).state, "ready");
    assert.deepEqual(await broker.pump(), { processed: 0 });
    assert.equal(lists, 2);
    assert.equal(credentialReads, 1);
    generation++;
    credentialReady.resolve();
    await assert.rejects(pending, /WORKSPACE_CHANGED/);
    assert.equal(service.read(input.id).state, "ready");
    assert.equal(service.read(input.id).reservedMicros, 0);
  } finally {
    credentialReady.resolve();
    await Promise.allSettled([pending]);
  }
});

test("lyric timing marks a sent request without a response and accepts old ready jobs", async t => {
  const { service, input, repo } = setup(t);
  const timings = [], requestTraces = [];
  let requestCount = 0;
  service.start(input);
  const old = { ...repo.get("lyricJobs", input.id) };
  delete old.readyAt;
  repo.save("lyricJobs", old);
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async outbound => {
    requestCount++;
    await outbound.assertDispatch();
    outbound.onDispatch();
    outbound.onNetworkPhase?.("write_finished", 17);
    throw Object.assign(Error("fixture disconnected"), { code: "ECONNRESET" });
  } });
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true,
    recordTiming: timing => timings.push(timing),
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withProviderTextAdapter: async (_scope, run) => run(adapter) },
    rpc: async (method, value, traceId) => {
      const action = method.split(".").at(-1);
      requestTraces.push([action, traceId]);
      const handlers = { list: () => service.ready(), claim: () => ({ request: service.claim(value.id) }),
        context: () => service.context(value.id), record: () => service.record(value) };
      return { ok: true, value: handlers[action]() };
    },
  });
  assert.deepEqual(await broker.pump(), { processed: 1 });
  const job = service.read(input.id);
  assert.equal(job.state, "unknown");
  assert.equal(job.reason, "TEXT_HTTP_CONNECTION_RESET_AFTER_DISPATCH");
  assert.equal(requestCount, 1, "a dispatched unknown request must not be retried");
  assert.equal(job.textIssue.operationId, job.operationId);
  assert.equal(job.textIssue.transport.stage, "write_finished");
  assert.deepEqual(timings.map(timing => timing.name), ["generate.claim", "generate.dispatch", "generate.write_finished", "generate.unconfirmed"]);
  assert.ok(timings.every(timing => timing.operationId === job.operationId));
  const { traceId } = timings[0];
  assert.deepEqual(requestTraces, [["list", undefined], ["claim", traceId], ["context", traceId], ["context", traceId], ["record", traceId]]);
});

test("lyric wake retains already queued work when all request slots fill", async t => {
  const { service, input } = setup(t);
  for (let index = 0; index < 3; index++) service.start({ ...input, id: randomUUID() });
  const initial = Promise.withResolvers(), next = Promise.withResolvers();
  const replies = Array.from({ length: 3 }, () => Promise.withResolvers());
  let sent = 0;
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async outbound => {
    await outbound.assertDispatch();
    outbound.onDispatch();
    const index = sent++;
    if (sent === 2) initial.resolve();
    if (sent === 3) next.resolve();
    await replies[index].promise;
    throw Object.assign(Error("fixture disconnected"), { code: "ECONNRESET" });
  } });
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true,
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withProviderTextAdapter: async (_scope, run) => run(adapter) },
    rpc: async (method, value) => {
      const action = method.split(".").at(-1);
      const handlers = { list: () => service.ready(), claim: () => ({ request: service.claim(value.id) }),
        context: () => service.context(value.id), record: () => service.record(value) };
      return { ok: true, value: handlers[action]() };
    },
  });
  const dispatch = promise => Promise.race([promise.then(() => true), new Promise(resolve => setTimeout(resolve, 500, false).unref())]);
  try {
    broker.wake();
    assert.equal(await dispatch(initial.promise), true);
    assert.equal(sent, 2);
    replies[0].resolve();
    assert.equal(await dispatch(next.promise), true, "the known third job should start at slot release without another notification");
  } finally {
    replies.forEach(reply => reply.resolve());
    // Drain transport results before the fixture closes SQLite.
    await new Promise(resolve => setImmediate(resolve));
    broker.stop();
  }
});

test("lyric wake received before a record reply fills the slot as soon as it is free", async t => {
  const { service, input } = setup(t);
  const secondId = randomUUID();
  const bothSent = Promise.withResolvers(), nextSent = Promise.withResolvers(), nextRecorded = Promise.withResolvers();
  const outcomes = Array.from({ length: 3 }, () => Promise.withResolvers());
  const claims = [];
  let sent = 0;
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async outbound => {
    await outbound.assertDispatch();
    outbound.onDispatch();
    const index = sent++;
    if (sent === 2) bothSent.resolve();
    if (sent === 3) nextSent.resolve();
    await outcomes[index].promise;
    const content = index === 2 ? { title: "雨夜窗灯", alternateTitle: "夜里撑伞" } :
      { style: "民谣", language: "中文" };
    return { status: 200, body: { id: `receipt-${index}`, model: "mock-model",
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 100, completion_tokens: 100, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 } } };
  } });
  let lists = 0;
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true,
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withProviderTextAdapter: async (_scope, run) => run(adapter) },
    rpc: async (method, value) => {
      switch (method.split(".").at(-1)) {
        case "list": lists++; return { ok: true, value: service.ready() };
        case "claim": {
          const request = service.claim(value.id);
          claims.push(request);
          return { ok: true, value: { request } };
        }
        case "context": return { ok: true, value: service.context(value.id) };
        case "record": {
          const next = service.record(value);
          if (value.operationId === claims[0].operationId) {
            assert.equal(next.phase, "title");
            broker.wake?.();
            broker.wake?.();
          }
          if (value.operationId === claims[2]?.operationId) nextRecorded.resolve();
          return { ok: true, value: next };
        }
        default: return { ok: true, value: service.note(value.id, value.reason) };
      }
    },
  });
  const waitFor = async (promise, failure) => {
    let timer;
    try { await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(failure)), 500); })]); }
    finally { clearTimeout(timer); }
  };
  service.start(input);
  service.start({ ...input, id: secondId, inspiration: "另一首离线作品" });
  const first = broker.pump();
  try {
    await waitFor(bothSent.promise, "two initial requests did not fill both slots");
    const releasedAt = performance.now();
    outcomes[0].resolve();
    await waitFor(nextSent.promise, "a wake while both slots were full was lost before the next poll");
    t.diagnostic(`time from simulated response release to the next phase dispatch with both slots occupied: ${(performance.now() - releasedAt).toFixed(1)} ms`);
    assert.deepEqual(claims.map(request => request.phase), ["generate", "generate", "title"]);
    assert.equal(claims[2].jobId, claims[0].jobId);
    assert.equal(lists, 2, "two coalesced wake signals start one read");
    outcomes[2].resolve();
    await waitFor(nextRecorded.promise, "continued title was not recorded");
  } finally {
    broker.stop();
    for (const outcome of outcomes) outcome.resolve();
    await Promise.allSettled([first]);
  }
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
