import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { compileFunction } from "node:vm";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { Repository } from './src/core/database';
    export { lyricFormatRequestLimit } from './src/shared/lyric-writing';
    export { PlanWorkflowGraphSchema } from './src/shared/plan-workflow-graph';
    export { PlanCenterService } from './src/core/plan-center';
    export { executePlanCenter, tickPlanCenter } from './src/core/plan-center-integration';
    export { LyricWritingService } from './src/core/lyric-writing';
    export { saveAccountLocalArtist } from './src/core/account-local-artists';
    export { ProviderTextAdapter } from './src/core/workflow/provider-text';
    export { saveGenerationConfig } from './src/core/generation-config';
    export { drawStyleContext } from './src/core/lyric-styles';
    export { TianyinLyrics } from './src/core/tianyin-lyrics';
    export { tianyinPlanIssue } from './src/core/plan-tianyin-lyrics';
    export { planPuleAction } from './src/core/plan-pule';
    export { freezeQishuiStudioPlan } from "./src/core/plan-qishui-studio";
    export { planQishuiStudioAction } from './src/core/plan-qishui-studio';
    export { planStageStatus } from './src/renderer/plan-execution-labels';
    export { saveQishuiStudioSettings, listQishuiStyles, saveQishuiStyle, listQishuiStudioGeneratedCandidates, readQishuiStudioRun,
      recordQishuiStudioCheckpoint, qishuiStudioLinkedProjectIds, recordQishuiReleaseFailure, listQishuiReleaseFailures } from './src/core/qishui-studio';
    export { createPlanPuleRunner } from './src/main/plan-pule';
    export { preparePlanDownloads, setDownloadDirectory } from './src/core/download-archive';
    export { CenterStore } from './src/core/plan-center/storage';
    export { planFanqieAction, planFanqieJobs } from './src/core/plan-fanqie';
    export { createPlanFanqiePublisher } from './src/main/fanqie/plan-publisher';
    export { readWorkflowPublication, recordWorkflowQishuiSubmission, syncWorkflowPublications, workflowQishuiScope } from './src/core/plan-workflow-publication';
    export { resolveFanqieWork } from './src/core/fanqie-work';
    export { tickPlanLyrics } from './src/core/plan-workflow';
    export { callPublicationTasks, tickPublicationTasks } from './src/core/publication-task-integration';
    export { coverInboxStatus, planCoverImage, recoverCoverImages, scanCoverInbox } from './src/core/cover-inbox';
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project,
);
const { Repository, lyricFormatRequestLimit, PlanWorkflowGraphSchema, PlanCenterService, LyricWritingService, saveAccountLocalArtist, ProviderTextAdapter, saveGenerationConfig, executePlanCenter,
  tickPlanCenter, planPuleAction, createPlanPuleRunner, preparePlanDownloads, setDownloadDirectory,
  CenterStore, planFanqieAction, planFanqieJobs, createPlanFanqiePublisher, readWorkflowPublication, recordWorkflowQishuiSubmission,
  syncWorkflowPublications, workflowQishuiScope, resolveFanqieWork, tickPlanLyrics, callPublicationTasks, tickPublicationTasks,
  coverInboxStatus, planCoverImage, recoverCoverImages, scanCoverInbox, planQishuiStudioAction, saveQishuiStudioSettings,
  listQishuiStyles, saveQishuiStyle, listQishuiStudioGeneratedCandidates, readQishuiStudioRun, recordQishuiStudioCheckpoint,
  qishuiStudioLinkedProjectIds, recordQishuiReleaseFailure, listQishuiReleaseFailures, TianyinLyrics, tianyinPlanIssue, planStageStatus } = compiled.exports;

test("Tianyin work uses dedicated accounts and keeps legacy plan jobs scoped", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const accounts = ["netease_tianyin", "netease_tianyin", "fanqie", "netease"].map(provider =>
    repo.save("accounts", { id: randomUUID(), provider, name: "测试账号" }).id);
  const [first, second, invalid, oldNetease] = accounts;
  const jobs = new TianyinLyrics(repo);
  const input = { writer: "测试词人", prompt: "测试主题", title: "歌名一", alternateTitle: "歌名二", style: "测试风格" };
  const plan = accountId => ({ workflow: { tianyinLyrics: { writer: input.writer, prompt: input.prompt, accountId } } });
  assert.equal(tianyinPlanIssue(repo, plan(first)), undefined);
  assert.equal(tianyinPlanIssue(repo, plan(invalid)), "TIANYIN_ACCOUNT_REQUIRED");
  assert.throws(() => jobs.start(input), /TIANYIN_ACCOUNT_REQUIRED/);
  assert.throws(() => jobs.start({ ...input, accountId: oldNetease }), /TIANYIN_ACCOUNT_REQUIRED/);
  assert.equal(tianyinPlanIssue(repo, plan(oldNetease)), undefined);
  const oldJob = jobs.start({ ...input, accountId: oldNetease },
    { runId: randomUUID(), itemId: randomUUID(), attemptId: randomUUID() });
  assert.equal(jobs.next(oldJob.requestId).accountId, oldNetease);
  const a = jobs.start({ ...input, accountId: first });
  const b = jobs.start({ ...input, accountId: second });
  assert.throws(() => jobs.start({ ...input, accountId: second, requestId: a.requestId }), /TIANYIN_REQUEST_CONFLICT/);
  assert.equal(jobs.next(a.requestId).accountId, first);
  assert.equal(jobs.next(b.requestId).accountId, second);
  const legacy = randomUUID();
  repo.save("settings", { id: "tianyin-lyrics:job:" + legacy, job: { ...input, requestId: legacy, state: "queued" } });
  assert.throws(() => jobs.next(legacy), /TIANYIN_ACCOUNT_REQUIRED/);
});

function fixture(t, { secondSinger, instrumental = false, vocalGender = "female", configure = true, archive = true, root } = {}) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  let clock = Date.parse("2026-11-20T07:00:00Z");
  const now = () => new Date(clock);
  const advance = (ms = 20_000) => { clock += ms; };
  const accountId = randomUUID(), artistId = randomUUID();
  const artist = { id: artistId, name: "艺人信息", accountId, accountLocalArtist: true, revision: 1,
    defaults: { voice: instrumental ? "instrumental" : vocalGender, genre: "民谣", duration: 165 },
    profile: { lyricist: "词作者", composer: "曲作者", singer: "歌手甲", gender: vocalGender, contractMode: "exclusive" }, secondSinger };
  repo.save("accounts", { id: accountId, name: "创作账号", provider: "yourmusic" });
  repo.save("artists", artist);
  repo.save("accountLocalArtists", artist);
  const textId = randomUUID(), modelId = "fixture-text", musicId = randomUUID();
  if (configure) {
    repo.save("settings", { id: "api-profile:" + textId, label: "Fixture text", kind: "text", providerId: "deepseek", modelId,
      executionEnabled: false, revision: 1, textPricing: { currency: "USD", modelId,
        inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 100, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
    repo.save("settings", { id: "api-profile:" + musicId, label: "Fixture music", kind: "music", providerId: "yourmusic",
      modelId: "chirp-v6", executionEnabled: false, revision: 1 });
    saveGenerationConfig(repo, { role: "text", profileId: textId, expectedRevision: 0 });
    saveGenerationConfig(repo, { role: "music", profileId: musicId, expectedRevision: 1 });
  }
  const center = new PlanCenterService(repo, { now, capabilities: { text: { available: true }, music: { available: true }, cover: { available: true } },
    prepareDownloads: plan => root ? preparePlanDownloads(repo, plan) :
      archive ? [{ accountId, root: path.resolve("fixture-download"), rootIdentity: "fixture", name: "fixture" }] : [] });
  const lyrics = new LyricWritingService(repo, now);
  const studio = { repo, root, mode: "production", now, planCenterService: () => center, lyricWritingService: () => lyrics,
    snapshotRevision: scope => String(repo.centerChangeVersion(scope)),
    get: (table, id) => repo.get(table, id), all: table => repo.all(table), save: (table, row) => repo.save(table, row),
    locate: id => ({ file: repo.get("assets", id).file }),
    saveWork: fields => repo.save("works", { ...fields, id: randomUUID() }),
    async importFile(file, _role, _workId, verify) {
      verify();
      const id = randomUUID(), extension = path.extname(file), saved = path.join(root, id + extension);
      fs.copyFileSync(file, saved);
      return repo.save("assets", { id, file: saved, ext: extension === ".audio" ? "wav" : extension.slice(1), sha256: await fixtureAudioDigest(file) });
    } };
  const rpc = (method, input) => executePlanCenter(studio, "planCenter." + method, input);
  const draft = { id: randomUUID(), title: "灯下计划", artistId, count: 2, enabled: false,
    schedule: { kind: "daily", localTime: "09:00" }, material: { source: "workflow" }, outputs: { lyrics: true, music: true, cover: false },
    workflow: { accountId, graph: { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] },
      mode: "musician", inspiration: "", maxRewrites: 1 },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
    text: {}, music: { route: "pule" }, authorization: { text: false, music: false, publish: false } };
  const startInput = plan => { const preview = rpc("preview", { id: plan.id });
    return { id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash, requestId: randomUUID(), source: "manual" }; };
  return { center, repo, artist, draft, rpc, studio, now, advance, lyrics, modelId, startInput };
}

function updateArtist(x) {
  const current = x.repo.get("accountLocalArtists", x.artist.id);
  const promptTemplateId = randomUUID();
  x.repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "新版作词模板", content: "新版作词上下文" });
  return saveAccountLocalArtist(x.repo, {
    id: current.id, expected: current.revision, accountId: current.accountId,
    defaults: { ...current.defaults, voice: "male" },
    profile: { ...current.profile, singer: "新版歌手甲", lyricist: "新版词作者", composer: "新版曲作者", gender: "male",
      voicePersona: "新版音色", timbreWeight: 23, styleWeight: 67 },
    secondSinger: { name: "新版歌手乙" }, promptTemplateId,
  });
}

function qishuiFixture(x, withLyrics = false, songType = "instrumental", promptOverride, studioFields = {}, configureStyles, publish = false,
  qishuiRelease, lyricWorkflow) {
  const accountId = randomUUID(), promptTemplateId = randomUUID();
  x.repo.save("accounts", { id: accountId, name: "汽水账号", provider: "qishui" });
  x.repo.save("promptTemplates", { id: promptTemplateId, name: "汽水音乐提示词", revision: 1, content: "舒缓合成器与留白" });
  const settings = saveQishuiStudioSettings(x.repo, {
    accountId, promptTemplateId, songType, region: "mainland", artistLink: "none", voice: "female",
  });
  const style = configureStyles?.(settings);
  const { routing, ...draft } = x.draft;
  const node = "music:qishui_studio";
  const nodes = withLyrics ? ["lyrics", node] : [node];
  const edges = withLyrics ? [{ from: "lyrics", to: node }] : [];
  if (publish) {
    nodes.push("publish:qishui");
    edges.push({ from: node, to: "publish:qishui" });
  }
  const plan = x.rpc("save", { expectedRevision: null, plan: {
    ...draft, artistId: "", ...(withLyrics && { routing }), music: { route: "manual" },
    outputs: { lyrics: withLyrics, cover: false, music: true },
    workflow: { accountId, platform: "qishui", graph: { nodes, edges },
      ...lyricWorkflow,
      ...(publish ? { publications: [{ platform: "qishui", accountId }] } : {}),
      ...(qishuiRelease ? { qishuiRelease } : {}),
      qishuiStudio: { creationMode: withLyrics ? "professional" : "inspiration",
        ...(promptOverride && { promptTemplateId: promptOverride }),
        ...(style && { styleTemplateId: style.id }),
        inspiration: withLyrics ? "" : "雨后的街巷", style: withLyrics ? "旧风格" : "", lyrics: withLyrics ? "旧歌词" : "", ...studioFields },
      mode: "musician", inspiration: "", maxRewrites: 0 },
  } });
  const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true, ...(publish ? { confirmPublication: true } : {}) });
  const action = (method, raw = {}) => planQishuiStudioAction(x.studio, "qishuiStudio" + method, raw);
  return { plan, run, settings, action };
}

test("style category in a Qishui plan draws one complete pair per writing job without a custom engine", t => {
  const x = fixture(t, { archive: false });
  const lyricStyleId = "粤语流行·46-60岁";
  const { run } = qishuiFixture(x, true, "vocal", undefined, {}, defaults =>
    saveQishuiStyle(x.repo, { ...defaults, name: "粤语风格", promptTemplateId: null, lyricStyleId }));
  const engine = run.snapshot.workflow.qishuiStudioSnapshot.prompt;
  assert.equal(engine.lyricStyleId, lyricStyleId);
  assert.equal(x.repo.maybe("promptTemplates", engine.id), undefined);
  tickPlanCenter(x.studio);
  const [ready] = x.lyrics.ready();
  const request = x.lyrics.claim(ready.id);
  const saved = x.repo.get("lyricJobs", ready.id);
  assert.match(saved.styleReferenceId, /^[a-f0-9]{64}$/u);
  assert.equal(saved.templateName, lyricStyleId);
  assert.equal(saved.referenceCount, 0);
  assert.ok(request.messages[1].content.startsWith("请根据风格描述和歌词分析给我生成歌词和两首歌名。"));
  assert.ok(request.messages[1].content.includes("【风格描述词】"));
  assert.ok(request.messages[1].content.includes("【歌词分析】"));
  assert.ok(request.messages[1].content.includes(saved.template));
  assert.ok(!engine.content.includes("【歌词分析】"));
});

test("Fanqie publication artist supplies the category instead of the generator account default", t => {
  const x = fixture(t, { archive: false });
  const { plan } = qishuiFixture(x, true, "vocal");
  const accountId = randomUUID(), artistId = randomUUID(), category = "粤语流行·46-60岁";
  x.repo.save("accounts", { id: accountId, provider: "fanqie", name: "隔离发布账号" });
  x.repo.save("accountLocalArtists", { ...x.artist, id: artistId, accountId, promptTemplateId: null, lyricStyleId: category });
  const workflow = { ...plan.workflow, qishuiStudio: { ...plan.workflow.qishuiStudio,
    publication: { platform: "fanqie", accountId, artistId } } };
  const resolved = compiled.exports.freezeQishuiStudioPlan(x.repo, { ...plan, workflow });
  const target = resolved.workflow.qishuiStudioSnapshot;
  assert.equal(target.promptTemplateId, null);
  assert.equal(target.prompt.lyricStyleId, category);
  assert.equal(target.prompt.name, category);
  assert.equal(target.accountId, workflow.accountId);
  assert.notEqual(target.prompt.id, plan.workflow.qishuiStudioSnapshot.prompt.id);
});

test("Qishui graph schema keeps legacy lyric connections readable", () => {
  const legacyGraph = { nodes: ["lyrics", "music:qishui_studio"],
    edges: [{ from: "lyrics", to: "music:qishui_studio" }] };
  assert.equal(PlanWorkflowGraphSchema.safeParse(legacyGraph).success, true);
  const tianyinGraph = { nodes: ["tianyin_lyrics", "music:qishui_studio"],
    edges: [{ from: "tianyin_lyrics", to: "music:qishui_studio" }] };
  assert.equal(PlanWorkflowGraphSchema.safeParse(tianyinGraph).success, true);
});

test("a changed publication account and non-default style round-trip across all three writing nodes", t => {
  const x = fixture(t, { archive: false });
  const { plan, settings, run } = qishuiFixture(x, true, "vocal");
  x.rpc("stop", { runId: run.id });
  const accountId = randomUUID(), writerId = randomUUID();
  x.repo.save("accounts", { id: accountId, provider: "qishui", name: "另一个发布账号" });
  x.repo.save("accounts", { id: writerId, provider: "netease_tianyin", name: "天音账号" });
  saveQishuiStudioSettings(x.repo, { ...settings, accountId, songType: "instrumental" });
  const selected = saveQishuiStyle(x.repo, { ...settings, accountId, promptTemplateId: null,
    name: "发布账号指定风格", lyricStyleId: "粤语流行·46-60岁" });
  assert.equal(selected.isDefault, false);
  const nodes = ["lyrics", "tianyin_lyrics", "music:qishui_studio"];
  const workflow = { ...plan.workflow, qishuiStudioSnapshot: undefined,
    graph: { nodes, edges: nodes.slice(1).map((to, i) => ({ from: nodes[i], to })) },
    lyricStyleFields: ["description"],
    tianyinLyrics: { accountId: writerId, writer: "云疏月", prompt: "计划文案",
      promptSource: { kind: "style", description: false, analysis: true } },
    qishuiStudio: { ...plan.workflow.qishuiStudio, writingMode: "ai", styleFields: ["description", "analysis"],
      styleTemplateId: selected.id, publication: { platform: "qishui", accountId, styleTemplateId: selected.id },
      aiSong: { modelCategory: "auto", inspiration: "计划灵感", materials: { referenceImages: [], characters: [], scenes: [] } },
      aiInputs: { titleA: "title", titleB: "alternateTitle", inspiration: ["style"] } } };
  const saved = x.rpc("save", { expectedRevision: plan.revision, plan: { ...plan, workflow } });
  const reopened = x.rpc("dashboard", { page: 1, query: "", pageSize: 50 }).rows[0].plan;
  assert.equal(reopened.revision, saved.revision);
  const updated = x.rpc("run", { ...x.startInput(reopened), confirmGeneration: true });
  for (const current of [reopened.workflow, updated.snapshot.workflow]) {
    assert.equal(current.accountId, settings.accountId);
    assert.deepEqual(current.qishuiStudio.publication, workflow.qishuiStudio.publication);
    assert.equal(current.qishuiStudio.styleTemplateId, selected.id);
    assert.deepEqual(current.lyricStyleFields, workflow.lyricStyleFields);
    assert.deepEqual(current.tianyinLyrics, workflow.tianyinLyrics);
    assert.deepEqual(current.qishuiStudio.styleFields, workflow.qishuiStudio.styleFields);
    assert.equal(current.qishuiStudioSnapshot.prompt.lyricStyleId, selected.settings.lyricStyleId);
    assert.equal(current.qishuiStudioSnapshot.styleTemplateName, selected.name);
  }
  assert.equal(new CenterStore(x.repo).get("run", run.id).snapshot.workflow.qishuiStudioSnapshot.prompt.id, settings.promptTemplateId);
});

test("both center lists read saved AI lyrics to Tianyin to Qishui plans and execution snapshots", t => {
  const x = fixture(t);
  const { plan, run } = qishuiFixture(x, true, "vocal");
  const task = callPublicationTasks(x.studio, "publicationTasks.save", { expectedRevision: null, task: {
    id: randomUUID(), title: "关联旧计划", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: [plan.id] }],
  } });
  const accountId = randomUUID();
  x.repo.save("accounts", { id: accountId, name: "天音测试账号", provider: "netease_tianyin" });
  const graph = { nodes: ["lyrics", "tianyin_lyrics", "music:qishui_studio"], edges: [
    { from: "lyrics", to: "tianyin_lyrics" }, { from: "tianyin_lyrics", to: "music:qishui_studio" },
  ] };
  const workflow = { ...plan.workflow, graph, tianyinLyrics: { accountId, writer: "叶峰", prompt: "",
    promptSource: { kind: "upstream", field: "style" } } };
  const store = new CenterStore(x.repo);
  x.repo.save("settings", { id: store.key("plan", plan.id), value: { ...plan, workflow } });
  x.repo.save("settings", { id: store.key("run", run.id), value: { ...run, snapshot: { ...run.snapshot, workflow } } });

  const page = x.rpc("dashboard", { page: 1, query: "", pageSize: 50 });
  assert.equal(page.rows[0].latest.id, run.id);
  assert.deepEqual(page.rows[0].plan.workflow.tianyinLyrics, workflow.tianyinLyrics);
  const tasks = callPublicationTasks(x.studio, "publicationTasks.page", { page: 1, pageSize: 50 });
  assert.equal(tasks.tasks[0].task.id, task.id);
  assert.equal(tasks.plans[0].id, plan.id);
  assert.equal(x.rpc("preview", { id: plan.id }).summary.routeIssue, undefined);
  const withPublication = { nodes: [...graph.nodes, "publish:qishui"], edges: [
    { from: "music:qishui_studio", to: "publish:qishui" }, ...graph.edges,
  ] };
  assert.equal(PlanWorkflowGraphSchema.safeParse(withPublication).success, true);
  assert.equal(PlanWorkflowGraphSchema.safeParse({ ...graph, edges: graph.edges.slice(1) }).success, false);
});

test("the plan dashboard reads a stored workflow style-template name in an execution snapshot", t => {
  const x = fixture(t);
  const plan = x.rpc("save", { plan: x.draft, expectedRevision: null });
  const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  const workflowSnapshot = { ...run.snapshot.workflowSnapshot, styleTemplateName: "测试风格模板" };
  const store = new CenterStore(x.repo);
  x.repo.save("settings", { id: store.key("run", run.id), value: { ...run, snapshot: { ...run.snapshot, workflowSnapshot } } });

  assert.equal(x.rpc("dashboard", { page: 1, query: "", pageSize: 50 }).rows[0].latest.id, run.id);
  assert.equal(store.get("run", run.id).snapshot.workflowSnapshot.styleTemplateName, "测试风格模板");
});

test("Qishui AI refuses an oversized reference instead of submitting truncated inspiration", t => {
  const x = fixture(t, { archive: false });
  const { action, run } = qishuiFixture(x, false, "vocal", undefined, {
    writingMode: "ai", styleFields: ["analysis"], titleA: "测试题目一", titleB: "测试题目二",
    aiSong: { modelCategory: "auto", inspiration: "测".repeat(50_000),
      materials: { referenceImages: [], characters: [], scenes: [] } },
  }, defaults => saveQishuiStyle(x.repo, { ...defaults, name: "长度测试", promptTemplateId: null, lyricStyleId: "粤语流行·46-60岁" }));
  assert.deepEqual(action("Jobs"), []);
  const [item] = new CenterStore(x.repo).all("item", { field: "runId", values: [run.id] });
  const [stage] = new CenterStore(x.repo).stagesForRunItem(run.id, item.id);
  assert.equal(stage.reason, "QISHUI_STYLE_REFERENCE_TOO_LONG");
  assert.equal(stage.externalTaskId, undefined);
});

for (const fields of [["description"], ["analysis"], ["description", "analysis"]]) {
  test("Qishui AI style reference stays paired across polls: " + fields.join("+"), t => {
    const x = fixture(t, { archive: false });
    const category = "粤语流行·46-60岁";
    const { action, run } = qishuiFixture(x, false, "vocal", undefined, {
      writingMode: "ai", styleFields: fields, titleA: "测试标题甲", titleB: "测试标题乙",
      aiSong: { modelCategory: "auto", inspiration: fields.length === 1 ? "手动文案" : "",
        materials: { referenceImages: [], characters: [], scenes: [] } },
    }, defaults => saveQishuiStyle(x.repo, { ...defaults, name: "测试模板", promptTemplateId: null, lyricStyleId: category }));
    const [first] = action("Jobs");
    const [again] = action("Jobs");
    assert.equal(again.input.requestId, first.input.requestId);
    const text = first.input.aiSong.inspiration;
    assert.equal(again.input.aiSong.inspiration, text);
    assert.equal(text.startsWith("手动文案"), fields.length === 1);
    assert.equal(text.includes("【风格描述】"), fields.includes("description"));
    assert.equal(text.includes("【歌词分析】"), fields.includes("analysis"));
    const [item] = new CenterStore(x.repo).all("item", { field: "runId", values: [run.id] });
    assert.equal(item.qishuiStyleReference.category, category);
    assert.ok(text.endsWith(item.qishuiStyleReference.content));
    assert.equal(x.lyrics.ready().length, 0);
  });
}

test("Qishui AI combines custom, upstream and paired style text from a single reference", t => {
  const x = fixture(t, { archive: false });
  const category = "粤语流行·46-60岁";
  const { action, run } = qishuiFixture(x, true, "instrumental", undefined, {
    writingMode: "ai", styleFields: ["description", "analysis"],
    aiSong: { modelCategory: "auto", inspiration: "文案标记", materials: { referenceImages: [], characters: [], scenes: [] } },
    aiInputs: { titleA: "title", titleB: "alternateTitle", inspiration: ["style"] },
  }, defaults => saveQishuiStyle(x.repo, { ...defaults, name: "测试模板", promptTemplateId: null, lyricStyleId: category }),
  false, undefined, { titleOnly: { source: "style" } });
  tickPlanCenter(x.studio);
  const [{ id }] = x.lyrics.ready();
  recordLyricReply(x.lyrics, x.lyrics.claim(id), { title: "测试一名", alternateTitle: "测试二名" });
  tickPlanCenter(x.studio);
  const [task] = action("Jobs");
  const [item] = new CenterStore(x.repo).all("item", { field: "runId", values: [run.id] });
  const saved = x.repo.get("lyricJobs", id);
  assert.equal(item.qishuiStyleReference.referenceId, saved.styleReferenceId);
  assert.ok(task.input.aiSong.inspiration.startsWith("文案标记"));
  assert.ok(task.input.aiSong.inspiration.includes(saved.draft.style));
  assert.ok(task.input.aiSong.inspiration.endsWith(saved.template));
});

test("title-only reads the custom prompt body and retries missing names without writing lyrics", t => {
  const x = fixture(t, { archive: false });
  const naming = { source: "style" };
  const { run } = qishuiFixture(x, true, "instrumental", undefined, {}, undefined, false, undefined,
    { titleOnly: naming });
  const item = x.center.list().items.find(row => row.runId === run.id);
  tickPlanCenter(x.studio);
  const [{ id }] = x.lyrics.ready();
  const request = x.lyrics.claim(id);
  assert.equal(request.phase, "title");
  const prompt = run.snapshot.workflow.qishuiStudioSnapshot.prompt;
  assert.ok(request.messages.at(-1).content.includes(prompt.content));
  assert.ok(!request.messages.at(-1).content.includes("【歌词分析】"));
  assert.equal(x.repo.get("lyricJobs", id).styleReferenceId, undefined);
  recordLyricReply(x.lyrics, request, { title: "测试主名" });
  const retry = x.lyrics.claim(id);
  assert.equal(retry.phase, "title");
  recordLyricReply(x.lyrics, retry, { title: "测试主名", alternateTitle: "测试副名" });
  tickPlanCenter(x.studio);
  const result = x.center.list().items.find(row => row.id === item.id).material;
  assert.equal(result?.title, "测试主名");
  assert.equal(result?.alternateTitle, "测试副名");
  assert.equal(result?.lyrics, null);
});

for (const field of ["description", "analysis"]) {
  for (const onlyNames of [true, false]) {
    test(`AI writing reads only the checked style field ${field} for ${onlyNames ? "title" : "lyrics"}`, t => {
      const x = fixture(t, { archive: false });
      const { run } = qishuiFixture(x, true, "instrumental", undefined, {}, defaults =>
        saveQishuiStyle(x.repo, { ...defaults, name: "测试风格", promptTemplateId: null, lyricStyleId: "粤语流行·46-60岁" }),
        false, undefined, { lyricStyleFields: [field], ...(onlyNames && { titleOnly: { source: "style" } }) });
      tickPlanCenter(x.studio);
      const [{ id }] = x.lyrics.ready();
      const request = x.lyrics.claim(id);
      const saved = x.repo.get("lyricJobs", id);
      const input = request.messages.at(-1).content;
      assert.equal(request.phase, onlyNames ? "title" : "generate");
      assert.equal(input.includes("【风格描述词】") || input.includes("【风格描述】"), field === "description");
      assert.equal(input.includes("【歌词分析】"), field === "analysis");
      assert.ok(input.includes(saved.template));
      assert.match(saved.styleReferenceId, /^[a-f0-9]{64}$/u);
      assert.notEqual(saved.template, run.snapshot.workflow.qishuiStudioSnapshot.prompt.content);
    });
  }
}

test("Tianyin refuses oversized style prompts without submitting partial files", t => {
  const x = fixture(t, { archive: false });
  const accountId = x.repo.save("accounts", { id: randomUUID(), provider: "netease_tianyin", name: "天音账号" }).id;
  const writer = new TianyinLyrics(x.repo);
  x.studio.tianyinLyricsService = () => writer;
  const nodes = ["tianyin_lyrics", "music:qishui_studio"];
  const { run } = qishuiFixture(x, true, "vocal", undefined, {}, defaults =>
    saveQishuiStyle(x.repo, { ...defaults, name: "风格测试", promptTemplateId: null, lyricStyleId: "粤语流行·46-60岁" }),
    false, undefined, {
      graph: { nodes, edges: [{ from: nodes[0], to: nodes[1] }] },
      tianyinLyrics: { accountId, writer: "云疏月", prompt: "测".repeat(3000), promptSource: { kind: "style" } },
    });
  const item = x.center.list().items.find(row => row.runId === run.id);
  tickPlanCenter(x.studio);
  assert.equal(writer.ready().length, 0);
  assert.equal(x.lyrics.ready().length, 0);
  assert.equal(new CenterStore(x.repo).stagesForRunItem(run.id, item.id)[0].reason, "LYRIC_STYLE_PROMPT_TOO_LONG");
});

