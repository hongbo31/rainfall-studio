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
  const context = JSON.parse(generate.messages[1].content);
  assert.deepEqual(context.miguTemplate, { language: "日语", genres: ["古典"], instrumental: true });
  assert.equal(context.promptTemplate, prompt.content);
  const titles = { title: "海辺の風", alternateTitle: "遠い潮" };
  if (mode === "inspiration") {
    const generated = record(generate, { ...titles, inspiration: "海沿いの道" });
    assert.equal(generated.phase, "score");
    const score = service.claim(id);
    assert.deepEqual(JSON.parse(score.messages[1].content).miguTemplate, context.miguTemplate);
    assert.equal(record(score, { score: 97, languageMatches: true, findings: ["符合要求"] }).state, "complete");
  } else {
    const generated = record(generate, { ...titles, style: "古典与弦乐" });
    assert.equal(generated.state, "complete");
    assert.equal(generated.versions[0].lyrics, undefined);
  }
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
  const context = JSON.parse(generation.messages[1].content);
  assert.deepEqual(context.miguTemplate, { language: "日语", genres: ["古典"], instrumental: false });
  assert.equal(context.promptTemplate, prompt.content);
  assert.equal(context.inspiration, "海上落日");
  service.record({ id: first, operationId: generation.operationId, result: result(generation, {
    title: "海の夕日", alternateTitle: "潮の光", style: "古典", language: "日语", lyrics: "海に夕陽が落ちる",
  }) });
  const review = service.claim(first);
  assert.equal(JSON.parse(review.messages[1].content).creativeBrief.promptTemplate, prompt.content);
  service.record({ id: first, operationId: review.operationId, result: result(review, {
    score: 99, languageMatches: true, findings: ["适合演唱"],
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

test("inspiration mode uses the selected platform artist and scores only the generated concept", t => {
  const { repo, service, input, record } = setup(t);
  const accountId = randomUUID(), otherAccount = randomUUID(), artistId = randomUUID(), templateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "私用账号备注" });
  repo.save("accounts", { id: otherAccount, provider: "fanqie", name: "另一账号" });
  repo.save("promptTemplates", { id: templateId, name: "原始风格", content: "钢琴独奏，傍晚气氛" });
  repo.save("accountLocalArtists", {
    id: artistId, accountId, revision: 1, name: "器乐艺人", promptTemplateId: templateId,
    defaults: { voice: "instrumental", genre: "钢琴", language: "中文", mood: "平静" },
    profile: { singer: "艺人", contractMode: "exclusive" },
  });
  const request = {
    id: input.id, platform: "fanqie", accountId, artistId, artistRevision: 1,
    profileId: input.profileId, profileRevision: 1, consent: true,
  };
  assert.throws(() => service.startInspiration({ ...request, platform: "qqmusic" }), /ACCOUNT_PROVIDER_MISMATCH/);
  assert.throws(() => service.startInspiration({ ...request, accountId: otherAccount }), /ARTIST_ACCOUNT_MISMATCH/);
  assert.throws(() => service.startInspiration({ ...request, artistRevision: 2 }), /LYRIC_ARTIST_CHANGED/);
  assert.throws(() => service.startInspiration({ ...request, inspiration: "多余的用户输入" }));
  const started = service.startInspiration(request);
  assert.equal(started.kind, "inspiration");
  assert.deepEqual(service.startInspiration(request), started);
  assert.equal(repo.maybe("lyricJobs", input.id), undefined, "legacy workers cannot dispatch inspiration jobs");
  assert.equal(service.ready()[0].id, input.id);

  const generation = service.claim(input.id);
  assert.equal(generation.phase, "generate");
  assert.match(generation.messages[0].content, /灵感/);
  const context = JSON.parse(generation.messages[1].content);
  assert.equal(context.platform, "番茄音乐");
  assert.equal(context.musician.genre, "钢琴");
  assert.match(context.promptTemplate, /钢琴独奏/);
  assert.doesNotMatch(generation.messages[1].content, /私用账号备注|contractMode/);

  const concept = { title: "向晚", alternateTitle: "屋檐下的静音", inspiration: "下班后停在屋檐下数落雨声，气氛逐渐平静。" };
  const generated = record(generation, { ...concept, title: "《向·晚》", alternateTitle: "【屋檐下／的静音🌧】" });
  assert.equal(generated.phase, "score");
  assert.deepEqual(generated.versions, []);
  const score = service.claim(input.id);
  assert.equal(score.phase, "score");
  assert.equal(score.revisionId, generated.inspirationResult.id);
  assert.equal(JSON.parse(score.messages[1].content).revisionId, undefined);
  assert.equal(JSON.parse(score.messages[1].content).title, concept.title);
  assert.equal(JSON.parse(score.messages[1].content).alternateTitle, concept.alternateTitle);
  assert.match(generation.messages[0].content, /核心场景/);
  assert.match(score.messages[1].content, /下班后停在屋檐下/);
  assert.doesNotMatch(score.messages[1].content, /钢琴独奏，傍晚气氛/);
  const output = { score: 91, languageMatches: true, findings: ["两个标题可进一步拉开意象"] };
  const review = { ...output, revisionId: generated.inspirationResult.id };
  const finished = record(score, output);
  assert.equal(finished.state, "rejected");
  assert.deepEqual(finished.inspirationResult, { ...concept, id: review.revisionId, review });
  assert.deepEqual(service.ready(), []);
  assert.equal(service.list()[0].title, concept.title);
  assert.deepEqual(new LyricWritingService(repo).read(input.id).inspirationResult, finished.inspirationResult);
});

for (const mode of ["inspiration", "musician"]) test(`a saved ${mode} workflow passes the musician and verified draft through in order`, t => {
  const { repo, service, input, result } = setup(t);
  const { PlanCenterService, executePlanCenter, tickPlanCenter, planPuleAction } = compiled.exports;
  const artistId = randomUUID(), accountId = randomUUID(), templateId = randomUUID(), musicId = randomUUID();
  const instrumental = mode === "musician";
  const artist = { id: artistId, revision: 1, name: "本地歌手", promptTemplateId: templateId,
    defaults: { voice: instrumental ? "instrumental" : "female", genre: "民谣", duration: 165 },
    profile: { singer: "本地歌手", gender: "female", lyricist: "词作者", composer: "曲作者", contractMode: "exclusive" } };
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "我的平台账号" });
  repo.save("accountLocalArtists", artist);
  repo.save("artists", artist);
  repo.save("promptTemplates", { id: templateId, revision: 1, name: "叙事模板", content: "写回家路上的故事" });
  repo.save("settings", { id: "api-profile:" + musicId, kind: "music", providerId: "yourmusic", revision: 1,
    label: "谱乐", modelId: "chirp-v6", executionEnabled: false });
  const center = new PlanCenterService(repo, { capabilities: { text: { available: true }, music: { available: true } } });
  const studio = { repo, root: "fixture-library", now: () => new Date(), mode: "production",
    lyricWritingService: () => service, planCenterService: () => center };
  const plan = center.save({ expectedRevision: null, plan: { id: randomUUID(), title: "计划", artistId,
    schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: true, cover: false, music: true },
    workflow: { accountId, platform: "fanqie", mode, inspiration: instrumental ? "" : "雨夜回家", maxRewrites: 3 },
    routing: { text: { source: "override", profileId: input.profileId }, image: { source: "default" },
      music: { source: "override", profileId: musicId } },
    text: { consent: true }, music: { route: "pule", profileId: musicId, profileRevision: 1, modelId: "chirp-v6",
      consent: true, budgetCredits: 1, maxCostPerRequestCredits: 1, versionPolicy: "first",
      creditPolicy: { mode: "uncapped_existing_credits", noRecharge: true, actualCostUnknown: true, consent: true } },
    authorization: { text: true, music: true, publish: false },
  } });
  assert.equal(plan.workflowSnapshot.accountName, "我的平台账号");
  assert.equal(plan.songType, instrumental ? "instrumental" : "vocal");
  const preview = center.preview({ id: plan.id });
  const run = center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash, requestId: randomUUID(), source: "debug" });
  const item = center.list().items[0];
  assert.throws(() => center.claim({ runId: run.id, itemId: item.id, stage: "music_submit" }), /STAGE_PREREQUISITE/);
  const tick = () => tickPlanCenter(studio);
  tick();
  tick();
  assert.equal(service.ready().length, 1);
  const id = service.ready()[0].id;
  const stage = center.list().stageAttempts[0];
  assert.throws(() => center.record({ attemptId: stage.id, status: "succeeded", evidenceId: id }),
    /WORKFLOW_LYRICS_EVIDENCE_REQUIRED/);
  const first = service.claim(id);
  const context = JSON.parse(first.messages[1].content);
  assert.equal(context.musician.lyricist, "词作者");
  assert.equal(context.musician.name, "本地歌手");
  assert.equal(context.inspiration, instrumental ? "" : "雨夜回家");
  assert.equal(context.promptTemplate, instrumental ? "写回家路上的故事" : null);
  const generated = { title: "灯还亮着", alternateTitle: "夜行", style: "民谣与钢琴",
    ...(instrumental ? {} : { lyrics: "[主歌]\n灯还亮着", language: "中文" }) };
  service.record({ id, operationId: first.operationId, result: result(first, {
    ...generated, title: "〈灯还亮着〉", alternateTitle: "夜·行✨",
  }) });
  if (!instrumental) {
    const score = service.claim(id);
    service.record({ id, operationId: score.operationId, result: result(score, {
      score: 98, languageMatches: true, findings: ["适合演唱"],
    }) });
  }
  tick();
  const draft = center.list().items[0].material;
  assert.equal(draft.title, generated.title);
  assert.equal(draft.alternateTitle, generated.alternateTitle);
  if (instrumental) assert.equal(Object.hasOwn(draft, "lyrics"), false);
  else assert.equal(draft.lyrics, generated.lyrics);
  assert.equal(center.next({ runId: run.id }).stage, "music_submit");
  const [task] = planPuleAction(studio, "list", {});
  const music = planPuleAction(studio, "claim", task);
  assert.equal(music.custom.title, generated.title);
  assert.equal(music.custom.style, generated.style);
  assert.equal(music.custom.lyrics, generated.lyrics ?? "");
  assert.equal(music.custom.vocalGender, instrumental ? undefined : "female");

  executePlanCenter(studio, "planCenter.stop", { runId: run.id });
  planPuleAction(studio, "record", { ...task, attemptId: music.attemptId, status: "failed", reason: "fixture-stopped" });
  const nextRun = center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash,
    requestId: randomUUID(), source: "debug" });
  tick();
  assert.equal(service.ready().length, 1);
  assert.equal(executePlanCenter(studio, "planCenter.stop", { runId: nextRun.id }).state, "stopped");
  assert.equal(service.ready().length, 0);
  assert.deepEqual(planPuleAction(studio, "list", {}), []);
  repo.save("promptTemplates", { ...repo.get("promptTemplates", templateId), revision: 2 });
  assert.equal(center.preview({ id: plan.id }).summary.routeIssue, "WORKFLOW_TEMPLATE_CHANGED");
});

