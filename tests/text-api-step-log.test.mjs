import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles: [bundle] } = buildSync({
  stdin: { resolveDir: project, contents: [
    "export { createProviderTextBroker } from './src/main/provider-text';",
    "export { readBrowserStepLogs } from './src/main/browser-step-log';",
  ].join("\n") },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
compileFunction(bundle.text, ["module", "exports", "require", "__dirname"])(
  module, module.exports, createRequire(import.meta.url), project);
const { createProviderTextBroker, readBrowserStepLogs } = module.exports;

async function fixture(t) {
  const buildRoot = path.resolve(project, "..", path.basename(project) + "-build");
  await fs.mkdir(buildRoot, { recursive: true });
  const workspace = await fs.mkdtemp(path.join(buildRoot, "text-api-log-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(workspace)), await fs.realpath(buildRoot));
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const root = path.join(workspace, "data");
  await fs.mkdir(root);
  return root;
}

test("lyric API job records submission and response times without prompt or reply", async t => {
  const root = await fixture(t), id = randomUUID(), profileId = randomUUID(), operationId = randomUUID();
  const secret = "private lyric prompt with song title";
  const job = { id, profileId, profileRevision: 1, state: "ready", stopRequested: false };
  const request = { operationId, jobId: id, ownerKey: "fixture", providerId: "deepseek", profileId,
    profileRevision: 1, modelId: "fixture-model", phase: "generate", maxOutputTokens: 512,
    messages: [{ role: "system", content: secret }, { role: "user", content: secret }],
    revisionId: null, pairHash: null, price: { currency: "USD", modelId: "fixture-model",
      inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 100, source: "fixture", version: "fixture",
      responseModelIds: ["fixture-model"] } };
  const broker = createProviderTextBroker({ queue: "lyricWriting", stepLogRoot: root,
    available: () => true, generation: () => 1,
    rpc: async method => method.endsWith(".list") ? { ok: true, value: [job] }
      : method.endsWith(".claim") ? { ok: true, value: { request } }
      : method.endsWith(".context") ? { ok: true, value: { dispatchAllowed: true, job: { stopRequested: false, operationId } } }
      : { ok: true, value: null },
    credentials: { apiCredentialStatus: async () => ({ configured: true }),
      withProviderTextAdapter: async (_selection, fn) => fn({ invoke: async (_request, before) => {
        await before();
        return { operationId, providerId: "deepseek", requestedModelId: "fixture-model", status: "complete",
          providerRequestId: null, providerModel: "fixture-model", finishReason: "stop", httpStatus: 200,
          usage: { promptTokens: 100, completionTokens: 200, cachedTokens: 0 }, content: secret, reason: null };
      } }) } });
  assert.deepEqual(await broker.pump(), { processed: 1 });
  const rows = await readBrowserStepLogs(root, { requestId: id, platform: "text_api" });
  assert.ok(rows.some(row => row.step === "provider-request" && row.operation === "wait" && row.phase === "ok"));
  assert.ok(rows.some(row => row.step === "record-provider-result" && row.phase === "ok"));
  assert.equal(rows.some(row => JSON.stringify(row).includes(secret)), false);
});

test("missing text credentials produce a safe, actionable error", async t => {
  const root = await fixture(t), id = randomUUID(), profileId = randomUUID();
  const broker = createProviderTextBroker({ queue: "lyricWriting", stepLogRoot: root,
    available: () => true, generation: () => 1,
    rpc: async method => method.endsWith(".list") ? { ok: true, value: [
      { id, profileId, profileRevision: 1, state: "ready", stopRequested: false },
    ] } : { ok: true, value: null },
    credentials: { apiCredentialStatus: async () => ({ configured: false, state: "unavailable" }),
      withProviderTextAdapter: async () => { throw Error("unexpected provider call"); } } });
  assert.deepEqual(await broker.pump(), { processed: 0 });
  const rows = await readBrowserStepLogs(root, { requestId: id, platform: "text_api" });
  assert.ok(rows.some(row => row.code === "SECURE_STORAGE_UNAVAILABLE" && row.reason === "凭据未配置或失效"));
});
