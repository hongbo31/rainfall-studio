import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: [
    "export { Repository } from './src/core/database';",
    "export { PlanCenterService } from './src/core/plan-center';",
    "export { executePlanCenter } from './src/core/plan-center-integration';",
    "export { CenterStore } from './src/core/plan-center/storage';",
    "export { tickPlanLyrics } from './src/core/plan-workflow';",
    "export { planPuleAction } from './src/core/plan-pule';",
    "export { planQishuiStudioAction } from './src/core/plan-qishui-studio';",
    "export { saveQishuiStudioSettings, recordQishuiStudioCheckpoint } from './src/core/qishui-studio';",
    "export { saveMiguTemplate } from './src/core/migu-templates';",
    "export { DoubaoLyricRunner } from './src/main/doubao-lyric-runner';",
    "export { DoubaoLyrics } from './src/core/doubao-lyrics';",
  ].join("\n") }, bundle: true, format: "cjs", packages: "external", platform: "node", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project);
const { Repository, PlanCenterService, executePlanCenter, CenterStore, tickPlanLyrics, planPuleAction, DoubaoLyricRunner, DoubaoLyrics, saveMiguTemplate,
  planQishuiStudioAction, saveQishuiStudioSettings, recordQishuiStudioCheckpoint } = compiled.exports;
const engineContent = "写一首女声叙事歌曲，保留演唱符号和段落。\n参考风格只用于编曲。";
const initialLyrics = "[Verse 1 | 弱]\r\n院里风声轻~\r\n\r\n[Interlude · 笛]";
const finalLyrics = "[Pre-Chorus | 中阮 · 弱]\r\n> 一枚灯影‿\r\n\r\n（收声）∧…";
const style = "钢琴、弱鼓点 | 72 BPM，尾奏渐弱。";