test("both lyric modes use automatic limits and a musician's linked template", t => {
  const { repo, service, input } = setup(t);
  delete input.budgetMicros;
  const other = randomUUID(), linked = randomUUID(), artistId = randomUUID();
  repo.save("promptTemplates", { id: linked, name: "关联模板", content: "关联内容" });
  repo.save("promptTemplates", { id: other, name: "其他模板", content: "其他内容" });
  repo.save("accountLocalArtists", { id: artistId, name: "歌手", promptTemplateId: linked });
  const inspiration = service.start({ ...input, templateId: other });
  assert.equal(inspiration.templateName, null);
  assert.ok(inspiration.budgetMicros > 0);
  const musician = service.start({ ...input, id: randomUUID(), mode: "musician", artistId, templateId: other });
  assert.equal(musician.templateName, "关联模板");
  const request = service.claim(musician.id);
  assert.deepEqual(JSON.parse(request.messages[1].content).inspiration, "");
  assert.match(request.messages[1].content, /关联内容/);
});

test("an instrumental musician receives titles and style in one text call", t => {
  const { repo, service, input, record } = setup(t);
  const artistId = randomUUID(), templateId = randomUUID();
  repo.save("accountLocalArtists", { id: artistId, name: "器乐艺人", defaults: { voice: "instrumental", language: "泰语" }, promptTemplateId: templateId });
  repo.save("promptTemplates", { id: templateId, name: "钢琴模板", content: "深夜独奏，温暖钢琴" });
  assert.throws(() => service.start({ ...input, mode: "musician", artistId, expectedSongType: "vocal" }), /LYRIC_MUSICIAN_SONG_TYPE_CHANGED/);
  const started = service.start({ ...input, mode: "musician", artistId });
  assert.equal(started.songType, "instrumental");
  assert.equal(started.maxRewrites, 0);
  const request = service.claim(input.id);
  assert.match(request.messages[0].content, /纯音乐/);
  assert.match(request.messages[1].content, /深夜独奏/);

  const finished = record(request, {
    title: "《คืนฝัน\uFE0F🎵》", alternateTitle: "「  Echo\t　7 ℹ️ 1️⃣ ✨! 」", style: "温暖钢琴", lyrics: "多余的歌词",
  });
  assert.equal(finished.state, "complete");
  assert.equal(finished.versions[0].lyrics, undefined);
  assert.equal(finished.versions[0].review, null);
  assert.equal(lyricResultText(finished.versions[0]), "คืนฝัน、Echo 7\r\n温暖钢琴");
  assert.match(request.messages[0].content, /声音.*画面/);
  assert.equal(JSON.parse(request.messages[1].content).musician.language, "泰语");
  assert.deepEqual(service.ready(), []);
  assert.equal(service.list()[0].songType, "instrumental");
});

