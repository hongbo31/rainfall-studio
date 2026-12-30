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
      "export { Studio } from './src/core/studio';",
      "export { LyricWritingService } from './src/core/lyric-writing';",
      "export { readLyricBlueprintSettings, saveLyricBlueprintSettings } from './src/core/lyric-blueprints';",
      "export { PlanCenterService } from './src/core/plan-center';",
      "export { CenterStore } from './src/core/plan-center/storage';",
      "export { executePlanCenter } from './src/core/plan-center-integration';",
      "export { tickPlanLyrics } from './src/core/plan-workflow';",
      "export { saveGenerationConfig } from './src/core/generation-config';",
    ].join("\n"),
  },
  bundle: true,
  platform: "node",
  packages: "external",
  format: "cjs",
  write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), project,
);
const {
  Repository, Studio, LyricWritingService, readLyricBlueprintSettings, saveLyricBlueprintSettings, PlanCenterService, CenterStore,
  executePlanCenter, tickPlanLyrics, saveGenerationConfig,
} = compiled.exports;
const now = () => new Date("2026-12-05T03:00:00Z");
const prompt = "选取一首蓝本提炼编曲方向。";
const sourceName = "月台试验曲";
const exclude = request => JSON.parse(request.messages[1].content.split("借鉴蓝本需要排除的歌名：")[1].split("\n")[0]);

function prepareWriting(repo, provider) {
  const accountId = randomUUID(), artistId = randomUUID(), promptId = randomUUID(), profileId = randomUUID();
  const modelId = "fixture-model";
  repo.save("settings", {
    id: "api-profile:" + profileId, label: "测试文本配置", kind: "text", providerId: "deepseek", modelId,
    revision: 1, executionEnabled: false, textPricing: { currency: "USD", modelId, inputMicrosPerMillionTokens: 100,
      outputMicrosPerMillionTokens: 100, source: "fixture", version: "fixture", responseModelIds: [modelId] },
  });
  repo.save("accounts", { id: accountId, name: "测试账号", provider });
  repo.save("promptTemplates", {
    id: promptId, name: "测试国风引擎", content: prompt, revision: 1, updatedAt: now().toISOString(),
  });
  const artist = {
    id: artistId, accountId, accountLocalArtist: true, revision: 1, name: "测试创作者", promptTemplateId: promptId,
    defaults: { voice: "instrumental", genre: "国风", language: "中文", duration: 165 },
    profile: { lyricist: "测试词作者", composer: "测试曲作者", singer: "测试歌手", contractMode: "exclusive" },
  };
  repo.save("artists", artist);
  repo.save("accountLocalArtists", artist);
  return { accountId, artistId, promptId, profileId };
}

function record(service, request, draft, overrides = {}) {
  return service.record({
    id: request.jobId, operationId: request.operationId, result: {
      operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
      providerRequestId: "fixture-" + request.operationId, providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
      usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 },
      content: JSON.stringify(draft), status: "complete", reason: null, ...overrides,
    },
  });
}