function fixture(t, provider, options = {}) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = () => new Date("2026-12-08T04:00:00Z");
  const accountId = randomUUID(), artistId = randomUUID(), engineId = randomUUID(), webAccount = randomUUID(), musicAccount = randomUUID();
  repo.save("accounts", { id: accountId, provider: "fanqie", name: "发行账号" });
  repo.save("accounts", { id: webAccount, provider: "doubao_web", name: "词作者" });
  repo.save("accounts", { id: musicAccount, provider, name: "歌曲生成" });
  const coverImage = { profileId: randomUUID(), providerId: "doubao_image", modelId: "doubao-seedream-5-0-pro-260628" };
  repo.save("settings", { id: "api-profile:" + coverImage.profileId, kind: "image", providerId: coverImage.providerId,
    modelId: coverImage.modelId, label: "测试封面", executionEnabled: false, revision: 1 });
  repo.save("promptTemplates", { id: engineId, name: "测试引擎", content: engineContent, revision: 1 });
  const artist = { id: artistId, accountId, name: "歌手", revision: 1, accountLocalArtist: true, promptTemplateId: engineId,
    defaults: { voice: "female", genre: "叙事", language: "中文", duration: 165 },
    profile: { lyricist: "词作者", composer: "曲作者", singer: "歌手", contractMode: "exclusive" } };
  let downloadTarget;
  if (options.miguTemplate) {
    const releaseId = randomUUID();
    repo.save("accounts", { id: releaseId, provider: "migu", name: "咪咕发行" });
    const template = saveMiguTemplate(repo, { accountId: releaseId, name: "纯音乐模板", aName: "甲", bName: "乙",
      promptTemplateId: engineId, language: "中文", genres: ["古典"], copyrightScope: "全球",
      creatorDeclaration: "AI工具原创生成", instrumental: true });
    downloadTarget = { platform: "migu", accountId: releaseId, templateId: template.id };
    artist.promptTemplateId = randomUUID();
    repo.save("promptTemplates", { id: artist.promptTemplateId, name: "其他引擎", content: "不应使用这个引擎", revision: 1 });
  }
  if (!options.miguTemplate) {
    repo.save("artists", artist);
    repo.save("accountLocalArtists", artist);
  }
  const center = new PlanCenterService(repo, { now, capabilities: { text: { available: false }, music: { available: true } },
    prepareDownloads: () => [{ accountId, root: path.resolve("fixture-download"), rootIdentity: "fixture", name: "fixture" }] });
  const jobs = new DoubaoLyrics(repo);
  const studio = { repo, mode: "production", now, planCenterService: () => center, doubaoLyricsService: () => jobs };
  const call = (method, input) => executePlanCenter(studio, "planCenter." + method, input);
  const plan = call("save", { expectedRevision: null, plan: {
    id: randomUUID(), title: "豆包作词接音乐", artistId: downloadTarget ? "" : artistId, count: 1, enabled: false, schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: true, cover: true, music: true },
    workflow: { accountId: downloadTarget?.accountId ?? accountId, platform: downloadTarget?.platform ?? "fanqie", downloadTarget, mode: "musician",
      inspiration: options.inspiration ?? "", maxRewrites: 0,
      graph: { nodes: ["doubao_lyrics", "music:" + provider], edges: [{ from: "doubao_lyrics", to: "music:" + provider }] },
      doubaoLyrics: { accountId: webAccount, mode: "expert", maxRounds: 2, targetScore: 90, reviewSettings: { maxRounds: 2, targetScore: 90 } },
      browserMusic: { provider, accountId: musicAccount, creationMode: "custom", coverImage,
        inputs: { title: "title", alternateTitle: "alternateTitle", style: "style", lyrics: "lyrics" } } },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
    text: {}, music: { route: "manual" }, authorization: { text: false, music: false, publish: false },
  } });
  const updatedEngine = { ...repo.get("promptTemplates", engineId), content: engineContent + "\n本轮选用最新引擎。", revision: 2 };
  repo.save("promptTemplates", updatedEngine);
  const preview = call("preview", { id: plan.id });
  assert.equal(preview.summary.routeIssue, undefined);
  const input = { id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash, requestId: randomUUID() };
  const run = options.manual
    ? call("run", { ...input, source: "manual", confirmGeneration: true }) : center.runForPublication(input, false);
  const store = new CenterStore(repo);
  function tick() {
    const next = center.next({ runId: run.id });
    assert.equal(next.stage, "lyric_write", JSON.stringify(next));
    tickPlanLyrics(studio, store.get("run", run.id), store.get("item", next.itemId), next);
  }
  const first = center.next({ runId: run.id });
  assert.equal(first.state, "ready", JSON.stringify(first));
  tick();
  const [attempt] = store.stagesForRunItem(run.id, first.itemId);
  assert.equal(attempt.state, "waiting", JSON.stringify(attempt));
  const ticket = jobs.ready().find(entry => entry.requestId === attempt.externalTaskId);
  assert.equal(ticket.owner.runId, run.id);
  assert.equal(ticket.owner.attemptId, attempt.id);
  assert.equal(jobs.status({ accountId: webAccount }), null);
  assert.equal(run.snapshot.routeSnapshot.text.capability, "text_browser");
  assert.equal(run.snapshot.routeSnapshot.text.profileId, null);
  return { repo, store, jobs, run, center, studio, webAccount, engineId, call, tick,
    jobId: attempt.externalTaskId, attemptId: attempt.id, itemId: first.itemId, updatedEngine };
}