test("the lyrics TXT starts with both titles, then the style and lyrics", () => {
  assert.equal(lyricResultText({ title: "等灯", alternateTitle: "夜归", style: "民谣", lyrics: "窗灯等我\n已经秋天" }),
    "等灯、夜归\r\n民谣\r\n窗灯等我\r\n已经秋天");
});

test("generated titles still reject empty or overlong values after cleanup", t => {
  const { service, input, result } = setup(t);
  for (const [title, alternateTitle] of [
    ["《🎵！？》", "窗灯"],
    ["夜".repeat(41), "听雨"],
  ]) {
    const id = randomUUID();
    service.start({ ...input, id });
    const request = service.claim(id);
    const job = service.record({ id, operationId: request.operationId, result: result(request, {
      title, alternateTitle, style: "民谣", language: "中文", lyrics: "窗灯等我",
    }) });
    assert.equal(job.state, "blocked");
    assert.equal(job.reason, "LYRIC_RESULT_INVALID");
    assert.deepEqual(job.versions, []);
  }
});

test("new and historical lyric results expose at most 1000 style characters", t => {
  const { repo, service, input, record } = setup(t);
  const atLimit = "风".repeat(999) + "🎵";
  const overflow = atLimit + "超出的风格描述";
  service.start(input);
  const request = service.claim(input.id);
  const result = record(request, { title: "等灯", alternateTitle: "夜归", style: overflow, language: "中文", lyrics: "窗灯等我" });
  assert.equal(result.phase, "score");
  assert.equal(result.versions[0].style, atLimit);
  const stored = repo.get("lyricJobs", input.id);
  assert.equal(stored.versions[0].style, atLimit);
  repo.save("lyricJobs", { ...stored, versions: [{ ...stored.versions[0], title: "《旧歌名》", style: overflow }] });
  const historical = service.read(input.id).versions[0];
  assert.equal(historical.title, "《旧歌名》");
  assert.equal(historical.style, atLimit);
  assert.equal(lyricResultText(historical).split("\r\n")[1], atLimit);
  assert.equal(repo.get("lyricJobs", input.id).versions[0].style, overflow);
});