test("实际计划只登记已接受的蓝本，下一次执行在完整提示词后排除已用曲", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const { accountId, artistId, promptId, profileId } = prepareWriting(repo, "yourmusic");
  const musicId = randomUUID();
  repo.save("settings", {
    id: "api-profile:" + musicId, label: "测试歌曲配置", kind: "music", providerId: "yourmusic",
    modelId: "chirp-v6", executionEnabled: false, revision: 1,
  });
  saveGenerationConfig(repo, { role: "text", profileId, expectedRevision: 0 });
  saveGenerationConfig(repo, { role: "music", profileId: musicId, expectedRevision: 1 });
  saveLyricBlueprintSettings(repo, { id: promptId, count: 1 });
  const service = new LyricWritingService(repo, now);
  const center = new PlanCenterService(repo, {
    now, capabilities: { text: { available: true }, music: { available: true } },
    prepareDownloads: () => [{ accountId, root: path.resolve("fixture-download"), rootIdentity: "fixture", name: "fixture" }],
  });
  const studio = { repo, mode: "production", now, planCenterService: () => center, lyricWritingService: () => service };
  const store = new CenterStore(repo);
  const call = (method, input) => executePlanCenter(studio, "planCenter." + method, input);
  const draft = {
    title: "蓝本测试计划", artistId, count: 1, enabled: false, schedule: { kind: "daily", localTime: "09:00" },
    material: { source: "workflow" }, outputs: { lyrics: false, music: true, cover: false },
    workflow: {
      accountId, graph: { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] },
      mode: "musician", inspiration: "", maxRewrites: 0,
    },
    routing: { text: { source: "default" }, image: { source: "default" }, music: { source: "default" } },
    text: {}, music: { route: "pule" }, authorization: { text: false, music: false, publish: false },
  };
  const start = () => {
    const plan = call("save", { expectedRevision: null, plan: { ...draft, id: randomUUID() } });
    const preview = call("preview", { id: plan.id });
    return call("run", {
      id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash,
      requestId: randomUUID(), source: "manual", confirmGeneration: true,
    });
  };
  const tick = run => {
    const latest = store.get("run", run.id);
    const next = center.next({ runId: latest.id });
    assert.equal(next.stage, "lyric_write");
    tickPlanLyrics(studio, latest, store.get("item", next.itemId), next);
    return next.itemId;
  };

  const run = start();
  const itemId = tick(run);
  const [original] = store.stagesForRunItem(run.id, itemId);
  assert.equal(original.state, "waiting");
  const first = service.claim(original.externalTaskId);
  assert.deepEqual(exclude(first), []);
  assert.ok(first.messages[1].content.startsWith(prompt));
  assert.equal(readLyricBlueprintSettings(repo, promptId).recent, 0);
  const composed = record(service, first, { style: "慢板琵琶与散板低鼓", referenceTitles: [sourceName] });
  assert.equal(composed.phase, "title");
  assert.deepEqual(readLyricBlueprintSettings(repo, promptId).recentTitles, [sourceName]);
  const completed = record(service, service.claim(original.externalTaskId), {
    title: "灯影刚过旧城墙", alternateTitle: "雪水漫进石阶",
  });
  assert.equal(completed.state, "complete");
  tick(run);
  assert.equal(store.get("stage", original.id).state, "succeeded");
  assert.equal(center.next({ runId: run.id }).stage, "music_submit");

  const laterRun = start();
  const laterItem = tick(laterRun);
  assert.notEqual(laterItem, itemId);
  const [laterAttempt] = store.stagesForRunItem(laterRun.id, laterItem);
  const later = service.claim(laterAttempt.externalTaskId);
  assert.deepEqual(exclude(later), [sourceName]);
  const conflict = record(service, later, { style: "国风慢板", referenceTitles: ["《月 台 试 验 曲》"] });
  assert.equal(conflict.phase, "title");
  assert.equal(conflict.referenceIssue.kind, "recent");
  assert.deepEqual(readLyricBlueprintSettings(repo, promptId).recentTitles, ["《月 台 试 验 曲》"]);
});

test("Studio 手动灵感可跳过歌词并在重开后保留蓝本和完整结果", async t => {
  const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "rainfall-blueprint-workflow-"));
  let studio = new Studio(root.path, "production", { now });
  t.after(() => {
    studio.close();
    root.remove();
  });
  const { accountId, artistId, promptId, profileId } = prepareWriting(studio.repo, "fanqie");
  await studio.call("promptLibrary.blueprints.save", { id: promptId, count: 1 });
  const fields = { platform: "fanqie", accountId, artistId, artistRevision: 1, profileId, profileRevision: 1, consent: true };
  const first = await studio.call("lyricWriting.startInspiration", { id: randomUUID(), ...fields });
  assert.equal(first.kind, "inspiration");
  const lyrics = studio.lyricWritingService();
  const request = lyrics.claim(first.id);
  assert.deepEqual(exclude(request), []);
  const result = record(lyrics, request, {
    kind: "inspiration", style: "用渐慢的琵琶表现无声的问候。", referenceTitles: [sourceName],
  });
  assert.equal(result.phase, "title");
  const named = record(lyrics, lyrics.claim(first.id), {
    title: "城南最后一盏灯", alternateTitle: "等风的人还在门口",
  });
  assert.equal(named.state, "complete");

  studio.close();
  studio = new Studio(root.path, "production", { now });
  const saved = await studio.call("lyricWriting.read", { id: first.id });
  assert.deepEqual(saved.referenceTitles, [sourceName]);
  assert.equal(saved.versions[0].style, "用渐慢的琵琶表现无声的问候。");
  assert.equal(saved.versions[0].lyrics, undefined);
  const reopened = await studio.call("promptLibrary.blueprints.read", { id: promptId });
  assert.equal(reopened.recent, 1);
  const second = await studio.call("lyricWriting.startInspiration", { id: randomUUID(), ...fields });
  const next = studio.lyricWritingService().claim(second.id);
  assert.deepEqual(exclude(next), [sourceName]);
  assert.equal((await studio.call("promptLibrary.blueprints.read", { id: promptId })).recent, 1);
});