for (const provider of ["yourmusic", "suno_cn"]) {
  test(provider + " receives two names, the formatted style and the exact reviewed lyric from a task-center run", t => {
    const f = fixture(t, provider);
    const { jobs, jobId } = f;
    const first = jobs.next(jobId);
    assert.ok(first.prompt.includes(f.updatedEngine.content));
    jobs.answer(jobId, JSON.stringify({ kind: "vocal", blueprints: [], lyrics: initialLyrics, style }), first.turnId);
    const review = jobs.next(jobId);
    assert.equal(review.phase, "review");
    assert.ok(review.prompt.includes(initialLyrics));
    const reviewed = jobs.answer(jobId, JSON.stringify({ analysis: "改短收声", lyrics: finalLyrics, score: 78 }), review.turnId);
    assert.deepEqual([reviewed.phase, reviewed.targetMet], ["rewrite", undefined]);
    f.tick();
    assert.equal(f.store.get("stage", f.attemptId).reason, "DOUBAO_LYRIC_REWRITE");
    const rewrite = jobs.next(jobId);
    assert.equal(rewrite.phase, "rewrite");
    assert.ok(rewrite.prompt.includes(initialLyrics));
    assert.ok(rewrite.prompt.includes("改短收声"));
    jobs.answer(jobId, finalLyrics, rewrite.turnId);
    const refine = jobs.next(jobId);
    assert.ok(refine.prompt.includes(finalLyrics));
    const passed = jobs.answer(jobId, JSON.stringify({ analysis: "保留段落与演唱记号", lyrics: finalLyrics, score: 94,
      styleMatches: false, themeMatches: false }), refine.turnId);
    assert.deepEqual([passed.phase, passed.round, passed.targetMet], ["title", 2, true]);
    const naming = jobs.next(jobId);
    assert.equal(naming.phase, "title");
    assert.ok(naming.prompt.includes(finalLyrics));
    jobs.answer(jobId, "院中灯｜轻柔，檐下听风｜国风", naming.turnId);
    f.tick();
    const stage = f.store.get("stage", f.attemptId);
    assert.equal(stage.state, "succeeded", JSON.stringify(stage));
    const material = f.store.get("item", f.itemId).material;
    assert.deepEqual([material.title, material.alternateTitle, material.musicPrompt, material.lyrics], ["院中灯｜轻柔", "檐下听风｜国风", style, finalLyrics]);
    const claimed = planPuleAction(f.studio, "claim", { runId: f.run.id, itemId: f.itemId, stage: "music_submit" });
    assert.equal(claimed.browser.provider, provider);
    assert.deepEqual([claimed.custom.title, claimed.custom.alternateTitle, claimed.custom.style, claimed.custom.lyrics],
      ["院中灯 轻柔", "檐下听风 国风", style, finalLyrics]);
  });
}

test("Doubao Suno content retry keeps this song's theme and sends only the new draft", t => {
  const theme = "守城人与归乡";
  const f = fixture(t, "suno_cn", { inspiration: theme });
  const submitScope = { runId: f.run.id, itemId: f.itemId, stage: "music_submit" };
  function finish(jobId, turn, lyrics, names) {
    f.jobs.answer(jobId, JSON.stringify({ kind: "vocal", style, lyrics }), turn.turnId);
    const review = f.jobs.next(jobId);
    f.jobs.answer(jobId, JSON.stringify({ analysis: "保留蓝本方向和曲风", lyrics, score: 94,
      styleMatches: true, themeMatches: true }), review.turnId);
    const naming = f.jobs.next(jobId);
    f.jobs.answer(jobId, JSON.stringify(names), naming.turnId);
    f.tick();
  }

  const original = f.jobs.next(f.jobId);
  assert.doesNotMatch(original.prompt, /苏诺的内容审核结果/u);
  finish(f.jobId, original, initialLyrics, { title: "北门落日", alternateTitle: "风起古道" });
  const first = planPuleAction(f.studio, "claim", submitScope);
  planPuleAction(f.studio, "record", { ...submitScope, attemptId: first.attemptId, status: "failed",
    reason: "SUNO_CN_CONTENT_REJECTED" });

  f.tick();
  const retry = f.store.stagesForRunItem(f.run.id, f.itemId).findLast(row => row.stage === "lyric_write");
  assert.notEqual(retry.externalTaskId, f.jobId);
  const turn = f.jobs.next(retry.externalTaskId);
  assert.ok(turn.prompt.includes(theme));
  assert.match(turn.prompt, /保留当前引擎的曲风、本首主题和选定蓝本的主题方向/u);
  assert.ok(!turn.prompt.includes(initialLyrics));
  finish(retry.externalTaskId, turn, finalLyrics, { title: "归城闻笛", alternateTitle: "石阶微雨" });
  assert.deepEqual(planPuleAction(f.studio, "list", {}), [submitScope]);
  const next = planPuleAction(f.studio, "claim", submitScope);
  assert.notEqual(next.attemptId, first.attemptId);
  assert.equal(next.custom.lyrics, finalLyrics);
  assert.equal(next.custom.style, style);
});

