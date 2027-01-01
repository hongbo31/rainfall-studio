import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";
import sharp from "sharp";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { Repository } from './src/core/database';
    export { Studio } from './src/core/studio';
    export { saveMiguTemplate, listMiguTemplates, resolveMiguPublishScope } from './src/core/migu-templates';
    export { setDownloadDirectory, archivePlanWorkDownloads } from './src/core/download-archive';
    export { readGenerationConfig, saveGenerationConfig } from './src/core/generation-config';
    export { tickPlanCenter } from './src/core/plan-center-integration';
    export { planPuleAction } from './src/core/plan-pule';
    export { planCoverImage, scanCoverInbox, coverInboxStatus } from './src/core/cover-inbox';
    export { assetPath, exportCover } from './src/core/assets';
    export { CenterStore } from './src/core/plan-center/storage';
    export { planWorkMatches } from './src/core/migu-creation-work';
    export { planMiguDirectoryAction } from './src/core/plan-migu-directory';
    export { MiguPublication } from './src/main/migu/publication';
    export { createPlanMiguDirectoryPublisher } from './src/main/migu/plan-directory-publisher';
    export { createPlanCoverImageRunner } from './src/main/plan-cover-image';
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  module, module.exports, createRequire(import.meta.url), project,
);
const { Repository, Studio, saveMiguTemplate, listMiguTemplates, setDownloadDirectory, archivePlanWorkDownloads, readGenerationConfig,
  saveGenerationConfig, tickPlanCenter, planPuleAction, planCoverImage, scanCoverInbox, coverInboxStatus,
  assetPath, exportCover, CenterStore, planWorkMatches, resolveMiguPublishScope,
  planMiguDirectoryAction, MiguPublication, createPlanMiguDirectoryPublisher, createPlanCoverImageRunner } = module.exports;

test("a Migu template execution saves a work without an artist row", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const s = Object.assign(Object.create(Studio.prototype), { repo, mode: "production", now: () => new Date() });
  const accountId = randomUUID(), templateId = randomUUID();
  const run = { id: randomUUID(), snapshot: { artistId: "", workflowSnapshot: { miguCreation: {
    accountId, templateId, templateRevision: 3, language: "日语", genres: ["古典"], instrumental: true,
  } } } };
  const item = { id: randomUUID(), runId: run.id };
  const fields = { title: "海风", alternateTitle: "海边的风", lyrics: "", story: "", prompt: "轻缓", parameters: {}, artistId: "" };
  assert.throws(() => s.saveWork(fields, { kind: "generation_input" }), /NOT_FOUND/);
  assert.throws(() => s.saveWork(fields, { kind: "generation_input" }, { run, item: { ...item, runId: randomUUID() } }));
  const work = s.saveWork(fields, { kind: "generation_input" }, { run, item });
  assert.equal(work.artistId, null);
  assert.deepEqual(work.miguCreation, { runId: run.id, itemId: item.id, accountId, templateId });
  assert.equal(work.config.voice, "instrumental");
  assert.equal(work.config.genre, "古典");
  assert.equal(work.config.language, "日语");
  assert.equal(work.defaultsRevision, 3);
  assert.equal(repo.db.prepare("SELECT artistId FROM works WHERE id=?").get(work.id).artistId, null);
  assert.equal(repo.all("artists").length, 0);
  assert.equal(repo.get("settings", "lyrics-version:" + work.lyricsVersionId).version.raw, "");
  assert.ok(planWorkMatches(work, { run, item }));
  assert.equal(planWorkMatches(work, { run, item: { ...item, id: randomUUID() } }), false);
  assert.equal(planWorkMatches({ ...work, miguCreation: undefined }, { run, item }), false);
});