test("generate, independently score, rewrite the same song, and suggest a separate prompt", t => {
  const { repo, service, input, record } = setup(t);
  const templateId = randomUUID();
  const artistId = randomUUID();
  repo.save("promptTemplates", { id: templateId, name: "原模板", revision: 1, content: "保留副歌气口的模板" });
  repo.save("accountLocalArtists", { id: artistId, name: "本地歌手", profile: { singer: "本地歌手", voicePersona: "细腻", contractMode: "exclusive" }, defaults: { genre: "民谣", language: "中文" }, promptTemplateId: templateId });
  service.start({ ...input, mode: "musician", artistId, inspiration: "" });
  const first = service.claim(input.id);
  assert.match(first.messages[1].content, /本地歌手/);
  assert.match(first.messages[1].content, /保留副歌气口的模板/);
  assert.doesNotMatch(first.messages[1].content, /contractMode/);
  const firstResult = record(first, {
    title: "《等·灯✨》", alternateTitle: "【夜归？！】", style: "民谣、木吉他", language: "中文",
    lyrics: "[主歌]\n窗灯等我回家，雨落下来。", creativeSummary: "用窗灯串起雨夜归家的段落。",
  });
  const [firstVersion] = firstResult.versions;
  assert.equal(firstVersion.title, "等灯");
  assert.equal(firstVersion.alternateTitle, "夜归");
  assert.equal(firstVersion.style, "民谣、木吉他");
  assert.equal(firstVersion.lyrics, "[主歌]\n窗灯等我回家，雨落下来。");
  assert.equal(firstVersion.creativeSummary, "用窗灯串起雨夜归家的段落。");
  assert.match(first.messages[0].content, /副歌.*短句/);
  assert.match(first.messages[0].content, /文字、数字和词间空格/);
  assert.match(first.messages[0].content, /lyrics, title, alternateTitle/);
  const score = service.claim(input.id);
  assert.match(score.messages[1].content, /窗灯等我回家/);
  assert.match(score.messages[1].content, /保留副歌气口的模板/);
  record(score, { revisionId: firstResult.versions[0].id, score: 88, languageMatches: true, findings: ["补足动作细节"] });
  const rewrite = service.claim(input.id);
  assert.match(rewrite.messages[1].content, /补足动作细节/);
  const revised = record(rewrite, { lyrics: "[主歌]\n收起雨伞听见门响" });
  const done = record(service.claim(input.id), { revisionId: revised.versions[1].id, score: 96, languageMatches: true, findings: ["画面清晰"] });
  assert.equal(done.state, "complete");
  assert.equal(done.rewrites, 1);
  assert.deepEqual(done.versions.map(({ title, alternateTitle }) => [title, alternateTitle]), [["等灯", "夜归"], ["等灯", "夜归"]]);
  service.suggest({ id: input.id, requestId: randomUUID(), consent: true });
  const prompt = record(service.claim(input.id), { prompt: "优先用具体动作刻画人物关系" });
  assert.equal(prompt.suggestedPrompt, "优先用具体动作刻画人物关系");
  assert.equal(repo.get("promptTemplates", templateId).content, "保留副歌气口的模板");
});

test("vocal lyrics default to a target of 90 and stop when they meet it", t => {
  const { service, input, record } = setup(t);
  for (const targetScore of [-1, 90.5, 101]) {
    assert.throws(() => service.start({ ...input, targetScore }));
  }
  const started = service.start(input);
  assert.equal(started.targetScore, 90);
  record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const score = service.claim(input.id);
  const finished = record(score, { score: 90, languageMatches: true, findings: ["语句适合演唱"] });
  assert.equal(finished.state, "complete");
  assert.equal(finished.resultVersionId, finished.versions[0].id);
  assert.equal(finished.versions[0].review.revisionId, score.revisionId);
  assert.equal(finished.rewrites, 0);
  assert.deepEqual(service.ready(), []);
});

test("a complete rubric accepts integer strings and ignores extra commentary and redundant totals", t => {
  const { service, input, record } = setup(t);
  service.start(input);
  record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const request = service.claim(input.id);
  const rubric = { styleFit: 18, narrative: 19, naturalness: 20, singability: 19, hook: 18 };
  const findings = ["副歌气口自然"];
  const outcome = record(request, {
    rubric: { ...rubric, naturalness: " 20 ", comment: "未经请求的分项说明" }, score: "94 分", languageMatches: true,
    findings, summary: "未经请求的总评",
  });
  assert.equal(outcome.state, "complete");
  assert.deepEqual(outcome.versions[0].review, { rubric, score: 94, revisionId: request.revisionId, languageMatches: true, findings });
});

for (const [issue, contents] of [
  ["json", () => "{broken"],
  ["score", valid => JSON.stringify({ ...valid, score: "96" })],
  ["languageMatches", valid => JSON.stringify({ ...valid, languageMatches: "true" })],
  ["findings", valid => JSON.stringify({ ...valid, findings: "词句流畅" })],
  ["rubric", valid => JSON.stringify({ ...valid, rubric: { styleFit: 19, narrative: 19, naturalness: 19, singability: 19, hook: "21" } })],
  ["revision", valid => JSON.stringify({ ...valid, revisionId: randomUUID() })],
]) test(`malformed reviews preserve the draft and diagnose ${issue}`, t => {
  const { service, input, record, result } = setup(t);
  service.start(input);
  const saved = record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const request = service.claim(input.id);
  const valid = { score: 96, languageMatches: true, findings: ["词句流畅"] };
  const outcome = service.record({ id: input.id, operationId: request.operationId, result: { ...result(request, valid), content: contents(valid) } });
  assert.equal(outcome.state, "blocked");
  assert.equal(outcome.reason, "LYRIC_REVIEW_INVALID");
  assert.equal(outcome.reviewIssue, issue);
  assert.deepEqual(outcome.versions, saved.versions);
  assert.ok(outcome.spentMicros > saved.spentMicros);
  assert.equal(outcome.reservedMicros, 0);
  assert.deepEqual(service.ready(), []);
});

