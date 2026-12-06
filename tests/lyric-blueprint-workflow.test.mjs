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
      "export { LyricBlueprintLibrary } from './src/core/lyric-blueprints';",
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
  Repository, Studio, LyricWritingService, LyricBlueprintLibrary, PlanCenterService, CenterStore,
  executePlanCenter, tickPlanLyrics, saveGenerationConfig,
} = compiled.exports;
const now = () => new Date("2026-12-05T03:00:00Z");
const chartUrl = "https://music.163.com/discover/toplist?id=5059642708";
const tracks = [
  ["月台试验曲", "模拟乐队", "https://music.163.com/song?id=801", chartUrl, "测试榜单", "琵琶与轻鼓"],
  ["白露试验曲", "模拟歌手", "https://music.163.com/song?id=802", chartUrl, "测试榜单", "古琴和低声部"],
].map(row => row.join("\t")).join("\n");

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
    id: promptId, name: "测试国风引擎", content: "选取一首蓝本提炼编曲方向。", revision: 1, updatedAt: now().toISOString(),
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

test("实际计划同一歌曲的第二次作词沿用蓝本，另一次执行的歌曲重新选曲", t => {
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
  const library = new LyricBlueprintLibrary(repo, now);
  library.save({ id: promptId, count: 1, sources: [] });
  assert.equal(library.import({ id: promptId, text: tracks }).candidates, 2);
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
  const initialTracks = JSON.parse(first.messages[1].content).referenceTracks;
  assert.equal(initialTracks.length, 1);
  assert.equal(library.read(promptId).recent, 1);
  const blocked = record(service, first, null, {
    status: "confirmed_unsent", reason: "TEXT_REQUEST_PREPARATION_FAILED", httpStatus: null,
    providerRequestId: null, providerModel: null, finishReason: null, usage: null, content: null,
  });
  assert.equal(blocked.state, "blocked");
  assert.equal(tick(run), itemId);
  const [failed] = store.stagesForRunItem(run.id, itemId);
  assert.equal(failed.id, original.id);
  assert.equal(failed.state, "failed");
  assert.equal(failed.reason, "TEXT_REQUEST_PREPARATION_FAILED");

  call("retry", { attemptId: failed.id });
  assert.equal(tick(run), itemId);
  const attempts = store.stagesForRunItem(run.id, itemId);
  const retry = attempts.find(attempt => attempt.ordinal === 2);
  assert.ok(retry);
  assert.notEqual(retry.externalTaskId, original.externalTaskId);
  assert.deepEqual(service.read(retry.externalTaskId).blueprint, blocked.blueprint);
  const continued = service.claim(retry.externalTaskId);
  assert.equal(continued.phase, "generate");
  assert.deepEqual(JSON.parse(continued.messages[1].content).referenceTracks, initialTracks);
  assert.equal(library.read(promptId).recent, 1);
  const completed = record(service, continued, {
    title: "灯影刚过旧城墙", alternateTitle: "雪水漫进石阶", style: "慢板琵琶与散板低鼓",
  });
  assert.equal(completed.state, "complete");
  tick(run);
  assert.deepEqual(store.get("stage", failed.id), failed);
  assert.equal(store.get("stage", retry.id).state, "succeeded");
  assert.equal(center.next({ runId: run.id }).stage, "music_submit");

  const laterRun = start();
  const laterItem = tick(laterRun);
  assert.notEqual(laterItem, itemId);
  const [laterAttempt] = store.stagesForRunItem(laterRun.id, laterItem);
  const later = service.claim(laterAttempt.externalTaskId);
  const laterPrompt = JSON.parse(later.messages[1].content);
  assert.equal(laterPrompt.referenceTracks.length, 1);
  assert.notEqual(laterPrompt.referenceTracks[0].title, initialTracks[0].title);
  assert.doesNotMatch(JSON.stringify(later.messages), /titleAvoidance|灯影刚过旧城墙|雪水漫进石阶/u);
  assert.equal(library.read(promptId).recent, 2);
});

test("Studio 导入的蓝本进入手动灵感请求，重开后保留记录并排除已用曲", async t => {
  const root = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "rainfall-blueprint-workflow-"));
  let studio = new Studio(root.path, "production", { now });
  t.after(() => {
    studio.close();
    root.remove();
  });
  const { accountId, artistId, promptId, profileId } = prepareWriting(studio.repo, "fanqie");
  await studio.call("promptLibrary.blueprints.save", { id: promptId, count: 1, sources: [] });
  const imported = await studio.call("promptLibrary.blueprints.import", { id: promptId, text: tracks });
  assert.equal(imported.candidates, 2);
  assert.equal(imported.recent, 0);
  const fields = { platform: "fanqie", accountId, artistId, artistRevision: 1, profileId, profileRevision: 1, consent: true };
  const first = await studio.call("lyricWriting.startInspiration", { id: randomUUID(), ...fields });
  assert.equal(first.kind, "inspiration");
  const lyrics = studio.lyricWritingService();
  const request = lyrics.claim(first.id);
  const payload = JSON.parse(request.messages[1].content);
  assert.equal(payload.referenceTracks.length, 1);
  assert.equal(payload.referenceTracks[0].sourceName, "测试榜单");
  assert.equal(payload.referenceTracks[0].observedOn, "2026-12-05");
  const saved = (await studio.call("lyricWriting.read", { id: first.id })).blueprint;
  assert.equal(saved.tracks[0].title, payload.referenceTracks[0].title);
  const result = record(lyrics, request, {
    inspiration: "以两名夜归人在城门重逢的瞬间构造画面，用渐慢的琵琶表现无声的问候。",
    title: "城南最后一盏灯", alternateTitle: "等风的人还在门口",
  });
  assert.equal(result.phase, "score");
  const score = lyrics.claim(first.id);
  assert.equal(record(lyrics, score, {
    revisionId: score.revisionId, score: 98, languageMatches: true, findings: ["主题与风格贴合"],
  }).state, "complete");

  studio.close();
  studio = new Studio(root.path, "production", { now });
  assert.deepEqual((await studio.call("lyricWriting.read", { id: first.id })).blueprint, saved);
  const reopened = await studio.call("promptLibrary.blueprints.read", { id: promptId });
  assert.equal(reopened.candidates, 2);
  assert.equal(reopened.recent, 1);
  const second = await studio.call("lyricWriting.startInspiration", { id: randomUUID(), ...fields });
  const next = studio.lyricWritingService().claim(second.id);
  const nextPayload = JSON.parse(next.messages[1].content);
  assert.equal(nextPayload.referenceTracks.length, 1);
  assert.notEqual(nextPayload.referenceTracks[0].title, payload.referenceTracks[0].title);
  assert.doesNotMatch(JSON.stringify(next.messages), /titleAvoidance|城南最后一盏灯|等风的人还在门口/u);
  assert.equal((await studio.call("promptLibrary.blueprints.read", { id: promptId })).recent, 2);
});