for (const keys of [["description"], ["analysis"], ["description", "analysis"]]) {
  test("Tianyin reads only the selected reference files: " + keys.join("+"), t => {
    const x = fixture(t, { archive: false });
    const category = "粤语流行·46-60岁";
    const accountId = x.repo.save("accounts", { id: randomUUID(), provider: "netease_tianyin", name: "测试天音" }).id;
    const writer = new TianyinLyrics(x.repo);
    x.studio.tianyinLyricsService = () => writer;
    const nodes = ["tianyin_lyrics", "music:qishui_studio"];
    const { run } = qishuiFixture(x, true, "vocal", undefined, {}, defaults =>
      saveQishuiStyle(x.repo, { ...defaults, name: "天音风格", promptTemplateId: null, lyricStyleId: category }),
      false, undefined, { graph: { nodes, edges: [{ from: nodes[0], to: nodes[1] }] },
        tianyinLyrics: { accountId, writer: "云疏月", prompt: "文案标记", promptSource: {
          kind: "style", description: keys.includes("description"), analysis: keys.includes("analysis"),
        } } });
    tickPlanCenter(x.studio);
    const [{ requestId }] = writer.ready();
    const task = writer.next(requestId);
    const [item] = new CenterStore(x.repo).all("item", { field: "runId", values: [run.id] });
    const [attempt] = new CenterStore(x.repo).stagesForRunItem(run.id, item.id);
    assert.equal(task.owner.runId, run.id);
    assert.equal(task.owner.attemptId, attempt.id);
    const referenceId = attempt.result.styleReferenceId;
    assert.ok(referenceId);
    const pair = compiled.exports.drawStyleContext(x.repo, category, { referenceId, description: true, analysis: true });
    const [description, analysis] = pair.content.split("\n\n【歌词分析】\n");
    assert.ok(description && analysis);
    const expected = ["文案标记", keys.includes("description") && description,
      keys.includes("analysis") && "【歌词分析】\n" + analysis].filter(Boolean).join("\n\n");
    assert.equal(task.prompt, expected);
    assert.deepEqual(x.lyrics.ready(), []);
  });
}

for (const direction of ["before", "after"]) {
  test("Tianyin and title-only AI preserve both names and the writer output " + direction, t => {
    const x = fixture(t, { archive: false });
    const accountId = x.repo.save("accounts", { id: randomUUID(), provider: "netease_tianyin", name: "测试账号" }).id;
    const writer = new TianyinLyrics(x.repo);
    x.studio.tianyinLyricsService = () => writer;
    const before = direction === "before";
    const nodes = [...(before ? ["lyrics", "tianyin_lyrics"] : ["tianyin_lyrics", "lyrics"]), "music:qishui_studio"];
    const graph = { nodes, edges: nodes.slice(1).map((to, i) => ({ from: nodes[i], to })) };
    const category = "粤语流行·46-60岁";
    const { run, action } = qishuiFixture(x, true, "vocal", undefined, before ? {
      writingMode: "ai", styleFields: ["analysis"],
      aiSong: { modelCategory: "auto", inspiration: "文案", materials: { referenceImages: [], characters: [], scenes: [] } },
      aiInputs: { titleA: "title", titleB: "alternateTitle", inspiration: ["lyrics"] },
    } : {}, defaults =>
      saveQishuiStyle(x.repo, { ...defaults, name: "测试模板", promptTemplateId: null, lyricStyleId: category }),
      false, undefined, {
        graph, titleOnly: { source: before ? "style" : "upstream" },
        tianyinLyrics: { accountId, writer: "云疏月", prompt: "测试文案", promptSource: {
          kind: "style", description: true, analysis: before,
        } },
      });
    const item = x.center.list().items.find(row => row.runId === run.id);
    const names = { title: "测试甲名", alternateTitle: "测试乙名" };
    const answer = "上游返回样本标记";
    const namePair = () => {
      const [{ id }] = x.lyrics.ready();
      const request = x.lyrics.claim(id);
      assert.equal(request.phase, "title");
      const input = request.messages.at(-1).content;
      assert.ok(input.includes(before ? "【歌词分析】" : answer));
      assert.ok(!input.includes("生成歌词和两首歌名"));
      recordLyricReply(x.lyrics, request, names);
      assert.equal(x.lyrics.read(id).state, "complete");
      return input;
    };
    tickPlanCenter(x.studio);
    const context = before ? namePair() : "";
    if (before) tickPlanCenter(x.studio);
    const [{ requestId }] = writer.ready();
    const task = writer.next(requestId);
    assert.ok(task.prompt.startsWith("测试文案\n\n【风格描述】"));
    assert.equal(task.prompt.includes("【歌词分析】"), before);
    assert.ok(task.prompt.length <= 3000);
    if (before) assert.ok(context.includes(task.prompt.slice("测试文案\n\n".length)));
    writer.answer(requestId, answer, task.turnId, "上游原名");
    tickPlanCenter(x.studio);
    if (!before) {
      tickPlanCenter(x.studio);
      assert.equal(writer.ready().length, 0);
      assert.equal(x.lyrics.ready().length, 1);
      namePair();
      tickPlanCenter(x.studio);
    }
    const saved = x.center.list().items.find(row => row.id === item.id).material;
    assert.equal(saved?.title, names.title);
    assert.equal(saved?.alternateTitle, names.alternateTitle);
    assert.equal(saved?.lyrics, answer);
    assert.equal(saved?.tianyinTitle, "上游原名");
    assert.ok(saved?.styleReferenceId);
    if (before) {
      const [task] = action("Jobs");
      assert.ok(task.input.aiSong.inspiration.includes("【歌词分析】"));
      assert.ok(task.input.aiSong.inspiration.includes(answer));
      const stored = new CenterStore(x.repo).get("item", item.id);
      assert.equal(stored.qishuiStyleReference.referenceId, saved.styleReferenceId);
    }
    if (!before) assert.equal(x.center.next({ runId: run.id, itemId: item.id }).stage, "music_submit");
  });
}

for (const source of ["legacy", "engine", "linked-engine", "upstream", "custom", "category"]) {
  test(`Tianyin resolves the ${source} prompt before advancing to Qishui`, t => {
    const x = fixture(t, { archive: false });
    const accountId = x.repo.save("accounts", { id: randomUUID(), provider: "netease_tianyin", name: "天音测试账号" }).id;
    const tianyin = new TianyinLyrics(x.repo);
    x.studio.tianyinLyricsService = () => tianyin;
    const fromUpstream = source === "upstream";
    const linked = fromUpstream || source === "linked-engine";
    const useEngine = source === "engine" || source === "linked-engine";
    const graph = {
      nodes: [...(linked ? ["lyrics"] : []), "tianyin_lyrics", "music:qishui_studio"],
      edges: [...(linked ? [{ from: "lyrics", to: "tianyin_lyrics" }] : []),
        { from: "tianyin_lyrics", to: "music:qishui_studio" }],
    };
    const promptSource = fromUpstream ? { kind: source, field: "style" } : { kind: source === "category" || useEngine ? "engine" : source };
    const style = source === "category" ? defaults => saveQishuiStyle(x.repo, {
      ...defaults, name: "天音分类", promptTemplateId: null, lyricStyleId: "粤语流行·46-60岁",
    }) : undefined;
    const { run, action } = qishuiFixture(x, true, "instrumental", undefined, {}, style, false, undefined, {
      graph, tianyinLyrics: { accountId, writer: "云疏月",
        prompt: fromUpstream || useEngine ? "" : "自定义测试文案",
        ...(source !== "legacy" ? { promptSource } : {}) },
    });
    const item = x.center.list().items.find(row => row.runId === run.id);
    tickPlanCenter(x.studio);
    assert.deepEqual(action("Jobs"), []);
    if (fromUpstream) {
      assert.equal(tianyin.ready().length, 0);
      const [{ id }] = x.lyrics.ready();
      tickPlanCenter(x.studio);
      assert.deepEqual(x.lyrics.ready().map(job => job.id), [id]);
      recordLyricReply(x.lyrics, x.lyrics.claim(id), { style: ["不是字符串"] });
      tickPlanCenter(x.studio);
      const [retrying] = new CenterStore(x.repo).stagesForRunItem(run.id, item.id);
      assert.equal(retrying.reason, "LYRIC_FORMAT_RETRYING");
      assert.deepEqual(retrying.result.lyricFormatIssue, { reason: "LYRIC_FORMAT_STYLE_REQUIRED", retries: 0 });
      assert.equal(tianyin.ready().length, 0);
      recordLyricReply(x.lyrics, x.lyrics.claim(id), { style: "本轮上游返回的曲风" });
      recordLyricReply(x.lyrics, x.lyrics.claim(id), { title: "测试歌名甲", alternateTitle: "测试歌名乙" });
      tickPlanCenter(x.studio);
    } else assert.equal(x.lyrics.ready().length, 0);
    const [{ requestId }] = tianyin.ready();
    const job = tianyin.next(requestId);
    assert.equal(job.accountId, accountId);
    if (source === "category") {
      assert.ok(job.prompt.includes("【风格描述词】") && job.prompt.includes("【歌词分析】"));
      assert.ok(job.prompt.length <= 3000);
    } else assert.equal(job.prompt, useEngine ? "舒缓合成器与留白"
      : fromUpstream ? "本轮上游返回的曲风" : "自定义测试文案");
    assert.equal(x.center.next({ runId: run.id, itemId: item.id }).stage, "lyric_write");
    tianyin.answer(requestId, "这是网易天音返回的测试歌词", job.turnId, "问归途");
    tickPlanCenter(x.studio);
    assert.equal(x.center.next({ runId: run.id, itemId: item.id }).stage, "music_submit");
    assert.equal(x.center.list().items.find(row => row.id === item.id).material.title, "问归途");
  });
}

test("Qishui plans with old authorization settings can start without edits", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { plan, run, action } = qishuiFixture(x);
  assert.equal(x.rpc("preview", { id: plan.id }).summary.routeIssue, undefined);
  assert.ok(action("Jobs").some(job => job.runId === run.id));
  const legacyPlan = x.rpc("save", { expectedRevision: null, plan: {
    ...plan, id: randomUUID(), workflow: { ...plan.workflow,
      qishuiStudio: { ...plan.workflow.qishuiStudio, autoAuthorize: false } },
  } });
  assert.equal(x.rpc("preview", { id: legacyPlan.id }).summary.routeIssue, undefined);
  const legacyRun = x.rpc("run", { ...x.startInput(legacyPlan), confirmGeneration: true });
  assert.ok(action("Jobs").some(job => job.runId === legacyRun.id));
});

for (const [failure, reason] of [["cutoff", "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE"],
  ["work info failure", "QISHUI_RELEASE_WORK_INFO_FAILED"]])
test(`Qishui release ${failure} reruns the canvas at most three times with fresh request IDs`, t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x);
  const [completed] = action("Jobs");
  action("Record", { runId: run.id, status: { requestId: completed.input.requestId,
    state: "completed", step: "classic-instrumental-ready", title: "已完成的作品" } });
  const requests = new Set([completed.input.requestId]);
  for (let ordinal = 1; ordinal <= 4; ordinal++) {
    const [job] = action("Jobs");
    assert.equal(job?.runId, run.id);
    assert.equal(requests.has(job.input.requestId), false);
    requests.add(job.input.requestId);
    action("Record", { runId: run.id, status: { requestId: job.input.requestId,
      state: "failed", step: "opening-release", reason } });
    const detail = x.rpc("runDetail", { runId: run.id });
    assert.equal(detail.stageAttempts.filter(attempt => attempt.stage === "music_submit").length, ordinal + 1);
  }
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.equal(detail.run.state, "failed");
  assert.deepEqual(detail.items.map(item => item.state), ["completed", "failed"]);
  assert.deepEqual(action("Jobs"), []);
});

for (const [failure, state, step, reason] of [
  ["release cutoff", "failed", "waiting-authorization", "QISHUI_RELEASE_AUDIO_CUTOFF_RETRYABLE"],
  ["confirmed generation timeout", "unknown", "rechecking-generation-timeout", "QISHUI_GENERATION_RETRYABLE_TIMEOUT"],
  ["release work info failure", "failed", "opening-release", "QISHUI_RELEASE_WORK_INFO_FAILED"],
]) test(`Qishui ${failure} restarts a lyric-linked canvas from lyric writing`, t => {
  const x = fixture(t, { archive: false });
  const { run, action } = qishuiFixture(x, true);
  tickPlanCenter(x.studio);
  finishQishuiLyrics(x, "");
  const [job] = action("Jobs");
  action("Record", { runId: run.id, status: { requestId: job.input.requestId, state, step, reason } });
  assert.deepEqual(action("Jobs"), []);
  const next = x.center.next({ runId: run.id });
  assert.equal(next?.stage, "lyric_write");
  assert.equal(next.state, "ready");
  finishQishuiLyrics(x, "", undefined, undefined, { title: "清晨的山影", alternateTitle: "远山之外" });
  const [retried] = action("Jobs");
  assert.equal(retried.runId, run.id);
  assert.notEqual(retried.input.requestId, job.input.requestId);
  assert.equal(x.rpc("runDetail", { runId: run.id }).stageAttempts.filter(attempt => attempt.stage === "lyric_write").length, 2);
});

test("Qishui confirmed generation timeout caps direct canvas replay at three and keeps the original receipts", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x);
  const [completed] = action("Jobs");
  action("Record", { runId: run.id, status: { requestId: completed.input.requestId,
    state: "completed", step: "classic-instrumental-ready", title: "已完成的作品" } });
  const requests = new Set([completed.input.requestId]);
  for (let ordinal = 1; ordinal <= 4; ordinal++) {
    const [job] = action("Jobs");
    assert.equal(job.runId, run.id);
    assert.equal(requests.has(job.input.requestId), false);
    requests.add(job.input.requestId);
    action("Record", { runId: run.id, status: { requestId: job.input.requestId,
      state: "unknown", step: "rechecking-generation-timeout", reason: "QISHUI_GENERATION_RETRYABLE_TIMEOUT" } });
  }
  assert.deepEqual(action("Jobs"), []);
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.equal(detail.run.state, "failed");
  assert.deepEqual(detail.items.map(item => item.state), ["completed", "unknown"]);
  assert.deepEqual(detail.stageAttempts.map(attempt => attempt.externalTaskId), [...requests]);
  assert.deepEqual(detail.stageAttempts.map(attempt => attempt.state), ["succeeded", "unknown", "unknown", "unknown", "unknown"]);
});

test("Qishui named styles preserve the account default and freeze selected settings for an active run", t => {
  const x = fixture(t, { configure: false, archive: false });
  const distinctPrompt = { id: randomUUID(), name: "夜间提示词", revision: 1, content: "合成器低音与安静的夜色" };
  x.repo.save("promptTemplates", distinctPrompt);
  let savedStyle;
  const { plan, settings, action } = qishuiFixture(x, false, "instrumental", undefined, {}, defaults => {
    assert.equal(listQishuiStyles(x.repo, defaults.accountId)[0].name, "汽水音乐提示词");
    savedStyle = saveQishuiStyle(x.repo, { ...defaults, name: "夜间风格", region: "china", promptTemplateId: distinctPrompt.id });
    assert.deepEqual(listQishuiStyles(x.repo, defaults.accountId).map(row => row.name), ["汽水音乐提示词", "夜间风格"]);
    return savedStyle;
  });
  saveQishuiStyle(x.repo, { ...settings, templateId: savedStyle.id, name: "夜间风格", region: "global" });
  assert.equal(listQishuiStyles(x.repo, settings.accountId)[0].settings.region, "mainland");
  const [job] = action("Jobs");
  assert.equal(job.settings.promptTemplateId, distinctPrompt.id);
  assert.equal(job.settings.region, "china");
  const accountId = randomUUID();
  x.repo.save("accounts", { id: accountId, provider: "qishui", name: "另一个汽水账号" });
  assert.throws(() => saveQishuiStyle(x.repo, { ...settings, accountId, templateId: savedStyle.id, name: "其他模版" }), /QISHUI_STYLE_REQUIRED/);
  assert.equal(saveQishuiStyle(x.repo, { ...settings, accountId, name: "其他模版" }).isDefault, true);
  assert.deepEqual(listQishuiStyles(x.repo, accountId).map(row => row.name), ["其他模版"]);
  const saveForOtherAccount = selection => x.rpc("save", { expectedRevision: null, plan: { ...plan, id: randomUUID(),
    workflow: { ...plan.workflow, accountId, qishuiStudioSnapshot: undefined,
      qishuiStudio: { ...plan.workflow.qishuiStudio, styleTemplateId: undefined, ...selection } },
  } });
  assert.throws(() => saveForOtherAccount({ styleTemplateId: savedStyle.id }), /QISHUI_STYLE_REQUIRED/);
  assert.throws(() => saveForOtherAccount({ promptTemplateId: distinctPrompt.id }), /QISHUI_STYLE_REQUIRED/);
  const legacy = { ...plan, id: randomUUID(), workflow: { ...plan.workflow, accountId, qishuiStudioSnapshot: undefined,
    qishuiStudio: { ...plan.workflow.qishuiStudio, styleTemplateId: undefined, promptTemplateId: distinctPrompt.id } } };
  new CenterStore(x.repo).put("plan", legacy);
  assert.equal(x.rpc("preview", { id: legacy.id }).summary.routeIssue, "QISHUI_STYLE_REQUIRED");
});

function recordLyricReply(service, request, content) {
  return service.record({ id: request.jobId, operationId: request.operationId, result: {
    operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
    providerRequestId: "fixture-" + request.operationId, providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 18, completionTokens: 18, cachedTokens: 0 },
    content: JSON.stringify(content),
    status: "complete", reason: null,
  } });
}

function finishQishuiLyrics(x, lyrics, prompt = "舒缓合成器与留白", optimizedLyrics = lyrics,
  names = { title: "晨雾微光", alternateTitle: "远处空庭" }, inspectDraftRequest = () => {}) {
  tickPlanCenter(x.studio);
  const { id } = x.lyrics.ready()[0];
  const request = x.lyrics.claim(id);
  assert.ok(request.messages[1].content.startsWith(prompt));
  inspectDraftRequest(request);
  const drafted = recordLyricReply(x.lyrics, request, { style: "柔和的合成器",
    ...(lyrics ? { language: "中文", lyrics } : {}) });
  assert.equal(drafted.phase, lyrics ? "score" : "title");
  tickPlanCenter(x.studio);
  const [stage] = x.center.list().stageAttempts.filter(attempt => attempt.stage === "lyric_write" && attempt.externalTaskId === id);
  assert.equal(stage.reason, lyrics ? "LYRIC_OPTIMIZING_AND_SCORING" : "LYRIC_GENERATING_TITLES");
  if (lyrics) {
    const review = x.lyrics.claim(id);
    assert.ok(review.messages[1].content.includes(lyrics));
    const reviewed = recordLyricReply(x.lyrics, review, { analysis: "调整断句", lyrics: optimizedLyrics, score: 67 });
    assert.equal(reviewed.phase, "title");
  }
  const naming = x.lyrics.claim(id);
  if (lyrics) assert.ok(naming.messages[1].content.includes(optimizedLyrics));
  else assert.doesNotMatch(naming.messages[1].content, /优化后的歌词/u);
  const result = recordLyricReply(x.lyrics, naming, names);
  assert.equal(result.state, "complete");
  tickPlanCenter(x.studio);
  return result;
}

test("Qishui Studio plan retries polling with one request and advances only after review receipt", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, settings, action } = qishuiFixture(x);
  saveQishuiStudioSettings(x.repo, { ...settings, region: "global" });
  const [first] = action("Jobs");
  assert.equal(first.settings.region, "mainland");
  assert.equal(first.input.inspiration, "雨后的街巷");
  assert.deepEqual(action("Jobs"), [first]);
  const status = { requestId: first.input.requestId, step: "reviewing-authorization", state: "authorization", terms: "fixture terms" };
  action("Record", { runId: run.id, status });
  const pending = x.rpc("runDetail", { runId: run.id });
  assert.equal(pending.stageAttempts[0].reason, "QISHUI_STUDIO_AUTHORIZATION_REQUIRED");
  assert.equal(JSON.stringify(pending).includes("fixture terms"), false);
  assert.deepEqual(action("Jobs"), [first]);
  action("Record", { runId: run.id, status: { ...status, state: "completed", step: "in-review", title: "雨后街巷" } });
  const [second] = action("Jobs");
  assert.notEqual(second.input.requestId, first.input.requestId);
  x.rpc("stop", { runId: run.id });
  assert.equal(action("Check", { runId: run.id, requestId: second.input.requestId }), false);
  assert.deepEqual(action("Jobs"), []);
});

test("Qishui AI conversation URL reaches the connected publication node for each item", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x, false, "instrumental", undefined, {
    writingMode: "ai", titleA: "第一首", titleB: "第二首", aiSong: { modelCategory: "music", model: "Sodance v3.0", inspiration: "原创旋律", materials: { referenceImages: [], characters: [], scenes: [] } },
  }, undefined, true);
  const urls = ["https://music.douyin.com/studio/agent?session_id=first",
    "https://music.douyin.com/studio/agent?session_id=second"];
  for (const [index, conversationUrl] of urls.entries()) {
    const [job] = action("Jobs");
    assert.deepEqual(job.releaseSource, { field: "conversationUrl" });
    const title = "成品" + (index + 1);
    const status = { requestId: job.input.requestId, step: "ai-conversation-ready", state: "completed", title, conversationUrl };
    action("Record", { runId: run.id, status });
    action("Record", { runId: run.id, status });
  }
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.deepEqual(detail.stageAttempts.map(attempt => attempt.result?.conversationUrl).sort(), urls);
  const publication = readWorkflowPublication(x.repo, run.id);
  assert.equal(publication.state, "action_required");
  assert.equal(publication.detail, "WORKFLOW_QISHUI_CONVERSATION_READY");
  assert.deepEqual(publication.qishuiConversations.map(entry => entry.conversationUrl), urls);
  assert.equal(new Set(publication.qishuiConversations.map(entry => entry.itemId)).size, 2);
  assert.deepEqual(publication.qishui, []);
});

for (const [step, failure] of [
  ["opening-release", "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED"],
  ["opening-release", "QISHUI_RELEASE_ENTRY_UNAVAILABLE"],
  ["opening-release", "QISHUI_RELEASE_ENTRY_LOADING_TIMEOUT"],
  ["ai-locating-release-song", "QISHUI_AI_CANDIDATE_IDENTITY_CHANGED"],
  ["ai-waiting-release-detail", "QISHUI_AI_DETAIL_RELEASE_UNAVAILABLE"],
]) test(`Qishui AI keeps the conversation visible and resumes the original song after ${step}: ${failure}`, t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x, false, "instrumental", undefined, {
    writingMode: "ai", titleA: "第一首", titleB: "第二首", aiSong: { modelCategory: "auto", inspiration: "原创旋律",
      materials: { referenceImages: [], characters: [], scenes: [] } },
  }, undefined, true);
  const [{ input, settings }] = action("Jobs");
  const { requestId, accountId, publication } = input;
  const conversationUrl = "https://music.douyin.com/studio/agent?enter_from=astra_home_page_new&session_id=pure";
  const checkpoint = { requestId, accountId, publication, promptTemplateId: settings.promptTemplateId, at: new Date().toISOString() };
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "generating" });
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "conversation-ready", title: "生成甲",
    alternateTitle: "生成甲", aiCandidateDurations: ["3:23", "3:24"], candidateId: "0_123456", conversationUrl });
  const opening = { requestId, state: "running", step };
  action("Record", { runId: run.id, status: opening });
  const readAttempt = () => x.rpc("runDetail", { runId: run.id }).stageAttempts.find(attempt => attempt.stage === "music_submit");
  assert.equal(readAttempt().state, "waiting");
  assert.equal(readAttempt().result.conversationUrl, conversationUrl);
  assert.match(planStageStatus(readAttempt().state, readAttempt().reason), /核对本轮候选|发行全曲|全曲发行/u);

  action("Record", { runId: run.id, status: { ...opening, conversationUrl } });
  action("Record", { runId: run.id, status: { ...opening, state: "failed", reason: failure } });
  const persisted = new CenterStore(x.repo).get("stage", readAttempt().id);
  assert.equal(persisted.state, "failed");
  assert.equal(persisted.result.conversationUrl, conversationUrl);

  const resumed = x.rpc("retry", { attemptId: persisted.id });
  assert.equal(resumed.id, persisted.id);
  assert.equal(resumed.externalTaskId, requestId);
  const [retry] = action("Jobs");
  assert.equal(retry.retryOriginalRelease, true);
  assert.equal(retry.input.requestId, requestId);
  assert.equal(retry.resume?.conversationUrl, conversationUrl);
  assert.deepEqual(retry.resume?.aiCandidateDurations, ["3:23", "3:24"]);
  assert.equal(retry.resume?.candidateId, "0_123456");
  action("Record", { runId: run.id, status: opening });
  const [checking] = action("Jobs");
  assert.equal(checking.retryOriginalRelease, undefined);
});

test("Qishui publication reads a legacy link even when the saved publication mode differs from generation", t => {
  const x = fixture(t, { configure: false, archive: false });
  const link = { nodeId: "music:qishui_studio", field: "conversationUrl" };
  const { plan, action } = qishuiFixture(x, false, "vocal", undefined, { writingMode: "classic" }, undefined, true,
    { writingMode: "ai", link });
  assert.deepEqual(plan.workflow.qishuiRelease, { link });
  const [job] = action("Jobs");
  assert.equal(job.input.writingMode, "classic");
  assert.deepEqual(job.releaseSource, { field: "conversationUrl" });
});

test("Qishui publication passes the selected upstream lyrics for the same plan item", t => {
  const x = fixture(t, { archive: false });
  const { action } = qishuiFixture(x, true, "vocal", undefined, {}, undefined, true,
    { lyrics: { nodeId: "lyrics", field: "lyrics" } });
  const lyrics = "归来已是春\n灯火等归人";
  finishQishuiLyrics(x, lyrics);
  const [job] = action("Jobs");
  assert.equal(job.releaseLyrics, lyrics);
  assert.deepEqual(job.releaseSource, { field: "projectUrl" });
  const at = new Date().toISOString();
  const projectUrl = "https://music.douyin.com/studio/agent?locate_type=music_project&session_id=fixture&locate_payload=" +
    encodeURIComponent('{"project_id":"7718520900253223720"}');
  const checkpoint = { accountId: job.input.accountId, requestId: job.input.requestId,
    promptTemplateId: null, candidateId: "0_1234", title: "历史工程", at };
  for (const phase of ["generating", "exporting", "exported", "releasing"])
    recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase, ...(["exported", "releasing"].includes(phase) && { projectUrl }) });
  const [historical] = listQishuiReleaseFailures(x.repo, [{ requestId: job.input.requestId, at,
    step: "generating-release-cover", reason: "QISHUI_RELEASE_COVER_ENTRY_UNAVAILABLE" }]);
  assert.equal(historical.releaseLyrics, lyrics);

  const invalid = fixture(t, { configure: false, archive: false });
  assert.throws(() => qishuiFixture(invalid, false, "instrumental", undefined, {}, undefined, true,
    { lyrics: { nodeId: "lyrics", field: "lyrics" } }), /QISHUI_RELEASE_SOURCE_INVALID/u);
});

test("Qishui stores the editor navigation in the checkpoint and the plan result", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x, false, "vocal", undefined, {}, undefined, true);
  const [{ input, releaseSource }] = action("Jobs");
  assert.deepEqual(releaseSource, { field: "projectUrl" });
  const projectUrl = "https://music.douyin.com/studio/agent?locate_type=music_project&session_id=fixture&locate_payload=" +
    encodeURIComponent(JSON.stringify({ v: 1, project_id: "7718520900253223720", request_id: "music-editor-fixture" }));
  const checkpoint = { accountId: input.accountId, requestId: input.requestId, candidateId: "0_1234", title: "工程",
    publication: { platform: "qishui" }, promptTemplateId: null, at: new Date().toISOString() };
  assert.deepEqual(qishuiStudioLinkedProjectIds(x.repo, input.accountId), []);
  for (const phase of ["generating", "exporting", "exported"]) {
    recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase, ...(phase === "exported" && { projectUrl }) });
  }
  assert.deepEqual(qishuiStudioLinkedProjectIds(x.repo, input.accountId), ["7718520900253223720"]);
  const status = readQishuiStudioRun(x.repo, input.accountId, input.requestId);
  assert.equal(status.projectUrl, projectUrl);
  const [resume] = action("Jobs");
  assert.equal(resume.input.requestId, input.requestId);
  assert.equal(resume.resume.projectUrl, projectUrl);
  action("Record", { runId: run.id, status });
  assert.equal(listQishuiStudioGeneratedCandidates(x.repo, input.accountId)[0].projectUrl, projectUrl);
  assert.throws(() => recordQishuiStudioCheckpoint(x.repo, {
    ...checkpoint, phase: "releasing", projectUrl: projectUrl.replace("session_id=fixture", "session_id=other"),
  }), /QISHUI_STUDIO_CHECKPOINT_CHANGED/u);
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "releasing", projectUrl });
  const releaseUrl = "https://music.douyin.com/console/complete-publish-astra?issuedId=7718521611351034624";
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "releasing", projectUrl, releaseUrl });
  assert.equal(readQishuiStudioRun(x.repo, input.accountId, input.requestId).releaseUrl, releaseUrl);
  assert.throws(() => recordQishuiStudioCheckpoint(x.repo, {
    ...checkpoint, phase: "releasing", projectUrl, releaseUrl: releaseUrl + "0",
  }), /QISHUI_STUDIO_CHECKPOINT_CHANGED/u);
  assert.deepEqual(listQishuiStudioGeneratedCandidates(x.repo, input.accountId), []);
  assert.deepEqual(qishuiStudioLinkedProjectIds(x.repo, input.accountId), ["7718520900253223720"]);
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.equal(detail.stageAttempts[0].result.projectUrl, projectUrl);
});

test("Qishui classic instrumental plans hand off a persisted candidate without an editor URL", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { action } = qishuiFixture(x, false, "instrumental", undefined, {}, undefined, true);
  const [{ input, releaseSource }] = action("Jobs");
  assert.deepEqual(releaseSource, { field: "candidateId" });
  const checkpoint = { accountId: input.accountId, requestId: input.requestId, candidateId: "0_1234", title: "本次第一首",
    publication: { platform: "qishui" }, promptTemplateId: null, at: new Date().toISOString() };
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "generating" });
  recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "classic-instrumental-ready" });
  const handoff = readQishuiStudioRun(x.repo, input.accountId, input.requestId);
  assert.equal(handoff.state, "completed");
  assert.equal(handoff.step, "classic-instrumental-ready");
  assert.equal(handoff.candidateId, checkpoint.candidateId);
  assert.equal(handoff.projectUrl, undefined);
  assert.throws(() => recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase: "releasing", candidateId: "0_1235" }),
    /QISHUI_STUDIO_CHECKPOINT_CHANGED/u);
  for (const phase of ["releasing", "submitting", "reviewing"]) recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase });
  assert.equal(readQishuiStudioRun(x.repo, input.accountId, input.requestId).step, "in-review");
});