test("stopping a plan discards outstanding replies and never dispatches music", t => {
  const f = fixture(t, "yourmusic", { manual: true });
  const turn = f.jobs.next(f.jobId);
  const stopped = f.call("stop", { runId: f.run.id });
  assert.equal(stopped.stopRequested, true);
  assert.equal(f.jobs.status({ accountId: f.webAccount, requestId: f.jobId }).state, "stopped");
  f.jobs.answer(f.jobId, JSON.stringify({ kind: "vocal", lyrics: initialLyrics, style }), turn.turnId);
  assert.deepEqual(f.jobs.ready(), []);
  assert.deepEqual(planPuleAction(f.studio, "list", {}), []);
});

test("an unusable downstream lyric ends the stage with its input error and can be retried", t => {
  const f = fixture(t, "yourmusic");
  let turn = f.jobs.next(f.jobId);
  f.jobs.answer(f.jobId, JSON.stringify({ kind: "vocal", style, lyrics: "风".repeat(5001) }), turn.turnId);
  turn = f.jobs.next(f.jobId);
  f.jobs.answer(f.jobId, JSON.stringify({ analysis: "超出下游长度", lyrics: "风".repeat(5001), score: 91 }), turn.turnId);
  turn = f.jobs.next(f.jobId);
  f.jobs.answer(f.jobId, JSON.stringify({ title: "长夜", alternateTitle: "云起时" }), turn.turnId);
  f.tick();
  assert.equal(f.store.get("stage", f.attemptId).reason, "WORKFLOW_MUSIC_INPUT_VALUE_INVALID");
  assert.deepEqual(planPuleAction(f.studio, "list", {}), []);
});

test("a Migu template supplies its own engine and instrumental mode without any artist", t => {
  const f = fixture(t, "suno_cn", { miguTemplate: true });
  const { jobs, jobId } = f;
  assert.equal(f.run.snapshot.songType, "instrumental");
  const generation = jobs.next(jobId);
  assert.ok(generation.prompt.includes(f.updatedEngine.content));
  assert.ok(!generation.prompt.includes("不应使用这个引擎"));
  jobs.answer(jobId, JSON.stringify({ kind: "instrumental", style }), generation.turnId);
  const naming = jobs.next(jobId);
  assert.equal(naming.phase, "title");
  jobs.answer(jobId, JSON.stringify({ title: "江上夜", alternateTitle: "星河入梦" }), naming.turnId);
  f.tick();
  const submitted = planPuleAction(f.studio, "claim", { runId: f.run.id, itemId: f.itemId, stage: "music_submit" });
  assert.equal(submitted.custom.instrumental, true);
  assert.deepEqual([submitted.custom.title, submitted.custom.alternateTitle, submitted.custom.style, submitted.custom.lyrics],
    ["江上夜", "星河入梦", style, ""]);
});

