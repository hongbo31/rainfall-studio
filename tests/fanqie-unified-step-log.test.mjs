import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import test from "node:test";
import { build } from "esbuild";

test("番茄目录步骤写入统一日志并可按本次运行查询", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rainfall-fanqie-steps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.resolve(import.meta.dirname, "..");
  const outfile = path.join(root, "entry.cjs");
  await build({ stdin: { resolveDir: project, loader: "ts", contents: `
    export { FanqieDirectoryTrace } from './src/main/fanqie/directory-trace';
    export { withBrowserStepLog, readBrowserStepLogs } from './src/main/browser-step-log';
  ` }, outfile, bundle: true, platform: "node", format: "cjs", packages: "external" });
  process.env.NODE_PATH = path.join(project, "node_modules");
  Module._initPaths();
  const { FanqieDirectoryTrace, withBrowserStepLog, readBrowserStepLogs } = createRequire(path.join(project, "package.json"))(outfile);
  const requestId = "11111111-1111-4111-8111-111111111111";
  const trace = new FanqieDirectoryTrace(path.join(root, "owned", "download-runs", requestId), () => {}).round(1);
  await withBrowserStepLog(root, "fanqie", requestId, async () => {
    await trace.trace("first-step:confirm-upload:click", "begin");
    await trace.trace("first-step:confirm-upload:click", "ok");
    await trace.trace("first-step:submission-rejection:watch-4s", "begin");
    await trace.trace("first-step:submission-rejection:watch-4s", "error", undefined, undefined,
      Error("FANQIE_SUBMISSION_REJECTED"));
  });
  const rows = await readBrowserStepLogs(root, { requestId });
  assert.ok(rows.some(row => row.step === "first-step:confirm-upload:click" && row.operation === "click" &&
    row.phase === "ok" && typeof row.elapsedMs === "number"));
  assert.ok(rows.some(row => row.step === "first-step:submission-rejection:watch-4s" && row.operation === "wait" &&
    row.phase === "error" && row.code));
  assert.ok(rows.every(row => row.requestId === requestId));
});