test("Qishui manual project attempts preserve failure parameters and guard prior submissions", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { action } = qishuiFixture(x, false, "instrumental", undefined, {}, undefined, true);
  const [{ input }] = action("Jobs");
  const { accountId } = input;
  const projectUrl = "https://music.douyin.com/studio/agent?locate_type=music_project&session_id=fixture&locate_payload=" +
    encodeURIComponent('{"project_id":"7718520900253223720"}');
  const checkpoint = { accountId, requestId: input.requestId, title: "工程", projectUrl,
    publication: { platform: "qishui" }, promptTemplateId: null, at: new Date().toISOString(), manualProject: true };
  const record = (phase, fields = {}) => recordQishuiStudioCheckpoint(x.repo, { ...checkpoint, phase, ...fields });
  record("exported");
  assert.equal(readQishuiStudioRun(x.repo, accountId).projectUrl, projectUrl);
  record("releasing");
  const failure = { accountId, requestId: checkpoint.requestId, publicationAccountId: accountId, writingMode: "ai",
    projectUrl, releaseLyrics: "第一行\n第二行", title: checkpoint.title, at: checkpoint.at,
    step: "opening-release", reason: "QISHUI_RELEASE_COVER_ENTRY_UNAVAILABLE" };
  const screenshot = { requestId: checkpoint.requestId, at: checkpoint.at, step: failure.step, reason: failure.reason };
  assert.equal(listQishuiReleaseFailures(x.repo, [screenshot])[0].projectUrl, projectUrl);
  recordQishuiReleaseFailure(x.repo, failure);
  assert.deepEqual(listQishuiReleaseFailures(x.repo, [screenshot]), [failure]);
  const secondId = randomUUID();
  record("exported", { requestId: secondId });
  record("releasing", { requestId: secondId });
  record("submitting");
  assert.throws(() => record("submitting", { requestId: secondId }), /QISHUI_PROJECT_ALREADY_SUBMITTED/u);
  record("reviewing");
  assert.throws(() => record("exported", { requestId: randomUUID(),
    projectUrl: projectUrl.replace("session_id=fixture", "session_id=other") }), /QISHUI_PROJECT_ALREADY_SUBMITTED/u);
});

test("Qishui release receipt timeout is a publication check, never a new generation request", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x, false, "instrumental", undefined, {}, undefined, true);
  const [{ input }] = action("Jobs");
  const reason = "QISHUI_RELEASE_RECEIPT_UNKNOWN";
  action("Record", { runId: run.id, status: { requestId: input.requestId, state: "unknown",
    step: "waiting-review", reason, title: "本次候选" } });
  const attempt = x.rpc("runDetail", { runId: run.id }).stageAttempts[0];
  assert.equal(attempt.state, "unknown");
  assert.equal(attempt.reason, reason);
  assert.equal(planStageStatus(attempt.state, attempt.reason), "已点击发布 · 审核回执待核对");
  assert.deepEqual(action("Jobs"), []);
});

test("Qishui plan preserves the release failure alongside a cleanup warning", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x, false, "instrumental", undefined, {}, undefined, true);
  const [{ input }] = action("Jobs");
  const reason = "QISHUI_RELEASE_PAGE_UNVERIFIED";
  action("Record", { runId: run.id, status: { requestId: input.requestId, state: "unknown",
    step: "export-requesting-release-link", reason, screenshotReason: "no-page", warnings: ["QISHUI_PROJECT_CLEANUP_UNVERIFIED"] } });
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.equal(detail.stageAttempts[0].reason, reason);
  assert.equal(detail.stageAttempts[0].result.screenshotReason, "no-page");
});

test("Qishui retries an unavailable model from the completed lyrics without starting the next song", t => {
  const x = fixture(t, { archive: false });
  const { run, action } = qishuiFixture(x, true, "vocal", undefined, { model: "Sway v5.5" });
  const lyrics = "晨雾散去，我走过空庭";
  finishQishuiLyrics(x, lyrics);
  const [first] = action("Jobs");
  assert.equal(first.input.lyrics, lyrics);
  action("Record", { runId: run.id, status: { requestId: first.input.requestId,
    state: "failed", step: "filling-creation", reason: "QISHUI_STUDIO_MODEL_UNAVAILABLE" } });
  const before = x.rpc("runDetail", { runId: run.id });
  assert.equal(before.run.state, "failed");
  assert.deepEqual(before.items.map(item => item.state), ["failed", "stopped"]);
  assert.deepEqual(action("Jobs"), []);
  x.rpc("retry", { attemptId: before.stageAttempts.find(stage => stage.stage === "music_submit").id });
  const [retried] = action("Jobs");
  assert.notEqual(retried.input.requestId, first.input.requestId);
  assert.equal(retried.input.model, first.input.model);
  assert.equal(retried.input.lyrics, lyrics);
  assert.deepEqual(x.rpc("runDetail", { runId: run.id }).stageAttempts.filter(stage => stage.stage === "lyric_write"),
    before.stageAttempts.filter(stage => stage.stage === "lyric_write"));
});

test("Qishui requests page cleanup only after the last review receipt is recorded", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x);
  const [first] = action("Jobs");
  const progress = { state: "completed", step: "in-review", title: "审核中作品" };
  const firstRecord = action("Record", { runId: run.id, status: { ...progress, requestId: first.input.requestId } });
  assert.equal(firstRecord.planCompleted, false);
  const [last] = action("Jobs");
  const lastRecord = action("Record", { runId: run.id, status: { ...progress, requestId: last.input.requestId } });
  assert.equal(lastRecord.planCompleted, true);
  assert.equal(x.rpc("runDetail", { runId: run.id }).run.state, "completed");
});

function classicRenameFixture(t) {
  const x = fixture(t, { configure: false, archive: false });
  x.draft.count = 5;
  const store = new CenterStore(x.repo);
  const publication = { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() };
  x.repo.save("accounts", { id: publication.accountId, provider: "fanqie", name: "隔离归档账号" });
  x.repo.save("accountLocalArtists", { ...x.artist, id: publication.artistId, accountId: publication.accountId });
  const { run, action } = qishuiFixture(x, false, "instrumental", undefined, {
    writingMode: "classic", titleA: "旧街口的那一盏灯", titleB: "等车的人",
  });
  const ownerId = randomUUID();
  const workflow = { ...run.snapshot.workflow, qishuiStudio: { ...run.snapshot.workflow.qishuiStudio, publication } };
  store.put("run", { ...run, source: "publication_task", requestId: "publication:" + ownerId + ":" + run.planId,
    snapshot: { ...run.snapshot, workflow } });
  const [job] = action("Jobs");
  const { requestId, accountId, titleA, titleB } = job.input;
  const base = { requestId, accountId, publication, promptTemplateId: job.settings.promptTemplateId, at: x.now().toISOString() };
  recordQishuiStudioCheckpoint(x.repo, { ...base, phase: "generating" });
  const candidate = { ...base, phase: "exporting", exportVariant: "A", candidateId: "321_123", title: "旧街口", alternateTitle: titleB };
  recordQishuiStudioCheckpoint(x.repo, candidate);
  const failure = "QISHUI_EXPORT_RENAME_UNVERIFIED";
  const receipt = { requestId, state: "unknown", step: "exporting-first", reason: failure,
    title: titleA, alternateTitle: titleB, screenshotId: randomUUID() };
  const attemptId = job.attemptId, runId = run.id;
  x.center.appendStepLog({ attemptId, action: "等待", target: failure, outcome: "failed", durationMs: 25_042 });
  action("Record", { runId, status: receipt });
  const parent = { id: ownerId, state: "partial", linked: [{ id: run.id, planId: run.planId, owned: true }],
    planFailures: [{ planId: run.planId, reason: failure }] };
  const saveOwner = value => x.repo.save("settings", { id: "publication-task:run:" + ownerId, value });
  saveOwner(parent);
  const inspect = () => x.rpc("runDetail", { runId });
  const retry = () => x.rpc("retry", { attemptId });
  return { ...x, inspect, retry, store, runId, requestId, action, job, attemptId, receipt, failure, candidate, parent, saveOwner };
}

test("classic A rename needs manual approval and finishes just the original pair without reactivating stopped songs", t => {
  const { inspect, retry, runId, requestId, action, job, attemptId, repo, candidate, receipt, store, center } = classicRenameFixture(t);
  const before = inspect();
  assert.equal(before.run.state, "failed");
  assert.deepEqual(before.items.map(item => item.state), ["unknown", "stopped", "stopped", "stopped", "stopped"]);
  assert.equal(before.stageAttempts[0].result.exportCanResume, true);
  assert.deepEqual(action("Jobs"), []);
  assert.equal(retry().id, attemptId);
  const sibling = before.items[1];
  assert.equal(center.next({ runId, itemId: sibling.id })?.state, "stopped");
  assert.throws(retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);
  const [continuation] = action("Jobs");
  assert.deepEqual(continuation.input, job.input);
  assert.equal(continuation.classicRenameOnly, true);
  assert.equal(continuation.resumeClassicRename, true);
  assert.equal(continuation.resumeOriginalExport, undefined);
  assert.equal(continuation.attemptId, attemptId);
  assert.deepEqual(action("Jobs"), []);
  assert.ok(action("Check", { runId, requestId }));
  action("Record", { runId, status: { requestId, state: "running", step: "waiting-account", reason: "QISHUI_CLASSIC_RENAME_RESUME" } });
  assert.equal(action("Jobs")[0].resumeClassicRename, true);
  action("Record", { runId, status: { requestId, state: "running", step: "opening-studio" } });
  const [poll] = action("Jobs");
  assert.equal(poll.resumeClassicRename, undefined);
  assert.equal(poll.classicRenameOnly, true);
  assert.equal(poll.input.requestId, requestId);
  assert.throws(retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);
  recordQishuiStudioCheckpoint(repo, { ...candidate, exportVariant: "B" });
  recordQishuiStudioCheckpoint(repo, { ...candidate, phase: "exported" });
  action("Record", { runId, status: { requestId, state: "completed", step: "export-complete", title: receipt.title } });
  const after = inspect();
  assert.equal(after.run.state, "stopped");
  assert.deepEqual(after.items.map(item => item.state), ["completed", "stopped", "stopped", "stopped", "stopped"]);
  assert.equal(after.stageAttempts.length, 1);
  assert.equal(after.stageAttempts[0].state, "succeeded");
  assert.equal(after.stageAttempts[0].externalTaskId, requestId);
  assert.equal(after.stageAttempts[0].evidenceId, requestId);
  assert.deepEqual(action("Jobs"), []);
  assert.equal(store.all("publish").length, 0);
});

test("classic rename recovery refuses another account, B, a submission, stale ownership, missing editor proof or a stopped plan", t => {
  const { retry, store, repo, runId, attemptId, action, candidate, parent, saveOwner, inspect } = classicRenameFixture(t);
  const attempt = store.get("stage", attemptId), run = store.get("run", runId);
  const checkpointId = "qishui-studio-run:" + candidate.accountId + ":" + candidate.requestId;
  const invalid = () => {
    assert.throws(retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);
    assert.deepEqual(action("Jobs"), []);
    assert.notEqual(inspect().stageAttempts[0].result.exportCanResume, true);
  };
  for (const data of [{ exportVariant: "B" }, { exportScreenshotId: randomUUID() }, { phase: "exported" },
    { candidateId: undefined }, { accountId: randomUUID() }, { alternateTitle: candidate.title },
    { publication: { ...candidate.publication, artistId: randomUUID() } }]) {
    repo.save("settings", { id: checkpointId, value: { ...candidate, ...data } });
    invalid();
  }
  repo.save("settings", { id: checkpointId, value: candidate });
  for (const data of [{ evidenceId: "export" }, { stepLogs: [] }, { result: { ...attempt.result, step: "exporting-second" } },
    { result: { ...attempt.result, title: "不同计划" } },
    { stepLogs: [...attempt.stepLogs, { action: "点击", outcome: "started", target: "confirm-export-button", at: candidate.at }] }]) {
    store.put("stage", { ...attempt, ...data });
    invalid();
  }
  store.put("stage", attempt);
  saveOwner({ ...parent, state: "stopped" });
  invalid();
  saveOwner(parent);
  store.put("run", { ...run, stopRequested: true });
  invalid();
  store.put("run", { ...run, state: "stopped" });
  invalid();
});

test("interrupted classic rename polls the existing request after restart and cannot resume twice", t => {
  const { retry, runId, requestId, action, studio, repo, store, attemptId, receipt } = classicRenameFixture(t);
  retry();
  assert.equal(action("Jobs")[0].resumeClassicRename, true);
  const recovered = new PlanCenterService(repo);
  const [checked] = planQishuiStudioAction({ ...studio, planCenterService: () => recovered }, "qishuiStudioJobs", {});
  assert.equal(checked.input.requestId, requestId);
  assert.equal(checked.resumeClassicRename, undefined);
  assert.equal(checked.classicRenameOnly, true);
  action("Record", { runId, status: { ...receipt, state: "failed" } });
  assert.equal(store.get("stage", attemptId).state, "unknown");
  assert.throws(retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);
  assert.deepEqual(action("Jobs"), []);
});

test("classic rename rechecks a changed receipt and honors stop before an account is available", t => {
  const stale = classicRenameFixture(t);
  stale.retry();
  recordQishuiStudioCheckpoint(stale.repo, { ...stale.candidate, exportVariant: "B" });
  assert.deepEqual(stale.action("Jobs"), []);
  assert.equal(stale.store.get("stage", stale.attemptId).state, "unknown");
  assert.throws(stale.retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);

  const busy = classicRenameFixture(t);
  assert.throws(() => busy.rpc("stop", { runId: busy.runId }), /PLAN_TASK_OWNED_RUN/);
  busy.retry();
  assert.equal(busy.action("Jobs")[0].resumeClassicRename, true);
  busy.action("Record", { runId: busy.runId, status: { requestId: busy.requestId,
    state: "running", step: "waiting-account", reason: "QISHUI_CLASSIC_RENAME_RESUME" } });
  busy.rpc("stop", { runId: busy.runId });
  assert.equal(busy.store.get("run", busy.runId).state, "stopped");
  assert.deepEqual(busy.action("Jobs"), []);
  assert.throws(busy.retry, /QISHUI_EXPORT_RENAME_UNVERIFIED/);
});

test("Qishui stops later songs on an authorization error and preserves the unknown result", t => {
  const x = fixture(t, { configure: false, archive: false });
  x.draft.count = 3;
  const { plan, run, action } = qishuiFixture(x);
  const [first] = action("Jobs");
  action("Record", { runId: run.id, status: { requestId: first.input.requestId,
    state: "completed", step: "in-review", title: "已发行的第一首" } });
  const [second] = action("Jobs");
  const reason = "QISHUI_AUTHORIZATION_UNVERIFIED";
  const screenshotId = randomUUID();
  action("Record", { runId: run.id, status: { requestId: second.input.requestId,
    state: "unknown", step: "filling-release", title: "待核对的第二首", reason, screenshotId } });
  tickPlanCenter(x.studio);
  const detail = x.rpc("runDetail", { runId: run.id });
  assert.equal(detail.run.state, "failed");
  assert.equal(detail.run.reason, reason);
  assert.equal(detail.run.lastFailureReason, reason);
  assert.deepEqual(detail.items.map(item => item.state), ["completed", "unknown", "stopped"]);
  assert.equal(detail.stageAttempts.length, 2);
  const failure = detail.stageAttempts.find(attempt => attempt.externalTaskId === second.input.requestId);
  assert.equal(failure.state, "unknown");
  assert.equal(failure.result.screenshotId, screenshotId);
  assert.equal(action("Check", { runId: run.id, requestId: second.input.requestId }), false);
  assert.deepEqual(action("Jobs"), []);
  assert.throws(() => x.rpc("retry", { attemptId: failure.id }), /RECONCILE_REQUIRED/);

  const next = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  const [job] = action("Jobs");
  assert.equal(job.runId, next.id);
  assert.notEqual(job.input.requestId, second.input.requestId);
});

test("Qishui closes a previously blocked execution on restart without changing its receipt", t => {
  const x = fixture(t, { configure: false, archive: false });
  const { run, action } = qishuiFixture(x);
  action("Jobs");
  const store = new CenterStore(x.repo);
  const [attempt] = store.all("stage", { field: "runId", values: [run.id] });
  const reason = "QISHUI_AUTHORIZATION_UNVERIFIED";
  store.put("run", { ...store.get("run", run.id), state: "blocked", reason });
  const receipt = store.put("stage", { ...attempt, state: "unknown", reason, result: { step: "filling-release" } });

  const restart = new PlanCenterService(x.repo, x.center.options);
  assert.equal(store.get("run", run.id).state, "failed");
  assert.deepEqual(store.all("item", { field: "runId", values: [run.id] }).map(item => item.state), ["unknown", "stopped"]);
  assert.deepEqual(store.get("stage", attempt.id), receipt);
  assert.equal(restart.next({ runId: run.id }), null);
});

for (const songType of ["instrumental", "vocal"]) test(`Qishui Studio plan uses upstream outputs for ${songType} despite old overrides`, t => {
  const x = fixture(t, { archive: false });
  const chosenPrompt = songType === "vocal" ? {
    id: randomUUID(), name: "计划专用引擎", revision: 2, content: "笛声与夜风",
  } : undefined;
  if (chosenPrompt) x.repo.save("promptTemplates", chosenPrompt);
  const { plan, run, settings, action } = qishuiFixture(x, true, songType, undefined, {}, defaults => {
    if (chosenPrompt) return saveQishuiStyle(x.repo, { ...defaults, name: "账号夜间风格", promptTemplateId: chosenPrompt.id });
  });
  const expectedPromptId = chosenPrompt?.id ?? settings.promptTemplateId;
  assert.equal(plan.workflow.qishuiStudioSnapshot.promptTemplateId, expectedPromptId);
  if (chosenPrompt) {
    assert.equal(plan.workflow.qishuiStudio.promptTemplateId, undefined);
    assert.ok(plan.workflow.qishuiStudio.styleTemplateId);
    assert.equal(plan.workflow.qishuiStudioSnapshot.styleTemplateName, "账号夜间风格");
    assert.deepEqual(run.snapshot.workflow.qishuiStudioSnapshot.prompt, chosenPrompt);
    x.repo.save("promptTemplates", { ...chosenPrompt, revision: 3, content: "仅用于下一次执行" });
    assert.equal(x.repo.get("settings", "qishui-studio:" + settings.accountId).value.promptTemplateId, settings.promptTemplateId);
  }
  assert.deepEqual(action("Jobs"), []);
  tickPlanCenter(x.studio);
  assert.equal(x.rpc("runDetail", { runId: run.id }).stageAttempts.find(row => row.stage === "lyric_write")?.reason,
    "LYRIC_CREATING_DRAFT");
  const lyrics = songType === "vocal" ? "晨雾散去，我走过空庭" : "";
  finishQishuiLyrics(x, lyrics, chosenPrompt?.content);
  const [job] = action("Jobs");
  assert.equal(job.runId, run.id);
  assert.equal(job.input.style, "柔和的合成器");
  assert.equal(job.input.lyrics, lyrics);
  assert.equal(job.settings.promptTemplateId, expectedPromptId);
  assert.equal(job.promptEngine, chosenPrompt?.name ?? "汽水音乐提示词");
});

test("Qishui Studio plan saves selected upstream fields and freezes them for an existing execution", t => {
  const x = fixture(t, { archive: false });
  const inputs = { lyrics: "alternateTitle", style: "title" };
  const { plan, run, action } = qishuiFixture(x, true, "vocal", undefined, { inputs });
  assert.deepEqual(x.rpc("read", { id: plan.id }).workflow.qishuiStudio.inputs, inputs);
  assert.deepEqual(run.snapshot.workflow.qishuiStudio.inputs, inputs);
  const revised = { lyrics: "lyrics", style: "style" };
  const saved = x.rpc("save", { expectedRevision: plan.revision, plan: { ...plan,
    workflow: { ...plan.workflow, qishuiStudio: { ...plan.workflow.qishuiStudio, inputs: revised } },
  } });
  assert.deepEqual(saved.workflow.qishuiStudio.inputs, revised);
  finishQishuiLyrics(x, "晨雾散去，我走过空庭");
  const [job] = action("Jobs");
  assert.equal(job.runId, run.id);
  assert.equal(job.input.style, "晨雾微光");
  assert.equal(job.input.lyrics, "远处空庭");
  assert.equal(Object.hasOwn(job.input, "inputs"), false);
});

test("Qishui Studio plan preserves the selected original lyrics", t => {
  const x = fixture(t, { archive: false });
  const { action } = qishuiFixture(x, true, "vocal", undefined, { inputs: { lyrics: "lyrics", style: "alternateTitle" } });
  const lyrics = "[Verse 1 | 中阮 | 弱]\n晨雾散去，我走过空庭~\n\n（收声）";
  const optimized = lyrics.replace("散去，我走过", "散尽，我走进");
  const result = finishQishuiLyrics(x, lyrics, undefined, optimized);
  assert.equal(result.draft.review.score, 67);
  const [job] = action("Jobs");
  assert.equal(job.input.lyrics, optimized);
  assert.equal(job.input.style, "远处空庭");
});

test("Qishui Studio plan uses its selected inspiration in inspiration mode", t => {
  const x = fixture(t, { archive: false });
  const { action } = qishuiFixture(x, true, "vocal", undefined, {
    creationMode: "inspiration", inputs: { inspiration: "alternateTitle" },
  });
  const result = finishQishuiLyrics(x, "");
  assert.equal(result.draft.review, undefined);
  const [job] = action("Jobs");
  assert.equal(job.input.inspiration, "远处空庭");
  assert.equal(job.input.style, "");
  assert.equal(job.input.lyrics, "");
});

test("Qishui inspiration can explicitly use a reviewed lyric as its prompt", t => {
  const x = fixture(t, { archive: false });
  const { action } = qishuiFixture(x, true, "vocal", undefined, {
    creationMode: "inspiration", inputs: { inspiration: "lyrics" },
  });
  const original = "[主歌 | 弱]\n晨雾散去，你走过空庭~";
  const optimized = original.replace("走过", "走向");
  finishQishuiLyrics(x, original, undefined, optimized);
  const [job] = action("Jobs");
  assert.equal(job.input.inspiration, optimized);
  assert.equal(job.input.lyrics, "");
});

for (const lyrics of ["[主歌]\n晨雾散去，你走过空庭~", ""]) {
  test(`Qishui AI writing passes through returned style ${lyrics ? "and lyrics" : "without lyrics"}`, t => {
    const x = fixture(t, { archive: false });
    const { run, action } = qishuiFixture(x, true, "vocal", undefined, {
      writingMode: "ai", creationMode: "inspiration",
      aiSong: { modelCategory: "auto", inspiration: "暮色里的院落",
        materials: { referenceImages: [], characters: [], scenes: [] } },
      aiInputs: { titleA: "title", titleB: "alternateTitle", inspiration: ["style", "lyrics"] },
    }, undefined, true, { lyrics: { nodeId: "lyrics", field: "lyrics" } });
    const result = finishQishuiLyrics(x, lyrics, undefined, lyrics, undefined, request => {
      const prompt = request.messages.map(message => message.content).join("\n");
      assert.doesNotMatch(prompt, /只需要风格描述|省略歌词|省略 lyrics/u);
      assert.match(prompt, /按提示词引擎决定创作内容/u);
    });
    assert.equal(result.versions[0].lyrics, lyrics || undefined);
    const [job] = action("Jobs");
    assert.equal(job.runId, run.id);
    assert.ok(job.input.aiSong.inspiration.includes("柔和的合成器"));
    assert.equal(job.input.aiSong.inspiration.includes("【歌词】"), !!lyrics);
    if (lyrics) assert.ok(job.input.aiSong.inspiration.includes(lyrics));
    const [item] = new CenterStore(x.repo).all("item", { field: "runId", values: [run.id] });
    assert.equal(item.material.lyrics, lyrics || null);
  });
}

test("Qishui Studio plan uses its selected instrumental style and reserves room for the suffix", t => {
  const x = fixture(t, { archive: false });
  const { run, action } = qishuiFixture(x, true, "instrumental", undefined, { inputs: { style: "style" } });
  finishQishuiLyrics(x, "");
  const store = new CenterStore(x.repo);
  const [item] = store.all("item", { field: "runId", values: [run.id] });
  const longStyle = "长".repeat(1000);
  store.put("item", { ...item, material: { ...item.material, style: longStyle, musicPrompt: "旧提示词" } });
  const [job] = action("Jobs");
  assert.equal(job.input.style, longStyle.slice(0, 1000 - "\n纯音乐，无人声、无歌词。".length));
  assert.equal(job.input.lyrics, "");
});

test("Qishui Studio plan rejects explicit incomplete mappings and instrumental lyrics at save", t => {
  const x = fixture(t, { archive: false });
  assert.throws(() => qishuiFixture(x, true, "vocal", undefined, { inputs: { style: "style" } }),
    /^Error: QISHUI_STUDIO_PLAN_INPUT_INVALID$/);
  assert.throws(() => qishuiFixture(x, true, "instrumental", undefined, { inputs: { style: "lyrics" } }),
    /^Error: QISHUI_STUDIO_PLAN_INPUT_INVALID$/);
  const store = new CenterStore(x.repo);
  assert.deepEqual(store.all("plan"), []);
  assert.deepEqual(store.all("run"), []);
  assert.deepEqual(x.lyrics.ready(), []);
});

test("Qishui Studio plan reports a missing selected output without dispatching music", t => {
  const x = fixture(t, { archive: false });
  const { run, action } = qishuiFixture(x, true, "instrumental", undefined, { inputs: { style: "alternateTitle" } });
  finishQishuiLyrics(x, "");
  const store = new CenterStore(x.repo);
  const [item] = store.all("item", { field: "runId", values: [run.id] });
  store.put("item", { ...item, material: { ...item.material, alternateTitle: "" } });
  assert.deepEqual(action("Jobs"), []);
  const attempt = x.rpc("runDetail", { runId: run.id }).stageAttempts.find(stage => stage.stage === "music_submit");
  assert.equal(attempt.reason, "QISHUI_STUDIO_PLAN_INPUT_INVALID");
  assert.equal(attempt.externalTaskId, undefined);
});

test("a workflow plan accepts one hundred rounds on creation and update and schedules each round", t => {
  const x = fixture(t);
  const save = (count, expectedRevision) => x.rpc("save", { plan: { ...x.draft, count }, expectedRevision });
  const countError = error => error.issues?.some(issue => issue.path.join(".") === "plan.count");
  assert.throws(() => save(101, null), countError);
  const created = save(100, null);
  assert.equal(created.count, 100);
  const reduced = save(1, created.revision);
  assert.throws(() => save(101, reduced.revision), countError);
  const plan = save(100, reduced.revision);
  assert.equal(x.rpc("read", { id: plan.id }).count, 100);
  const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  const { items } = x.rpc("runDetail", { runId: run.id });
  assert.equal(run.snapshot.count, 100);
  assert.deepEqual(items.map(item => item.ordinal), Array.from({ length: 100 }, (_, index) => index + 1));
});

test("artist edits refresh old plan projections and new confirmed runs without rewriting the plan or its history", t => {
  const x = fixture(t, { secondSinger: { name: "原歌手乙" } });
  const plan = x.rpc("save", { plan: x.draft, expectedRevision: null });
  const oldRun = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  x.rpc("stop", { runId: oldRun.id });
  const historyBefore = x.rpc("runDetail", { runId: oldRun.id }).run;
  const stalePreview = x.startInput(plan);
  const storedBefore = new CenterStore(x.repo).get("plan", plan.id);
  const updated = updateArtist(x);

  assert.equal(x.rpc("read", { id: plan.id }).artistSnapshot.revision, updated.revision);
  assert.equal(x.rpc("dashboard", {}).find(row => row.plan.id === plan.id).plan.artistSnapshot.name, updated.name);
  const preview = x.rpc("preview", { id: plan.id });
  assert.equal(preview.planRevision, plan.revision);
  assert.equal(preview.summary.artistSnapshot.name, updated.name);
  assert.notEqual(preview.summaryHash, stalePreview.summaryHash);
  assert.throws(() => x.rpc("run", { ...stalePreview, confirmGeneration: true }), /SUMMARY_CONFLICT/);
  const taskPlans = callPublicationTasks(x.studio, "publicationTasks.list", {}).plans;
  assert.equal(taskPlans.find(row => row.id === plan.id).artistName, updated.name);
  const fresh = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  assert.equal(fresh.snapshot.workflowSnapshot.artist.lyricist, updated.profile.lyricist);
  assert.equal(fresh.snapshot.workflowSnapshot.artist.composer, updated.profile.composer);
  assert.equal(fresh.snapshot.workflowSnapshot.artist.timbreWeight, 23);
  assert.equal(fresh.snapshot.workflowSnapshot.artist.styleWeight, 67);
  assert.equal(fresh.snapshot.workflowSnapshot.secondSinger.name, updated.secondSinger.name);
  assert.equal(fresh.snapshot.workflowSnapshot.template.id, updated.promptTemplateId);
  assert.deepEqual(new CenterStore(x.repo).get("plan", plan.id), storedBefore);
  assert.deepEqual(x.rpc("runDetail", { runId: oldRun.id }).run, historyBefore);

  const otherAccountId = randomUUID();
  x.repo.save("accounts", { id: otherAccountId, name: "另一个创作账号", provider: "yourmusic" });
  x.repo.save("accountLocalArtists", { ...updated, accountId: otherAccountId });
  assert.equal(x.rpc("preview", { id: plan.id }).summary.routeIssue, "WORKFLOW_ARTIST_CHANGED");
});

