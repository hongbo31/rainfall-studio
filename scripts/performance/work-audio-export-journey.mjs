import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { seedManagedAsset } from "./media-range-journey.mjs";

export const workAudioContainerPrefix = "rainfall-perf-work-audio-export-";
export const workAudioWorkspaceName = "rainfall-offline-acceptance-electron-perf-work-audio";
export const workAudioExportBudgetsMs = Object.freeze({ coldMs: 1_000, repeatMs: 1_000 });
const preservedName = "existing-download.txt";
const exportMethod = "internal.export";
const recordingSha256 = "78dc7202e704486879ebb0fd6a3aa4851eba111ca7ba19fd28c7708f1d156380";

export function seedConfiguredExportRoot(studio, accountId) {
  assert.equal(path.basename(studio.root), workAudioWorkspaceName);
  const outputRoot = path.join(path.dirname(studio.root), "downloads");
  fs.mkdirSync(outputRoot);
  fs.writeFileSync(path.join(outputRoot, preservedName), "existing synthetic download\n", { flag: "wx" });
  const { dev, ino } = fs.statSync(outputRoot, { bigint: true });
  studio.save("settings", { id: "download-archive:configuration", value: {
    revision: 1, root: outputRoot, rootIdentity: `${dev}:${ino}`, accountId,
  } });
  return outputRoot;
}

export function createExportFixtureWav() {
  const wav = Buffer.alloc(44 * 1024 * 1024 + 44);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  wav.write("rainfall work-audio export", 512);
  wav.writeInt16LE(456, wav.length - 2);
  return wav;
}

export function seedExportWav(studio) {
  const wav = createExportFixtureWav();
  const asset = seedManagedAsset(studio, wav, "audio", "wav", "audio/wav");
  assert.equal(asset.sha256, recordingSha256, "synthetic recording SHA-256");
  return asset;
}

export function seedWorkAudioExport(studio, artistId, outputRoot, asset) {
  const title = "合成原始音频下载";
  const work = studio.saveWork({ artistId, title, lyrics: "合成录音", story: "", prompt: "", parameters: {}, rights: "", ai: "none" });
  studio.save("works", { ...work, assets: { audio_A: asset.id }, assetHistory: [asset.id] });
  const selection = { workId: work.id, assetId: asset.id, version: "A" };
  fs.writeFileSync(path.join(studio.root, "performance-work-audio-export.json"), JSON.stringify(selection), { flag: "wx" });
  const managed = path.join(studio.root, "media", "sha256", asset.sha256.slice(0, 2), `${asset.sha256}.wav`);
  return { selection, outputRoot, managed, filename: `${title}.wav`, bytes: asset.bytes, sha256: asset.sha256 };
}

const elapsed = started => Number((performance.now() - started).toFixed(1));

export async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export function inventoryConfiguredDownloads(root) {
  const entries = fs.readdirSync(root, { withFileTypes: true, recursive: true });
  assert.ok(entries.every(entry => entry.isFile() || entry.isDirectory()), "download output contains a link or special file");
  assert.ok(!entries.some(entry => entry.name.startsWith(".rainfall-")), "download output contains an unfinished staging entry");
  return entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).sort();
}

export async function exerciseWorkAudioExport(fixture, invoke, readState) {
  const { selection, outputRoot, managed, filename, bytes, sha256 } = fixture;
  const before = await readState(selection);
  const existing = path.join(outputRoot, preservedName);
  const existingBytes = fs.readFileSync(existing);
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), [existing], "download output must start with only the existing file");
  const rejected = [
    ["workAudio", { ...selection, workId: randomUUID() }],
    ["workAudio", { ...selection, assetId: randomUUID() }],
    ["workAudio", { ...selection, version: "B" }],
    ["workAudio", { ...selection, destination: existing }],
    ["cover", selection],
    ["backup", selection],
  ];
  for (const [kind, input] of rejected) {
    const response = await invoke(kind, input);
    assert.equal(response?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", `rejected ${kind} invocation`);
  }
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), [existing], "rejected calls created a file");

  async function measure() {
    const started = performance.now();
    const response = await invoke("workAudio", selection);
    const ms = elapsed(started);
    assert.equal(response?.ok, true, JSON.stringify(response?.error));
    assert.equal(response.value.notice, "已保存 A 版原始音频");
    return { output: response.value.path, ms };
  }
  const cold = await measure();
  assert.ok(typeof cold.output === "string" && path.isAbsolute(cold.output), "download did not return an absolute path");
  const relative = path.relative(outputRoot, cold.output);
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "export path is outside output directory");
  assert.equal(path.basename(cold.output), filename);
  assert.equal(fs.realpathSync(cold.output), cold.output, "export path must be canonical");
  const first = fs.statSync(cold.output, { bigint: true });
  assert.ok(first.isFile() && first.size === BigInt(bytes), "downloaded file length differs from source");
  const repeat = await measure();
  assert.equal(repeat.output, cold.output, "repeat export returned a different file");
  const last = fs.statSync(repeat.output, { bigint: true });
  assert.ok(first.ino === last.ino && first.mtimeNs === last.mtimeNs, "repeat export changed the original output");
  assert.deepEqual(inventoryConfiguredDownloads(outputRoot), [existing, cold.output].sort(), "export must leave one durable output");
  assert.equal(await hashFile(cold.output), sha256, "exported SHA-256");
  assert.equal(await hashFile(managed), sha256, "source SHA-256 changed");
  assert.deepEqual(fs.readFileSync(existing), existingBytes, "existing download changed");
  assert.deepEqual(await readState(selection), before, "work and asset records changed");

  const timings = { coldMs: cold.ms, repeatMs: repeat.ms };
  const failures = Object.entries(timings).filter(([name, ms]) => ms > workAudioExportBudgetsMs[name])
    .map(([name, measured]) => ({ name: `workAudioExport.${name}`, measured, budget: workAudioExportBudgetsMs[name] }));
  return { ...timings, bytes, sha256, resultFiles: 1, rejectedInvocations: rejected.length,
    preservedSourceAndExistingData: true, budgetsMs: workAudioExportBudgetsMs, failures };
}

export async function readWorkAudioExportState(page, selection) {
  return page.evaluate(async ({ workId, assetId }) => {
    const [works, assets] = await Promise.all([
      window.rainfall.call("works.readMany", { ids: [workId] }),
      window.rainfall.call("assets.readMany", { ids: [assetId] }),
    ]);
    if (!works.ok || !assets.ok || works.value.length !== 1 || assets.value.length !== 1 ||
        works.value[0].id !== workId || works.value[0].assets?.audio_A !== assetId || assets.value[0].id !== assetId)
      throw Error("WORK_AUDIO_EXPORT_FIXTURE_MISSING");
    return { work: works.value[0], asset: assets.value[0] };
  }, selection);
}

export function recordWorkAudioExportTelemetry(report, events) {
  const main = events.filter(row => row.source === "main" && row.kind === "main-rpc" && row.name === exportMethod);
  const core = events.filter(row => row.source === "core" && row.kind === "core-request" && row.name === exportMethod);
  report.mainExportMs = main.map(row => row.durationMs);
  report.coreExportMs = core.map(row => row.durationMs);
  report.coreExportQueueWaitMs = core.map(row => row.queueWaitMs);
  if (main.length !== 2 || core.length !== 2 || [...main, ...core].some(row => !Number.isFinite(row.durationMs)))
    report.failures.push({ name: "workAudioExport.transportCalls", main: main.length, core: core.length });
}
