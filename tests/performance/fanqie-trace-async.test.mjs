import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire, Module } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("Fanqie trace appends asynchronously, preserves sequence order, and redacts pending receipt details", async (context) => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rainfall-fanqie-trace-"));
  context.after(async () => fs.rm(temporaryRoot, { recursive: true, force: true }));
  const bundle = path.join(temporaryRoot, "directory-trace.cjs");
  await build({
    entryPoints: [path.join(repositoryRoot, "src/main/fanqie/directory-trace.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
  });
  process.env.NODE_PATH = path.join(repositoryRoot, "node_modules");
  Module._initPaths();
  const { FanqieDirectoryTrace } = createRequire(path.join(repositoryRoot, "package.json"))(bundle);
  const directory = path.join(temporaryRoot, "owned", "download-runs", "synthetic-run");
  const writer = new FanqieDirectoryTrace(directory, () => {}).round(1);
  await assert.rejects(fs.access(directory));

  await Promise.all(Array.from({ length: 24 }, (_, index) =>
    writer.trace(`synthetic:${index}`, "ok", undefined, index)));
  await writer.trace("directory:pending-receipt", "ok", undefined, undefined, undefined, {
    pendingSongs: [" 待核对\n歌曲 ", "x".repeat(100)],
    queuedRemaining: 3,
    otherSongsContinue: true,
    uncertainSongsNotRetried: true,
    alreadyUploaded: true,
    userConfirmedNoOfficialRecord: true,
    privateValue: "must not be logged",
  });

  const rows = (await fs.readFile(path.join(directory, "trace.jsonl"), "utf8"))
    .trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rows.length, 25);
  assert.deepEqual(rows.map(row => row.sequence), Array.from({ length: 25 }, (_, index) => index + 1));
  assert.deepEqual(rows[24].details, {
    queuedRemaining: 3,
    otherSongsContinue: true,
    uncertainSongsNotRetried: true,
    alreadyUploaded: true,
    userConfirmedNoOfficialRecord: true,
    pendingSongs: ["待核对 歌曲", "x".repeat(80)],
  });
});