test("a review cannot attach to a revision other than the one claimed", t => {
  const { repo, service, input, record } = setup(t);
  service.start(input);
  const saved = record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const request = service.claim(input.id);
  const dispatching = repo.get("lyricJobs", input.id);
  const replacement = { ...saved.versions[0], id: randomUUID(), lyrics: "另一份歌词" };
  repo.save("lyricJobs", { ...dispatching, versions: [...dispatching.versions, replacement] });
  const outcome = record(request, { score: 96, languageMatches: true, findings: ["词句流畅"] });
  assert.equal(outcome.state, "blocked");
  assert.equal(outcome.reviewIssue, "revision");
  assert.deepEqual(outcome.versions.at(-1), replacement);
});

test("an interrupted plan rewrite uses the remaining attempts and keeps the best verified draft", t => {
  const { repo, service, input, record, result } = setup(t);
  const artistId = randomUUID();
  repo.save("accountLocalArtists", { id: artistId, name: "歌手", defaults: { language: "中文" } });
  service.startForPlan({ ...input, artistId, maxRewrites: 2 }, randomUUID());
  const original = { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" };
  record(service.claim(input.id), original);
  const scored = record(service.claim(input.id), { score: 76, languageMatches: true, findings: ["保留副歌"] });
  const endRewrite = (request, finishReason, tokens) => service.record({ id: input.id, operationId: request.operationId, result: {
    ...result(request, null), status: "invalid", content: null, finishReason, reason: "TEXT_RESPONSE_METADATA_INVALID",
    usage: { promptTokens: 100, completionTokens: tokens, cachedTokens: 0 },
  } });
  const request = service.claim(input.id);
  const interrupted = endRewrite(request, "length", request.maxOutputTokens);
  assert.equal(interrupted.state, "ready");
  assert.equal(interrupted.phase, "rewrite");
  assert.equal(interrupted.rewrites, 1);
  assert.equal(interrupted.reservedMicros, 0);
  assert.deepEqual(interrupted.versions, scored.versions);
  assert.deepEqual(interrupted.textIssue, { phase: "rewrite", reason: "TEXT_OUTPUT_TRUNCATED", httpStatus: 200,
    finishReason: "length", hasReceipt: true, completionTokens: request.maxOutputTokens, maxOutputTokens: request.maxOutputTokens });

  const retry = service.claim(input.id);
  assert.equal(retry.phase, "rewrite");
  assert.equal(retry.revisionId, request.revisionId);
  assert.ok(retry.maxOutputTokens > request.maxOutputTokens);
  assert.notEqual(retry.operationId, request.operationId);
  assert.equal(JSON.parse(retry.messages[1].content).lyrics, original.lyrics);
  const final = endRewrite(retry, "insufficient_system_resource", 10);
  assert.equal(final.state, "complete");
  assert.equal(final.rewrites, 2);
  assert.equal(final.resultVersionId, request.revisionId);
  assert.equal(final.textIssue.reason, "TEXT_OUTPUT_INTERRUPTED");
  assert.ok(final.spentMicros > interrupted.spentMicros);
  assert.deepEqual(final.versions, scored.versions);
});

test("an unusable reply before the first verified draft has a single budgeted retry and keeps the same scoring target", t => {
  const { repo, service, input, record, result } = setup(t);
  const artistId = randomUUID();
  repo.save("accountLocalArtists", { id: artistId, name: "歌手" });
  service.startForPlan({ ...input, artistId }, randomUUID());
  const saved = record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const blank = () => {
    const request = service.claim(input.id);
    assert.equal(request.phase, "score");
    assert.equal(request.revisionId, saved.versions[0].id);
    return service.record({ id: input.id, operationId: request.operationId, result: { ...result(request, null), content: " \n " } });
  };
  const retried = blank();
  assert.equal(retried.state, "ready");
  assert.equal(retried.textIssue.reason, "TEXT_CONTENT_INVALID");
  const blocked = blank();
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.reason, "TEXT_CONTENT_INVALID");
  assert.deepEqual(blocked.versions, saved.versions);
  assert.deepEqual(service.ready(), []);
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
  record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  const scored = record(service.claim(input.id), { score: 76, languageMatches: true, findings: ["保留副歌"] });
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

for (const plan of [false, true]) test(`${plan ? "plan" : "standalone"} lyric reviews use the original brief and revise the best eligible draft`, async t => {
  const { repo, service, input } = setup(t);
  const artistId = randomUUID();
  const promptTemplateId = randomUUID();
  const template = "6080 国语苦情歌，保留短句副歌和自然气口";
  repo.save("promptTemplates", { id: promptTemplateId, name: "苦情歌", content: template });
  repo.save("accountLocalArtists", { id: artistId, name: "本地歌手", promptTemplateId, defaults: { language: "中文" } });
  const settings = { ...input, mode: "musician", artistId, inspiration: "", targetScore: 93, maxRewrites: 4 };
  if (plan) service.startForPlan(settings, randomUUID());
  else service.start(settings);

  const first = "我沿着灯影走到站台";
  const second = "我一路走到老车站，停了半天没说话";
  const third = "末班车进站时，我把车票攥皱";
  const initialStyle = "国语苦情民谣，慢板，副歌留出长尾音";
  const rubric = { styleFit: 18, narrative: 17, naturalness: 18, singability: 17, hook: 18 };
  const responses = [
    { title: "灯影", alternateTitle: "末班车进站", style: initialStyle, language: "中文", lyrics: first },
    { rubric, languageMatches: true, findings: ["加一个具体动作", "保留‘灯影’的开场画面"] },
    { lyrics: second, creativeSummary: "把‘灯影’换成长句" },
    { score: 99, rubric: { ...rubric, styleFit: 12, singability: 7 }, languageMatches: true, findings: ["长句的气口不自然"] },
    { lyrics: third },
    { score: 93, languageMatches: true, findings: ["语句自然，动作清楚"] },
  ];
  const messages = [];
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async outbound => {
    await outbound.assertDispatch();
    const message = JSON.parse(outbound.body.messages[1].content);
    const content = responses[messages.push(message) - 1];
    return { status: 200, body: { id: `fixture-${messages.length}`, model: "mock-model",
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 50, completion_tokens: 40, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 50 } } };
  } });
  const revisions = [];
  for (let index = 0; index < responses.length; index++) {
    assert.equal(service.ready()[0]?.id, input.id);
    const request = service.claim(input.id);
    revisions.push(request.revisionId);
    if (request.phase === "score") assert.match(request.messages[0].content, /资深作词人.*首稿/);
    const received = await adapter.invoke(request);
    assert.notEqual(received.content, null);
    service.record({ id: request.jobId, operationId: request.operationId, result: received });
    if (index === 2) {
      // A saved rewrite may carry a different style. Review against the first draft anyway.
      const saved = repo.get("lyricJobs", input.id);
      repo.save("lyricJobs", { ...saved, versions: [saved.versions[0], { ...saved.versions[1], style: "快板流行舞曲" }] });
    }
  }

  const finished = service.read(input.id);
  const [initial, revised, final] = finished.versions;
  assert.deepEqual(revisions, [null, initial.id, initial.id, revised.id, initial.id, final.id]);
  assert.deepEqual(messages.slice(1).map(({ lyrics, revisionId, previousScore, targetScore, findings }) =>
    ({ lyrics, revisionId, previousScore, targetScore, findings })), [
    { lyrics: first, revisionId: undefined, previousScore: undefined, targetScore: undefined, findings: undefined },
    { lyrics: first, revisionId: undefined, previousScore: 88, targetScore: 93, findings: responses[1].findings },
    { lyrics: second, revisionId: undefined, previousScore: undefined, targetScore: undefined, findings: undefined },
    { lyrics: first, revisionId: undefined, previousScore: 88, targetScore: 93, findings: responses[1].findings },
    { lyrics: third, revisionId: undefined, previousScore: undefined, targetScore: undefined, findings: undefined },
  ]);
  for (const message of messages.slice(1)) {
    assert.equal(message.style, initialStyle);
    assert.equal(message.creativeBrief.promptTemplate, template);
    assert.equal(message.creativeBrief.musician.language, "中文");
  }
  assert.deepEqual(initial.review.rubric, rubric);
  assert.equal(initial.review.score, 88);
  assert.equal(revised.review.score, 72);
  assert.deepEqual(messages[4].discardedRevision, { score: 72, languageMatches: true,
    findings: responses[3].findings, creativeSummary: responses[2].creativeSummary });
  assert.equal(messages[2].languageMatches, true);
  assert.equal(messages[4].languageMatches, true);
  assert.equal(finished.state, "complete");
  assert.equal(finished.rewrites, 2);
  assert.equal(finished.resultVersionId, final.id);
  assert.deepEqual(service.ready(), []);
  assert.throws(() => service.claim(input.id), /LYRIC_STATE_NOT_READY/);
});

