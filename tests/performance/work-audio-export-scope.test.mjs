import assert from "node:assert/strict";
import fs from "node:fs";
import { Module } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";

const target = path.resolve(import.meta.dirname, "../../src/shared/offline-acceptance.ts");
const bundled = buildSync({ entryPoints: [target], bundle: true, write: false, platform: "node", format: "cjs" }).outputFiles[0].text;
const compiled = new Module(target);
compiled._compile(bundled, target);
const { offlineAcceptanceInvocationAllowed, offlineConfiguredExportRoot, offlineWorkAudioExportScope, offlineMaterialsExportBatchId } = compiled.exports;
const selection = { workId: "3f101cf6-2fbb-44eb-81a7-09d400976cc2", assetId: "9ad6f8d7-af8d-4c4f-bd67-475bdf6a45a2", version: "A" };
const may = (channel, args, scope) => offlineAcceptanceInvocationAllowed(channel, args, [], undefined, undefined, undefined, undefined, undefined, scope);
const allowedMaterials = (args, audioScope, batchId) =>
  offlineAcceptanceInvocationAllowed("rainfall:export", args, [], undefined, undefined, undefined, undefined, undefined, audioScope, batchId);

test("offline materials export permits one exact batch and coexists with the audio scope", () => {
  const batchId = "ca00e953-b7af-467b-bfb2-37bffdab3be0";
  assert.equal(allowedMaterials(["materials", { batchId }], selection, batchId), true);
  assert.equal(allowedMaterials(["workAudio", selection], selection, batchId), true);
  assert.equal(allowedMaterials(["workAudio", selection], undefined, batchId), false);
  assert.equal(allowedMaterials(["materials", { batchId }], selection), false);
  for (const args of [["materials", { batchId: selection.workId }], ["materials", { batchId, destination: "other" }],
    ["materials", { batchId }, "other"], ["materials", null], ["backup", { batchId }], ["cover", { batchId }]]) {
    assert.equal(allowedMaterials(args, selection, batchId), false, JSON.stringify(args));
  }
});

test("offline export permits only the complete scoped selection with no destination", () => {
  assert.equal(may("rainfall:export", ["workAudio", selection], selection), true);
  assert.equal(may("rainfall:export", ["workAudio", selection]), false);
  assert.equal(may("rainfall:export", ["workAudio", selection], { ...selection, version: "B" }), false);
  for (const args of [
    ["backup", selection], ["cover", selection], ["workAudio"], ["workAudio", null],
    ["workAudio", { ...selection, workId: selection.assetId }],
    ["workAudio", { ...selection, assetId: selection.workId }],
    ["workAudio", { ...selection, version: "B" }],
    ["workAudio", { ...selection, destination: "other" }], ["workAudio", selection, "other"],
  ]) assert.equal(may("rainfall:export", args, selection), false, JSON.stringify(args));
  assert.equal(may("rainfall:call", ["downloadArchive.chooseDirectory", {}], selection), false);
});

test("offline audio export scope requires the exact disposable layout and canonical output", t => {
  const originalTemp = fs.realpathSync(os.tmpdir());
  const container = fs.mkdtempSync(path.join(originalTemp, "rainfall-perf-work-audio-export-"));
  const workspace = path.join(container, "rainfall-offline-acceptance-electron-perf-work-audio");
  const downloads = path.join(container, "downloads");
  const manifest = path.join(workspace, "performance-work-audio-export.json");
  const materialsManifest = path.join(workspace, "performance-materials-export.json");
  const overrides = { TMP: container, TEMP: container, TMPDIR: container, RAINFALL_OFFLINE_ACCEPTANCE: "1", RAINFALL_DATA_ROOT: workspace };
  const prior = Object.fromEntries(Object.keys(overrides).map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.equal(path.dirname(fs.realpathSync(container)), originalTemp);
    fs.rmSync(container, { recursive: true });
  });
  Object.assign(process.env, overrides);
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "offline-acceptance.marker"), "fixture");
  assert.equal(offlineWorkAudioExportScope(), undefined);
  fs.writeFileSync(manifest, JSON.stringify(selection));
  fs.writeFileSync(materialsManifest, JSON.stringify(selection.workId));
  assert.equal(offlineWorkAudioExportScope(), undefined, "missing output directory");
  fs.symlinkSync(workspace, downloads, process.platform === "win32" ? "junction" : "dir");
  assert.equal(offlineWorkAudioExportScope(), undefined, "linked output directory");
  assert.equal(offlineMaterialsExportBatchId(), undefined, "linked output directory");
  fs.unlinkSync(downloads);
  fs.mkdirSync(downloads);
  assert.equal(offlineConfiguredExportRoot(), downloads);
  assert.deepEqual(offlineWorkAudioExportScope(), selection);
  assert.equal(offlineMaterialsExportBatchId(), selection.workId);
  fs.writeFileSync(materialsManifest, JSON.stringify({ batchId: selection.workId, output: downloads }));
  assert.equal(offlineMaterialsExportBatchId(), undefined);
  for (const invalid of [{ ...selection, assetId: "bad" }, { ...selection, version: "B" }, { ...selection, output: downloads }, [selection]]) {
    fs.writeFileSync(manifest, JSON.stringify(invalid));
    assert.equal(offlineWorkAudioExportScope(), undefined);
  }
  fs.writeFileSync(manifest, JSON.stringify(selection));
  delete process.env.RAINFALL_OFFLINE_ACCEPTANCE;
  assert.equal(offlineConfiguredExportRoot(), undefined);
  assert.equal(offlineWorkAudioExportScope(), undefined);
});
