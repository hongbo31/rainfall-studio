import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const project = fileURLToPath(new URL("..", import.meta.url));
const { outputFiles: [bundle] } = await build({
  stdin: { resolveDir: project, contents: "export * from './src/main/browser-step-log';" },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { withBrowserStepLog, recordBrowserStep, markBrowserStage, traceBrowserOperation, readBrowserStepLogs } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

async function fixture(t) {
  const buildRoot = path.resolve(project, "..", path.basename(project) + "-build");
  await fs.mkdir(buildRoot, { recursive: true });
  const workspace = await fs.mkdtemp(path.join(buildRoot, "browser-step-log-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(workspace)), await fs.realpath(buildRoot));
    await fs.rm(workspace, { recursive: true, force: true });
  });
  const root = path.join(workspace, "data");
  await fs.mkdir(root);
  return root;
}

test("records ordered stage, wait and click operations with durations", async t => {
  const root = await fixture(t), requestId = randomUUID();
  await withBrowserStepLog(root, "suno_cn", requestId, async () => {
    markBrowserStage("opening");
    await traceBrowserOperation("wait", "submit-ready", "generate-song-button", 15_000,
      async () => { await new Promise(resolve => setTimeout(resolve, 4)); });
    markBrowserStage("generation");
    await traceBrowserOperation("click", "submit", "generate-song-button", 15_000, async () => {});
  });
  const file = path.join(root, "diagnostics", "automation", "steps", `suno_cn--${requestId}.jsonl`);
  const rows = (await fs.readFile(file, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.map(row => `${row.operation}:${row.phase}:${row.step}`), [
    "stage:begin:opening", "wait:begin:submit-ready", "wait:ok:submit-ready", "stage:ok:opening",
    "stage:begin:generation", "click:begin:submit", "click:ok:submit", "stage:ok:generation",
  ]);
  assert.equal(rows[2].target, "generate-song-button");
  assert.equal(rows[2].timeoutMs, 15_000);
  assert.ok(rows[2].elapsedMs >= 0);
  assert.equal((await readBrowserStepLogs(root, { requestId, limit: 100 })).length, rows.length);
});

test("classic rename and recovery identify the failing check in the operation log", async t => {
  const root = await fixture(t), requestId = randomUUID();
  await withBrowserStepLog(root, "qishui", requestId, async () => {
    for (const code of ["QISHUI_EXPORT_RENAME_UNVERIFIED", "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED"])
      await recordBrowserStep("wait", "error", code, { code });
  });
  const rows = await readBrowserStepLogs(root, { requestId, platform: "qishui", limit: 10 });
  assert.equal(rows.find(row => row.code === "QISHUI_EXPORT_RENAME_UNVERIFIED").reason, "音轨完整名称未核对通过");
  assert.equal(rows.find(row => row.code === "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED").reason, "本轮歌曲身份未核对通过");
});

test("errors retain a safe cause category without storing private content", async t => {
  const root = await fixture(t), requestId = randomUUID(), secret = "C:\\private\\lyrics.txt 中文歌词";
  await assert.rejects(withBrowserStepLog(root, "qishui", requestId, async () => {
    markBrowserStage("generating");
    await traceBrowserOperation("click", "submit", "generate-song-button", 100,
      async () => { throw Object.assign(new Error(secret), { name: "TimeoutError" }); });
  }));
  const rows = await readBrowserStepLogs(root, { requestId, platform: "qishui" });
  assert.equal(rows.find(row => row.operation === "click" && row.phase === "error").code, "ERROR_TIMEOUT");
  assert.equal(rows.find(row => row.operation === "click" && row.phase === "error").reason, "等待超时");
  assert.equal(rows.some(row => JSON.stringify(row).includes(secret)), false);
  assert.equal(rows.some(row => row.operation === "stage" && row.phase === "ok"), false);
  assert.deepEqual(await readBrowserStepLogs(root, { requestId: randomUUID() }), []);
});

test("Qishui candidate identity failure records the reason before opening the action", async t => {
  const root = await fixture(t), requestId = randomUUID();
  await assert.rejects(withBrowserStepLog(root, "qishui", requestId, () =>
    traceBrowserOperation("wait", "ai-locate-release-candidate", "saved-conversation-song", 30_000, async () => {
      throw Error("QISHUI_AI_CANDIDATE_IDENTITY_CHANGED");
    })), /QISHUI_AI_CANDIDATE_IDENTITY_CHANGED/u);
  const rows = await readBrowserStepLogs(root, { requestId, platform: "qishui" });
  assert.equal(rows.find(row => row.phase === "error").reason, "本轮歌曲身份未核对通过");
});

test("retryable page diagnostics finish before retry and cannot replace the original exception", async t => {
  const root = await fixture(t), requestId = randomUUID();
  const seen = [];
  const observe = async row => {
    await new Promise(resolve => setTimeout(resolve, 10));
    seen.push([row.requestId, row.step, row.code]);
    throw Error("diagnostics unavailable");
  };
  await withBrowserStepLog(root, "qishui", requestId, async () => {
    await recordBrowserStep("wait", "error", "editor-export-failure-observed", { code: "QISHUI_EXPORT_FAILED_CARD" });
    assert.deepEqual(seen, [[requestId, "editor-export-failure-observed", "QISHUI_EXPORT_FAILED_CARD"]]);
    const original = Error("QISHUI_EXPORT_RETRY_UNCONFIRMED");
    await assert.rejects(traceBrowserOperation("click", "submit", "button", 100, async () => { throw original; }),
      error => error === original);
    assert.equal(seen.length, 2);
  }, observe);
  await withBrowserStepLog(root, "qishui", randomUUID(), () =>
    recordBrowserStep("wait", "error", "independent", { code: "OTHER" }));
  assert.equal(seen.length, 2);
});