test("an earlier identical lyric becomes the current draft with its original review after reload", t => {
  const { repo, service, input, record } = setup(t);
  const first = "雨落在窗边";
  const second = "雨里有人叩响窗";
  const third = "我收好雨伞，听见你敲了两下窗";
  service.start({ ...input, targetScore: 93, maxRewrites: 3 });
  record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: first });
  const score = (value, finding) => {
    const request = service.claim(input.id);
    return record(request, { revisionId: request.revisionId, score: value, languageMatches: true, findings: [finding] });
  };
  const initial = score(91, "明确等待的人物").versions[0];
  record(service.claim(input.id), { lyrics: second });
  const revised = score(84, "调整叙事顺序").versions[1];
  assert.equal(lyricResultVersion(service.read(input.id)).id, revised.id);
  const repeated = record(service.claim(input.id), { lyrics: first });
  assert.equal(repeated.phase, "rewrite");
  assert.equal(repeated.rewrites, 2);
  assert.deepEqual(repeated.versions.map(version => version.id), [initial.id, revised.id]);

  const reopened = new LyricWritingService(repo);
  assert.equal(lyricResultVersion(reopened.read(input.id)).id, initial.id);
  const restartsFrom = reopened.claim(input.id);
  assert.equal(restartsFrom.revisionId, initial.id);
  const request = JSON.parse(restartsFrom.messages[1].content);
  assert.equal(request.lyrics, first);
  assert.equal(request.previousScore, initial.review.score);
  assert.deepEqual(request.findings, initial.review.findings);
  const changed = record(restartsFrom, { lyrics: third });
  assert.equal(lyricResultVersion(changed).lyrics, third);
  assert.equal(changed.versions.at(-1).rewriteNumber, 3);
  const finished = score(90, "最后一句还能润色");
  assert.equal(finished.state, "complete");
  assert.equal(finished.rewrites, 3);
  assert.equal(finished.resultVersionId, initial.id);
  assert.deepEqual(service.ready(), []);
});

