import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import test from "node:test";
import { build } from "esbuild";

test("咪咕共用按钮等待和点击写入本次运行日志", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rainfall-migu-steps-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.resolve(import.meta.dirname, "..");
  const outfile = path.join(root, "entry.cjs");
  await build({ stdin: { resolveDir: project, loader: "ts", contents: `
    export { clickMigu } from './src/main/migu/portal-page';
    export { withBrowserStepLog, readBrowserStepLogs } from './src/main/browser-step-log';
  ` }, outfile, bundle: true, platform: "node", format: "cjs", packages: "external" });
  process.env.NODE_PATH = path.join(project, "node_modules");
  Module._initPaths();
  const { clickMigu, withBrowserStepLog, readBrowserStepLogs } = createRequire(path.join(project, "package.json"))(outfile);
  const requestId = "22222222-2222-4222-8222-222222222222";
  let clicked = 0;
  const portal = { guard() {} };
  const locator = { count: async () => 1, click: async () => { clicked++; } };
  await withBrowserStepLog(root, "migu", requestId, () =>
    clickMigu(portal, locator, "无法点击咪咕页面内的「发布音频」标签", 1000));
  const rows = await readBrowserStepLogs(root, { requestId });
  assert.equal(clicked, 1);
  assert.ok(rows.some(row => row.operation === "wait" && row.target === "publish-audio-entry" && row.phase === "ok"));
  assert.ok(rows.some(row => row.operation === "click" && row.target === "publish-audio-entry" &&
    row.phase === "ok" && typeof row.elapsedMs === "number"));
});