test("a template-only edit preserves an active task run and updates the next queued plan", t => {
  const temp = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temp, "rainfall-artist-sync-"));
  t.after(() => {
    if (path.dirname(root) === temp && path.basename(root).startsWith("rainfall-artist-sync-"))
      fs.rmSync(root, { recursive: true, force: true });
  });
  const x = fixture(t, { root, secondSinger: { name: "原歌手乙" } });
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(x.repo, { root: downloads, expectedRevision: 0 });
  const originalTemplate = { id: randomUUID(), revision: 1, name: "原作词模板", content: "原版作词上下文" };
  x.repo.save("promptTemplates", originalTemplate);
  x.repo.save("accountLocalArtists", { ...x.artist, promptTemplateId: originalTemplate.id });
  const first = x.rpc("save", { plan: x.draft, expectedRevision: null });
  const tail = x.rpc("save", { plan: { ...x.draft, id: randomUUID(), title: "排队计划" }, expectedRevision: null });
  const taskCall = (method, input) => callPublicationTasks(x.studio, "publicationTasks." + method, input);
  const task = taskCall("save", { expectedRevision: null, task: {
    id: randomUUID(), title: "资料同步任务", execution: { kind: "manual" }, consent: true,
    steps: [{ kind: "plans", planIds: [first.id, tail.id] }],
  } });
  taskCall("start", { id: task.id, expectedRevision: task.revision, requestId: randomUUID() });
  tickPublicationTasks(x.studio);
  const history = () => taskCall("history", { id: task.id })[0];
  const [oldLink] = history().linked;
  assert.equal(oldLink.planId, first.id);
  assert.equal(history().linked.length, 1);
  const updated = { ...originalTemplate, revision: 2, content: "新版作词上下文" };
  x.repo.save("promptTemplates", updated);

  tickPlanCenter(x.studio);
  const jobs = x.lyrics.ready();
  assert.equal(jobs.length, 1, "the active run starts lyrics even though its artist was edited");
  const request = x.lyrics.claim(jobs[0].id);
  const prompt = JSON.stringify(request.messages);
  assert.match(prompt, /原版作词上下文/u);
  assert.doesNotMatch(prompt, /新版作词上下文/u);
  const oldRun = x.rpc("runDetail", { runId: oldLink.id }).run;
  assert.equal(oldRun.snapshot.workflowSnapshot.secondSinger.name, "原歌手乙");
  assert.equal(oldRun.snapshot.workflowSnapshot.artist.gender, "female");
  assert.equal(oldRun.snapshot.workflowSnapshot.template.id, originalTemplate.id);

  const store = new CenterStore(x.repo);
  store.put("run", { ...store.get("run", oldLink.id), state: "completed" });
  tickPublicationTasks(x.studio);
  const [, tailLink] = history().linked;
  assert.equal(tailLink?.planId, tail.id);
  const newRun = x.rpc("runDetail", { runId: tailLink.id }).run;
  assert.equal(newRun.snapshot.artistSnapshot.revision, oldRun.snapshot.artistSnapshot.revision);
  assert.equal(newRun.snapshot.workflowSnapshot.artist.gender, oldRun.snapshot.workflowSnapshot.artist.gender);
  assert.equal(newRun.snapshot.workflowSnapshot.template.id, updated.id);
  assert.equal(newRun.snapshot.workflowSnapshot.template.revision, updated.revision);
  tickPlanCenter(x.studio);
  const [newJob] = x.lyrics.ready();
  assert.match(JSON.stringify(x.lyrics.claim(newJob.id).messages), /新版作词上下文/u);
});

test("artist edits refresh an enabled legacy definition when its scheduled run starts", t => {
  const x = fixture(t);
  const plan = x.rpc("save", { plan: x.draft, expectedRevision: null });
  new CenterStore(x.repo).put("plan", { ...plan, enabled: true, schedule: {kind: "daily", localTime: "15:01"} });
  const updated = updateArtist(x);
  x.advance(60_000);
  const [scheduled] = x.center.tick().runs;
  assert.equal(scheduled.source, "scheduled");
  assert.equal(scheduled.snapshot.artistSnapshot.revision, updated.revision);
  assert.equal(scheduled.snapshot.workflowSnapshot.artist.singer, updated.profile.singer);
});

test("a scheduled plan uses the latest template without resaving the definition", t => {
  const x = fixture(t);
  const prompt = { id: randomUUID(), revision: 1, name: "国风技法随机结构", content: "原版模板正文" };
  x.repo.save("promptTemplates", prompt);
  x.repo.save("accountLocalArtists", { ...x.artist, promptTemplateId: prompt.id });
  const plan = x.rpc("save", { plan: x.draft, expectedRevision: null });
  const store = new CenterStore(x.repo);
  store.put("plan", { ...plan, enabled: true, schedule: { kind: "daily", localTime: "15:01" } });
  x.repo.save("promptTemplates", { ...prompt, revision: 2, name: "优化后的国风模板", content: "新版模板正文" });
  x.advance(60_000);
  const [scheduled] = x.center.tick().runs;
  assert.equal(scheduled.source, "scheduled");
  assert.deepEqual(scheduled.snapshot.workflowSnapshot.template, {
    id: prompt.id, revision: 2, name: "优化后的国风模板", content: "新版模板正文",
  });
  assert.equal(store.get("plan", plan.id).workflowSnapshot.template.revision, 1);
});

for (const instrumental of [false, true]) test(`artist voice changes adapt saved Suno inputs from ${instrumental ? "instrumental to vocal" : "vocal to instrumental and back"}`, t => {
  const x = fixture(t, { instrumental });
  const accountId = randomUUID(), profileId = randomUUID();
  x.repo.save("accounts", { id: accountId, name: "苏诺原账号", provider: "suno_cn" });
  x.repo.save("settings", { id: "api-profile:" + profileId, kind: "image", providerId: "doubao_image",
    modelId: "doubao-seedream-5-5-261028", label: "方舟封面", executionEnabled: false, revision: 1 });
  const node = "music:suno_cn", coverImage = { profileId, providerId: "doubao_image", modelId: "doubao-seedream-5-0-pro-260628" };
  const base = { title: "alternateTitle", alternateTitle: "title", style: "style" };
  const plan = x.rpc("save", { expectedRevision: null, plan: {
    ...x.draft, outputs: { ...x.draft.outputs, cover: true },
    workflow: { ...x.draft.workflow, graph: { nodes: ["lyrics", node], edges: [{ from: "lyrics", to: node }] },
      browserMusic: { provider: "suno_cn", accountId, coverImage,
        inputs: { ...base, ...(!instrumental ? { lyrics: "alternateTitle" } : {}) } } },
  } });
  const store = new CenterStore(x.repo);
  const stored = store.get("plan", plan.id);
  const changeVoice = voice => {
    const current = x.repo.get("accountLocalArtists", x.artist.id);
    return saveAccountLocalArtist(x.repo, { id: current.id, expected: current.revision, accountId: current.accountId,
      defaults: { ...current.defaults, voice }, profile: current.profile });
  };
  const assertProjection = (inputs, songType) => {
    const projection = x.rpc("read", { id: plan.id });
    assert.equal(projection.songType, songType);
    assert.equal(projection.revision, plan.revision);
    assert.deepEqual(projection.workflow.browserMusic, stored.workflow.browserMusic);
    assert.equal(x.rpc("preview", { id: plan.id }).summary.routeIssue, undefined);
    const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
    assert.deepEqual(run.snapshot.workflow.browserMusic.inputs, inputs);
    assert.equal(run.snapshot.routeSnapshot.image.modelId, coverImage.modelId);
    assert.deepEqual(store.get("plan", plan.id), stored);
    x.rpc("stop", { runId: run.id });
  };
  changeVoice(instrumental ? "female" : "instrumental");
  assertProjection(instrumental ? { ...base, lyrics: "lyrics" } : base, instrumental ? "vocal" : "instrumental");
  if (!instrumental) {
    changeVoice("female");
    assertProjection({ ...base, lyrics: "alternateTitle" }, "vocal");
  }
});

test("new graph plans support read, optimistic edits and confirmed removal even before provider setup", t => {
  const { center, rpc, draft, startInput } = fixture(t, { configure: false });
  const incomplete = { ...draft, workflow: { ...draft.workflow, graph: { ...draft.workflow.graph, edges: [] } } };
  assert.throws(() => rpc("save", { plan: incomplete, expectedRevision: null }));
  const plan = rpc("save", { plan: draft, expectedRevision: null });
  assert.equal(rpc("read", { id: plan.id }).count, 2);
  assert.deepEqual(rpc("read", { id: plan.id }).workflow.graph, draft.workflow.graph);
  assert.equal(center.list().runs.length, 0);
  assert.throws(() => rpc("run", { ...startInput(plan), confirmGeneration: true }), /TEXT_ROUTE_REQUIRED/);
  const changed = rpc("save", { plan: { ...plan, title: "修改后的计划" }, expectedRevision: plan.revision });
  assert.equal(changed.title, "修改后的计划");
  assert.equal(changed.createdAt, plan.createdAt);
  assert.throws(() => rpc("delete", { id: plan.id, expectedRevision: plan.revision }), /REVISION_CONFLICT/);
  assert.deepEqual(rpc("delete", { id: plan.id, expectedRevision: changed.revision }), { id: plan.id });
  assert.throws(() => rpc("read", { id: plan.id }), /NOT_FOUND/);
  assert.deepEqual(center.list().plans, []);
});

test("the plan dashboard returns summaries and loads execution evidence only for the requested run", t => {
  const { center, repo, rpc, draft, startInput, studio, now } = fixture(t);
  const plan = rpc("save", { plan: draft, expectedRevision: null });
  const run = rpc("run", { ...startInput(plan), confirmGeneration: true });
  const [item] = center.list().items;
  const stage = center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
  const store = new CenterStore(repo);
  store.put("run", { ...run, state: "completed" });
  store.put("item", { ...item, state: "completed", material: { lyrics: "仅在执行详情读取的歌词" } });
  const owned = store.put("run", { ...run, id: randomUUID(), source: "publication_task", createdAt: new Date(Date.parse(run.createdAt) - 1000).toISOString() });
  const ownedItem = store.put("item", { ...item, id: randomUUID(), runId: owned.id, material: { lyrics: "任务中心的歌词" } });
  repo.save("works", { id: randomUUID(), title: "无关作品", assets: { audio_A: randomUUID() } });
  const originalAll = studio.all;
  studio.all = table => {
    assert.notEqual(table, "works", "the workflow does not need to scan the music library");
    return originalAll(table);
  };

  const [row] = rpc("dashboard", {});
  assert.equal(row.plan.id, plan.id);
  assert.equal(row.latest.id, run.id);
  assert.equal(row.latest.state, "completed");
  assert.equal(row.latest.snapshot, undefined);
  assert.equal(row.active.id, owned.id);
  assert.equal(row.active.snapshot, undefined);
  assert.equal(row.deleteBlocked, true);
  const history = rpc("history", { id: plan.id });
  assert.deepEqual(history.runs.map(({ id, completed, count }) => [id, completed, count]), [[run.id, 1, plan.count], [owned.id, 0, plan.count]]);
  assert.equal(history.runs[0].snapshot, undefined);
  const execution = rpc("runDetail", { runId: run.id });
  assert.equal(execution.run.id, run.id);
  assert.ok(execution.items.every(row => row.runId === run.id));
  assert.ok(execution.items.some(row => row.material?.lyrics === "仅在执行详情读取的歌词"));
  assert.ok(execution.stageAttempts.some(row => row.id === stage.id));
  assert.deepEqual(rpc("runDetail", { runId: owned.id }).items.map(row => row.id), [ownedItem.id]);
  assert.equal(rpc("list", {}).runs.length, 2);
});

test("Suno CN workflow requires its explicit account, field mappings and cover model", t => {
  const x = fixture(t);
  const accountId = randomUUID(), profileId = randomUUID();
  const modelId = "doubao-seedream-5-0-pro-260628";
  x.repo.save("accounts", { id: accountId, name: "苏诺账号", provider: "suno_cn" });
  x.repo.save("settings", { id: "api-profile:" + profileId, kind: "image", providerId: "doubao_image",
    modelId: "doubao-seedream-5-5-261028", label: "方舟封面", executionEnabled: false, revision: 1 });
  const node = "music:suno_cn";
  const browserMusic = { provider: "suno_cn", accountId, inputs: { title: "title", style: "style", lyrics: "lyrics" } };
  const draft = { ...x.draft, outputs: { ...x.draft.outputs, cover: true }, workflow: { ...x.draft.workflow,
    graph: { nodes: ["lyrics", node], edges: [{ from: "lyrics", to: node }] }, browserMusic } };
  const incomplete = x.rpc("save", { plan: draft, expectedRevision: null });
  assert.throws(() => x.rpc("run", { ...x.startInput(incomplete), confirmGeneration: true }), /WORKFLOW_IMAGE_SELECTION_REQUIRED/);
  const plan = x.rpc("save", { plan: { ...draft, workflow: { ...draft.workflow, browserMusic: { ...browserMusic,
    coverImage: { profileId, providerId: "doubao_image", modelId } } } }, expectedRevision: incomplete.revision });
  assert.equal(plan.routeSnapshot.music.providerId, "suno_cn");
  assert.equal(plan.routeSnapshot.image.profileId, profileId);
  assert.equal(plan.routeSnapshot.image.modelId, modelId);
  const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  assert.equal(run.snapshot.routeSnapshot.image.modelId, modelId);
  assert.equal(x.repo.get("settings", "api-profile:" + profileId).modelId, "doubao-seedream-5-5-261028");
});

test("graph plans require confirmed execution, a valid download location and preserve stopped run history", t => {
  const { center, draft, rpc, startInput } = fixture(t, { archive: false });
  const plan = rpc("save", { plan: draft, expectedRevision: null });
  assert.throws(() => rpc("run", startInput(plan)), /WORKFLOW_CONFIRMATION_REQUIRED/);
  assert.throws(() => rpc("run", { ...startInput(plan), confirmGeneration: true }), /DOWNLOAD_ROOT_REQUIRED/);
  assert.equal(center.list().runs.length, 0);
});

test("plan center does not start old schedules or enable new schedules", t => {
  const { center, draft, rpc, startInput, advance, studio } = fixture(t);
  const schedule = { kind: "daily", localTime: "15:01" };
  const old = center.save({ plan: { ...draft, enabled: true, schedule }, expectedRevision: null });
  for (let i = 0; i < 4; i++) advance();
  tickPlanCenter({ ...studio, root: os.tmpdir() });
  assert.deepEqual(center.list().runs, []);
  assert.deepEqual(center.list().occurrences, []);

  const plan = rpc("save", { plan: { ...old, enabled: true }, expectedRevision: old.revision });
  assert.equal(plan.enabled, false);
  assert.deepEqual(plan.schedule, schedule);
  assert.throws(() => rpc("toggle", { id: plan.id, expectedRevision: plan.revision, enabled: true }), /METHOD_NOT_ALLOWED/);
  assert.throws(() => rpc("scheduleCreation", { id: plan.id, expectedRevision: plan.revision,
    schedule: { kind: "once", date: "2026-11-21", localTime: "09:00" } }), /METHOD_NOT_ALLOWED/);
  const run = rpc("run", { ...startInput(plan), confirmGeneration: true });
  assert.equal(run.source, "manual");
  assert.equal(center.list().runs.length, 1);
});

test("platform nodes pin the exact generation provider and a connected publication account", t => {
  const { center, repo, rpc, draft, startInput } = fixture(t);
  const accountId = randomUUID();
  repo.save("accounts", { id: accountId, name: "汽水账号", provider: "qishui" });
  const imageId = randomUUID();
  repo.save("settings", { id: "api-profile:" + imageId, kind: "image", providerId: "local_image", label: "本地封面", modelId: null, executionEnabled: false, revision: 1 });
  saveGenerationConfig(repo, { role: "image", profileId: imageId, expectedRevision: 2 });
  const graph = {
    nodes: ["publish:qishui", "music:yourmusic", "text:deepseek"],
    edges: [{ from: "text:deepseek", to: "music:yourmusic" }, { from: "music:yourmusic", to: "publish:qishui" }],
    positions: { "publish:qishui": { x: 320, y: 130 } },
  };
  const workflow = { ...draft.workflow, graph, publications: [{ platform: "qishui", accountId }] };
  const plan = rpc("save", { plan: { ...draft, workflow, outputs: { ...draft.outputs, cover: true } }, expectedRevision: null });
  assert.deepEqual(plan.workflow.graph, graph);
  assert.equal(plan.routeSnapshot.text.providerId, "deepseek");
  assert.equal(plan.routeSnapshot.music.providerId, "yourmusic");
  assert.equal(center.list().runs.length, 0);
  assert.throws(() => rpc("run", { ...startInput(plan), confirmGeneration: true }), /WORKFLOW_PUBLICATION_CONFIRMATION_REQUIRED/);
  const run = rpc("run", { ...startInput(plan), confirmGeneration: true, confirmPublication: true });
  assert.equal(run.snapshot.authorization.publish, true);
  assert.deepEqual(run.snapshot.workflow.publications, [{ platform: "qishui", accountId }]);
  assert.equal(center.next({ runId: run.id }).stage, "lyric_write");
});

test("a direct text node cannot silently execute a different provider and invalid links cannot be saved", t => {
  const { center, rpc, draft, startInput } = fixture(t);
  const graph = { nodes: ["text:doubao", "music:yourmusic"], edges: [{ from: "text:doubao", to: "music:yourmusic" }] };
  const plan = rpc("save", { plan: { ...draft, workflow: { ...draft.workflow, graph } }, expectedRevision: null });
  assert.throws(() => rpc("run", { ...startInput(plan), confirmGeneration: true }), /WORKFLOW_TEXT_PROVIDER_REQUIRED/);
  assert.throws(() => rpc("save", { plan: { ...plan, workflow: { ...plan.workflow,
    graph: { ...graph, edges: [...graph.edges, { from: "music:yourmusic", to: "text:doubao" }] } } }, expectedRevision: plan.revision }));
  assert.equal(center.list().runs.length, 0);
});

function planLyricFixture(x, overrides = {}) {
  const plan = x.rpc("save", { plan: { ...x.draft, count: 1, ...overrides }, expectedRevision: null });
  const run = x.rpc("run", { ...x.startInput(plan), confirmGeneration: true });
  const store = new CenterStore(x.repo);
  const item = store.all("item", { field: "runId", values: [run.id] })[0];
  const tick = () => {
    const next = x.center.next({ runId: run.id, itemId: item.id });
    if (next?.stage === "lyric_write") tickPlanLyrics(x.studio, run, item, next);
  };
  const stages = () => store.stagesForRunItem(run.id, item.id);
  const claim = () => x.lyrics.claim(x.lyrics.ready()[0].id);
  const reply = (request, output) => recordLyricReply(x.lyrics, request, output);
  return { plan, run, store, item, tick, stages, claim, reply };
}

test("a vocal plan advances after one complete review even when its saved target was higher", t => {
  const x = fixture(t);
  const templateId = randomUUID();
  const template = "60–80 年代普通话苦情歌，简体中文歌词，编曲采用台湾时期的特色。";
  x.repo.save("promptTemplates", { id: templateId, revision: 1, name: "国语苦情", content: template });
  x.repo.save("accountLocalArtists", { ...x.artist, promptTemplateId: templateId });
  const { run, store, item, tick, stages, claim, reply } = planLyricFixture(x, {
    workflow: { ...x.draft.workflow, mode: "inspiration", inspiration: "站台等人", maxRewrites: 2, targetScore: 93 },
  });
  assert.equal(run.snapshot.workflow.targetScore, 93);
  tick();
  const draft = claim();
  const original = "[Verse 1 | 弱]\n我沿着灯影走到站台~";
  const optimized = original.replace("走到", "来到");
  assert.ok(draft.messages[1].content.startsWith(template));
  assert.match(draft.messages[1].content, /站台等人/u);
  reply(draft, { style: "台湾民谣", language: "中文", lyrics: original });
  tick();
  assert.equal(stages()[0].reason, "LYRIC_OPTIMIZING_AND_SCORING");
  const review = claim();
  assert.ok(review.messages[1].content.includes(original));
  reply(review, { analysis: "调整歌词断句", score: 67, lyrics: optimized });
  tick();
  assert.equal(stages()[0].reason, "LYRIC_GENERATING_TITLES");
  const naming = claim();
  assert.ok(naming.messages[1].content.includes(optimized));
  const completed = reply(naming, { title: "站台的灯影", alternateTitle: "空座位旁等你" });
  assert.deepEqual(completed.draft.review, { analysis: "调整歌词断句", score: 67 });
  tick();
  assert.deepEqual(stages().map(stage => stage.state), ["succeeded"]);
  assert.equal(x.center.next({ runId: run.id }).stage, "music_submit");
  assert.equal(store.get("item", item.id).material.lyrics, optimized);
  assert.equal(x.lyrics.ready().length, 0);
});

test("a plan resumes from its saved lyric after repeated malformed reviews", t => {
  const x = fixture(t);
  const { run, tick, stages, claim, reply } = planLyricFixture(x);
  tick();
  const original = { style: "民谣", language: "中文", lyrics: "雨落在窗边" };
  const drafted = reply(claim(), original);
  for (let count = 0; count < lyricFormatRequestLimit; count++) reply(claim(), { score: 90 });
  tick();
  const [failed] = stages();
  assert.equal(failed.reason, "LYRIC_FORMAT_REVIEW_INVALID");
  assert.equal(failed.result.lyricPhase, "score");
  assert.equal(x.lyrics.ready().length, 0);
  x.rpc("retry", { attemptId: failed.id });
  tick();
  const resumed = claim();
  assert.notEqual(resumed.jobId, drafted.id);
  assert.ok(resumed.messages[1].content.includes(original.lyrics));
  assert.ok(resumed.messages[1].content.includes(original.style));
  reply(resumed, { analysis: "断句自然", score: 91, lyrics: original.lyrics });
  reply(claim(), { title: "窗边下雨", alternateTitle: "屋檐下听雨" });
  tick();
  assert.deepEqual(stages()[0], failed);
  assert.equal(stages()[1].state, "succeeded");
  assert.equal(x.center.next({ runId: run.id }).stage, "music_submit");
});

test("a plan resumes a historical style or theme review failure and forwards the new revision", t => {
  const x = fixture(t);
  const { run, tick, stages, claim, reply, store, item } = planLyricFixture(x);
  tick();
  const original = { style: "民谣", language: "中文", lyrics: "雨落在窗边" };
  const drafted = reply(claim(), original);
  const old = x.repo.get("lyricJobs", drafted.id);
  x.repo.save("lyricJobs", { ...old, state: "blocked", reason: "LYRIC_STYLE_OR_THEME_MISMATCH",
    feedback: "请依据本首风格、主题和已选蓝本，修正偏离要求的段落，再核对 styleMatches 和 themeMatches。" });
  tick();
  const [failed] = stages();
  assert.equal(failed.reason, "LYRIC_STYLE_OR_THEME_MISMATCH");
  x.rpc("retry", { attemptId: failed.id });
  tick();
  const review = claim();
  assert.equal(review.phase, "score");
  assert.match(review.messages[1].content, /雨落在窗边/u);
  assert.doesNotMatch(review.messages.map(message => message.content).join("\n"), /styleMatches|themeMatches/u);
  const revised = "雨滴拍着窗沿";
  reply(review, { analysis: "改写副歌", score: 91, lyrics: revised, styleMatches: false, themeMatches: false });
  reply(claim(), { title: "雨滴拍窗沿", alternateTitle: "雨还没有停" });
  tick();
  assert.deepEqual(stages()[0], failed);
  assert.equal(stages()[1].state, "succeeded");
  assert.equal(store.get("item", item.id).material.lyrics, revised);
  assert.equal(store.get("item", item.id).material.musicPrompt, original.style);
  assert.equal(x.center.next({ runId: run.id }).stage, "music_submit");
});

test("a plan resumes naming from its saved review without scanning unrelated executions", t => {
  const x = fixture(t);
  const { run, tick, stages, claim, reply } = planLyricFixture(x);
  const fullReads = [];
  const prefixes = x.repo.settingsByPrefix.bind(x.repo);
  const scopedReadCheck = t.mock.method(x.repo, "settingsByPrefix", (prefix, filter) => {
    if (!filter && /^plan-center:(plan|run|item|stage|publish|album|occurrence):$/.test(prefix)) fullReads.push(prefix);
    return prefixes(prefix, filter);
  });
  tick();
  const original = { style: "民谣", language: "中文", lyrics: "雨落在窗边" };
  reply(claim(), original);
  const scored = reply(claim(), { score: 76, analysis: "调整副歌", lyrics: "雨滴拍着窗沿" });
  const old = x.repo.get("lyricJobs", scored.id);
  x.repo.save("lyricJobs", { ...old, state: "blocked", reason: "TEXT_RESPONSE_METADATA_INVALID" });
  tick();
  const [failed] = stages();
  assert.equal(failed.result.lyricPhase, "title");
  x.rpc("retry", { attemptId: failed.id });
  tick();
  const resumed = claim();
  assert.match(resumed.messages[1].content, /\[优化后的歌词\]\n雨滴拍着窗沿/u);
  const completed = reply(resumed, { title: "雨滴拍窗沿", alternateTitle: "雨还没有停" });
  assert.deepEqual(completed.draft.review, scored.draft.review);
  tick();
  scopedReadCheck.mock.restore();
  assert.equal(x.center.next({ runId: run.id }).stage, "music_submit");
  assert.deepEqual(stages()[0], failed);
  assert.equal(x.lyrics.read(scored.id).spentMicros, scored.spentMicros);
  assert.deepEqual(fullReads, []);
});

function publicationFixture(t, { viaTask = false, legacyChoice, fanqieBatch, unbound = false, platform = "fanqie" } = {}) {
  const x = fixture(t);
  const { center, repo, draft, rpc, startInput, studio } = x;
  const fanqieId = randomUUID(), qishuiId = randomUUID(), imageId = randomUUID();
  const accountKey = "a".repeat(64), configurationHash = "b".repeat(64);
  repo.save("accounts", { id: fanqieId, name: "番茄账号", provider: "fanqie" });
  repo.save("accounts", { id: qishuiId, name: "汽水账号", provider: "qishui" });
  repo.save("settings", { id: "api-profile:" + imageId, kind: "image", providerId: "local_image", label: "本地封面",
    modelId: null, executionEnabled: false, revision: 1 });
  saveGenerationConfig(repo, { role: "image", profileId: imageId, expectedRevision: 2 });
  const graph = { nodes: ["text:deepseek", "music:yourmusic", `publish:${platform}`],
    edges: [{ from: "text:deepseek", to: "music:yourmusic" }, { from: "music:yourmusic", to: `publish:${platform}` }] };
  const target = platform === "qishui" ? { platform, accountId: qishuiId } :
    { platform, accountId: fanqieId, ...(!unbound ? { accountKey, configurationHash } : {}),
      ...(fanqieBatch ? { fanqieBatch } : {}) };
  const workflow = { ...draft.workflow, graph, publications: [target] };
  const plan = rpc("save", { plan: { ...draft, workflow, outputs: { ...draft.outputs, cover: true } }, expectedRevision: null });
  const startTask = (contract = legacyChoice) => {
    const task = callPublicationTasks(studio, "publicationTasks.save", { expectedRevision: null, task: {
      id: randomUUID(), title: "执行关联计划", execution: { kind: "manual" }, consent: true,
      steps: [{ kind: "plans", planIds: [plan.id] }],
    } });
    const requestId = randomUUID();
    if (contract !== undefined) {
      const id = randomUUID(), at = studio.now().toISOString();
      const plans = callPublicationTasks(studio, "publicationTasks.plansByIds", { ids: [plan.id] });
      repo.save("settings", { id: `publication-task:run:${id}`, value: {
        id, taskId: task.id, requestId, source: "manual", state: "running", detail: "任务已启动",
        startedAt: at, updatedAt: at, logs: [], linked: [], plans, snapshot: { ...task, prepareContract: contract },
      } });
    }
    const run = callPublicationTasks(studio, "publicationTasks.start", { id: task.id, expectedRevision: task.revision, requestId });
    tickPublicationTasks(studio);
    return () => callPublicationTasks(studio, "publicationTasks.history", { id: task.id }).find(row => row.id === run.id);
  };
  const taskRun = viaTask ? startTask() : undefined;
  const run = taskRun ? center.list().runs.find(row => row.id === taskRun().linked[0].id) :
    rpc("run", { ...startInput(plan), confirmGeneration: true, confirmPublication: true });
  const items = center.list().items.filter(item => item.runId === run.id).sort((a, b) => a.ordinal - b.ordinal);
  const store = new CenterStore(repo);
  studio.lyricService = () => ({ forWork: work => ({ cleaned: work.lyrics }) });
  const archiveItem = item => {
    const variant = item.ordinal === 1 ? "B" : "A";
    const id = randomUUID(), audio = randomUUID(), cover = randomUUID();
    repo.save("assets", { id: audio, kind: "audio", sha256: "c".repeat(64), bytes: 10, file: "fixture.wav" });
    repo.save("assets", { id: cover, kind: "image", sha256: "d".repeat(64), bytes: 10, file: "fixture.jpg" });
    repo.save("works", { id, title: "草稿 " + item.ordinal, alternateTitle: "归档 B", lyrics: "作词原稿", artistId: draft.artistId,
      ai: "generated", config: { voice: "female" }, selectedAudioVariant: variant, assets: { ["audio_" + variant]: audio, cover },
      audioVersions: [{ assetId: audio, actualLyrics: { text: "[主歌]\n音频实词" } }] });
    store.put("item", { ...item, workId: id, selectedVersion: variant, versions: [{ version: variant, assetId: audio }] });
    for (const stage of ["lyric_write", "music_submit", "music_assets", "cover", "materials"]) {
      const id = `${item.id}:${stage}`;
      store.put("stage", { id, runId: run.id, itemId: item.id, stage, ordinal: 1, idempotencyKey: id, requestHash: id,
        state: "succeeded", createdAt: item.createdAt, updatedAt: item.updatedAt });
    }
    center.refreshPublication(run.id);
    return { id, variant };
  };
  return { ...x, run, items, archiveItem, accountKey, configurationHash, fanqieId, qishuiId, startTask, taskRun };
}

