import assert from "node:assert/strict";
import fs from "node:fs";
import { Module } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";

const source = path.resolve(import.meta.dirname, "../../src/shared/offline-acceptance.ts");
const bundled = buildSync({ entryPoints: [source], bundle: true, write: false, platform: "node", format: "cjs" }).outputFiles[0].text;
const compiled = new Module(source);
compiled._compile(bundled, source);
const { offlineAcceptanceInvocationAllowed, offlineBackupExportDestination } = compiled.exports;
const allows = (channel, args, backupScope) =>
  offlineAcceptanceInvocationAllowed(channel, args, [], undefined, undefined, undefined, undefined, undefined, undefined, undefined, backupScope);

test("offline backup requires its own enablement and an empty export input", () => {
  assert.equal(allows("rainfall:export", ["backup", {}], true), true);
  assert.equal(allows("rainfall:export", ["backup", {}], false), false);
  for (const args of [["backup", { destination: "elsewhere" }], ["backup", { path: "elsewhere" }], ["backup", {}, "elsewhere"],
    ["backup", []], ["backup", new Date()], ["backup", null], ["diagnostics", {}]]) {
    assert.equal(allows("rainfall:export", args, true), false);
  }
  assert.equal(allows("rainfall:call", ["internal.export", { kind: "backup" }], true), false);
  assert.equal(allows("rainfall:import", ["backup"], true), false);
});

test("offline backup destination is fixed, canonical and unoccupied", t => {
  const originalTemp = fs.realpathSync(os.tmpdir());
  const container = fs.mkdtempSync(path.join(originalTemp, "rainfall-perf-work-audio-export-"));
  const workspace = path.join(container, "rainfall-offline-acceptance-electron-perf-work-audio");
  const outputRoot = path.join(container, "downloads");
  const target = path.join(outputRoot, "performance-workspace-backup.zip");
  const manifest = path.join(workspace, "performance-backup-export.json");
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
  fs.mkdirSync(outputRoot);
  assert.equal(offlineBackupExportDestination(), undefined);
  fs.writeFileSync(manifest, JSON.stringify({ destination: target }));
  assert.equal(offlineBackupExportDestination(), undefined);
  fs.writeFileSync(manifest, JSON.stringify("backup"));
  assert.equal(offlineBackupExportDestination(), target);
  fs.writeFileSync(target, "preserved");
  assert.equal(offlineBackupExportDestination(), undefined);
  assert.equal(fs.readFileSync(target, "utf8"), "preserved");
  fs.unlinkSync(target);
  fs.rmdirSync(outputRoot);
  fs.symlinkSync(workspace, outputRoot, process.platform === "win32" ? "junction" : "dir");
  assert.equal(offlineBackupExportDestination(), undefined);
  fs.unlinkSync(outputRoot);
});