test("the Qishui account supplies the frozen engine and its professional node receives the chosen style and raw lyrics", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const now = () => new Date("2026-12-08T04:15:00Z");
  const accountId = randomUUID(), webAccount = randomUUID(), engineId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "qishui", name: "测试汽水" });
  repo.save("accounts", { id: webAccount, provider: "doubao_web", name: "测试豆包" });
  repo.save("promptTemplates", { id: engineId, name: "汽水账号引擎", revision: 1, content: engineContent });
  saveQishuiStudioSettings(repo, { accountId, promptTemplateId: engineId, songType: "vocal", region: "mainland", artistLink: "none", voice: "female" });
  const center = new PlanCenterService(repo, { now, capabilities: { text: { available: false }, music: { available: true } } });
  const jobs = new DoubaoLyrics(repo);
  const studio = { repo, now, mode: "production", planCenterService: () => center, doubaoLyricsService: () => jobs };
  const call = (method, input) => executePlanCenter(studio, "planCenter." + method, input);
  const plan = call("save", { expectedRevision: null, plan: {
    id: randomUUID(), title: "汽水专业模式", artistId: "", count: 1, schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: true, cover: false, music: true },
    workflow: { accountId, platform: "qishui", mode: "musician", inspiration: "", maxRewrites: 0,
      graph: { nodes: ["doubao_lyrics", "music:qishui_studio"], edges: [{ from: "doubao_lyrics", to: "music:qishui_studio" }] },
      doubaoLyrics: { accountId: webAccount, mode: "fast", maxRounds: 2, targetScore: 90 },
      qishuiStudio: { creationMode: "professional", lyrics: "", inspiration: "", style: "" } },
    routing: { text: { source: "default" }, music: { source: "default" }, image: { source: "default" } }, text: {}, music: { route: "manual" },
  } });
  const preview = call("preview", { id: plan.id });
  assert.equal(preview.summary.routeIssue, undefined);
  const run = call("run", { id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash, requestId: randomUUID(), source: "manual", confirmGeneration: true });
  const store = new CenterStore(repo);
  const tick = () => {
    const next = center.next({ runId: run.id });
    assert.equal(next.stage, "lyric_write", JSON.stringify(next));
    tickPlanLyrics(studio, store.get("run", run.id), store.get("item", next.itemId), next);
  };
  tick();
  const [{ requestId }] = jobs.ready();
  let turn = jobs.next(requestId);
  assert.ok(turn.prompt.includes(engineContent));
  jobs.answer(requestId, JSON.stringify({ kind: "vocal", style, lyrics: finalLyrics }), turn.turnId);
  turn = jobs.next(requestId);
  jobs.answer(requestId, JSON.stringify({ lyrics: finalLyrics, score: 95, analysis: "符合主题" }), turn.turnId);
  turn = jobs.next(requestId);
  jobs.answer(requestId, JSON.stringify({ title: "台阶上的风", alternateTitle: "风过台阶" }), turn.turnId);
  tick();
  const [dispatch] = planQishuiStudioAction(studio, "qishuiStudioJobs", {});
  assert.equal(dispatch.settings.promptTemplateId, engineId);
  assert.deepEqual([dispatch.input.style, dispatch.input.lyrics], [style, finalLyrics]);

  // Seed the durable results of an AI export under the same stage and external request.
  const activeRun = store.get("run", run.id);
  const publication = { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() };
  const draft = { ...activeRun.snapshot.workflow.qishuiStudio, writingMode: "ai", publication,
    aiSong: { inspiration: "验收曲", modelCategory: "auto", materials: { referenceImages: [], characters: [], scenes: [] } } };
  store.put("run", { ...activeRun, source: "publication_task",
    snapshot: { ...activeRun.snapshot, workflow: { ...activeRun.snapshot.workflow, qishuiStudio: draft } } });
  const originalRequest = dispatch.input.requestId;
  const base = { accountId, requestId: originalRequest, promptTemplateId: engineId, publication, at: now().toISOString() };
  const candidate = { messageId: "original-reply", title: "第一首", ordinal: 0 };
  recordQishuiStudioCheckpoint(repo, { ...base, phase: "generating" });
  const checkpoint = { ...base, phase: "exporting", candidateId: "0_123", title: "台阶上的风",
    conversationUrl: "https://music.douyin.com/studio/agent?session_id=original" };
  const first = { candidate, title: "台阶上的风", state: "missing" };
  const second = { candidate: { ...candidate, ordinal: 1, title: "第二首" }, title: "风过台阶", state: "missing" };
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [first, second] });
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [{ ...first, state: "requested" }, second] });
  const downloaded = { ...first, state: "downloaded",
    artifact: { token: randomUUID(), extension: "mp3", sha256: "a".repeat(64), lyrics: "第一首歌词" } };
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [downloaded, second] });
  planQishuiStudioAction(studio, "qishuiStudioRecord", { runId: run.id, status: {
    requestId: originalRequest, state: "unknown", step: "ai-export-review", reason: "QISHUI_AI_EXPORT_REVIEW_REQUIRED",
    exportCanResume: true, exportProgress: ["downloaded", "missing"], conversationUrl: checkpoint.conversationUrl,
  } });
  assert.equal(store.get("run", run.id).state, "blocked");
  assert.deepEqual(store.get("stage", dispatch.attemptId).result.exportProgress, ["downloaded", "missing"]);
  assert.deepEqual(planQishuiStudioAction(studio, "qishuiStudioJobs", {}), []);
  const resumed = center.retry({ attemptId: dispatch.attemptId });
  assert.equal(resumed.id, dispatch.attemptId);
  assert.equal(resumed.externalTaskId, originalRequest);
  const [continued] = planQishuiStudioAction(studio, "qishuiStudioJobs", {});
  assert.equal(continued.resumeOriginalExport, true);
  assert.equal(continued.input.requestId, originalRequest);
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [downloaded, { ...second, state: "requested" }] });
  planQishuiStudioAction(studio, "qishuiStudioRecord", { runId: run.id, status: {
    requestId: originalRequest, state: "unknown", step: "ai-export-review", reason: "QISHUI_AI_EXPORT_REVIEW_REQUIRED",
    exportCanResume: false, exportProgress: ["downloaded", "requested"], conversationUrl: checkpoint.conversationUrl,
  } });
  assert.throws(() => center.retry({ attemptId: dispatch.attemptId }), /QISHUI_AI_EXPORT_REVIEW_REQUIRED/);
  assert.deepEqual(planQishuiStudioAction(studio, "qishuiStudioJobs", {}), []);
  const secondDownload = { ...second, state: "downloaded",
    artifact: { ...downloaded.artifact, token: randomUUID(), lyrics: "第二首歌词" } };
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [downloaded, secondDownload] });
  recordQishuiStudioCheckpoint(repo, { ...checkpoint, aiExport: [{ ...downloaded, state: "archiving" }, secondDownload] });
  const stage = store.get("stage", dispatch.attemptId);
  store.put("stage", { ...stage, result: { ...stage.result, exportProgress: ["archiving", "downloaded"], exportIssue: "DOWNLOAD_SOURCE_INVALID" } });
  const archiveRetry = center.retry({ attemptId: dispatch.attemptId });
  assert.equal(archiveRetry.id, dispatch.attemptId);
  assert.equal(archiveRetry.externalTaskId, originalRequest);
  const saved = repo.get("settings", `qishui-studio-run:${accountId}:${originalRequest}`).value;
  assert.deepEqual(saved.aiExport.map(entry => entry.state), ["downloaded", "downloaded"]);
  assert.equal(planQishuiStudioAction(studio, "qishuiStudioJobs", {})[0].resumeOriginalExport, true);
});