test("a connected Fanqie node can execute with just the selected account and automatically bind it at dispatch", async t => {
  const { center, studio, repo, run, items, archiveItem, fanqieId, accountKey, configurationHash } =
    publicationFixture(t, { fanqieBatch: { limit: 1, signContract: false }, unbound: true });
  assert.equal(run.snapshot.workflow.publications[0].accountKey, undefined);
  assert.deepEqual(planFanqieAction(studio, "listWorkflowAccounts", {}), []);
  for (const item of items) archiveItem(item);
  syncWorkflowPublications(studio);
  assert.equal(planFanqieJobs(studio).length, 0);
  assert.equal(readWorkflowPublication(repo, run.id).detail, "WORKFLOW_FANQIE_ACCOUNT_CONNECTING");
  assert.throws(() => planFanqieAction(studio, "recordWorkflowAccount", {
    runId: run.id, accountId: randomUUID(), accountKey, configurationHash,
  }), /FANQIE_BATCH_SCOPE_CHANGED/);
  planFanqieAction(studio, "recordWorkflowAccount", { runId: run.id, accountId: fanqieId, reason: "FANQIE_LOGIN_REQUIRED" });
  assert.equal(readWorkflowPublication(repo, run.id).detail, "FANQIE_LOGIN_REQUIRED");
  assert.equal(center.list().runs[0].state, "blocked");
  assert.equal(planFanqieJobs(studio).length, 0);
  const resolved = [];
  const publisher = createPlanFanqiePublisher({
    available: () => true, generation: () => 1, upload: { status: () => ({ busy: true }) },
    resolveWorkflowAccount: async accountId => { resolved.push(accountId); return { accountKey, configurationHash }; },
    rpc: async (method, input) => {
      try { return { ok: true, value: planFanqieAction(studio, method.split(".").at(-1), input) }; }
      catch (error) { return { ok: false, error: { code: error.message } }; }
    },
  });
  await publisher.pump();
  syncWorkflowPublications(studio);
  await publisher.pump();
  assert.deepEqual(resolved, [fanqieId]);
  const jobs = planFanqieJobs(studio);
  assert.equal(jobs.length, items.length);
  assert.deepEqual(center.list().runs.map(entry => entry.id), [run.id]);
  assert(jobs.every(job => job.accountId === fanqieId && job.accountKey === accountKey &&
    job.configurationHash === configurationHash && job.batchSize === 1));
});

test("a publication task uses the linked Fanqie publisher and waits for its receipts once", t => {
  const { center, studio, repo, run, items, archiveItem, accountKey, fanqieId, taskRun } = publicationFixture(t, { viaTask: true });
  assert.equal(run.source, "publication_task");
  assert.equal(run.snapshot.authorization.publish, true);
  const first = archiveItem(items[0]);
  syncWorkflowPublications(studio);
  assert.equal(readWorkflowPublication(repo, run.id), undefined);
  assert.equal(planFanqieJobs(studio).length, 0);
  assert.equal(center.next({ runId: run.id, itemId: items[1].id }).state, "ready");
  const second = archiveItem(items[1]);
  syncWorkflowPublications(studio);
  syncWorkflowPublications(studio);
  const batch = planFanqieJobs(studio);
  assert.equal(batch.length, 2);
  assert.ok(batch.every(job => job.accountId === fanqieId && job.state === "ready" && job.publicationRunId === run.id));
  const claimed = planFanqieAction(studio, "claimBatch", { runId: batch[0].runId });
  assert.deepEqual(claimed.items.map(({ workId, variant, useVersionMetadata }) => ({ workId, variant, useVersionMetadata })),
    [first, second].map(work => ({ workId: work.id, variant: work.variant, useVersionMetadata: true })));
  const { fingerprint, ...scoped } = claimed.items[0];
  assert.deepEqual([resolveFanqieWork(studio, scoped).title, resolveFanqieWork(studio, scoped).lyrics, resolveFanqieWork(studio, scoped).fingerprint],
    ["归档 B", "音频实词", fingerprint]);
  assert.equal(resolveFanqieWork(studio, { workId: first.id, variant: "B" }).title, "草稿 1");
  const receipts = claimed.items.map(({ workId }, index) => ({ workId, authorization: "awaiting_signature",
    record: { id: String(11000 + index), title: index ? "草稿 2" : "归档 B", stage: "contract_pending" } }));
  planFanqieAction(studio, "recordBatch", { runId: batch[0].runId, receipts });
  syncWorkflowPublications(studio);
  assert.match(readWorkflowPublication(repo, run.id).detail, /待签署/);
  assert.equal(center.list().runs[0].state, "blocked");
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "action_required");
  const records = receipts.map(({ record }) => ({ ...record, stage: "reviewing", officialStatus: "审核中", createdAtText: "", publishedAtText: "" }));
  planFanqieAction(studio, "observeAuthorization", { accountId: fanqieId, accountKey, records });
  syncWorkflowPublications(studio);
  assert.equal(readWorkflowPublication(repo, run.id).detail, "WORKFLOW_PUBLICATION_SUBMITTED");
  assert.equal(center.list().runs[0].state, "completed");
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "completed");
  assert.equal(taskRun().dispatch, undefined);
  assert.equal(planFanqieJobs(studio).length, 2);
});

test("a linked Qishui plan waits for each scoped receipt and accepts duplicates once", t => {
  const { center, studio, repo, run, items, archiveItem, fanqieId, qishuiId, taskRun } =
    publicationFixture(t, { viaTask: true, platform: "qishui" });
  const [first, second] = items.map(archiveItem);
  syncWorkflowPublications(studio);
  syncWorkflowPublications(studio);
  assert.equal(readWorkflowPublication(repo, run.id).detail, "WORKFLOW_QISHUI_USER_REQUIRED");
  const scope = work => ({ runId: run.id, accountId: qishuiId, workId: work.id });
  assert.equal(workflowQishuiScope(studio, scope(first)).variant, "B");
  assert.throws(() => workflowQishuiScope(studio, { ...scope(first), accountId: fanqieId }), /WORKFLOW_QISHUI_SCOPE/);
  recordWorkflowQishuiSubmission(studio, { ...scope(first), confirmed: true });
  recordWorkflowQishuiSubmission(studio, { ...scope(first), confirmed: true });
  assert.equal(center.list().runs[0].state, "blocked");
  recordWorkflowQishuiSubmission(studio, { ...scope(second), confirmed: true });
  assert.equal(center.list().runs[0].state, "completed");
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "completed");
  assert.equal(planFanqieJobs(studio).length, 0);
});

test("a publication workflow rejects branching from one music output to two platforms", () => {
  const graph = { nodes: ["text:deepseek", "music:yourmusic", "publish:fanqie", "publish:qishui"],
    edges: [{ from: "text:deepseek", to: "music:yourmusic" }, { from: "music:yourmusic", to: "publish:fanqie" },
      { from: "music:yourmusic", to: "publish:qishui" }] };
  assert.throws(() => PlanWorkflowGraphSchema.parse(graph), /WORKFLOW_CONNECTIONS_REQUIRED/);
});

test("an in-flight legacy task that opted out of signing completes the Fanqie upload without claiming a submission", t => {
  const { studio, repo, run, items, archiveItem, fanqieId, taskRun } =
    publicationFixture(t, { viaTask: true, legacyChoice: false, fanqieBatch: { limit: 2, signContract: false } });
  assert.equal(taskRun().snapshot.prepareContract, false);
  assert.equal(run.prepareContract, false);
  const works = items.map(archiveItem);
  syncWorkflowPublications(studio);
  const [batch] = planFanqieJobs(studio);
  assert.equal(batch.accountId, fanqieId);
  const scope = { runId: batch.runId };
  const claim = planFanqieAction(studio, "claimBatch", scope);
  assert.equal(claim.prepareContract, false);
  assert.equal(batch.continueAfterContract, undefined);
  const receipts = works.map(({ id: workId }, index) => ({ workId,
    record: { id: String(12000 + index), title: index ? "草稿 2" : "归档 B", stage: "contract_pending" } }));
  const unknown = { ...receipts[0], record: { ...receipts[0].record, stage: "unknown" } };
  assert.throws(() => planFanqieAction(studio, "recordBatch", { ...scope, receipts: [unknown, receipts[1]] }),
    /FANQIE_SAVED_WORK_READBACK_REQUIRED/);
  planFanqieAction(studio, "recordBatch", { ...scope, receipts });
  syncWorkflowPublications(studio);
  assert.deepEqual(readWorkflowPublication(repo, run.id).qishui, []);
  assert.match(readWorkflowPublication(repo, run.id).detail, /跳过签约/);
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "completed");
  assert.ok(planFanqieJobs(studio).every(job => job.state === "uploaded" && job.record.stage === "contract_pending"));
});

for (const signContract of [true, false]) {
  test(`Fanqie plan batch settings cap each batch and wait for ${signContract ? "signed" : "generated"} contracts`, t => {
    const settings = { limit: 1, signContract };
    const { studio, center, repo, run, items, archiveItem, accountKey, fanqieId, taskRun } =
      publicationFixture(t, { viaTask: true, fanqieBatch: settings });
    assert.equal(run.prepareContract, undefined);
    assert.deepEqual(run.snapshot.workflow.publications[0].fanqieBatch, settings);
    const works = items.map(archiveItem);
    syncWorkflowPublications(studio);
    const batches = works.map(work => planFanqieJobs(studio).find(job => job.workId === work.id));
    assert.notEqual(batches[0].runId, batches[1].runId);
    assert.ok(batches.every(job => job.batchSize === 1));
    const [first, second] = batches.map(job => ({ runId: job.runId }));
    const available = () => planFanqieAction(studio, "list", {}).filter(job => job.state === "ready").map(job => job.runId);
    assert.deepEqual(available(), [first.runId]);
    assert.throws(() => planFanqieAction(studio, "claimBatch", second), /FANQIE_PLAN_NOT_READY/);

    const claim = planFanqieAction(studio, "claimBatch", first);
    assert.equal(claim.items.length, 1);
    assert.equal(batches[0].continueAfterContract, signContract ? undefined : true);
    const record = { id: "13100", title: "归档 B", stage: "contract_pending", officialStatus: "待授权",
      createdAtText: "", publishedAtText: "" };
    planFanqieAction(studio, "recordBatch", { ...first,
      receipts: [{ workId: works[0].id, record, authorization: "awaiting_signature" }] });
    syncWorkflowPublications(studio);
    tickPublicationTasks(studio);
    assert.equal(taskRun().state, "action_required");
    assert.equal(taskRun().planFailures, undefined);
    assert.deepEqual(available(), []);
    const generated = { ...record, contract: { state: "awaiting_signature", id: "14100" } };
    const observe = record => planFanqieAction(studio, "observeAuthorization", { accountId: fanqieId, accountKey, records: [record] });
    assert.equal(observe({ ...generated, title: "另一首歌" }).updated, 0);
    assert.deepEqual(available(), []);
    observe(generated);
    if (signContract) {
      assert.deepEqual(available(), []);
      syncWorkflowPublications(studio);
      tickPublicationTasks(studio);
      assert.equal(taskRun().state, "action_required");
      observe({ ...record, stage: "reviewing", officialStatus: "审核中" });
    }
    assert.deepEqual(available(), [second.runId]);
    const next = planFanqieAction(studio, "claimBatch", second);
    assert.deepEqual(next.items.map(item => item.workId), [works[1].id]);
    planFanqieAction(studio, "recordBatch", { ...second, receipts: [{ workId: works[1].id,
      record: { id: "13200", title: "草稿 2", stage: "reviewing" }, authorization: "already_processed" }] });
    syncWorkflowPublications(studio);
    assert.deepEqual(readWorkflowPublication(repo, run.id).qishui, []);
    assert.equal(center.list().runs.find(row => row.id === run.id).state, "completed");
    tickPublicationTasks(studio);
    assert.equal(taskRun().state, "completed");
    if (!signContract) {
      assert.match(readWorkflowPublication(repo, run.id).detail, /已生成待签合同/);
      assert.equal(planFanqieJobs(studio).find(job => job.runId === first.runId).record.stage, "contract_pending");
    }
    assert.equal(planFanqieJobs(studio).length, works.length);
  });
}

test("an unknown Fanqie upload keeps its receipt without holding the task in the signing state", t => {
  const { studio, run, items, archiveItem, taskRun } = publicationFixture(t, {
    viaTask: true, fanqieBatch: { limit: 1, signContract: false },
  });
  const works = items.map(archiveItem);
  syncWorkflowPublications(studio);
  const batches = works.map(work => planFanqieJobs(studio).find(job => job.workId === work.id));
  const [first, second] = batches.map(job => ({ runId: job.runId }));
  planFanqieAction(studio, "claimBatch", first);
  planFanqieAction(studio, "recordBatch", { ...first, receipts: [{ workId: works[0].id,
    record: { id: "14101", title: "归档 B", stage: "contract_pending", contract: { state: "awaiting_signature", id: "15101" } },
    authorization: "awaiting_signature" }] });
  planFanqieAction(studio, "claimBatch", second);
  planFanqieAction(studio, "recordBatch", { ...second, receipts: [], reason: "FANQIE_SAVED_WORK_READBACK_REQUIRED" });
  syncWorkflowPublications(studio);
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "failed");
  assert.deepEqual(taskRun().planFailures.map(failure => failure.planId), [run.planId]);
  assert.deepEqual(planFanqieJobs(studio).map(job => [job.state, job.record?.id]), [["uploaded", "14101"], ["unknown", undefined]]);
});

test("a publication preparation error is recorded on its linked plan before any dispatch", t => {
  const { center, studio, repo, run, items, archiveItem, taskRun } = publicationFixture(t, { viaTask: true });
  const archived = items.map(archiveItem);
  const work = repo.get("works", archived[0].id);
  repo.save("works", { ...work, selectedAudioVariant: archived[0].variant === "A" ? "B" : "A" });

  syncWorkflowPublications(studio);
  assert.equal(center.list().runs.find(row => row.id === run.id).state, "blocked");
  const problem = readWorkflowPublication(repo, run.id);
  assert.equal(problem.state, "action_required");
  assert.equal(problem.detail, "WORKFLOW_PUBLICATION_MATERIALS_CHANGED");
  assert.equal(problem.dispatch, undefined);
  assert.deepEqual(planFanqieJobs(studio), []);

  tickPublicationTasks(studio);
  assert.deepEqual(taskRun().planFailures, [{ planId: run.planId, reason: problem.detail }]);
  tickPublicationTasks(studio);
  assert.equal(taskRun().state, "failed");
});

test("an in-flight legacy task leaves a reused independent plan's snapshot intact", t => {
  const { center, run, startTask } = publicationFixture(t);
  const uploadOnly = startTask(false);
  assert.equal(uploadOnly().state, "waiting");
  assert.equal(uploadOnly().linked.length, 1);
  assert.equal(uploadOnly().planFailures, undefined);
  const [active] = uploadOnly().linked;
  assert.equal(active.owned, false);
  assert.equal(active.id, run.id);
  assert.equal(uploadOnly().snapshot.prepareContract, false);
  const { runs } = center.list();
  assert.deepEqual(runs.find(row => row.id === run.id), run);
  assert.equal(run.prepareContract, undefined);
  assert.equal(runs.length, 1);
});

test("stopping the parent plan prevents later publication steps after dispatch is queued", t => {
  const { center, studio, repo, run, items, archiveItem } = publicationFixture(t);
  items.forEach(archiveItem);
  syncWorkflowPublications(studio);
  const before = readWorkflowPublication(repo, run.id);
  const batch = planFanqieJobs(studio);
  assert.equal(batch.length, 2);
  center.stop({ runId: run.id });
  assert.throws(() => planFanqieAction(studio, "claimBatch", { runId: batch[0].runId }), /STOP_REQUESTED/);
  assert.deepEqual(before.qishui, []);
  syncWorkflowPublications(studio);
  assert.equal(center.list().runs[0].state, "stopped");
  assert.deepEqual(readWorkflowPublication(repo, run.id), before);
  assert.deepEqual(planFanqieJobs(studio), batch);
});

test("stopping a linked Qishui plan prevents recording a new submission", t => {
  const { center, studio, repo, run, items, archiveItem, qishuiId } = publicationFixture(t, { platform: "qishui" });
  const works = items.map(archiveItem);
  syncWorkflowPublications(studio);
  const before = readWorkflowPublication(repo, run.id);
  const scope = { runId: run.id, accountId: qishuiId, workId: works[0].id };
  assert.equal(workflowQishuiScope(studio, scope).variant, "B");
  center.stop({ runId: run.id });
  assert.throws(() => workflowQishuiScope(studio, scope), /STOP_REQUESTED/);
  assert.throws(() => recordWorkflowQishuiSubmission(studio, { ...scope, confirmed: true }), /STOP_REQUESTED/);
  syncWorkflowPublications(studio);
  assert.deepEqual(readWorkflowPublication(repo, run.id), before);
});

test("a running graph plan cannot be removed until stopped, and deletion preserves results", t => {
  const { center, draft, rpc, startInput } = fixture(t);
  const plan = rpc("save", { plan: draft, expectedRevision: null });
  const input = { ...startInput(plan), confirmGeneration: true };
  const run = rpc("run", input);
  assert.equal(rpc("run", input).id, run.id);
  assert.equal(center.list().items.length, 2);
  assert.equal(rpc("read", { id: plan.id }).authorization.music, false);
  assert.equal(run.snapshot.authorization.music, true);
  const remove = { id: plan.id, expectedRevision: plan.revision };
  assert.throws(() => rpc("delete", remove), /ACTIVE_RUN/);
  assert.equal(center.stop({ runId: run.id }).state, "stopped");
  assert.deepEqual(rpc("delete", remove), { id: plan.id });
  assert.deepEqual(center.list().runs.map(row => row.id), [run.id]);
  assert.equal(center.list().items.length, 2);
  assert.throws(() => rpc("save", { plan: draft, expectedRevision: null }), /PLAN_DELETED/);
});

test("a blocked plan can be deleted after its receipt is settled, preserving the work and execution evidence", t => {
  const { center, draft, repo, rpc, startInput } = fixture(t);
  const plan = rpc("save", { plan: { ...draft, count: 1 }, expectedRevision: null });
  const run = rpc("run", { ...startInput(plan), confirmGeneration: true });
  const [item] = center.list().items;
  const work = repo.save("works", { id: randomUUID(), title: "已有作品", artistId: plan.artistId });
  center.bindWork({ itemId: item.id, workId: work.id, versions: [] });
  const attempt = center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
  center.record({ attemptId: attempt.id, status: "unknown", reason: "TEXT_OUTCOME_UNKNOWN" });
  assert.equal(center.list().runs[0].state, "blocked");
  const deletion = { id: plan.id, expectedRevision: plan.revision };
  assert.throws(() => rpc("delete", deletion), /ACTIVE_RUN/);
  assert.equal(center.list().runs[0].stopRequested, false);

  const missing = center.reconcile({ attemptId: attempt.id, status: "not_found", evidenceId: "fixture-lookup" });
  assert.equal(missing.state, "unknown");
  assert.throws(() => rpc("delete", deletion), /ACTIVE_RUN/);
  const reconciled = center.reconcile({ attemptId: attempt.id, status: "failed", evidenceId: "fixture-receipt" });
  assert.equal(center.list().runs[0].state, "blocked");
  assert.throws(() => rpc("delete", { ...deletion, expectedRevision: plan.revision + 1 }), /REVISION_CONFLICT/);
  assert.equal(center.list().runs[0].stopRequested, false);
  assert.deepEqual(rpc("delete", deletion), { id: plan.id });

  const rows = center.list();
  assert.deepEqual(rows.plans, []);
  assert.equal(rows.runs[0].state, "stopped");
  assert.equal(rows.runs[0].stopRequested, true);
  assert.equal(rows.items[0].workId, work.id);
  assert.equal(reconciled.state, "failed");
  assert.deepEqual(rows.stageAttempts, [JSON.parse(JSON.stringify(reconciled))]);
  assert.deepEqual(repo.get("works", work.id), work);
  assert.equal(center.next({ runId: run.id }), null);
  assert.throws(() => center.retry({ attemptId: attempt.id }), /STOP_REQUESTED/);
});

test("a graph can run through a separately authorized publication task, but a directory request cannot grant fees", t => {
  const { center, draft, rpc, startInput } = fixture(t);
  const plan = rpc("save", { plan: draft, expectedRevision: null });
  const { source, ...request } = startInput(plan);
  assert.throws(() => center.runDirectory(request), /WORKFLOW_CONFIRMATION_REQUIRED/);
  assert.equal(center.list().runs.length, 0);
  const run = center.runForPublication(request, true);
  assert.equal(run.source, "publication_task");
  assert.deepEqual(run.snapshot.authorization, { text: true, music: true, publish: false });
  assert.equal(center.next({ runId: run.id }).stage, "lyric_write");
  assert.equal(center.next({ runId: run.id }).state, "ready");
});

function musicFixture(t, { secondSinger, instrumental, vocalGender, count, graph, browser, cover = false,
  sunoCn = false, sunoCreationMode = "custom", taskOwned = false, query, taskWithTail = false, downloadOriginalToFile, observeAssets,
  inspiration = "", sunoLyricSource }) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "rainfall-plan-fixture-"));
  t.after(() => {
    if (path.dirname(root) === parent && path.basename(root).startsWith("rainfall-plan-fixture-")) fs.rmSync(root, { recursive: true, force: true });
  });
  const x = fixture(t, { secondSinger, instrumental, vocalGender, root });
  const directory = path.join(root, "downloads");
  fs.mkdirSync(directory);
  setDownloadDirectory(x.repo, { root: directory, expectedRevision: 0 });
  const imageId = cover ? randomUUID() : undefined;
  if (imageId) {
    x.repo.save("settings", { id: "api-profile:" + imageId, kind: "image", providerId: sunoCn ? "doubao_image" : "local_image",
      label: "Fixture cover", modelId: sunoCn ? "doubao-seedream-5-5-261028" : "fixture", revision: 1, executionEnabled: false });
    saveGenerationConfig(x.repo, { role: "image", profileId: imageId, expectedRevision: 2 });
    const requests = new Map();
    x.studio.coverHandoff = () => ({
      request: input => requests.set(input.requestId, { id: input.requestId, workId: input.workId,
        context: { title: x.repo.get("works", input.workId).title } }),
      exportRequest: id => requests.get(id),
    });
  }
  const templateId = randomUUID();
  x.repo.save("promptTemplates", { id: templateId, revision: 1, name: "民谣引擎", content: "用叙事写一首民谣" });
  x.repo.save("accountLocalArtists", { ...x.artist, promptTemplateId: templateId, ...(sunoCn && {
    profile: { ...x.artist.profile, voicePersona: "低音", timbreWeight: 14, styleWeight: 54 },
  }) });
  const puleAccountId = browser ? randomUUID() : undefined;
  if (puleAccountId) {
    x.repo.save("accounts", { id: x.draft.workflow.accountId, name: "创作账号", provider: "fanqie" });
    const provider = sunoCn ? "suno_cn" : "yourmusic";
    x.repo.save("accounts", { id: puleAccountId, name: "专属音乐账号", provider });
    saveGenerationConfig(x.repo, { role: "music", profileId: null, expectedRevision: cover ? 3 : 2 });
    graph = { nodes: ["lyrics", "music:" + provider], edges: [{ from: "lyrics", to: "music:" + provider }] };
  }
  const writesLyrics = !instrumental && !(sunoCn && sunoCreationMode === "text" && !sunoLyricSource);
  const inputs = { title: "alternateTitle", alternateTitle: "title", style: "style", ...(writesLyrics ? { lyrics: "lyrics" } : {}) };
  const sunoInputs = sunoLyricSource ? { ...inputs, style: undefined, [sunoLyricSource]: "lyrics" } : inputs;
  const browserWorkflow = sunoCn ? { browserMusic: { accountId: puleAccountId, provider: "suno_cn", creationMode: sunoCreationMode, inputs: sunoInputs,
    coverImage: { providerId: "doubao_image", profileId: imageId, modelId: "doubao-seedream-5-0-pro-260628" } } }
    : { pule: { accountId: puleAccountId, inputs } };
  const plan = x.rpc("save", { plan: { ...x.draft, count, outputs: { ...x.draft.outputs, cover },
    ...(graph ? { workflow: { ...x.draft.workflow, graph, inspiration, ...(puleAccountId ? { platform: "fanqie", ...browserWorkflow } : {}) } } : {}) }, expectedRevision: null });
  let taskProgress, tail;
  if (taskWithTail) {
    tail = x.rpc("save", { plan: { ...plan, id: randomUUID(), title: "后续计划" }, expectedRevision: null });
    const task = callPublicationTasks(x.studio, "publicationTasks.save", { expectedRevision: null, task: {
      id: randomUUID(), title: "音频计划队列", execution: { kind: "manual" }, consent: true,
      steps: [{ kind: "plans", planIds: [plan.id, tail.id] }],
    } });
    const started = callPublicationTasks(x.studio, "publicationTasks.start", {
      id: task.id, expectedRevision: task.revision, requestId: randomUUID(),
    });
    taskProgress = () => callPublicationTasks(x.studio, "publicationTasks.history", { id: task.id }).find(row => row.id === started.id);
    tickPublicationTasks(x.studio);
  }
  const { source, ...start } = x.startInput(plan);
  const run = taskProgress ? x.center.list().runs.find(row => row.id === taskProgress().linked[0].id) :
    taskOwned ? x.center.runForPublication(start, false) : x.rpc("run", { ...start, source, confirmGeneration: true });
  const calls = [], downloads = [], fixtureErrors = [], tick = () => tickPlanCenter(x.studio);
  let originalsReady = false;
  let lostReceipt = false;
  const adapter = {
    async submitCustom(input, dispatch) {
      await dispatch();
      const n = calls.push(input);
      if (lostReceipt) return { state: "unknown", reason: "MUSIC_SUBMISSION_TIMEOUT" };
      return { state: "accepted", trackingId: "job-" + n, songIds: ["song-" + n + "-A", "song-" + n + "-B"] };
    },
    async query(ids) { return query ? query(ids) : { state: "known", songs: ids.map(id => ({ id,
      status: originalsReady ? "succeeded" : "processing", title: "model title", lyric: instrumental ? "" : "returned words",
      audio_url: "https://fixture.invalid/" + id, audio_delivery_status: "original", has_watermark: false })) }; },
    ...(downloadOriginalToFile ? { downloadToFile: downloadOriginalToFile } : {}),
    async download(url) {
      if (downloadOriginalToFile) throw Error("UNEXPECTED_BUFFER_DOWNLOAD");
      const id = new URL(url).pathname.slice(1); downloads.push(id); return { bytes: Buffer.from(id), mime: "audio/wav" };
    },
  };
  const makeRunner = () => createPlanPuleRunner({ available: () => true, generation: () => 1,
    ...(browser ? { browser: browser(root, puleAccountId) } : downloadOriginalToFile ? { browser: { stagingDirectory: path.join(root, "staging") } } : {}),
    credentials: { apiCredentialStatus: async identity => {
      if (sunoCn) assert.equal(identity.profileId, imageId);
      else assert.ok(!puleAccountId, "browser generation must use the selected account");
      return { configured: true };
    }, withMusicAdapter: async (_scope, f) => f(adapter) },
    rpc: async (method, raw) => {
      if (method === "internal.planPule.assets") observeAssets?.(raw.songs);
      try {
        const value = method === "internal.planCenter.stepLog" ? x.center.appendStepLog(raw)
          : await planPuleAction(x.studio, method.split(".").at(-1), raw);
        return { ok: true, value };
      }
      catch (error) { fixtureErrors.push(error.message); return { ok: false, error: { code: error.message } }; }
    } });
  const writeLyrics = (n, words = "灯下等你 " + n, style = "吉他民谣") => {
    const jobs = x.lyrics.ready();
    assert.equal(jobs.length, 1);
    const { id } = jobs[0];
    const record = (request, output) => recordLyricReply(x.lyrics, request, output);
    const request = x.lyrics.claim(id);
    const draft = { style, ...(writesLyrics ? { language: "中文", lyrics: words } : {}) };
    let result = record(request, draft);
    for (let retry = 0; retry < 3 && result.state === "ready" && result.phase === "generate"; retry++)
      result = record(x.lyrics.claim(id), draft);
    if (result.state === "ready" && result.phase === "score") {
      result = record(x.lyrics.claim(id), { analysis: "气口自然", lyrics: words, score: 98 });
    }
    if (result.state === "ready" && result.phase === "title") {
      record(x.lyrics.claim(id), { title: "窗灯 " + n, alternateTitle: "夜归 " + n });
    }
    tick();
    return request;
  };
  let runner = makeRunner();
  return { ...x, plan, run, tail, taskProgress, directory, calls, downloads, fixtureErrors, tick, writeLyrics, puleAccountId,
    pump: () => runner.pump(), restartRunner: () => { runner = makeRunner(); },
    importOriginalSunoWav: (id, choose) => runner.importOriginalSunoWav(id, choose),
    originals: ready => { originalsReady = ready; }, loseReceipt: () => { lostReceipt = true; } };
}