test("custom lyric targets keep the highest score when valid rewrites run out", t => {
  const { service, input, record } = setup(t);
  const original = "雨落在窗边";
  service.start({ ...input, targetScore: 93, maxRewrites: 2 });
  record(service.claim(input.id), { title: "等灯", alternateTitle: "夜归", style: "民谣", language: "中文", lyrics: original });
  const score = value => {
    const request = service.claim(input.id);
    return record(request, { revisionId: request.revisionId, score: value, languageMatches: true, findings: ["继续调整断句"] });
  };
  assert.equal(score(91).phase, "rewrite");
  const rewrite = service.claim(input.id);
  assert.equal(JSON.parse(rewrite.messages[1].content).targetScore, 93);
  const repeated = record(rewrite, { lyrics: original });
  assert.equal(repeated.phase, "rewrite");
  assert.equal(repeated.rewrites, 1);
  assert.equal(repeated.versions.length, 1);
  record(service.claim(input.id), { lyrics: "雨里有人叩响窗" });
  const finished = score(84);
  assert.equal(finished.state, "complete");
  assert.equal(finished.rewrites, 2);
  assert.equal(finished.resultVersionId, finished.versions[0].id);
  assert.equal(service.read(input.id).targetScore, 93);
  assert.deepEqual(service.ready(), []);
  service.suggest({ id: input.id, requestId: randomUUID(), consent: true });
  const suggested = record(service.claim(input.id), { prompt: "把动作放在句尾" });
  assert.equal(suggested.state, "complete");
  assert.equal(suggested.resultVersionId, finished.resultVersionId);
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
  record(request, { title: "窗灯", alternateTitle: "伞边", style: "民谣", language: "中文", lyrics: "雨落在窗边" });
  assert.equal(service.read(input.id).phase, "score");
  assert.deepEqual(notices, [[input.id, "lyricJobs", "ready"], [input.id, "lyricJobs", "ready"]]);
  assert.equal(service.ready()[0].readyAt, clock.toISOString());
  const old = { ...repo.get("lyricJobs", input.id) };
  delete old.readyAt;
  repo.save("lyricJobs", old);
  assert.equal(Object.hasOwn(service.ready()[0], "readyAt"), false);
  assert.equal(service.claim(input.id).phase, "score", "old ready jobs still claim");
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
    const inspiration = JSON.parse(request.body.messages[1].content).inspiration;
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
        title: inspiration, alternateTitle: `${inspiration}的灯`, style: "民谣", language: "中文", lyrics: "屋檐下有雨" }) } }],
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
        assert.deepEqual(Object.keys(event).sort(), ["durationMs", "kind", "name", "operationId", "traceId"]);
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
    const content = index === 2 ? { score: 97, languageMatches: true, findings: [] } :
      { title: `窗灯${index}`, alternateTitle: `伞边${index}`, style: "民谣", language: "中文", lyrics: "雨落在窗边" };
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
            assert.equal(next.phase, "score");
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
    assert.deepEqual(claims.map(request => request.phase), ["generate", "generate", "score"]);
    assert.equal(claims[2].jobId, claims[0].jobId);
    assert.equal(lists, 2, "two coalesced wake signals start one read");
    outcomes[2].resolve();
    await waitFor(nextRecorded.promise, "continued score was not recorded");
  } finally {
    broker.stop();
    for (const outcome of outcomes) outcome.resolve();
    await Promise.allSettled([first]);
  }
});

test("the existing text adapter runs the inspiration flow and stops after ten rewrites", async t => {
  const { service, input } = setup(t, () => new Date());
  assert.throws(() => service.start({ ...input, consent: false }));
  assert.equal(service.list().length, 0);
  service.start(input);
  assert.equal(service.start(input).id, input.id);
  const calls = [], timings = [];
  const adapter = new ProviderTextAdapter({ credential: async () => "offline-test-token", request: async outbound => {
    await outbound.assertDispatch();
    outbound.onDispatch();
    assert.equal(outbound.url, "https://api.deepseek.com/chat/completions");
    const user = JSON.parse(outbound.body.messages[1].content);
    const index = calls.push(user);
    let output;
    if (index === 1) {
      assert.equal(user.inspiration, "雨夜回家");
      assert.equal(user.musician, null);
      output = { title: "窗灯", alternateTitle: "伞边", style: "民谣", language: "中文", lyrics: "雨落在窗边" };
    } else if (Object.hasOwn(user, "previousScore")) {
      output = { lyrics: `第${index}版雨夜歌词` };
    } else {
      output = { score: 97, languageMatches: false, findings: ["请按目标语言修改"] };
    }
    return { status: 200, body: { id: `fixture-${index}`, model: "mock-model", choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
      usage: { prompt_tokens: 50, completion_tokens: 40, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 50 } } };
  } });
  const broker = createProviderTextBroker({ queue: "lyricWriting", available: () => true,
    recordTiming: timing => timings.push(timing),
    credentials: { apiCredentialStatus: async () => ({ configured: true }), withProviderTextAdapter: async (_scope, run) => run(adapter) },
    rpc: async (method, value) => {
      assert.match(method, /^internal\.lyricWriting\./);
      try {
        const handlers = { list: () => service.ready(), claim: () => ({ request: service.claim(value.id) }),
          context: () => service.context(value.id), record: () => service.record(value), note: () => service.note(value.id, value.reason) };
        return { ok: true, value: handlers[method.split(".").at(-1)]() };
      } catch (error) { return { ok: false, error: { code: error.message } }; }
    },
  });
  for (let index = 0; index < 23; index++) await broker.pump();
  const job = service.read(input.id);
  assert.equal(calls.length, 22);
  assert.equal(job.rewrites, 10);
  assert.equal(job.state, "rejected");
  assert.equal(job.reason, "LYRIC_NO_COMPLIANT_VERSION");
  assert.equal(job.versions.length, 11);
  assert.ok(job.versions.every(version => version.review.score === 97 && !version.review.languageMatches));
  assert.equal(job.resultVersionId, undefined);
  assert.equal(timings.filter(timing => timing.name === "generate.response").length, 1);
  assert.equal(timings.filter(timing => timing.name === "score.response").length, 11);
  assert.equal(timings.filter(timing => timing.name === "rewrite.response").length, 10);
  assert.equal(Map.groupBy(timings, timing => timing.traceId).size, 22);
});