for (const [instrumental, coverError, coverResolution] of [[true, "IMAGE_HTTP_400", 1800], [true, "HTTP_TIMEOUT", 1600], [false, null, 1536]])
test(`Migu ${instrumental ? "instrumental" : "vocal"} plan archives both Suno versions with one shared cover (${coverError ?? "image API"})`, async t => {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "rainfall-migu-work-"));
  const directory = path.join(root, "downloads");
  fs.mkdirSync(directory);
  const s = new Studio(root, "production");
  const { repo } = s;
  t.after(() => {
    s.close();
    const resolved = fs.realpathSync.native(root);
    if (path.dirname(resolved) === parent) fs.rmSync(resolved, { recursive: true, force: true });
  });
  repo.db.prepare("DELETE FROM artists").run();
  setDownloadDirectory(repo, { root: directory, expectedRevision: 0 });
  const accountId = randomUUID(), musicAccountId = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "migu", name: "咪咕测试账号" });
  repo.save("accounts", { id: musicAccountId, provider: "suno_cn", name: "苏诺测试账号" });
  repo.save("promptTemplates", { id: promptTemplateId, name: "咪咕引擎", revision: 1, content: "以夜晚的海风为主题" });
  const templateFields = { accountId, name: "原模板", aName: "首版", bName: "另版", promptTemplateId, instrumental,
    language: "中文", genres: ["古典"], copyrightScope: "全球", creatorDeclaration: "AI工具原创生成" };
  const initial = saveMiguTemplate(repo, templateFields);
  assert.equal(listMiguTemplates(repo, { accountId })[0].coverResolution, 1440);
  const textId = randomUUID(), imageId = randomUUID(), modelId = "fixture-text", imageModel = "doubao-seedream-5-0-pro-260628";
  repo.save("settings", { id: "api-profile:" + textId, label: "测试文本", kind: "text", providerId: "deepseek", modelId,
    executionEnabled: false, revision: 1, textPricing: { currency: "USD", modelId,
      inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 100, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
  repo.save("settings", { id: "api-profile:" + imageId, label: "测试封面", kind: "image", providerId: "doubao_image",
    modelId: imageModel, revision: 1, executionEnabled: false });
  saveGenerationConfig(repo, { role: "text", profileId: textId, expectedRevision: readGenerationConfig(repo).revision });
  const draft = { id: randomUUID(), title: "无艺人制作", artistId: "", count: 1,
    schedule: { kind: "daily", localTime: "08:00" }, material: { source: "workflow" },
    outputs: { lyrics: !instrumental, music: true, cover: true },
    workflow: { platform: "migu", accountId, downloadTarget: { platform: "migu", accountId, templateId: initial.id },
      graph: { nodes: ["lyrics", "music:suno_cn"], edges: [{ from: "lyrics", to: "music:suno_cn" }] },
      mode: "musician", inspiration: "", maxRewrites: 1,
      browserMusic: { provider: "suno_cn", accountId: musicAccountId,
        inputs: { title: "title", alternateTitle: "alternateTitle", style: "style", ...(instrumental ? {} : { lyrics: "lyrics" }) },
        coverImage: { providerId: "doubao_image", profileId: imageId, modelId: imageModel } } },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } }, text: {}, music: { route: "pule" } };
  if (!instrumental) {
    draft.workflow.graph.nodes.push("publish:migu");
    draft.workflow.graph.edges.push({ from: "music:suno_cn", to: "publish:migu" });
    draft.workflow.publications = [{ platform: "migu", accountId, miguTemplateId: initial.id, miguBatchLimit: 1 }];
  }
  const plan = await s.call("planCenter.save", { plan: draft, expectedRevision: null });
  assert.equal(plan.workflowSnapshot.miguCreation.coverResolution, 1440);
  const edit = { ...templateFields, templateId: initial.id, expectedRevision: initial.revision };
  assert.throws(() => saveMiguTemplate(repo, { ...edit, coverResolution: 0 }));
  const { revision } = saveMiguTemplate(repo, { ...edit, coverResolution });
  const template = saveMiguTemplate(repo, { ...edit, expectedRevision: revision });
  assert.equal(listMiguTemplates(repo, { accountId })[0].coverResolution, coverResolution);
  const { summaryHash } = await s.call("planCenter.preview", { id: plan.id });
  const run = await s.call("planCenter.run", { id: plan.id, expectedRevision: plan.revision, summaryHash,
    requestId: randomUUID(), source: "manual", confirmGeneration: true, ...(!instrumental && { confirmPublication: true }) });
  assert.equal(run.snapshot.workflowSnapshot.miguCreation.coverResolution, coverResolution);
  const store = new CenterStore(repo);
  const [item] = store.all("item", { field: "runId", values: [run.id] });
  assert.deepEqual(planMiguDirectoryAction(s, "list", {}), []);
  const lyrics = s.lyricWritingService();
  tickPlanCenter(s);
  const [job] = lyrics.ready();
  assert.ok(job, "the plan should start AI lyrics without an artist");
  const record = output => {
    const request = lyrics.claim(job.id);
    return lyrics.record({ id: job.id, operationId: request.operationId, result: {
      operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
      providerRequestId: "fixture", providerModel: modelId, finishReason: "stop", httpStatus: 200,
      usage: { promptTokens: 18, completionTokens: 18, cachedTokens: 0 }, content: JSON.stringify(output), status: "complete", reason: null,
    } });
  };
  const title = "海风", alternateTitle = "海边的风", style = "轻缓古典", vocal = "晚风吹过的山丘";
  const draftResult = record({ style, ...(instrumental ? {} : { language: "中文", lyrics: vocal }) });
  assert.equal(draftResult.phase, instrumental ? "title" : "score");
  if (!instrumental) {
    const review = record({ analysis: "语句自然", lyrics: vocal, score: 98 });
    assert.equal(review.phase, "title");
  }
  const named = record({ title, alternateTitle });
  assert.equal(named.state, "complete");
  tickPlanCenter(s);
  const submitScope = { runId: run.id, itemId: item.id, stage: "music_submit" };
  const submission = planPuleAction(s, "claim", submitScope);
  assert.equal(submission.custom.instrumental, instrumental);
  assert.equal(submission.custom.vocalGender, undefined);
  const requestId = randomUUID(), songIds = [requestId + ":A", requestId + ":B"];
  const receipt = { trackingId: "suno-cn:" + requestId, songIds,
    sunoRows: [{ title, providerId: "fixture-a" }, { title: alternateTitle, providerId: "fixture-b" }] };
  planPuleAction(s, "record", { ...submitScope, attemptId: submission.attemptId, status: "succeeded", receipt });
  const assetsScope = { ...submitScope, stage: "music_assets" };
  const assets = planPuleAction(s, "claim", assetsScope);
  const originalImport = s.importFile.bind(s);
  s.importFile = async (file, role, workId, verify) => {
    if (!role.startsWith("audio_")) return originalImport(file, role, workId, verify);
    verify();
    const bytes = fs.readFileSync(file), sha256 = createHash("sha256").update(bytes).digest("hex");
    const asset = { id: randomUUID(), kind: "audio", ext: "wav", mime: "audio/wav", sha256, bytes: bytes.length };
    const target = assetPath(s, asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: "wx" });
    return repo.save("assets", asset);
  };
  await planPuleAction(s, "assets", { ...assetsScope, attemptId: assets.attemptId, songs: songIds.map((id, i) => ({
    id, title: i ? alternateTitle : title, lyrics: "", mime: "audio/wav", bytes: Buffer.from(id),
  })) });
  const bound = store.get("item", item.id);
  const work = await s.call("work.read", { id: bound.workId });
  assert.equal(work.artistId, null);
  assert.equal(work.lyrics, instrumental ? "" : vocal);
  assert.deepEqual(bound.versions.map(version => version.version), ["A", "B"]);
  assert.equal(repo.all("artists").length, 0);
  assert.equal(work.config.coverResolution, coverResolution);
  tickPlanCenter(s);
  const [cover] = coverInboxStatus(s, work.id);
  assert.ok(cover);
  assert.deepEqual(planMiguDirectoryAction(s, "list", {}), []);
  assert.equal(s.coverHandoff().get(cover.requestId).context.artist, undefined);
  const coverTask = planCoverImage(s, "prepare", { requestId: cover.requestId });
  assert.equal(coverTask.coverResolution, coverResolution);
  assert.match(coverTask.prompt, /海风/u);
  assert.doesNotMatch(coverTask.prompt, /艺人|undefined/u);
  let providerCalls = 0;
  const runner = createPlanCoverImageRunner({
    async rpc(method, input) { return { ok: true, value: planCoverImage(s, method.split(".").at(-1), input) }; },
    available: () => true, generation: () => 1,
    credentials: {
      apiCredentialStatus: async () => ({ configured: true }),
      async generatePlanCover(_scope, _prompt, beforeSend, _assertActive, size) {
        await beforeSend();
        assert.equal(size, coverResolution);
        providerCalls++;
        if (coverError) throw Error(coverError);
        return sharp({ create: { width: 512, height: 512, channels: 3, background: "#243753" } }).jpeg().toBuffer();
      },
    },
  });
  await runner.pump();
  await runner.pump();
  assert.equal(providerCalls, 1, "cover recovery must not send another paid request");
  const older = new Date(Date.now() - 5000);
  fs.utimesSync(path.join(cover.directory, "generated.jpg"), older, older);
  await scanCoverInbox(s);
  tickPlanCenter(s);
  const coverReceipt = s.coverHandoff().verifiedSelectedReceipt(work.id).receipt;
  const coverStage = s.planCenterService().list().stageAttempts.find(row => row.itemId === item.id && row.stage === "cover");
  assert.equal(coverReceipt.source, coverError ? "local-fallback" : "image-api");
  assert.equal(coverReceipt.generationVerified, !coverError);
  assert.equal(coverReceipt.image.width, coverResolution);
  assert.equal(coverReceipt.image.height, coverResolution);
  assert.equal(coverStage.state, "succeeded");
  if (coverError) {
    assert.equal(coverReceipt.fallback.reason, coverError);
    assert.equal(coverReceipt.fallback.unknown, coverError === "HTTP_TIMEOUT");
    assert.equal(coverStage.result.source, "local-fallback");
    assert.match(coverStage.reason, new RegExp(coverError));
  }
  tickPlanCenter(s);
  assert.equal(store.get("run", run.id).state, instrumental ? "completed" : "waiting");
  for (const [folder, name] of [["首版", title], ["另版", alternateTitle]]) {
    const target = path.join(directory, "咪咕音乐", "咪咕测试账号", "原模板", folder);
    assert.deepEqual(fs.readdirSync(target).sort(), instrumental ? [`${name}.jpg`, `${name}.wav`] : [`${name}.jpg`, `${name}.txt`, `${name}.wav`]);
    const { width, height } = await sharp(path.join(target, `${name}.jpg`)).metadata();
    assert.deepEqual([width, height], [coverResolution, coverResolution]);
    if (!instrumental) assert.equal(fs.readFileSync(path.join(target, `${name}.txt`), "utf8").replace(/^\uFEFF/u, ""), vocal);
  }
  if (!instrumental) {
    const oldFolder = path.join(directory, "咪咕音乐", "咪咕测试账号", "原模板", "首版");
    for (const ext of ["wav", "txt", "jpg"]) fs.writeFileSync(path.join(oldFolder, `旧歌曲.${ext}`), "older file");
    const [job] = planMiguDirectoryAction(s, "list", {});
    assert.equal(job.generatedFiles.length, 6);
    assert.ok(job.generatedFiles.every(({ file }) => !file.includes("旧歌曲")));
    const batches = [];
    const publication = new MiguPublication({ stateDirectory: path.join(root, "migu-state"), protectedDirectory: path.join(root, "production"),
      resolveScope: async (input, configured) => resolveMiguPublishScope(repo, input, configured),
      async openPortal({ songs, onStep }) {
        batches.push(songs.map(song => song.title));
        await onStep("submitting");
        return { publishedTitles: songs.map(song => song.title), failedTitles: [] };
      } });
    const publisher = createPlanMiguDirectoryPublisher({ publication, available: () => true, generation: () => 1,
      async rpc(method, input) {
        return { ok: true, value: planMiguDirectoryAction(s, method.split(".").at(-1), input) };
      } });
    try {
      const { id, ...selection } = job;
      const audioFiles = job.generatedFiles.filter(({ file }) => file.endsWith(".wav"))
        .map(({ file }) => ({ file, bytes: fs.readFileSync(file) }));
      for (const { file } of audioFiles) fs.writeFileSync(file, "changed soundtrack");
      await assert.rejects(publication.startPlan({ ...selection, runId: id }, async () => true), /MIGU_WORKFLOW_MATERIALS_CHANGED/);
      assert.deepEqual(batches, []);
      for (const { file, bytes } of audioFiles) fs.writeFileSync(file, bytes);
      for (let pass = 0; store.get("run", run.id).state !== "completed" && pass < 60; pass++) {
        await publisher.pump();
        await new Promise(resolve => setTimeout(resolve, 10));
        tickPlanCenter(s);
      }
      const completed = store.get("run", run.id);
      assert.equal(completed.state, "completed", JSON.stringify(completed.miguPublication));
      assert.equal(completed.miguPublication.publishedCount, 1);
      assert.equal(completed.miguPublication.remainingCount, 1);
      assert.equal(batches.length, 1);
      assert.equal(batches[0].length, 1);
      assert.ok([title, alternateTitle].includes(batches[0][0]));
      assert.ok(fs.existsSync(path.join(oldFolder, "旧歌曲.wav")));
      assert.deepEqual(planMiguDirectoryAction(s, "list", {}), []);
      assert.equal(publication.planStatus({ ...selection, runId: id }).state, "completed");
      assert.equal(batches.length, 1);
    } finally { await publication.close(); }
    return;
  }
  saveMiguTemplate(repo, { ...templateFields, name: "之后改名", aName: "新A", templateId: template.id, expectedRevision: template.revision });
  const archived = archivePlanWorkDownloads(s, { ...store.get("run", run.id), downloadFolders: undefined }, work.id, true);
  assert.equal(archived.length, instrumental ? 4 : 6);
  assert.ok(archived.every(file => file.includes("原模板")));
  assert.throws(() => archivePlanWorkDownloads(s, { ...run, id: randomUUID() }, work.id, true), /PLAN_WORK_SCOPE/);
  const exportPath = path.join(root, "export.png");
  await exportCover(s, work.id, exportPath, { size: 1400 });
  assert.equal((await sharp(exportPath).metadata()).width, 1400);
  const current = await s.call("work.read", { id: work.id });
  const saved = await s.call("work.save", { id: current.id, expected: current.revision, artistId: null,
    title, alternateTitle, story: "编辑后的故事", lyrics: work.lyrics, prompt: style, parameters: current.parameters,
    rights: current.rights, ai: current.ai });
  assert.deepEqual(saved.miguCreation, work.miguCreation);
});