const checkpointWave = version => {
  const bytes = Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex");
  bytes.writeInt16LE(version === "A" ? 1 : 2, 44);
  return bytes;
};
const checkpointHash = version => createHash("sha256").update(checkpointWave(version)).digest("hex");

function writePlanAudio(file, version, bytes) {
  const wave = checkpointWave(version);
  wave.writeUInt32LE(bytes - 8, 4);
  wave.writeUInt32LE(bytes - 44, 40);
  const handle = fs.openSync(file, "wx");
  try {
    fs.writeFileSync(handle, wave);
    fs.ftruncateSync(handle, bytes);
  } finally {
    fs.closeSync(handle);
  }
}

async function fixtureAudioDigest(file) {
  const digest = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

test("Suno plan archives two 250 MB WAVs and resumes B only after the first oversized B", { timeout: 45_000 }, async t => {
  const downloads = [], wire = [];
  let submissions = 0;
  const x = musicFixture(t, {
    count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" },
    observeAssets: songs => wire.push(songs),
    browser: root => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async runSuno(_page, input, hooks, { prepareOnly, versions }) {
        const ids = [input.requestId + ":A", input.requestId + ":B"];
        if (prepareOnly) {
          await hooks.beforeGeneration();
          await hooks.beforeCharge("generation");
          submissions++;
          await hooks.identify(ids, [
            { title: input.title, providerId: "large-fixture-a" },
            { title: input.alternateTitle, providerId: "large-fixture-b" },
          ]);
          return;
        }
        for (const version of versions) {
          const index = version === "A" ? 0 : 1;
          const oversized = index && downloads.length === 1;
          downloads.push(version);
          await hooks.saveWave(version, ids[index], {
            async saveAs(file) { writePlanAudio(file, version, 250_000_000 + oversized); },
          }, index ? input.alternateTitle : input.title);
        }
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const first = x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  assert.equal(first.reason, "MUSIC_DOWNLOAD_SIZE_LIMIT");
  assert.deepEqual(downloads, ["A", "B"]);
  assert.match(first.result.sunoWavs.sha256[0], /^[0-9a-f]{64}$/u);
  assert.equal(first.result.sunoWavs.sha256[1], null);
  x.rpc("retry", { attemptId: first.id });
  x.advance();
  x.restartRunner();
  await x.pump();
  assert.deepEqual(downloads, ["A", "B", "B"]);
  assert.equal(submissions, 1);
  assert.equal(wire.length, 1);
  assert.deepEqual(wire[0].map(song => song.file.bytes), [250_000_000, 250_000_000]);
  assert.ok(wire[0].every(song => !("bytes" in song) && !("path" in song.file)));
  const [work] = x.repo.all("works");
  const assets = ["A", "B"].map(version => x.repo.get("assets", work.assets["audio_" + version]));
  assert.deepEqual(assets.map(asset => fs.statSync(asset.file).size), [250_000_000, 250_000_000]);
  assert.deepEqual(assets.map(asset => asset.sha256), wire[0].map(song => song.file.sha256));
  assert.notEqual(assets[0].sha256, assets[1].sha256);
});


test("Plan Pule browser archives original WAVs over 80 MiB by file reference", { timeout: 30_000 }, async t => {
  const staged = [], wire = [];
  const x = musicFixture(t, {
    count: 1, secondSinger: { name: "歌手乙" }, observeAssets: songs => wire.push(songs),
    browser: root => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async run(_page, input, hooks, _timeouts, phase) {
        const ids = ["pule-large-a", "pule-large-b"];
        if (phase.kind === "submit") {
          await hooks.beforeGeneration();
          await hooks.beforeCharge("generation", 1, []);
          await hooks.identify(ids);
          return;
        }
        for (const version of phase.versions) {
          const index = version === "A" ? 0 : 1;
          await hooks.saveWave(version, ids[index], {
            async saveAs(file) { staged.push(version); writePlanAudio(file, version, 90_000_000); },
          }, index ? input.alternateTitle : input.title);
        }
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  assert.deepEqual(staged, ["A", "B"]);
  assert.equal(wire.length, 1);
  assert.ok(wire[0].every(song => !("bytes" in song) && song.file.bytes === 90_000_000));
  const [work] = x.repo.all("works");
  assert.deepEqual(work.providerSongIds, ["pule-large-a", "pule-large-b"]);
  assert.deepEqual(["A", "B"].map((version, index) => {
    const asset = x.repo.get("assets", work.assets["audio_" + version]);
    assert.equal(fs.statSync(asset.file).size, 90_000_000);
    return asset.sha256 === wire[0][index].file.sha256;
  }), [true, true]);
  const runFolder = path.join(x.studio.root, "staging", "plan-pule-assets", x.run.id);
  assert.deepEqual(fs.readdirSync(runFolder), []);
});

for (const tampered of [false, true]) test(
  "Plan API downloads pass scoped file metadata to Core and " + (tampered ? "reject mismatched hashes" : "archive original files"), async t => {
  const filenames = [], wire = [];
  const x = musicFixture(t, {
    count: 1, secondSinger: { name: "歌手乙" }, observeAssets: songs => wire.push(songs),
    async downloadOriginalToFile(url, destination, options) {
      assert.ok(options.signal instanceof AbortSignal);
      const id = new URL(url).pathname.slice(1);
      filenames.push(destination);
      writePlanAudio(destination, id.endsWith("-A") ? "A" : "B", 4_096);
      return { bytes: 4_096, sha256: tampered && id.endsWith("-A") ? "0".repeat(64) : await fixtureAudioDigest(destination), mime: "audio/wav" };
    },
  });
  x.tick();
  x.writeLyrics(1);
  x.originals(true);
  await x.pump();
  await x.pump();
  assert.equal(filenames.length, 2);
  assert.equal(wire.length, 1);
  assert.ok(wire[0].every(song => !("bytes" in song) && song.file.bytes === 4_096));
  assert.ok(filenames.every(name => {
    const relative = path.relative(path.join(x.studio.root, "staging", "plan-pule-assets", x.run.id), name);
    return /^[a-f0-9]{64}[\\/][AB]\.audio$/u.test(relative);
  }));
  const stage = x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  if (tampered) {
    assert.equal(x.repo.all("works").length, 0);
    assert.equal(x.repo.all("assets").length, 0);
    assert.equal(stage.reason, "PLAN_MUSIC_STAGING_INVALID");
  } else {
    const [work] = x.repo.all("works");
    assert.equal(stage.state, "succeeded");
    assert.deepEqual(["A", "B"].map(version => x.repo.get("assets", work.assets["audio_" + version]).sha256),
      wire[0].map(song => song.file.sha256));
  }
  assert.ok(filenames.every(filename => !fs.existsSync(filename)));
});


test("Suno receipt checkpoints preserve verified rows and WAV hashes through the terminal write", t => {
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, browser: () => ({}) });
  x.tick();
  x.writeLyrics(1);
  const [item] = x.center.list().items;
  const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
  const { attemptId } = planPuleAction(x.studio, "claim", scope);
  const requestId = randomUUID();
  const basic = { trackingId: "suno-cn:" + requestId, songIds: [requestId + ":A", requestId + ":B"] };
  const sunoRows = [
    { title: "已改名 A", providerId: "fixture-a", createdAt: "2026-11-20 15:00" },
    { title: "平台原名 B", createdAt: "2026-11-20 15:00:00 · 04:12", coverKey: "a".repeat(64) },
  ];
  const store = receipt => planPuleAction(x.studio, "checkpointSunoReceipt", { ...scope, attemptId, receipt });
  const saved = store({ ...basic, sunoRows, sunoWavs: { requestId, sha256: [checkpointHash("A"), null] } });
  assert.deepEqual(saved.result.sunoRows, sunoRows);

  const differentRequest = randomUUID();
  assert.throws(() => store({ trackingId: "suno-cn:" + differentRequest, songIds: [differentRequest + ":A", differentRequest + ":B"] }),
    /MUSIC_RECEIPT_INVALID/u);
  assert.throws(() => store({ ...basic, sunoRows: [{ ...sunoRows[0], providerId: "different-a" }, sunoRows[1]] }),
    /MUSIC_RECEIPT_INVALID/u);
  assert.throws(() => store({ ...basic, sunoRows: [sunoRows[0], { ...sunoRows[1], coverKey: "b".repeat(64) }] }),
    /MUSIC_RECEIPT_INVALID/u);
  assert.throws(() => store({ ...basic, sunoWavs: { requestId, sha256: ["3".repeat(64), null] } }),
    /MUSIC_RECEIPT_INVALID/u);

  const renamed = { ...sunoRows[1], title: "已改名 B", createdAt: "2026-11-20 15:00:00" };
  store({
    ...basic,
    sunoRows: [{ title: sunoRows[0].title, createdAt: sunoRows[0].createdAt }, renamed],
    sunoWavs: { requestId, sha256: [null, checkpointHash("B")] },
  });
  const finalized = planPuleAction(x.studio, "record", { ...scope, attemptId, status: "succeeded", receipt: basic });
  assert.deepEqual(finalized.result, {
    ...basic,
    sunoRows: [sunoRows[0], renamed],
    sunoWavs: { requestId, sha256: [checkpointHash("A"), checkpointHash("B")] },
  });
});

for (const failedVersion of ["A", "B"]) test(`Suno receipt checkpoints resume the original pair after a rename error and only retry missing ${failedVersion} WAV`, async t => {
  const writes = [];
  const visits = [];
  const readyVersion = failedVersion === "A" ? "B" : "A";
  const failure = `SUNO_CN_WAV_PROVIDER_TIMEOUT_${failedVersion}`;
  let submissions = 0;
  let requestId;
  let originalRows;
  const x = musicFixture(t, {
    count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" },
    browser: root => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async runSuno(_page, input, hooks, { prepareOnly, versions, resumeRows }) {
        const ids = [input.requestId + ":A", input.requestId + ":B"];
        if (prepareOnly) {
          requestId = input.requestId;
          originalRows = [
            { title: input.title, providerId: "original-a" },
            { title: "Original unrenamed B", providerId: "original-b" },
          ];
          await hooks.beforeGeneration();
          await hooks.beforeCharge("generation");
          submissions++;
          await hooks.identify(ids, originalRows);
          await hooks.identify(ids);
          throw Error("SUNO_CN_RENAME_MENU_UNAVAILABLE");
        }
        assert.equal(input.requestId, requestId);
        assert.deepEqual(resumeRows, originalRows);
        await assert.rejects(hooks.beforeCharge("generation"), /SUNO_CN_WAV_RECOVERY_REQUIRED/u);
        visits.push(versions);
        for (const version of versions) {
          if (version === failedVersion && visits.length === 1) continue;
          const index = version === "A" ? 0 : 1;
          await hooks.saveWave(version, ids[index], { async saveAs(file) {
            writes.push(version);
            fs.writeFileSync(file, checkpointWave(version));
          } }, version === "A" ? input.title : input.alternateTitle);
        }
        if (visits.length === 1) throw Error(failure);
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const submit = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(submit.state, "succeeded");
  assert.deepEqual(submit.result.sunoRows, originalRows);

  await x.pump();
  const failed = x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  assert.equal(failed.reason, failure);
  assert.deepEqual(failed.result.sunoWavs.sha256, ["A", "B"].map(version => version === failedVersion ? null : checkpointHash(version)));
  x.rpc("retry", { attemptId: failed.id });
  x.advance();
  x.restartRunner();
  await x.pump();
  assert.deepEqual(visits, [["A", "B"], [failedVersion]]);
  assert.deepEqual(writes, [readyVersion, failedVersion]);
  assert.equal(submissions, 1);
  const [work] = x.repo.all("works");
  assert.deepEqual(work.providerSongIds, submit.result.songIds);
  assert.equal(x.repo.get("assets", work.assets.audio_A).sha256, checkpointHash("A"));
  assert.equal(x.repo.get("assets", work.assets.audio_B).sha256, checkpointHash("B"));
});

for (const complete of [true, false]) test(
  "Suno receipt checkpoints verify staged WAVs when the old receipt " + (complete ? "has both hashes" : "is missing a version"),
  async t => {
    let opened = 0;
    const x = musicFixture(t, {
      count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" },
      browser: root => ({
        stagingDirectory: path.join(root, "staging"),
        async withTaskPage() { opened++; throw Error("UNEXPECTED_BROWSER_OPEN"); },
      }),
    });
    x.tick();
    x.writeLyrics(1);
    const [item] = x.center.list().items;
    const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
    const { attemptId } = planPuleAction(x.studio, "claim", scope);
    const requestId = randomUUID();
    const receipt = {
      trackingId: "suno-cn:" + requestId,
      songIds: [requestId + ":A", requestId + ":B"],
      sunoWavs: { requestId, sha256: [checkpointHash("A"), complete ? checkpointHash("B") : null] },
    };
    const folder = path.join(x.studio.root, "staging", "suno-cn", requestId);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "A.wav"), checkpointWave("A"));
    if (complete) fs.writeFileSync(path.join(folder, "B.wav"), checkpointWave("B"));
    planPuleAction(x.studio, "checkpointSunoReceipt", { ...scope, attemptId, receipt });
    const restart = new PlanCenterService(x.repo, x.center.options);
    assert.equal(restart.list().stageAttempts.find(row => row.id === attemptId).state, "succeeded");
    await x.pump();
    assert.equal(opened, 0);
    const assets = x.center.list().stageAttempts.find(row => row.stage === "music_assets");
    const [work] = x.repo.all("works");
    if (complete) {
      assert.equal(assets.state, "succeeded");
      assert.equal(x.repo.get("assets", work.assets.audio_A).sha256, checkpointHash("A"));
      assert.equal(x.repo.get("assets", work.assets.audio_B).sha256, checkpointHash("B"));
    } else {
      assert.equal(assets.reason, "SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
      assert.equal(work, undefined);
      assert.equal(fs.existsSync(path.join(folder, "A.wav")), true);
      const userWav = path.join(x.studio.root, "exported-original-B.wav");
      fs.writeFileSync(userWav, checkpointWave("B"));
      assert.equal(await x.importOriginalSunoWav(assets.id, async () => null), false);
      assert.equal(x.center.list().stageAttempts.find(row => row.id === assets.id).state, "failed");
      await assert.rejects(x.importOriginalSunoWav(assets.id, async () => path.join(folder, "A.wav")),
        /SUNO_CN_WAV_IMPORT_DUPLICATE/u);
      assert.equal(fs.existsSync(path.join(folder, "B.wav")), false);
      assert.equal(await x.importOriginalSunoWav(assets.id, async (version, title) => {
        assert.deepEqual([version, title], ["B", "窗灯1"]);
        return userWav;
      }), true);
      x.restartRunner();
      x.advance();
      await x.pump();
      assert.equal(opened, 0);
      const [recovered] = x.repo.all("works");
      assert.deepEqual(recovered.providerSongIds, receipt.songIds);
      assert.equal(x.repo.get("assets", recovered.assets.audio_A).sha256, checkpointHash("A"));
      assert.equal(x.repo.get("assets", recovered.assets.audio_B).sha256, checkpointHash("B"));
      assert.deepEqual(fs.readFileSync(userWav), checkpointWave("B"));
      assert.equal(x.center.list().stageAttempts.filter(row => row.stage === "music_submit").length, 1);
    }
  },
);

test("Suno checkpoints live WAV downloads without a reopening identity and archives without another page visit", async t => {
  let visits = 0;
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" },
    browser: root => ({ stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { visits++; return run({}); },
      async runSuno(_page, input, hooks, { prepareOnly, downloadPinnedRowsIfNeeded, versions }) {
        assert.equal(prepareOnly && downloadPinnedRowsIfNeeded, true);
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        const ids = [input.requestId + ":A", input.requestId + ":B"];
        await hooks.identify(ids);
        for (const version of versions) {
          const index = version === "A" ? 0 : 1;
          await hooks.saveWave(version, ids[index], { async saveAs(file) { fs.writeFileSync(file, checkpointWave(version)); } },
            index === 0 ? input.title : input.alternateTitle);
        }
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const submit = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.deepEqual(submit.result.sunoWavs.sha256, [checkpointHash("A"), checkpointHash("B")]);
  assert.equal(submit.result.sunoRows, undefined);
  x.restartRunner();
  await x.pump();
  assert.equal(visits, 1);
  const [work] = x.repo.all("works");
  assert.equal(x.repo.get("assets", work.assets.audio_B).sha256, checkpointHash("B"));
});

test("Suno missing WAV identity lets the next round finish before the task advances", async t => {
  const submitted = [];
  const x = musicFixture(t, { count: 2, cover: true, sunoCn: true, taskWithTail: true,
    browser: root => ({ stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async runSuno(_page, input, hooks, { prepareOnly }) {
        assert.equal(prepareOnly, true);
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        submitted.push(input.title);
        await hooks.identify([input.requestId + ":A", input.requestId + ":B"]);
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  assert.equal(x.center.list().items.find(item => item.ordinal === 1).reason, "SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
  tickPublicationTasks(x.studio);
  assert.equal(x.taskProgress().linked.length, 1);
  assert.deepEqual(x.taskProgress().planFailures ?? [], []);
  x.tick();
  x.writeLyrics(2);
  await x.pump();
  await x.pump();
  assert.deepEqual(submitted, ["夜归1", "夜归2"]);
  tickPublicationTasks(x.studio);
  assert.equal(x.taskProgress().linked.at(-1).planId, x.tail.id);
  assert.deepEqual(x.taskProgress().planFailures, [{ planId: x.plan.id, reason: "SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING" }]);
});

const structureLyrics = [
  "[Verse 1 | 慢板 | 中阮 | 弱]",
  "这一针扎进指尖~",
  "",
  "[Interlude · 中阮过门]",
  "",
  "[Pre-Chorus | 蓄势]",
  "> 你欠的那声回来‿",
  "还是你走得太快∧",
  "衣角收口那一针...",
  "（收声）",
].join("\n");

for (const sunoCn of [true, false]) {
  test(`structured plan lyrics survive a new ${sunoCn ? "Suno CN" : "Pule"} browser submission and archive`, async t => {
    const x = musicFixture(t, { count: 1, cover: sunoCn, sunoCn, secondSinger: { name: "歌手乙" },
      browser: () => ({}) });
    x.tick();
    const original = structureLyrics.replaceAll("\n", "\r\n");
    x.writeLyrics(1, original);
    const [item] = x.center.list().items;
    const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
    const submission = planPuleAction(x.studio, "claim", scope);
    assert.equal(item.material.lyrics, original);
    assert.equal(submission.custom.lyrics, original);
    const requestId = randomUUID();
    const receipt = sunoCn
      ? { trackingId: "suno-cn:" + requestId, songIds: [requestId + ":A", requestId + ":B"],
        sunoRows: [{ title: submission.custom.title, providerId: "new-a" }, { title: submission.custom.alternateTitle, providerId: "new-b" }] }
      : { trackingId: "pule-browser:new-a", songIds: ["new-a", "new-b"] };
    planPuleAction(x.studio, "record", { ...scope, attemptId: submission.attemptId, status: "succeeded", receipt });
    const submitted = x.center.list().stageAttempts.find(row => row.id === submission.attemptId);
    assert.equal(x.repo.get("settings", "plan-center:music-lyrics-format:" + submitted.id).value, "structured-v2");
    assert.deepEqual(submitted.result, receipt);

    const assetsScope = { ...scope, stage: "music_assets" };
    const assetTask = planPuleAction(x.studio, "claim", assetsScope);
    assert.deepEqual(assetTask.receipt, receipt);
    assert.equal(assetTask.custom.lyrics, original);
    const songs = receipt.songIds.map((id, i) => ({ id, title: i ? submission.custom.alternateTitle : submission.custom.title,
      lyrics: "", mime: "audio/wav", bytes: Buffer.from(id) }));
    await planPuleAction(x.studio, "assets", { ...assetsScope, attemptId: assetTask.attemptId, songs });
    const [work] = x.repo.all("works");
    assert.equal(work.lyrics, original);
    assert.ok(work.assets.audio_A && work.assets.audio_B);
  });
}

test("a plan repairs only the duplicate name and submits its reviewed lyric with the fixed A/B titles", t => {
  const x = musicFixture(t, { count: 1, browser: () => ({}) });
  x.tick();
  const [ready] = x.lyrics.ready();
  const [originalAttempt] = x.center.list().stageAttempts;
  const [item] = x.center.list().items;
  assert.equal(originalAttempt.externalTaskId, ready.id);
  const stored = x.repo.get("lyricJobs", ready.id);
  const draft = { style: "Acoustic guitar, soft piano", lyrics: structureLyrics.replaceAll("\n", "\r\n"), language: "中文" };
  const duplicate = "风停在月台", retained = "雨滴和车窗";
  x.repo.save("lyricJobs", { ...stored, id: randomUUID(), createdAt: "2026-11-19T00:00:00Z", state: "complete",
    versions: [{ id: randomUUID(), title: "站台月光", alternateTitle: duplicate, style: draft.style, review: null }] });
  const next = output => recordLyricReply(x.lyrics, x.lyrics.claim(ready.id), output);
  const approved = draft.lyrics.replace("这一针", "那一针");
  next(draft);
  next({ analysis: "精简动作描写", score: 86, lyrics: approved });
  const firstNaming = x.lyrics.claim(ready.id);
  assert.match(firstNaming.messages[1].content, /风停在月台/u);
  const invalid = recordLyricReply(x.lyrics, firstNaming, { title: duplicate, alternateTitle: retained });
  assert.deepEqual(invalid.versions, []);
  assert.equal(invalid.phase, "title");
  x.tick();
  const [waiting] = x.center.list().stageAttempts;
  assert.equal(waiting.id, originalAttempt.id);
  assert.equal(waiting.reason, "LYRIC_GENERATING_TITLES");
  assert.deepEqual(planPuleAction(x.studio, "list", {}), []);

  const secondNaming = x.lyrics.claim(ready.id);
  assert.ok(secondNaming.messages[1].content.includes(approved));
  assert.ok(secondNaming.messages[1].content.includes('保留的歌名：{"alternateTitle":"雨滴和车窗"}'));
  const completed = recordLyricReply(x.lyrics, secondNaming, { title: "给窗边的一封信" });
  assert.equal(completed.state, "complete");
  x.tick();
  const [succeeded] = x.center.list().stageAttempts;
  assert.equal(succeeded.id, originalAttempt.id);
  assert.equal(succeeded.state, "succeeded");
  assert.equal(succeeded.reason, "LYRIC_TITLE_REPAIRED");
  const [task] = planPuleAction(x.studio, "list", {});
  assert.deepEqual(task, { runId: x.run.id, itemId: item.id, stage: "music_submit" });
  const submission = planPuleAction(x.studio, "claim", task);
  assert.equal(submission.custom.title, retained);
  assert.equal(submission.custom.alternateTitle, "给窗边的一封信");
  assert.equal(submission.custom.lyrics, approved);
  assert.equal(submission.custom.style, draft.style);
});

test("a task-center Suno instrumental plan takes a title and style reply straight to naming", t => {
  const x = musicFixture(t, { count: 1, instrumental: true, sunoCn: true, sunoCreationMode: "text",
    cover: true, taskOwned: true, browser: () => ({}) });
  x.tick();
  const job = x.lyrics.ready()[0];
  const draft = x.lyrics.claim(job.id);
  assert.match(draft.messages[0].content, /纯音乐/u);
  const ready = recordLyricReply(x.lyrics, draft, { kind: "inspiration", title: "候选", 风格描述: "云水古琴", language: "" });
  assert.equal(ready.phase, "title");
  const names = x.lyrics.claim(job.id);
  assert.doesNotMatch(names.messages[1].content, /\[优化后的歌词\]/u);
  recordLyricReply(x.lyrics, names, { title: "云水长夜", alternateTitle: "夜坐听泉" });
  x.tick();
  const [item] = x.center.list().items;
  const stage = x.center.list().stageAttempts.find(attempt => attempt.stage === "lyric_write");
  assert.equal(stage.state, "succeeded");
  assert.equal(stage.result.hasLyricReview, undefined);
  assert.equal(item.material.lyrics, null);
  const task = planPuleAction(x.studio, "claim", { runId: x.run.id, itemId: item.id, stage: "music_submit" });
  assert.equal(task.custom.creationMode, "text");
  assert.equal(task.custom.instrumental, true);
  assert.equal(task.custom.inspiration, "云水古琴");
  assert.equal(task.custom.lyrics, "");
});

test("an instrumental plan waits during three automatic rewrites, then supports explicit title repair", t => {
  const x = musicFixture(t, { count: 1, instrumental: true, browser: () => ({}) });
  x.tick();
  const [job] = x.lyrics.ready();
  const [originalAttempt] = x.center.list().stageAttempts;
  const stored = x.repo.get("lyricJobs", job.id);
  const style = "♩=60", duplicate = "窗外的薄雾", retained = "深夜的第一班车";
  x.repo.save("lyricJobs", { ...stored, id: randomUUID(), createdAt: "2026-11-19T00:00:00Z", state: "complete",
    versions: [{ id: randomUUID(), title: duplicate, alternateTitle: "另一侧的薄雾", style, review: null }] });
  const next = output => recordLyricReply(x.lyrics, x.lyrics.claim(job.id), output);
  for (let round = 0; round <= 3; round++) {
    assert.equal(next({ style }).phase, "title");
    for (let index = 0; index < 3; index++) next({ title: duplicate, alternateTitle: retained });
    if (round < 3) {
      x.tick();
      const [waiting] = x.center.list().stageAttempts;
      assert.equal(waiting.id, originalAttempt.id);
      assert.equal(waiting.state, "waiting");
      assert.equal(waiting.reason, "LYRIC_CREATING_DRAFT");
      assert.deepEqual(planPuleAction(x.studio, "list", {}), []);
    }
  }
  const failedJob = x.lyrics.read(job.id);
  assert.equal(failedJob.reason, "LYRIC_TITLE_DUPLICATE_EXHAUSTED");
  assert.equal(failedJob.titleRepairPending, true);
  x.tick();
  const [failed] = x.center.list().stageAttempts;
  assert.equal(failed.id, originalAttempt.id);
  assert.equal(failed.state, "failed");
  assert.deepEqual(planPuleAction(x.studio, "list", {}), []);

  x.rpc("retry", { attemptId: failed.id });
  x.tick();
  const [retry] = x.lyrics.ready();
  assert.notEqual(retry.id, job.id);
  assert.equal(x.lyrics.read(retry.id).phase, "title");
  const continued = x.lyrics.claim(retry.id);
  assert.ok(continued.messages[1].content.includes(style));
  assert.ok(continued.messages[1].content.includes('保留的歌名：{"alternateTitle":"深夜的第一班车"}'));
  const completed = recordLyricReply(x.lyrics, continued, { title: "路边停着一盏灯" });
  assert.equal(completed.state, "complete");
  assert.equal(completed.versions[0].style, style);
  assert.deepEqual(x.lyrics.read(job.id), failedJob);
  x.tick();
  const [preserved, newAttempt] = x.center.list().stageAttempts;
  assert.deepEqual(preserved, failed);
  assert.equal(newAttempt.state, "succeeded");
  assert.equal(x.center.next({ runId: failed.runId }).stage, "music_submit");
});

for (const reason of ["LYRIC_TITLE_DUPLICATE_EXHAUSTED", "LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT"]) {
  test("explicit retry of an old title failure starts the new pipeline and preserves the old job (" + reason + ")", t => {
    const x = musicFixture(t, { count: 1, browser: () => ({}) });
    x.tick();
    const [job] = x.lyrics.ready();
    const [stage] = x.center.list().stageAttempts;
    const { pipelineVersion, ...stored } = x.repo.get("lyricJobs", job.id);
    const original = { ...stored, state: "blocked", reason, versions: [] };
    x.repo.save("lyricJobs", original);
    x.tick();
    assert.equal(x.center.list().runs[0].state, "blocked");
    assert.deepEqual(x.lyrics.ready(), []);
    x.rpc("retry", { attemptId: stage.id });
    x.tick();
    const request = x.lyrics.claim(x.lyrics.ready()[0].id);
    assert.equal(request.phase, "generate");
    assert.notEqual(request.jobId, job.id);
    assert.ok(request.messages[1].content.startsWith("用叙事写一首民谣"));
    assert.deepEqual(x.repo.get("lyricJobs", job.id), original);
    const [oldAttempt, newAttempt] = x.center.list().stageAttempts;
    assert.equal(oldAttempt.id, stage.id);
    assert.equal(oldAttempt.reason, reason);
    assert.equal(newAttempt.runId, stage.runId);
    assert.equal(newAttempt.itemId, stage.itemId);
    assert.equal(newAttempt.externalTaskId, request.jobId);
  });
}

test("structured plan lyrics send the selected AI lyric to the music API verbatim", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  const original = structureLyrics.replaceAll("\n", "\r\n");
  x.writeLyrics(1, original);
  await x.pump();
  assert.deepEqual(x.fixtureErrors, []);
  assert.deepEqual(x.calls.map(call => call.lyrics), [original]);
});

test("Suno text mode uses the full style without requiring or scoring lyrics", t => {
  const x = musicFixture(t, { count: 1, sunoCn: true, sunoCreationMode: "text", cover: true, browser: () => ({}) });
  x.tick();
  const style = "国风；[主歌 | 古筝+箫]。";
  x.writeLyrics(1, "", style);
  const [item] = x.center.list().items;
  const [stage] = x.center.list().stageAttempts;
  assert.equal(stage.state, "succeeded");
  assert.equal(stage.result.hasLyricReview, undefined);
  assert.equal(item.material.lyrics, null);
  const task = planPuleAction(x.studio, "claim", { runId: x.run.id, itemId: item.id, stage: "music_submit" });
  assert.equal(task.custom.creationMode, "text");
  assert.equal(task.custom.inspiration, style);
  assert.equal(task.custom.style, style);
  assert.equal(task.custom.preserveStyle, true);
  assert.equal(task.custom.lyrics, "");
});

test("Suno text sends the explicitly mapped final lyrics as inspiration verbatim", t => {
  const x = musicFixture(t, { count: 1, sunoCn: true, sunoCreationMode: "text", sunoLyricSource: "inspiration",
    cover: true, browser: () => ({}) });
  const lyrics = "[Verse | 中阮]\n遥望灯台~\n（收声）";
  x.tick();
  x.writeLyrics(1, lyrics);
  const [item] = x.center.list().items;
  const task = planPuleAction(x.studio, "claim", { runId: x.run.id, itemId: item.id, stage: "music_submit" });
  assert.equal(task.custom.inspiration, lyrics);
  assert.equal(task.custom.style, "吉他民谣");
  assert.equal(task.custom.lyrics, "");
});

test("Suno text marks an over-limit mapped lyric failed before any submission", t => {
  const x = musicFixture(t, { count: 1, sunoCn: true, sunoCreationMode: "text", sunoLyricSource: "style",
    cover: true, browser: () => ({}) });
  x.tick();
  x.writeLyrics(1, "灯" + "~".repeat(1000));
  const [item] = x.center.list().items;
  const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
  assert.equal(planPuleAction(x.studio, "claim", scope), null);
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "failed");
  assert.equal(attempt.reason, "WORKFLOW_SUNO_CN_INSPIRATION_INVALID");
  assert.deepEqual(planPuleAction(x.studio, "list", {}), []);
});

test("structured plan lyrics use the final original when a failed browser submission is explicitly retried", t => {
  for (const format of [undefined, "structured-v1", "structured-v2"]) {
    const x = musicFixture(t, { count: 1, browser: () => ({}) });
    x.tick();
    const original = structureLyrics.replaceAll("\n", "\r\n");
    x.writeLyrics(1, original);
    const [item] = x.center.list().items;
    const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
    const attemptId = format === "structured-v2" ? planPuleAction(x.studio, "claim", scope).attemptId : x.center.claim(scope).id;
    if (format === "structured-v1") x.repo.save("settings", { id: "plan-center:music-lyrics-format:" + attemptId, value: format });
    planPuleAction(x.studio, "record", { ...scope, attemptId, status: "failed", reason: "FIXTURE_PRE_DISPATCH_ERROR" });
    const retry = x.rpc("retry", { attemptId });
    assert.equal(retry.ordinal, 2);
    const claimed = planPuleAction(x.studio, "claim", scope);
    assert.equal(claimed.attemptId, retry.id);
    assert.equal(claimed.custom.lyrics, original);
    assert.equal(x.repo.get("settings", "plan-center:music-lyrics-format:" + retry.id).value, "structured-v2");
    assert.equal(x.repo.maybe("settings", "plan-center:music-lyrics-format:" + attemptId)?.value, format);
  }
});

test("API originals become available after polling and keep the paid receipt", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const asset = () => x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  assert.equal(asset().reason, "MUSIC_ORIGINAL_PENDING");
  x.originals(true);
  x.advance(20 * 60_000);
  await x.pump();
  assert.equal(asset().state, "succeeded");
  assert.equal(x.calls.length, 1);
});

test("API original polling expires across a runner restart without another submission", async t => {
  const x = musicFixture(t, { count: 1, taskWithTail: true, query: () => ({ state: "pending" }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  x.restartRunner();
  x.advance(20 * 60_000);
  await x.pump();
  const stages = x.center.list().stageAttempts;
  assert.equal(stages.find(row => row.stage === "music_assets").reason, "MUSIC_ORIGINAL_WAIT_EXPIRED");
  assert.deepEqual(stages.find(row => row.stage === "music_submit").result.songIds, ["song-1-A", "song-1-B"]);
  assert.equal(x.calls.length, 1);
  tickPublicationTasks(x.studio);
  tickPublicationTasks(x.studio);
  assert.deepEqual(x.taskProgress().planFailures, [{ planId: x.plan.id, reason: "MUSIC_ORIGINAL_WAIT_EXPIRED" }]);
  assert.equal(x.taskProgress().linked.at(-1).planId, x.tail.id);
});

for (const mode of ["preferred", "fallback", "pair"]) {
  test(`API music archives the available original according to the ${mode} recording policy`, async t => {
    let preferred;
    const x = musicFixture(t, { count: 1, ...(mode === "pair" ? { secondSinger: { name: "歌手乙" } } : {}),
      query: ids => ({ state: "known", songs: ids.map((id, index) => index === preferred
        ? { id, status: "processing" }
        : { id, status: "succeeded", audio_url: "https://fixture.invalid/" + id, title: "Model title", lyric: "returned" }) }),
    });
    const item = x.center.list().items.find(row => row.runId === x.run.id);
    const configuredIndex = parseInt(createHash("sha256").update(JSON.stringify(item.id)).digest("hex").slice(0, 2), 16) % 2;
    preferred = mode === "preferred" ? 1 - configuredIndex : configuredIndex;
    x.tick();
    x.writeLyrics(1);
    await x.pump();
    await x.pump();
    const asset = () => x.center.list().stageAttempts.find(row => row.stage === "music_assets");
    if (mode !== "preferred") {
      assert.equal(asset().reason, "MUSIC_ORIGINAL_PENDING");
      x.advance(20 * 60_000);
      await x.pump();
    }
    if (mode === "pair") {
      assert.equal(asset().reason, "MUSIC_ORIGINAL_WAIT_EXPIRED");
      assert.deepEqual(x.downloads, []);
    } else {
      assert.equal(asset().state, "succeeded");
      assert.deepEqual(x.downloads, [preferred === 0 ? "song-1-B" : "song-1-A"]);
    }
    assert.equal(x.calls.length, 1);
  });
}

test("API query requires five consecutive errors and remembers them across runner restarts", async t => {
  let outcome = "error";
  const queries = [];
  const x = musicFixture(t, { count: 1, query: ids => {
    queries.push(ids);
    return { state: outcome, ...(outcome === "known" ? { songs: ids.map(id => ({
      id, status: "succeeded", audio_url: "https://fixture.invalid/" + id, title: "Model title", lyric: "returned",
    })) } : {}) };
  } });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const asset = () => x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  const poll = async n => { for (let i = 0; i < n; i++) { x.advance(); await x.pump(); } };
  await poll(4);
  assert.equal(asset().reason, "MUSIC_ORIGINAL_QUERY_RETRY");
  outcome = "pending";
  await poll(1);
  outcome = "error";
  await poll(4);
  assert.equal(asset().state, "waiting");
  x.restartRunner();
  await poll(1);
  assert.equal(asset().state, "failed");
  assert.equal(asset().reason, "MUSIC_ORIGINAL_QUERY_FAILED");
  x.rpc("retry", { attemptId: asset().id });
  outcome = "known";
  await poll(1);
  assert.equal(x.center.list().stageAttempts.filter(row => row.stage === "music_assets").at(-1).state, "succeeded");
  assert.ok(queries.every(ids => ids[0] === "song-1-A" && ids[1] === "song-1-B"));
  assert.equal(x.calls.length, 1);
});

test("a malformed existing receipt settles the waiting download without replaying submission", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const submitted = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  const malformed = { ...submitted.result, songIds: ["old-song"] };
  new CenterStore(x.repo).put("stage", { ...submitted, result: malformed });
  x.advance();
  await x.pump();
  const stages = x.center.list().stageAttempts;
  assert.equal(stages.find(row => row.stage === "music_assets").reason, "MUSIC_RECEIPT_INVALID");
  assert.deepEqual(stages.find(row => row.id === submitted.id).result, malformed);
  assert.equal(x.calls.length, 1);
});

test("a changed API profile settles the waiting download and preserves the original receipt", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const key = "api-profile:" + x.run.snapshot.music.profileId;
  const profile = x.repo.get("settings", key);
  x.repo.save("settings", { ...profile, revision: profile.revision + 1 });
  x.advance();
  await x.pump();
  const stages = x.center.list().stageAttempts;
  assert.equal(stages.find(row => row.stage === "music_assets").reason, "PROFILE_REVISION_CHANGED");
  assert.deepEqual(stages.find(row => row.stage === "music_submit").result.songIds, ["song-1-A", "song-1-B"]);
  assert.equal(x.calls.length, 1);
});

for (const legacy of [true, false]) {
  test(`an API profile change before the first download respects the ${legacy ? "legacy ready" : "frozen blocked"} gate`, async t => {
    const x = musicFixture(t, { count: 1 });
    x.tick();
    x.writeLyrics(1);
    await x.pump();
    assert.equal(x.center.list().stageAttempts.some(row => row.stage === "music_assets"), false);
    if (legacy) {
      const store = new CenterStore(x.repo);
      const current = store.get("run", x.run.id);
      store.put("run", { ...current, snapshot: { ...current.snapshot, routeSnapshot: undefined } });
    }
    const key = "api-profile:" + x.run.snapshot.music.profileId;
    const profile = x.repo.get("settings", key);
    x.repo.save("settings", { ...profile, revision: profile.revision + 1 });
    const next = x.center.next({ runId: x.run.id });
    assert.equal(next.stage, "music_assets");
    assert.equal(next.state, legacy ? "ready" : "blocked");
    if (!legacy) {
      assert.throws(() => planPuleAction(x.studio, "claim", { runId: next.runId, itemId: next.itemId, stage: next.stage }),
        /PROFILE_REVISION_CHANGED/);
    }
    await x.pump();
    const stages = x.center.list().stageAttempts;
    const assets = stages.filter(row => row.stage === "music_assets");
    if (legacy) assert.deepEqual(assets.map(({ state, reason }) => ({ state, reason })),
      [{ state: "failed", reason: "PROFILE_REVISION_CHANGED" }]);
    else assert.deepEqual(assets, []);
    assert.deepEqual(stages.find(row => row.stage === "music_submit").result.songIds, ["song-1-A", "song-1-B"]);
    assert.equal(x.calls.length, 1);
    assert.deepEqual(x.downloads, []);
  });
}

test("a running browser task does not prevent a later task on the same account from opening its own window", { timeout: 3000 }, async () => {
  const accountId = randomUUID();
  const runs = [randomUUID(), randomUUID()];
  const queue = [runs[0]];
  const opened = new Map();
  const firstStarted = Promise.withResolvers(), secondStarted = Promise.withResolvers();
  const holdSecond = Promise.withResolvers();
  const records = [];
  const closes = [];
  const runner = createPlanPuleRunner({
    available: () => true, generation: () => 1,
    credentials: {},
    async rpc(method, input) {
      const success = value => ({ ok: true, value });
      switch (method.split(".").at(-1)) {
        case "list": return success(queue.map(runId => ({ runId, itemId: runId + ":item:1", stage: "music_submit" })));
        case "claim": return success({ ...input, attemptId: randomUUID(), custom: { title: input.runId, style: "吉他民谣", lyrics: "灯下等你" },
          browser: { accountId, artistId: randomUUID(), provider: "yourmusic" } });
        case "current":
        case "authorizeBrowserSubmission": return success(true);
        case "record": records.push(input); return success();
        default: assert.fail(method);
      }
    },
    browser: {
      stagingDirectory: os.tmpdir(),
      async withTaskPage(scope, signal, run) {
        assert.equal(scope.accountId, accountId);
        assert.equal(scope.provider, "yourmusic");
        assert.ok(!opened.has(scope.runId));
        opened.set(scope.runId, signal);
        await run({ id: scope.runId, signal });
      },
      async closeTaskWindow(id) { closes.push(id); },
      async run(page, _input, hooks) {
        if (page.id === runs[0]) {
          await hooks.beforeGeneration();
          firstStarted.resolve();
          await new Promise((_, reject) => page.signal.addEventListener("abort", () => reject(page.signal.reason), { once: true }));
        } else {
          secondStarted.resolve();
          await hooks.beforeGeneration();
          await holdSecond.promise;
          await hooks.beforeCharge("generation");
          await hooks.identify(["second-a", "second-b"]);
        }
      },
    },
  });
  const firstPump = runner.pump();
  await Promise.race([firstStarted.promise, firstPump.then(() => assert.fail("the first task did not open its own window"))]);
  queue.push(runs[1]);
  const secondPump = runner.pump();
  await Promise.race([secondStarted.promise, secondPump.then(() => assert.fail("the running task prevented another window"))]);
  assert.equal(opened.size, 2);
  assert.equal(records.length, 0);
  runner.stop(runs[0]);
  await firstPump;
  assert.ok(opened.get(runs[0]).aborted);
  assert.equal(opened.get(runs[1]).aborted, false);
  assert.ok(closes.includes(runs[0]));
  assert.equal(closes.includes(runs[1]), false);
  holdSecond.resolve();
  await secondPump;
  assert.deepEqual(records.filter(record => record.status === "succeeded").map(record => record.runId), [runs[1]]);
});

test("same-account tasks cannot consume the same browser receipt or submit another unresolved song with that title", t => {
  const x = musicFixture(t, { count: 1, taskOwned: true, browser: () => ({}) });
  const command = (action, input) => planPuleAction(x.studio, action, input);
  const claim = (run, number, duplicate) => {
    x.tick();
    x.writeLyrics(number);
    if (duplicate) {
      // Pre-deduplication plans can still carry the same saved title on the same account.
      const store = new CenterStore(x.repo);
      const prior = store.get("item", duplicate.itemId);
      const item = x.center.list().items.find(item => item.runId === run.id);
      store.put("item", { ...item, material: { ...item.material, alternateTitle: prior.material.alternateTitle } });
    }
    const next = command("list", {}).find(task => task.runId === run.id && task.stage === "music_submit");
    const { runId, itemId, stage, attemptId, browser, custom } = command("claim", next);
    if (duplicate) assert.equal(custom.title, new CenterStore(x.repo).get("item", duplicate.itemId).material.alternateTitle);
    assert.equal(browser.accountId, x.puleAccountId);
    return { runId, itemId, stage, attemptId };
  };
  const anotherRun = () => {
    const plan = x.rpc("save", { plan: { ...x.plan, id: randomUUID() }, expectedRevision: null });
    const { source, ...request } = x.startInput(plan);
    return x.center.runForPublication(request, false);
  };
  const first = claim(x.run, 1);
  assert.equal(command("authorizeBrowserSubmission", first), true);
  const receipt = { trackingId: "pule-browser:account-song-a", songIds: ["account-song-a", "account-song-b"] };
  command("record", { ...first, status: "succeeded", receipt });
  const second = claim(anotherRun(), 2);
  assert.equal(command("authorizeBrowserSubmission", second), true);
  assert.throws(() => command("record", { ...second, status: "succeeded", receipt }), /MUSIC_RECEIPT_INVALID/);
  command("record", { ...second, status: "unknown", reason: "WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN" });
  const third = claim(anotherRun(), 3, second);
  assert.throws(() => command("authorizeBrowserSubmission", third), /WORKFLOW_MUSIC_PRIOR_RECEIPT_REQUIRED/);
  assert.equal(command("authorizeBrowserSubmission", claim(anotherRun(), 4)), true);
});

test("a duplicate Suno run is blocked while a second plan on the same account keeps its own window and receipt", { timeout: 6000 }, async t => {
  const opened = [], charged = [];
  const firstCharged = Promise.withResolvers(), secondOpened = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, taskOwned: true,
    secondSinger: { name: "歌手乙" }, browser: (root, accountId) => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(scope, _signal, run) {
        assert.equal(scope.accountId, accountId);
        assert.equal(scope.provider, "suno_cn");
        opened.push(scope.runId);
        if (opened.length === 2) secondOpened.resolve();
        return run({ runId: scope.runId });
      },
      async runSuno(page, input, hooks, { versions }) {
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        charged.push(page.runId);
        if (charged.length === 1) {
          firstCharged.resolve();
          await releaseFirst.promise;
        }
        await hooks.identify([input.requestId + ":A", input.requestId + ":B"]);
        for (const version of versions) {
          await hooks.saveWave(version, input.requestId + ":" + version, { async saveAs(file) {
            fs.writeFileSync(file, checkpointWave(version));
          } }, version === "A" ? input.title : input.alternateTitle);
        }
      },
    }),
  });
  x.tick();
  x.writeLyrics(1);
  const taskPump = x.pump();
  let manualPump;
  let manual;
  try {
    await Promise.race([firstCharged.promise, taskPump.then(() => assert.fail(JSON.stringify(x.fixtureErrors)))]);
    assert.throws(() => x.rpc("run", { ...x.startInput(x.plan), confirmGeneration: true }), /ACTIVE_RUN/);
    const copy = x.rpc("save", { plan: { ...x.plan, id: randomUUID() }, expectedRevision: null });
    manual = x.rpc("run", { ...x.startInput(copy), confirmGeneration: true });
    x.tick();
    x.writeLyrics(2);
    manualPump = x.pump();
    await Promise.race([secondOpened.promise, manualPump.then(() => assert.fail(JSON.stringify(x.fixtureErrors)))]);
    assert.deepEqual(opened, [x.run.id, manual.id]);
    assert.deepEqual(charged, [x.run.id]);
  } finally {
    releaseFirst.resolve();
    await Promise.all([taskPump, manualPump]);
  }
  assert.deepEqual(charged, [x.run.id, manual.id]);
  await x.pump();
  const rows = x.center.list();
  const receipts = rows.stageAttempts.filter(row => row.stage === "music_submit");
  assert.equal(receipts.length, 2);
  assert.ok(receipts.every(row => row.state === "succeeded"));
  assert.equal(new Set(receipts.flatMap(row => row.result.songIds)).size, 4);
  const titles = rows.items.map(item => x.repo.get("works", item.workId).title).sort();
  assert.deepEqual(titles, ["夜归1", "夜归2"]);
});

test("Suno CN workflow passes inherited artist values and imports the staged pair without a second submission", async t => {
  let submission, opened = 0;
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" }, browser: (root, accountId) => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(scope, _signal, run) {
      assert.equal(scope.accountId, accountId);
      assert.equal(scope.provider, "suno_cn");
      opened++;
      return run({});
    },
    async runSuno(_page, input, hooks, { versions }) {
      submission = input;
      assert.deepEqual(versions, ["A", "B"]);
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation");
      await hooks.identify([input.requestId + ":A", input.requestId + ":B"]);
      const submit = () => x.center.list().stageAttempts.find(row => row.stage === "music_submit");
      assert.equal(submit().state, "dispatching");
      assert.equal(submit().result?.trackingId, "suno-cn:" + input.requestId);
      for (const version of versions) {
        await hooks.saveWave(version, input.requestId + ":" + version, { async saveAs(file) {
          fs.writeFileSync(file, checkpointWave(version));
        } }, version === "A" ? input.title : input.alternateTitle);
        assert.match(submit().result.sunoWavs.sha256[version === "A" ? 0 : 1], /^[a-f0-9]{64}$/u);
      }
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  assert.deepEqual([submission.title, submission.alternateTitle, submission.style, submission.lyrics],
    ["夜归1", "窗灯1", "吉他民谣", "灯下等你 1"]);
  assert.deepEqual([submission.gender, submission.timbre, submission.timbreWeight, submission.styleWeight], ["female", "低音", 14, 54]);
  const receipt = x.center.list().stageAttempts.find(row => row.stage === "music_submit").result;
  const staged = path.join(x.studio.root, "staging", "suno-cn", submission.requestId);
  assert.equal(receipt.sunoWavs.requestId, submission.requestId);
  assert.equal(fs.readFileSync(path.join(staged, "B.wav"))[44], 2);
  await x.pump();
  const [work] = x.repo.all("works");
  assert.equal(work.provider, "suno_cn");
  assert.equal(work.routeSnapshot.image.modelId, "doubao-seedream-5-0-pro-260628");
  assert.ok(work.assets.audio_A && work.assets.audio_B);
  assert.equal(fs.existsSync(staged), false);
  assert.equal(opened, 1);
});

for (const sunoCn of [true, false]) {
  test((sunoCn ? "Suno CN" : "Pule") + " passes the selected voice and preserves the saved prompt", async t => {
    let sent;
    const capture = async (_page, input, hooks) => {
      sent = input;
      await hooks.beforeGeneration();
      if (sunoCn) {
        await hooks.beforeCharge("generation");
        throw Error("SUNO_CN_VOCAL_STYLE_CONFLICT");
      }
      throw Error("PULE_CONTROL_UNAVAILABLE");
    };
    const x = musicFixture(t, { count: 1, vocalGender: "male", sunoCn, cover: sunoCn, taskOwned: true,
      browser: root => ({
        stagingDirectory: path.join(root, "staging"),
        async withTaskPage(_scope, _signal, run) { return run({}); },
        runSuno: capture,
        run: capture,
      }),
    });
    x.tick();
    const original = "东北民谣，女声旋律性唱腔, soft female vocals; - no 女声, 木吉他和手风琴";
    x.writeLyrics(1, "灯下等你", original);
    await x.pump();
    assert.equal(sent.gender, "male");
    assert.equal(sent.style, sunoCn ? "东北民谣，男声旋律性唱腔, soft vocals; - no 女声, 木吉他和手风琴" : original);
    assert.equal(sent.lyrics, "灯下等你");
    assert.equal(x.center.list().items[0].material.musicPrompt, original);
    const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
    assert.equal(attempt.state, "failed");
    assert.equal(attempt.reason, sunoCn ? "SUNO_CN_VOCAL_STYLE_CONFLICT" : "PULE_CONTROL_UNAVAILABLE");
  });
}

test("Suno explicitly rejected content retries once with the original theme and new approved lyrics", async t => {
  const submitted = [];
  const theme = "古城出征与归来";
  const x = musicFixture(t, { count: 1, sunoCn: true, cover: true, inspiration: theme,
    browser: root => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async runSuno(_page, input, hooks) {
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        submitted.push({ lyrics: input.lyrics, style: input.style });
        throw Error("SUNO_CN_CONTENT_REJECTED");
      },
    }),
  });
  x.tick();
  x.lyrics.stop(x.lyrics.ready()[0].id);
  x.tick();
  const stoppedWrite = x.center.list().stageAttempts.find(row => row.stage === "lyric_write");
  x.rpc("retry", { attemptId: stoppedWrite.id });
  x.tick();
  const first = x.writeLyrics(1, "旧城的钟声", "国风；古筝和箫。");
  await x.pump();
  assert.equal(submitted.length, 1);
  x.tick();
  const retry = x.writeLyrics(2, "归来仍闻钟声", "国风；古筝+鼓。");
  assert.notEqual(retry.jobId, first.jobId);
  assert.equal(x.repo.get("lyricJobs", retry.jobId).inspiration, theme);
  assert.doesNotMatch(retry.messages[1].content, /旧城的钟声|只写虚构、日常/u);
  await x.pump();
  x.tick();
  await x.pump();
  assert.deepEqual(submitted, [
    { lyrics: "旧城的钟声", style: "国风；古筝和箫。" },
    { lyrics: "归来仍闻钟声", style: "国风；古筝+鼓。" },
  ]);
  const attempts = x.center.list().stageAttempts.filter(row => row.stage === "music_submit");
  assert.deepEqual(attempts.map(row => row.ordinal), [1, 2]);
  assert.ok(attempts.every(row => row.reason === "SUNO_CN_CONTENT_REJECTED"));
  assert.notEqual(attempts[0].requestHash, attempts[1].requestHash);
  const lyricAttempts = x.center.list().stageAttempts.filter(row => row.stage === "lyric_write");
  assert.deepEqual(lyricAttempts.map(row => row.state), ["failed", "succeeded", "succeeded"]);
  assert.deepEqual(x.lyrics.ready(), []);
  assert.match(retry.messages[1].content, /保留当前引擎的曲风、本首主题和选定蓝本的主题方向/u);
});

test("Pule content warning reruns the canvas once from lyric writing", async t => {
  const received = [];
  const x = musicFixture(t, { count: 1, browser: root => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(_scope, _signal, run) { return run({}); },
    async run(_page, input, hooks, _timeouts, phase) {
      assert.equal(phase.kind, "submit");
      await hooks.beforeGeneration();
      received.push(input);
      if (received.length === 2) await hooks.beforeCharge("generation", undefined, ["prior-song"]);
      throw Error("PULE_CONTENT_REJECTED");
    },
  }) });
  x.tick();
  const first = x.writeLyrics(1, "原稿内容", "民谣与木吉他");
  await x.pump();
  x.tick();
  const retry = x.writeLyrics(2, "新稿内容", "抒情民谣与钢琴");
  assert.notEqual(retry.jobId, first.jobId);
  await x.pump();
  x.tick();
  await x.pump();
  assert.deepEqual(received.map(input => [input.lyrics, input.style]), [
    ["原稿内容", "民谣与木吉他"], ["新稿内容", "抒情民谣与钢琴"],
  ]);
  const attempts = x.center.list().stageAttempts.filter(row => row.stage === "music_submit");
  assert.deepEqual(attempts.map(row => [row.ordinal, row.state, row.reason]), [
    [1, "failed", "PULE_CONTENT_REJECTED"], [2, "failed", "PULE_CONTENT_REJECTED"],
  ]);
  assert.notEqual(attempts[0].requestHash, attempts[1].requestHash);
  assert.deepEqual(x.lyrics.ready(), []);
});

test("a Suno submission with an unknown result keeps the original lyric attempt", t => {
  const x = musicFixture(t, { count: 1, sunoCn: true, cover: true, browser: () => ({}) });
  x.tick();
  x.writeLyrics(1);
  const [item] = x.center.list().items;
  const scope = { runId: x.run.id, itemId: item.id, stage: "music_submit" };
  const task = planPuleAction(x.studio, "claim", scope);
  planPuleAction(x.studio, "record", { ...scope, attemptId: task.attemptId, status: "unknown", reason: "MUSIC_SUBMISSION_TIMEOUT" });
  x.tick();
  assert.deepEqual(planPuleAction(x.studio, "list", {}), []);
  assert.deepEqual(x.lyrics.ready(), []);
  const attempts = x.center.list().stageAttempts;
  assert.equal(attempts.filter(row => row.stage === "lyric_write").length, 1);
  assert.equal(attempts.find(row => row.id === task.attemptId).state, "unknown");
});

test("Suno CN continues to archive a fully saved pair after a page interruption", async t => {
  let submissions = 0;
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" }, browser: root => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(_scope, _signal, run) { return run({}); },
    async runSuno(_page, input, hooks, { versions }) {
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation");
      submissions++;
      await hooks.identify([input.requestId + ":A", input.requestId + ":B"]);
      for (const version of versions) {
        await hooks.saveWave(version, input.requestId + ":" + version, { async saveAs(file) {
          fs.writeFileSync(file, checkpointWave(version));
        } }, version === "A" ? input.title : input.alternateTitle);
      }
      throw Error("SUNO_CN_WAV_DIALOG_STILL_OPEN");
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "succeeded");
  new CenterStore(x.repo).put("stage", { ...attempt, state: "dispatching", externalTaskId: undefined, evidenceId: undefined });
  const restored = new PlanCenterService(x.repo, x.center.options);
  assert.equal(restored.list().stageAttempts.find(row => row.id === attempt.id).state, "succeeded");
  await x.pump();
  const [work] = x.repo.all("works");
  assert.ok(work.assets.audio_A && work.assets.audio_B);
  assert.equal(submissions, 1);
});

test("Suno CN keeps the saved original and the actual transfer error when the second WAV fails", async t => {
  let input, charges = 0;
  const x = musicFixture(t, { count: 1, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" }, browser: root => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(_scope, _signal, run) { return run({}); },
    async runSuno(_page, request, hooks) {
      input = request;
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation");
      charges++;
      await hooks.identify([input.requestId + ":A", input.requestId + ":B"]);
      await hooks.saveWave("A", input.requestId + ":A", { async saveAs(file) {
        fs.writeFileSync(file, checkpointWave("A"));
      } }, input.title);
      throw Error("SUNO_CN_DOWNLOAD_NOT_STARTED");
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "succeeded");
  assert.equal(attempt.reason, "SUNO_CN_DOWNLOAD_NOT_STARTED");
  const download = x.center.list().stageAttempts.find(row => row.stage === "music_assets");
  assert.equal(download.state, "failed");
  assert.equal(download.reason, "SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING");
  assert.equal(download.result.browserError, "SUNO_CN_DOWNLOAD_NOT_STARTED");
  assert.deepEqual(attempt.result.songIds, [input.requestId + ":A", input.requestId + ":B"]);
  assert.equal(attempt.result.sunoWavs.requestId, input.requestId);
  assert.match(attempt.result.sunoWavs.sha256[0], /^[a-f0-9]{64}$/u);
  assert.equal(attempt.result.sunoWavs.sha256[1], null);
  assert.ok(fs.existsSync(path.join(x.studio.root, "staging", "suno-cn", input.requestId, "A.wav")));
  assert.equal(charges, 1);
});

test("mapped 谱乐 fields run on the chosen browser account and retry only the known download", async t => {
  const calls = [];
  const progress = [];
  let lastProgress;
  let wrongTitle = true;
  const x = musicFixture(t, { count: 1, secondSinger: { name: "歌手乙" }, browser: (root, accountId) => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(scope, _signal, operation) {
      assert.equal(scope.accountId, accountId);
      assert.equal(scope.provider, "yourmusic");
      return operation({});
    },
    async run(_page, input, hooks, _timeouts, phase) {
      calls.push({ input, phase });
      if (phase.kind === "submit") {
        assert.equal(hooks.audioProgress, undefined);
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        await hooks.identify(["browser-song-a", "browser-song-b"]);
        return;
      }
      assert.deepEqual(phase.songIds, ["browser-song-a", "browser-song-b"]);
      for (const [index, song] of phase.songIds.entries()) {
        const version = index ? "B" : "A";
        lastProgress = hooks.audioProgress;
        for (const phase of ["preparing", "downloading"]) {
          await hooks.audioProgress(phase, version);
          progress.push(x.center.list().stageAttempts.filter(row => row.stage === "music_assets").at(-1).reason);
        }
        await hooks.saveWave(index ? "B" : "A", song, { async saveAs(file) {
          fs.writeFileSync(file, checkpointWave(index ? "B" : "A"));
        } }, index && !wrongTitle ? input.alternateTitle : input.title);
      }
      wrongTitle = false;
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const failed = x.center.list().stageAttempts.find(step => step.stage === "music_assets");
  assert.equal(failed.state, "failed");
  assert.equal(failed.reason, "PULE_SAVED_SONG_TITLE_CHANGED");
  assert.deepEqual(x.repo.all("works"), []);
  x.rpc("retry", { attemptId: failed.id });
  x.advance();
  await x.pump();
  x.tick();
  assert.deepEqual(progress, Array.from({ length: 2 }, () => [
    "MUSIC_ASSETS_PREPARING_A", "MUSIC_ASSETS_DOWNLOADING_A", "MUSIC_ASSETS_PREPARING_B", "MUSIC_ASSETS_DOWNLOADING_B",
  ]).flat());
  await assert.rejects(lastProgress("downloading", "B"), /STOP_REQUESTED/);
  assert.equal(x.plan.routeSnapshot.music.channel, "pule_browser");
  assert.equal(x.center.list().runs[0].state, "completed", JSON.stringify(x.fixtureErrors));
  assert.deepEqual(calls.map(row => row.phase.kind), ["submit", "download", "download"]);
  for (const { input } of calls) {
    assert.equal(input.accountId, x.puleAccountId);
    assert.deepEqual([input.title, input.alternateTitle, input.style, input.lyrics, input.instrumental],
      ["夜归1", "窗灯1", "吉他民谣", "灯下等你 1", false]);
  }
  assert.deepEqual(x.repo.all("works").map(work => [work.title, work.alternateTitle]), [["夜归1", "窗灯1"]]);
  const [a, b] = ["歌手甲", "歌手乙"].map(singer => path.join(x.directory, "番茄音乐", "创作账号", singer));
  assert.deepEqual(fs.readdirSync(a).sort(), ["夜归1.txt", "夜归1.wav"]);
  assert.deepEqual(fs.readdirSync(b).sort(), ["窗灯1.txt", "窗灯1.wav"]);
  assert.equal(fs.readFileSync(path.join(a, "夜归1.wav"))[44], 1);
  assert.equal(fs.readFileSync(path.join(b, "窗灯1.wav"))[44], 2);
});

test("browser plan downloads retry each missing recording up to three times from the original receipt", async t => {
  const attempts = [], charges = [], pageEvents = [];
  const versionAttempts = { A: 0, B: 0 };
  const ids = ["existing-a", "existing-b"];
  const x = musicFixture(t, { count: 1, secondSinger: { name: "歌手乙" }, browser: (root, accountId) => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(scope, _signal, operation) {
      assert.equal(scope.accountId, accountId);
      pageEvents.push("open");
      try { return await operation({}); }
      finally { pageEvents.push("close"); }
    },
    async run(_page, input, hooks, _timeouts, phase) {
      if (phase.kind === "submit") {
        await hooks.beforeGeneration();
        await hooks.beforeCharge("generation");
        charges.push("generation");
        await hooks.identify(ids);
        return;
      }
      assert.deepEqual(phase.songIds, ids);
      attempts.push(phase.versions);
      for (const version of phase.versions) {
        const index = version === "A" ? 0 : 1;
        const attempt = ++versionAttempts[version];
        await hooks.saveWave(version, ids[index], { async saveAs(file) {
          if (attempt < 4) throw Error("fixture network disconnect");
          fs.writeFileSync(file, checkpointWave(index ? "B" : "A"));
        } }, index ? input.alternateTitle : input.title);
      }
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  x.tick();
  assert.equal(x.center.list().runs[0].state, "completed");
  assert.deepEqual(charges, ["generation"]);
  assert.deepEqual(attempts, [["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"], ["B"], ["B"], ["B"]]);
  assert.deepEqual(pageEvents, Array.from({ length: 8 }, () => ["open", "close"]).flat());
  assert.deepEqual(x.center.list().items[0].versions.map(({ externalId }) => externalId), ids);
});

test("pure music publishes three upstream fields and the browser generation switch is enabled", async t => {
  const submitted = [];
  const x = musicFixture(t, { count: 1, instrumental: true, browser: (root, accountId) => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(scope, _signal, operation) { assert.equal(scope.accountId, accountId); return operation({}); },
    async run(_page, input, hooks) {
      submitted.push(input);
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation");
      await hooks.identify(["pure-a", "pure-b"]);
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  const { material } = x.center.list().items[0];
  assert.equal(material.lyrics, null);
  assert.deepEqual([material.title, material.alternateTitle, material.musicPrompt], ["窗灯1", "夜归1", "吉他民谣"]);
  await x.pump();
  assert.equal(submitted[0].instrumental, true);
  assert.equal(submitted[0].lyrics, "");
  assert.equal(submitted[0].gender, undefined);
});

test("browser plans require explicit compatible mappings before charging or creating a run", t => {
  const { center, draft, rpc, startInput } = fixture(t, { instrumental: true });
  const graph = { nodes: ["lyrics", "music:yourmusic"], edges: [{ from: "lyrics", to: "music:yourmusic" }] };
  const workflow = { ...draft.workflow, graph };
  const save = pule => rpc("save", { plan: { ...draft, id: randomUUID(), workflow: { ...workflow, pule } }, expectedRevision: null });
  const staleAccount = save({ accountId: randomUUID(), inputs: { title: "title", style: "style" } });
  assert.throws(() => rpc("run", { ...startInput(staleAccount), confirmGeneration: true }), /WORKFLOW_PULE_ACCOUNT_REQUIRED/);
  const invalidFields = save({ accountId: draft.workflow.accountId, inputs: { title: "title", style: "lyrics" } });
  assert.throws(() => rpc("run", { ...startInput(invalidFields), confirmGeneration: true }), /WORKFLOW_PULE_INPUTS_REQUIRED/);
  assert.equal(center.list().runs.length, 0);
});

test("a lost browser receipt is recovered from the same account and preserves the original A/B order", async t => {
  let submits = 0;
  const reads = [], originalPair = ["pule-original-a", "pule-original-b"], downloads = [];
  const x = musicFixture(t, { count: 1, secondSinger: { name: "歌手乙" }, browser: (root, accountId) => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(scope, _signal, operation) { assert.equal(scope.accountId, accountId); return operation({}); },
    async withHistoryPage(id, _signal, operation) { assert.equal(id, accountId); return operation({}); },
    async readReceipt(_page, match) {
      reads.push(match);
      return { state: "found", songIds: originalPair };
    },
    async run(_page, input, hooks, _timeouts, phase) {
      if (phase.kind === "download") {
        assert.deepEqual(phase.songIds, originalPair);
        for (const version of phase.versions) {
          const index = version === "A" ? 0 : 1;
          const id = phase.songIds[index];
          downloads.push([version, id]);
          const title = index === 0 ? input.title : input.alternateTitle;
          await hooks.saveWave(version, id, { async saveAs(file) {
            fs.writeFileSync(file, checkpointWave(index ? "B" : "A"));
          } }, title);
        }
        return;
      }
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation", undefined, ["previous-a", "previous-b"]);
      submits++;
      throw Error("PULE_RESULT_UNCLEAR");
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "unknown");
  assert.equal(attempt.reason, "WORKFLOW_PULE_BROWSER_RECEIPT_UNKNOWN");
  assert.equal(attempt.result.browserError, "PULE_RESULT_UNCLEAR");
  assert.deepEqual(attempt.result.beforeSongIds, ["previous-a", "previous-b"]);
  x.advance();
  await x.pump();
  const recovered = x.center.list().stageAttempts.find(row => row.id === attempt.id);
  assert.equal(recovered.state, "succeeded");
  assert.deepEqual(recovered.result.songIds, originalPair);
  assert.deepEqual(reads, [{ title: "夜归1", beforeSongIds: ["previous-a", "previous-b"] }]);
  await x.pump();
  x.tick();
  assert.deepEqual(downloads, [["A", originalPair[0]], ["B", originalPair[1]]]);
  assert.equal(x.center.list().runs[0].state, "completed");
  assert.equal(submits, 1);
  assert.deepEqual(x.calls, []);
  assert.deepEqual(x.fixtureErrors, []);
});

test("a legacy unknown Pule receipt without a baseline is preserved without opening an account or replaying", async t => {
  let submits = 0;
  const x = musicFixture(t, { count: 1, taskOwned: true, browser: root => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(_scope, _signal, operation) { return operation({}); },
    async withHistoryPage() { assert.fail("a legacy row cannot be matched by title alone"); },
    async run(_page, _input, hooks) {
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation");
      submits++;
      throw Error("PULE_RESULT_UNCLEAR");
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "unknown");
  assert.equal(attempt.reason, "PULE_BROWSER_HISTORY_BASELINE_MISSING");
  assert.equal(attempt.result.browserRecoveryExhausted, true);
  assert.equal(submits, 1);
});

test("unconfirmed browser receipts keep their evidence when background checks run out", async t => {
  let submits = 0, checks = 0;
  const x = musicFixture(t, { count: 1, taskOwned: true, browser: root => ({
    stagingDirectory: path.join(root, "staging"),
    async withTaskPage(_scope, _signal, operation) { return operation({}); },
    async withHistoryPage(_id, _signal, operation) { return operation({}); },
    async readReceipt() { checks++; return { state: "ambiguous" }; },
    async run(_page, _input, hooks) {
      await hooks.beforeGeneration();
      await hooks.beforeCharge("generation", undefined, ["older-song"]);
      submits++;
      throw Error("PULE_RESULT_UNCLEAR");
    },
  }) });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  for (let index = 0; index < 6; index++) {
    x.advance(300_000);
    await x.pump();
  }
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "unknown");
  assert.equal(attempt.reason, "PULE_BROWSER_HISTORY_AMBIGUOUS");
  assert.equal(attempt.result.browserRecoveryExhausted, true);
  assert.deepEqual(attempt.result.beforeSongIds, ["older-song"]);
  assert.equal(attempt.result.browserError, "PULE_RESULT_UNCLEAR");
  assert.equal(checks, 4);
  assert.equal(submits, 1);
  assert.deepEqual(x.fixtureErrors, []);
});

test("one singer downloads exactly one original per round and only completes after archiving", async t => {
  const graph = { nodes: ["lyrics", "music:yourmusic"], edges: [{ from: "lyrics", to: "music:yourmusic" }] };
  const x = musicFixture(t, { count: 2, graph });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  assert.equal(x.calls.length, 1);
  assert.deepEqual([x.calls[0].title, x.calls[0].lyrics, x.calls[0].tags, x.calls[0].vocal_gender],
    ["窗灯1", "灯下等你 1", "吉他民谣", "female"]);
  await x.pump();
  x.tick();
  assert.equal(x.center.list().items.filter(item => item.state === "completed").length, 0);
  assert.equal(x.lyrics.ready().length, 0);
  x.originals(true);
  x.advance();
  await x.pump();
  x.tick();
  const progress = x.center.list();
  assert.equal(progress.items.filter(item => item.state === "completed").length, 1,
    JSON.stringify({ attempts: progress.stageAttempts.map(({ stage, state, reason }) => ({ stage, state, reason })), errors: x.fixtureErrors }));
  assert.equal(x.downloads.length, 1);
  assert.equal(Object.keys(x.repo.all("works")[0].assets).length, 1);
  x.writeLyrics(2);
  await x.pump();
  await x.pump();
  x.tick();
  assert.equal(x.center.list().runs.find(run => run.id === x.run.id).state, "completed");
  assert.equal(x.calls.length, 2);
  assert.equal(x.downloads.length, 2);
  const folder = path.join(x.directory, "创作账号_歌手甲_民谣引擎");
  assert.equal(fs.readdirSync(folder).filter(name => name.endsWith(".wav")).length, 2);
});

test("two singers get separate A and B files from the same instrumental execution", async t => {
  const previousSecondSinger = { name: "歌手乙", gender: "male", voicePersona: "低沉" };
  const x = musicFixture(t, { count: 1, instrumental: true, secondSinger: previousSecondSinger });
  assert.deepEqual(x.run.snapshot.workflowSnapshot.secondSinger, { name: "歌手乙" });
  const legacySnapshot = { ...x.run.snapshot, workflowSnapshot: {
    ...x.run.snapshot.workflowSnapshot, secondSinger: previousSecondSinger,
  } };
  x.repo.save("settings", { id: "plan-center:run:" + x.run.id, value: { ...x.run, snapshot: legacySnapshot } });
  assert.deepEqual(x.center.list().runs[0].snapshot.workflowSnapshot.secondSinger, previousSecondSinger);
  x.tick();
  x.writeLyrics(1);
  x.originals(true);
  await x.pump();
  await x.pump();
  x.tick();
  assert.equal(x.center.list().runs.find(run => run.id === x.run.id).state, "completed");
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].instrumental, true);
  assert.equal(x.calls[0].lyrics, "");
  assert.equal(x.calls[0].vocal_gender, undefined);
  assert.deepEqual(x.downloads, ["song-1-A", "song-1-B"]);
  for (const [name, slot] of [["歌手甲", "A"], ["歌手乙", "B"]]) {
    const folder = path.join(x.directory, `创作账号_${name}_民谣引擎`);
    const files = fs.readdirSync(folder);
    const stem = slot === "A" ? "窗灯1" : "夜归1";
    assert.deepEqual(files.sort(), [stem + ".txt", stem + ".wav"]);
    assert.equal(fs.readFileSync(path.join(folder, stem + ".wav"), "utf8"), "song-1-" + slot);
  }
});

test("a plan archives songs and lyrics while a cover is pending and saves all materials to the newly configured directory", async t => {
  const x = musicFixture(t, { count: 1, secondSinger: { name: "歌手乙" }, cover: true });
  x.tick();
  x.writeLyrics(1);
  x.originals(true);
  await x.pump();
  await x.pump();
  x.tick();
  assert.equal(x.center.next({ runId: x.run.id }).stage, "cover");
  assert.equal(x.center.next({ runId: x.run.id }).state, "waiting");

  const folders = x.run.downloadFolders.map(folder => folder.name);
  const extensionsIn = folder => fs.readdirSync(folder).map(name => path.extname(name)).sort();
  for (const folder of folders) assert.deepEqual(extensionsIn(path.join(x.directory, folder)), [".txt", ".wav"]);

  const newRoot = path.join(path.dirname(x.directory), "new-downloads");
  fs.mkdirSync(newRoot);
  setDownloadDirectory(x.repo, { root: newRoot, expectedRevision: 1 });
  const [work] = x.repo.all("works");
  const coverFile = path.join(path.dirname(newRoot), "fixture.png");
  fs.writeFileSync(coverFile, "offline cover");
  const cover = { ...await x.studio.importFile(coverFile, "cover", work.id, () => {}), kind: "image" };
  x.repo.save("assets", cover);
  x.repo.save("works", { ...work, assets: { ...work.assets, cover: cover.id } });
  x.tick();
  x.tick();

  const [run] = x.center.list().runs;
  assert.equal(run.state, "completed");
  assert.ok(run.downloadFolders.every(folder => folder.root === newRoot));
  for (const folder of folders) {
    assert.deepEqual(extensionsIn(path.join(x.directory, folder)), [".txt", ".wav"]);
    assert.deepEqual(extensionsIn(path.join(newRoot, folder)), [".png", ".txt", ".wav"]);
  }
  assert.equal(x.calls.length, 1);
});

async function sunoCoverFixture(t, taskWithTail = false) {
  let submissions = 0;
  const x = musicFixture(t, { count: 2, cover: true, sunoCn: true, secondSinger: { name: "歌手乙" }, taskWithTail,
    browser: root => ({
      stagingDirectory: path.join(root, "staging"),
      async withTaskPage(_scope, _signal, run) { return run({}); },
      async runSuno(_page, input, hooks, { prepareOnly, versions, resumeRows }) {
        const songIds = [input.requestId + ":A", input.requestId + ":B"];
        if (prepareOnly) {
          await hooks.beforeGeneration();
          await hooks.beforeCharge("generation");
          submissions++;
          await hooks.identify(songIds, [
            { title: input.title, providerId: "fixture-A" },
            { title: input.alternateTitle, providerId: "fixture-B" },
          ]);
          return;
        }
        assert.deepEqual(resumeRows.map(row => row.providerId), ["fixture-A", "fixture-B"]);
        for (const version of versions) {
          await hooks.saveWave(version, input.requestId + ":" + version, { async saveAs(file) {
            const bytes = Buffer.from("524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000", "hex");
            bytes.writeInt16LE(version === "A" ? 1 : 2, 44);
            fs.writeFileSync(file, bytes);
          } }, version === "A" ? input.title : input.alternateTitle);
        }
      },
    }),
  });
  const requests = new Map();
  x.studio.coverHandoff = () => ({
    request(input) {
      const work = x.repo.get("works", input.workId);
      const generationRoute = x.run.snapshot.routeSnapshot.image;
      const request = { id: input.requestId, workId: work.id, generationRoute, provider: generationRoute.providerId,
        context: { title: work.title }, prompt: "夹具封面" };
      requests.set(request.id, request);
      return request;
    },
    get: id => requests.get(id),
    exportRequest: id => requests.get(id),
    verifiedSelectedReceipt: () => ({ receipt: { generationVerified: false } }),
    async receiveInboxImage(file, workId, requestId, _generated, { beforeReceive, afterReceive, select }) {
      assert.equal(requests.get(requestId)?.workId, workId);
      const digest = await fixtureAudioDigest(file);
      const asset = await x.studio.importFile(file, "cover", workId, () => beforeReceive(digest));
      x.repo.save("assets", { ...asset, kind: "image" });
      const receipt = { id: randomUUID(), assetId: asset.id };
      afterReceive(receipt);
      if (select) await x.studio.call("work.selectAsset", { workId, assetId: asset.id, role: "cover" });
      return receipt;
    },
  });
  x.studio.call = async (method, { workId, assetId, role }) => {
    assert.equal(method, "work.selectAsset");
    const work = x.repo.get("works", workId);
    x.repo.save("works", { ...work, assets: { ...work.assets, [role]: assetId } });
  };
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  x.tick();
  assert.equal(submissions, 1);
  const [item, nextItem] = x.center.list().items.filter(item => item.runId === x.run.id).sort((a, b) => a.ordinal - b.ordinal);
  assert.ok(item.workId, JSON.stringify({ item, errors: x.fixtureErrors }));
  const work = x.repo.get("works", item.workId);
  assert.ok(work.assets.audio_A && work.assets.audio_B);
  const [entry] = coverInboxStatus(x.studio, work.id);
  assert.equal(entry.planItemId, item.id);
  const run = () => x.center.list().runs.find(run => run.id === x.run.id);
  const next = () => x.center.next({ runId: x.run.id, itemId: item.id });
  const cover = (action, input = {}) => planCoverImage(x.studio, action, input);
  return { ...x, originalRun: x.run, run, item, nextItem, next, work, entry, cover, submissions: () => submissions };
}

test("Suno A/B cover failure settles the task plan and confirmation retries its original request", async t => {
  const x = await sunoCoverFixture(t, true);
  assert.equal(x.next().reason, "COVER_REQUIRED");
  assert.equal(x.taskProgress().linked.length, 1);
  const { requestId } = x.entry;
  const attemptId = x.next().attemptId;
  // A request written by an older version has no plan-stage failure record.
  x.repo.save("settings", { id: "cover-inbox:" + requestId, value: { ...x.entry,
    generation: { state: "failed", reason: "HTTP_ADDRESS_REJECTED" } } });
  x.tick();
  assert.deepEqual([x.next().state, x.next().reason, x.run().state], ["failed", "HTTP_ADDRESS_REJECTED", "blocked"]);
  assert.equal(x.center.next({ itemId: x.nextItem.id }).reason, "PREVIOUS_WORKFLOW_PENDING");
  assert.deepEqual(x.cover("list"), []);
  tickPublicationTasks(x.studio);
  tickPublicationTasks(x.studio);
  assert.deepEqual(x.taskProgress().linked.map(link => link.planId), [x.plan.id, x.tail.id]);
  assert.deepEqual(x.taskProgress().planFailures, [{ planId: x.plan.id, reason: "HTTP_ADDRESS_REJECTED" }]);
  assert.throws(() => x.rpc("retry", { attemptId }), /COVER_IMAGE_RETRY_REQUIRED/);
  assert.throws(() => x.cover("retryImage", { workId: x.work.id, requestId }), /IMAGE_MODEL_CONFIRMATION_REQUIRED/);
  x.cover("retryImage", { workId: x.work.id, requestId, confirmedModelId: x.originalRun.snapshot.routeSnapshot.image.modelId });
  assert.equal(x.run().state, "waiting");
  assert.equal(x.next().reason, "COVER_REQUIRED");
  assert.deepEqual(x.cover("list").map(task => task.requestId), [requestId]);
  assert.deepEqual(x.repo.get("works", x.work.id).assets, x.work.assets);
  x.cover("dispatch", { requestId });
  x.cover("receive", { requestId, bytes: new Uint8Array(Buffer.from("fixture image bytes")) });
  const file = path.join(x.entry.directory, "generated.jpg");
  const written = new Date(Date.now() - 10_000);
  fs.utimesSync(file, written, written);
  await scanCoverInbox(x.studio);
  x.tick();
  x.tick();
  assert.equal(x.center.list().items.find(item => item.id === x.item.id).state, "completed");
  const nextRound = x.center.next({ itemId: x.nextItem.id });
  assert.equal(nextRound.stage, "lyric_write");
  const nextLyricJobId = new CenterStore(x.repo).get("stage", nextRound.attemptId).externalTaskId;
  assert.ok(x.lyrics.ready().some(job => job.id === nextLyricJobId));
  assert.equal(x.submissions(), 1);
});

test("interrupted cover dispatch stays unknown and manual import advances the original A/B workflow", async t => {
  const x = await sunoCoverFixture(t);
  const { requestId, directory } = x.entry;
  x.cover("dispatch", { requestId });
  recoverCoverImages(x.studio);
  x.tick();
  assert.deepEqual([x.next().state, x.next().reason, x.run().state], ["unknown", "IMAGE_OUTCOME_UNKNOWN", "blocked"]);
  assert.deepEqual(x.cover("list"), []);
  assert.equal(x.lyrics.ready().length, 0);
  const file = path.join(directory, "cover.png");
  fs.writeFileSync(file, "offline cover image");
  const written = new Date(Date.now() - 10_000);
  fs.utimesSync(file, written, written);
  await scanCoverInbox(x.studio);
  x.tick();
  x.tick();
  assert.equal(x.center.list().items.find(item => item.id === x.item.id).state, "completed");
  assert.equal(x.lyrics.ready().length, 1);
  assert.equal(x.submissions(), 1);
  const { cover, ...recordings } = x.repo.get("works", x.work.id).assets;
  assert.ok(cover);
  assert.deepEqual(recordings, x.work.assets);
  const [received] = coverInboxStatus(x.studio, x.work.id);
  assert.equal(received.requestId, requestId);
  assert.equal(received.state, "received");
  assert.equal(received.generation.state, "unknown");
});

test("removing a recording before archiving blocks completion of that round", async t => {
  const x = musicFixture(t, { count: 2 });
  x.tick();
  x.writeLyrics(1);
  x.originals(true);
  await x.pump();
  await x.pump();
  const [work] = x.repo.all("works");
  x.repo.save("works", { ...work, assets: {} });
  x.tick();
  assert.equal(x.center.list().items[0].reason, "WORKFLOW_ARCHIVE_RECORDINGS_CHANGED");
  assert.equal(x.lyrics.ready().length, 0);
  x.repo.save("works", work);
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "materials");
  x.rpc("retry", { attemptId: attempt.id });
  x.tick();
  assert.equal(x.center.list().items[0].state, "completed");
  assert.equal(x.lyrics.ready().length, 1);
  assert.equal(x.calls.length, 1);
});

test("stopping between music polls cancels the download stage and keeps its paid receipt", async t => {
  const x = musicFixture(t, { count: 2 });
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  await x.pump();
  assert.equal(x.center.list().stageAttempts.find(row => row.stage === "music_assets").state, "waiting");
  const stopped = x.rpc("stop", { runId: x.run.id });
  assert.equal(stopped.state, "stopped");
  x.originals(true);
  x.advance();
  await x.pump();
  x.tick();
  const rows = x.center.list();
  assert.equal(rows.stageAttempts.find(row => row.stage === "music_assets").reason, "WORKFLOW_DOWNLOAD_STOPPED");
  assert.deepEqual(rows.stageAttempts.find(row => row.stage === "music_submit").result.songIds, ["song-1-A", "song-1-B"]);
  assert.equal(x.downloads.length, 0);
  assert.equal(x.calls.length, 1);
  assert.equal(x.lyrics.ready().length, 0);
  assert.deepEqual(x.rpc("delete", { id: x.plan.id, expectedRevision: x.plan.revision }), { id: x.plan.id });
});

test("stopping before the text transport sends the request does not leave an unknown paid attempt", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  const { id } = x.lyrics.ready()[0];
  const request = x.lyrics.claim(id);
  let networkCalls = 0;
  const adapter = new ProviderTextAdapter({ credential: async () => "fixture-only", request: async () => { networkCalls++; throw Error("UNEXPECTED_NETWORK"); } });
  const result = await adapter.invoke(request, async () => {
    x.rpc("stop", { runId: x.run.id });
    throw Error("TEXT_DISPATCH_BLOCKED");
  });
  const job = x.lyrics.record({ id, operationId: request.operationId, result });
  x.tick();
  assert.equal(networkCalls, 0);
  assert.equal(job.state, "stopped");
  assert.equal(job.reservedMicros, 0);
  assert.equal(x.center.list().runs[0].state, "stopped");
});

test("stopping a plan with interrupted lyrics preserves its unknown receipt and ends the run", t => {
  const x = musicFixture(t, { count: 2 });
  x.tick();
  const [{ id }] = x.lyrics.ready();
  const request = x.lyrics.claim(id);
  new LyricWritingService(x.repo, x.now);
  x.tick();
  const old = x.center.list().stageAttempts.find(attempt => attempt.stage === "lyric_write");
  assert.equal(old.reason, "TEXT_PROCESS_INTERRUPTED");
  assert.equal(old.state, "unknown");
  assert.equal(x.rpc("stop", { runId: x.run.id }).state, "stopped");
  x.tick();
  const rows = x.center.list();
  assert.equal(rows.runs[0].state, "stopped");
  assert.ok(rows.items.every(item => item.state === "stopped"));
  assert.deepEqual(rows.stageAttempts, [{ ...old, stepLogs: [...old.stepLogs, { action: "计划停止", target: "lyric_write",
    outcome: "stopped", reason: "用户请求停止计划", at: x.now().toISOString() }] }]);
  assert.equal(x.lyrics.read(id).operationId, request.operationId);
  assert.deepEqual(x.lyrics.ready(), []);
});

test("rechecking a graph receipt is scoped to the unknown attempt and never submits again", async t => {
  const x = musicFixture(t, { count: 1 });
  x.loseReceipt();
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  assert.equal(attempt.state, "unknown");
  assert.deepEqual(x.rpc("checkMusicReceipt", { attemptId: attempt.id }), { runId: x.run.id });
  assert.throws(() => x.rpc("checkMusicReceipt", { attemptId: x.run.id }), /RECONCILE_NOT_REQUIRED/);
  assert.equal(x.center.list().stageAttempts.find(row => row.id === attempt.id).reason, "MUSIC_HISTORY_CHECK_REQUESTED");
  const request = planPuleAction(x.studio, "takeRecovery", {});
  assert.equal(request.scope.attemptId, attempt.id);
  assert.equal(request.match.title, "窗灯1");
  planPuleAction(x.studio, "recordRecovery", { ...request.scope, outcome: "found",
    songs: ["song-1-A", "song-1-B"].map(id => ({ id, createdAt: attempt.createdAt })) });
  x.originals(true);
  await x.pump();
  x.tick();
  assert.equal(x.downloads.length, 1);
  assert.equal(x.center.list().runs[0].state, "completed");
  assert.equal(x.calls.length, 1);
});

test("unordered history does not relabel the two singers when a paid receipt was lost", async t => {
  const x = musicFixture(t, { count: 1, secondSinger: { name: "歌手乙" } });
  x.loseReceipt();
  x.tick();
  x.writeLyrics(1);
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "music_submit");
  x.rpc("checkMusicReceipt", { attemptId: attempt.id });
  const { scope } = planPuleAction(x.studio, "takeRecovery", {});
  const result = planPuleAction(x.studio, "recordRecovery", { ...scope, outcome: "found",
    songs: ["song-1-B", "song-1-A"].map(id => ({ id, createdAt: attempt.createdAt })) });
  assert.equal(result.state, "waiting");
  assert.equal(result.reason, "MUSIC_HISTORY_CHECK_REQUESTED");
  assert.equal(result.observations.at(-1).status, "pending");
  assert.equal(result.observations.at(-1).reason, "MUSIC_HISTORY_PAIR_ORDER_UNAVAILABLE");
  assert.deepEqual(planPuleAction(x.studio, "list", {}), []);
  assert.equal(x.calls.length, 1);
});

test("lyrics beyond the music provider limit can be regenerated before a music request", async t => {
  const x = musicFixture(t, { count: 1 });
  x.tick();
  x.writeLyrics(1, "风".repeat(5001));
  await x.pump();
  const attempt = x.center.list().stageAttempts.find(row => row.stage === "lyric_write");
  assert.equal(attempt.reason, "WORKFLOW_LYRICS_TOO_LONG");
  assert.equal(x.calls.length, 0);
  x.rpc("retry", { attemptId: attempt.id });
  x.tick();
  x.writeLyrics(2);
  await x.pump();
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].lyrics, "灯下等你 2");
});
