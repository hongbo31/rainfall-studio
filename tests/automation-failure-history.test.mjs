import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const project = fileURLToPath(new URL("..", import.meta.url));
const { outputFiles: [bundle] } = await build({
  stdin: {
    resolveDir: project,
    contents: [
      "export * from './src/main/automation-diagnostics';",
      "export * from './src/shared/automation-browser';",
    ].join("\n"),
  },
  bundle: true, write: false, platform: "node", format: "esm",
});
const {
  automationFailureHistoryRequestSchema, readAutomationFailureHistory,
  pruneExpiredAutomationFailures, listAutomationFailures, automationScreenshotFile,
} = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

const now = Date.parse("2026-12-04T18:00:00.000Z");
const start = "2026-11-28T16:00:00.000Z";
const expired = "2026-11-28T15:59:59.999Z";

async function fixture(t) {
  const configuredBuild = path.resolve(project, "..", path.basename(project) + "-build");
  await fs.mkdir(configuredBuild, { recursive: true });
  const buildRoot = await fs.realpath(configuredBuild);
  const workspace = await fs.mkdtemp(path.join(buildRoot, "automation-failure-history-"));
  t.after(async () => {
    const resolved = await fs.realpath(workspace);
    assert.equal(resolved, workspace);
    assert.equal(path.dirname(resolved), buildRoot);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const root = path.join(workspace, "workspace");
  const directory = path.join(root, "diagnostics", "automation");
  await fs.mkdir(directory, { recursive: true });
  return { workspace, root, directory };
}

async function capture(directory, at, { runId, withScreenshot = false, mtime } = {}) {
  const id = randomUUID();
  const row = { id, at, platform: "suno_cn", step: "rename", runId, hasScreenshot: withScreenshot };
  const metadata = path.join(directory, id + ".json");
  const screenshot = path.join(directory, id + ".png");
  await fs.writeFile(metadata, JSON.stringify(row));
  if (withScreenshot) await fs.writeFile(screenshot, "fixture image");
  if (mtime) {
    await fs.utimes(metadata, mtime, mtime);
    if (withScreenshot) await fs.utimes(screenshot, mtime, mtime);
  }
  return { id, metadata, screenshot };
}

test("failure history requests take an optional calendar date", () => {
  assert.deepEqual(automationFailureHistoryRequestSchema.parse({}), {});
  assert.deepEqual(automationFailureHistoryRequestSchema.parse({ date: "2026-12-05" }), { date: "2026-12-05" });
  assert.throws(() => automationFailureHistoryRequestSchema.parse({ date: "2026-02-30" }));
  assert.throws(() => automationFailureHistoryRequestSchema.parse({ date: "2026-12-05T00:00:00Z" }));
  assert.throws(() => automationFailureHistoryRequestSchema.parse({ runId: randomUUID() }));
});

test("history returns complete Beijing day counts and the selected day's captures", async t => {
  const { root, directory } = await fixture(t);
  const runId = randomUUID();
  const retained = await capture(directory, start, { runId });
  await capture(directory, expired, { runId });
  const previous = await capture(directory, "2026-12-04T15:59:59.999Z", { runId });
  const midnight = await capture(directory, "2026-12-04T16:00:00.000Z", { runId });
  const latest = await capture(directory, "2026-12-04T17:00:00.000Z", { runId });
  await capture(directory, "2026-12-05T16:00:00.000Z", { runId });
  await Promise.all(Array.from({ length: 51 }, (_, index) => capture(directory,
    new Date(Date.parse("2026-12-04T16:00:00.001Z") + index * 1000).toISOString(), { runId })));

  const today = await readAutomationFailureHistory(root, undefined, now);
  assert.equal(today.date, "2026-12-05");
  assert.deepEqual(today.days, [
    { date: "2026-12-05", count: 53 }, { date: "2026-12-04", count: 1 }, { date: "2026-12-03", count: 0 },
    { date: "2026-12-02", count: 0 }, { date: "2026-12-01", count: 0 }, { date: "2026-11-30", count: 0 },
    { date: "2026-11-29", count: 1 },
  ]);
  assert.equal(today.failures.length, 53);
  assert.equal(today.failures[0].id, latest.id);
  assert.equal(today.failures.at(-1).id, midnight.id);

  const yesterday = await readAutomationFailureHistory(root, "2026-12-04", now);
  assert.equal(yesterday.date, "2026-12-04");
  assert.deepEqual(yesterday.days, today.days);
  assert.deepEqual(yesterday.failures.map(row => row.id), [previous.id]);
  const oldest = await readAutomationFailureHistory(root, "2026-11-29", now);
  assert.deepEqual(oldest.failures.map(row => row.id), [retained.id]);
  assert.deepEqual((await readAutomationFailureHistory(root, "2026-12-03", now)).failures, []);
  for (const date of ["2026-11-28", "2026-12-06"]) {
    assert.equal((await readAutomationFailureHistory(root, date, now)).date, today.date);
  }
  assert.equal((await listAutomationFailures(root, undefined, now)).length, 50);
  const runFailures = await listAutomationFailures(root, runId, now);
  assert.equal(runFailures.length, 55);
  assert.equal(runFailures.at(-1).id, retained.id);
});

test("retention follows capture time for paired files and mtime for old orphans", async t => {
  const { root, directory } = await fixture(t);
  const oldMtime = new Date(expired);
  const freshMtime = new Date(now);
  const old = await capture(directory, expired, { withScreenshot: true, mtime: freshMtime });
  const current = await capture(directory, start, { withScreenshot: true, mtime: oldMtime });
  const orphanId = randomUUID();
  const orphan = path.join(directory, orphanId + ".png");
  const malformed = path.join(directory, randomUUID() + ".json");
  const unknown = path.join(directory, "unrelated.json");
  const nonUuid = path.join(directory, "-".repeat(36) + ".png");
  for (const file of [orphan, malformed, unknown, nonUuid]) {
    await fs.writeFile(file, "fixture");
    await fs.utimes(file, oldMtime, oldMtime);
  }

  await assert.rejects(automationScreenshotFile(root, old.id, now), /AUTOMATION_SCREENSHOT_UNAVAILABLE/u);
  await assert.rejects(automationScreenshotFile(root, orphanId, now), /AUTOMATION_SCREENSHOT_UNAVAILABLE/u);
  assert.equal(await automationScreenshotFile(root, current.id, now), current.screenshot);

  assert.deepEqual(await pruneExpiredAutomationFailures(root, now), { deleted: 4, failures: 0 });
  for (const file of [old.metadata, old.screenshot, orphan, malformed]) {
    await assert.rejects(fs.stat(file), { code: "ENOENT" });
  }
  for (const file of [current.metadata, current.screenshot, unknown, nonUuid]) await fs.stat(file);
  assert.deepEqual(await pruneExpiredAutomationFailures(root, now), { deleted: 0, failures: 0 });
});

test("retention skips links and only removes files in the owned evidence directory", async t => {
  const { workspace, root, directory } = await fixture(t);
  const linkedTarget = path.join(workspace, "linked-evidence");
  await fs.mkdir(linkedTarget);
  const old = await capture(linkedTarget, expired, { withScreenshot: true, mtime: new Date(expired) });
  const linkType = process.platform === "win32" ? "junction" : "dir";
  const linkedEntry = path.join(directory, old.id + ".png");
  await fs.symlink(linkedTarget, linkedEntry, linkType);
  assert.deepEqual(await pruneExpiredAutomationFailures(root, now), { deleted: 0, failures: 0 });
  assert.ok((await fs.lstat(linkedEntry)).isSymbolicLink());

  const linkedRoot = path.join(workspace, "linked-root");
  await fs.mkdir(path.join(linkedRoot, "diagnostics"), { recursive: true });
  await fs.symlink(linkedTarget, path.join(linkedRoot, "diagnostics", "automation"), linkType);
  assert.equal((await pruneExpiredAutomationFailures(linkedRoot, now)).deleted, 0);
  await fs.stat(old.metadata);
  await fs.stat(old.screenshot);
});