test("a plan with an inspiration field still applies its selected prompt engine and locally rewrites cross-song matches", t => {
  const { repo, service, input, result } = setup(t);
  const artistId = randomUUID(), templateId = randomUUID();
  repo.save("promptTemplates", { id: templateId, name: "国风技法引擎", revision: 3,
    content: "国风男声，中文歌词；保留用户指定的句子。" });
  repo.save("accountLocalArtists", { id: artistId, name: "女声歌手", revision: 1,
    promptTemplateId: templateId, profile: { gender: "female" }, defaults: { voice: "female", genre: "国风", language: "中文" } });
  const startPlanSong = (id, attemptId, inspiration, maxRewrites = 1) => service.startForPlan({ ...input, id, mode: "inspiration",
    inspiration, artistId, templateId, maxRewrites }, attemptId);
  const recordFor = (id, request, body) => service.record({ id, operationId: request.operationId, result: result(request, body) });

  const firstId = randomUUID(), sameItemAttempt = randomUUID();
  startPlanSong(firstId, sameItemAttempt, "雨夜回家");
  const first = service.claim(firstId);
  assert.match(JSON.parse(first.messages[1].content).promptTemplate, /国风男声/u);
  assert.doesNotMatch(first.messages[0].content, /本次计划的主唱为女声/u);
  recordFor(firstId, first, { title: "旧灯", alternateTitle: "夜雨", style: "国风", language: "中文",
    lyrics: "灯花落尽第三回\n窗沿雨声未停" });
  const firstScore = service.claim(firstId);
  const adopted = recordFor(firstId, firstScore, { score: 96, languageMatches: true, findings: ["语句自然"] });
  assert.equal(adopted.state, "complete");
  assert.ok(adopted.resultVersionId);

  const secondId = randomUUID();
  startPlanSong(secondId, randomUUID(), "旧城雨夜");
  const second = service.claim(secondId);
  recordFor(secondId, second, { title: "新灯", alternateTitle: "檐雨", style: "国风", language: "中文",
    lyrics: "灯花落尽第三回\n旧巷雨声未停" });
  const secondScore = service.claim(secondId);
  const flagged = recordFor(secondId, secondScore, { score: 97, languageMatches: true, findings: ["句子通顺"] });
  assert.equal(flagged.state, "ready");
  assert.equal(flagged.phase, "rewrite");
  assert.equal(flagged.similarityIssue.referenceTitle, "旧灯");
  assert.match(flagged.similarityIssue.matchedLines[0], /灯花落尽第三回/u);

  const rewrite = service.claim(secondId);
  const rewriteBody = JSON.parse(rewrite.messages[1].content);
  assert.match(rewrite.messages[0].content, /只改写当前歌词中列出的重复片段/u);
  assert.match(rewriteBody.crossSongSimilarity.matchedLines[0], /灯花落尽第三回/u);
  recordFor(secondId, rewrite, { lyrics: "窗灯照过旧门牌\n旧巷雨声未停", creativeSummary: "替换重复句并保留主题" });
  const revisedScore = service.claim(secondId);
  const completed = recordFor(secondId, revisedScore, { score: 94, languageMatches: true, findings: ["符合引擎风格"] });
  assert.equal(completed.state, "complete");
  assert.equal(completed.similarityIssue.resolved, true);
  assert.equal(completed.resultVersionId, completed.versions.at(-1).id);

  const sameItemRetryId = randomUUID();
  startPlanSong(sameItemRetryId, sameItemAttempt, "雨夜回家");
  const sameItemDraft = service.claim(sameItemRetryId);
  recordFor(sameItemRetryId, sameItemDraft, { title: "旧灯重试", alternateTitle: "夜雨重试", style: "国风", language: "中文",
    lyrics: "灯花落尽第三回\n窗沿雨声未停" });
  const sameItemScore = service.claim(sameItemRetryId);
  const sameItemCompleted = recordFor(sameItemRetryId, sameItemScore, { score: 95, languageMatches: true, findings: ["符合要求"] });
  assert.equal(sameItemCompleted.state, "complete");
  assert.equal(sameItemCompleted.similarityIssue, undefined);

  const languageFailureId = randomUUID();
  startPlanSong(languageFailureId, randomUUID(), "秋夜回家", 0);
  const languageDraft = service.claim(languageFailureId);
  recordFor(languageFailureId, languageDraft, { title: "秋门", alternateTitle: "雨巷", style: "国风", language: "中文",
    lyrics: "秋雨敲过旧城门\n檐下还留半盏灯" });
  const languageScore = service.claim(languageFailureId);
  const unadopted = recordFor(languageFailureId, languageScore, { score: 99, languageMatches: false, findings: ["语种不符合模板"] });
  assert.equal(unadopted.state, "rejected");
  assert.equal(unadopted.reason, "LYRIC_NO_COMPLIANT_VERSION");
  assert.equal(unadopted.resultVersionId, undefined);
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
        JSON.stringify({ title: "归人", alternateTitle: "听雨", style: "民谣", language: "中文", lyrics: "把雨伞放在门边" }) } }],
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
