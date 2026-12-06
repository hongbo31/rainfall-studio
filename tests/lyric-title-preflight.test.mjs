import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: "export { Repository } from './src/core/database'; export { LyricWritingService } from './src/core/lyric-writing';",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, LyricWritingService } = compiled.exports;

test("generation and repair keep the last 500 songs out of model messages while rejecting matching titles locally", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const profileId = randomUUID(), templateId = randomUUID(), otherTemplateId = randomUUID(), artistId = randomUUID();
  const modelId = "mock-model";
  repo.save("settings", { id: `api-profile:${profileId}`, kind: "text", providerId: "deepseek", label: "fixture", modelId,
    revision: 1, executionEnabled: false, textPricing: { currency: "USD", modelId, inputMicrosPerMillionTokens: 10_000,
      outputMicrosPerMillionTokens: 10_000, source: "fixture", version: "fixture", responseModelIds: [modelId] } });
  repo.save("promptTemplates", { id: templateId, revision: 1, name: "测试曲风", content: "轻柔叙事" });
  repo.save("promptTemplates", { id: otherTemplateId, revision: 1, name: "其他曲风", content: "电子舞曲" });
  repo.save("accountLocalArtists", { id: artistId, name: "歌手", promptTemplateId: templateId,
    defaults: { voice: "instrumental", language: "中文" } });
  const service = new LyricWritingService(repo, () => new Date("2026-12-03T01:00:00Z"));
  const id = randomUUID();
  service.start({ id, profileId, profileRevision: 1, mode: "musician", inspiration: "", artistId,
    budgetMicros: 1_000_000_000, maxRewrites: 0, consent: true });
  const autoId = randomUUID();
  service.start({ id: autoId, profileId, profileRevision: 1, mode: "musician", inspiration: "", artistId,
    maxRewrites: 0, consent: true });
  const base = repo.get("lyricJobs", id);

  // These songs arrive while this job is queued. The local check must use
  // the dispatch-time 500-song window, including both candidate titles.
  for (let n = 0; n <= 500; n++) {
    repo.save("lyricJobs", { ...base, id: randomUUID(), createdAt: new Date(Date.parse(base.createdAt) + n + 1).toISOString(),
      state: "complete", promptEngineId: `template:${templateId}`,
      versions: [{ id: randomUUID(), title: `近作${n}`, alternateTitle: `备选${n}`, style: "轻柔叙事",
        lyrics: "旧稿里特有的月光织网句", review: null },
        ...(n === 500 ? [
          { id: randomUUID(), title: "多稿甲", alternateTitle: "多稿乙", style: "轻柔叙事", review: null },
          { id: randomUUID(), title: "多稿丙", alternateTitle: "多稿丁", style: "轻柔叙事", review: null },
        ] : [])] });
  }
  // A job created earlier can finish later. The rolling window follows when
  // its title was actually accepted.
  repo.save("lyricJobs", { ...base, id: randomUUID(), createdAt: new Date(Date.parse(base.createdAt) - 1000).toISOString(),
    titleRecordedAt: "2026-12-04T00:00:00.000Z", state: "complete", promptEngineId: `template:${templateId}`,
    versions: [{ id: randomUUID(), title: "迟到的新歌", alternateTitle: "迟到备选", style: "轻柔叙事", review: null }] });
  repo.save("lyricJobs", { ...base, id: randomUUID(), createdAt: new Date(Date.parse(base.createdAt) + 10_000).toISOString(),
    state: "complete", promptEngineId: `template:${otherTemplateId}`, promptTemplateId: otherTemplateId,
    versions: [{ id: randomUUID(), title: "别的引擎作品", alternateTitle: "别的引擎备选", style: "电子舞曲", review: null }] });

  const request = service.claim(id);
  const assertIsolated = ({ messages }) =>
    assert.doesNotMatch(JSON.stringify(messages), /titleAvoidance|rejectedTitles|近作500|备选500|迟到的新歌|多稿乙|别的引擎作品|月光织网/u);
  assertIsolated(request);
  assert.equal(repo.get("lyricJobs", id).titleAvoidance.recentTitles, undefined);
  const autoRequest = service.claim(autoId);
  assertIsolated(autoRequest);

  service.record({ id: autoId, operationId: autoRequest.operationId, result: {
    operationId: autoRequest.operationId, providerId: autoRequest.providerId, requestedModelId: autoRequest.modelId,
    providerRequestId: "accepted-title", providerModel: autoRequest.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 },
    content: JSON.stringify({ title: "近作1", alternateTitle: "别的引擎作品", style: "轻柔叙事" }),
    status: "complete", reason: null,
  } });
  assert.equal(repo.get("lyricJobs", autoId).titleRecordedAt, "2026-12-03T01:00:00.000Z");
  assert.equal(service.read(autoId).versions[0].title, "近作1");

  // The local check catches the collision even though the model did not receive the old title.
  const collision = service.record({ id, operationId: request.operationId, result: {
    operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
    providerRequestId: "fixture", providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 },
    content: JSON.stringify({ title: "近作500", alternateTitle: "新名字", style: "轻柔叙事" }),
    status: "complete", reason: null,
  } });
  assert.equal(collision.state, "ready");
  assert.deepEqual(collision.versions, []);
  const repair = service.claim(id);
  assertIsolated(repair);
  assert.equal(repair.jobId, id);
  assert.equal(repair.phase, "generate");
  const payload = JSON.parse(repair.messages[1].content);
  assert.equal(payload.purpose, "title_repair");
  assert.deepEqual(payload.requestedTitles, ["title"]);
  assert.deepEqual(payload.retainedTitles, { alternateTitle: "新名字" });
  assert.equal(payload.draft.style, "轻柔叙事");
  const repaired = service.record({ id, operationId: repair.operationId, result: {
    operationId: repair.operationId, providerId: repair.providerId, requestedModelId: repair.modelId,
    providerRequestId: "repair-window", providerModel: repair.modelId, finishReason: "stop", httpStatus: 200,
    usage: { promptTokens: 100, completionTokens: 100, cachedTokens: 0 },
    content: JSON.stringify({ title: ["近作2", "迟到的新歌", "多稿乙", "备选500", "溪桥候雨"] }),
    status: "complete", reason: null,
  } });
  assert.equal(repaired.versions[0].title, "溪桥候雨");
});