for (const scenario of [
  { label: "stops as soon as the score reaches its target", maxRounds: 5, targetScore: 90, scores: [78, 94], targetMet: true, chosen: 2 },
  { label: "keeps the original when every rewrite scores lower", maxRounds: 2, targetScore: 95, scores: [90, 81, 76], targetMet: false, chosen: 1 },
  { label: "names the highest scoring draft after three rewrites", maxRounds: 3, targetScore: 90, scores: [76, 83, 88, 86], targetMet: false, chosen: 3 },
  { label: "rewrites the latest draft after a drop and breaks ties in favor of the newer draft", maxRounds: 3, targetScore: 95, scores: [88, 72, 88, 79], targetMet: false, chosen: 3 },
]) test("a manual browser run " + scenario.label, async t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const accountId = randomUUID(), promptTemplateId = randomUUID(), requestId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "doubao_web", name: "验收" });
  repo.save("promptTemplates", { id: promptTemplateId, name: "手动作词", content: engineContent, revision: 1 });
  const jobs = new DoubaoLyrics(repo);
  const prompts = [];
  const versions = [initialLyrics, finalLyrics, "[Verse] 测试稿二", "[Verse] 测试稿三"];
  const chosen = versions[scenario.chosen - 1];
  const responses = [
    { kind: "vocal", style, lyrics: initialLyrics },
    ...scenario.scores.flatMap((score, i) => [{ analysis: "修订尾句", score },
      ...(score >= scenario.targetScore || i >= scenario.maxRounds ? [] : [{ lyrics: versions[i + 1] }])]),
    { title: "风过院落", alternateTitle: "一枚灯影" },
  ];
  const settled = Promise.withResolvers();
  const runner = new DoubaoLyricRunner({
    available: () => true, generation: () => 1,
    withChat: async (account, mode, signal, work) => {
      assert.equal(account, accountId);
      assert.equal(mode, "expert");
      await work({ send: async prompt => {
        signal.throwIfAborted();
        prompts.push(prompt);
        if (!responses.length) throw Error("EXTRA_CHAT_TURN");
        return JSON.stringify(responses.shift());
      } });
    },
    rpc: async (method, input) => {
      let value;
      switch (method) {
        case "internal.doubaoLyrics.ready": value = jobs.ready(); break;
        case "internal.doubaoLyrics.next": value = jobs.next(input.requestId); break;
        case "internal.doubaoLyrics.answer": value = jobs.answer(input.requestId, input.reply, input.turnId); break;
        case "internal.doubaoLyrics.fail": value = jobs.fail(input.requestId, input.reason, input.turnId); break;
        default: throw Error(method);
      }
      if (value?.state === "completed" || value?.state === "failed") settled.resolve(value);
      return { ok: true, value };
    },
  });
  const timer = setTimeout(() => settled.reject(Error("manual runner did not finish")), 3000);
  try {
    const settings = { maxRounds: scenario.maxRounds, targetScore: scenario.targetScore };
    jobs.startReviewed({ accountId, promptTemplateId, requestId, mode: "expert", ...settings, reviewSettings: settings });
    await runner.pump();
    const result = await settled.promise;
    assert.equal(result.state, "completed", result.reason);
    assert.deepEqual(result.reviews.map(row => row.score), scenario.scores);
    assert.equal(result.targetMet, scenario.targetMet);
    assert.equal(result.score, scenario.scores[scenario.chosen - 1]);
    assert.equal(result.selectedRound, scenario.targetMet ? undefined : scenario.chosen);
    for (const [index, review] of result.reviews.entries()) {
      assert.equal(review.lyrics, versions[index]);
      assert.ok(prompts[1 + index * 2].includes(versions[index]));
      if (index + 1 < scenario.scores.length) assert.ok(prompts[2 + index * 2].includes(versions[index]));
    }
    assert.deepEqual([result.round, result.result.lyrics, result.result.title, result.result.alternateTitle],
      [scenario.scores.length, chosen, "风过院落", "一枚灯影"]);
    assert.equal(prompts.length, 1 + 2 * scenario.scores.length);
    assert.ok(prompts.at(-1).includes(chosen));
  } finally {
    clearTimeout(timer);
    runner.close();
  }
});
