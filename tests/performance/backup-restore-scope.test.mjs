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
const { offlineAcceptanceInvocationAllowed, offlineBackupRestoreScope } = compiled.exports;
const allows = (channel, args, restoreScope) =>
  offlineAcceptanceInvocationAllowed(channel, args, [], undefined, undefined, undefined, undefined, undefined, undefined, undefined, false, restoreScope);

test("offline restore permits only the exact backup picker invocation", () => {
  assert.equal(allows("rainfall:import", ["backup"], true), true);
  assert.equal(allows("rainfall:import", ["backup"], false), false);
  for (const args of [["backup", "other.zip"], ["backup", undefined], ["backup", { source: "other.zip" }], ["cover"], ["legacy"]])
    assert.equal(allows("rainfall:import", args, true), false, JSON.stringify(args));
  assert.equal(allows("rainfall:call", ["internal.import", { role: "backup" }], true), false);
  assert.equal(allows("rainfall:export", ["backup", {}], true), false);
});

test("offline restore pins a physical archive and the target SQLite identity in the disposable fixture", t => {
  const temp = fs.realpathSync(os.tmpdir());
  const container = fs.mkdtempSync(path.join(temp, "rainfall-perf-work-audio-export-"));
  const workspace = path.join(container, "rainfall-offline-acceptance-electron-perf-work-audio");
  const downloads = path.join(container, "downloads");
  const archive = path.join(downloads, "performance-workspace-restore.zip");
  const production = path.join(workspace, "production");
  const database = path.join(production, "library.sqlite");
  const manifest = path.join(workspace, "performance-backup-restore.json");
  const overrides = { TMP: container, TEMP: container, TMPDIR: container, RAINFALL_OFFLINE_ACCEPTANCE: "1", RAINFALL_DATA_ROOT: workspace };
  const prior = Object.fromEntries(Object.keys(overrides).map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.equal(path.dirname(fs.realpathSync(container)), temp);
    fs.rmSync(container, { recursive: true });
  });
  Object.assign(process.env, overrides);
  fs.mkdirSync(production, { recursive: true });
  fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(workspace, "offline-acceptance.marker"), "fixture");
  fs.writeFileSync(archive, "archive");
  fs.writeFileSync(database, "database");
  assert.equal(offlineBackupRestoreScope(), undefined);
  fs.writeFileSync(manifest, JSON.stringify({ source: archive }));
  assert.equal(offlineBackupRestoreScope(), undefined);
  fs.writeFileSync(manifest, JSON.stringify("restore"));
  const scope = offlineBackupRestoreScope();
  assert.equal(scope.source, archive);
  fs.writeFileSync(archive, "replaced archive");
  assert.notDeepEqual(offlineBackupRestoreScope(), scope);
  fs.linkSync(archive, path.join(downloads, "alias.zip"));
  assert.equal(offlineBackupRestoreScope(), undefined);
  fs.unlinkSync(path.join(downloads, "alias.zip"));
  fs.renameSync(production, path.join(container, "alias-db"));
  fs.symlinkSync(path.join(container, "alias-db"), production, process.platform === "win32" ? "junction" : "dir");
  assert.equal(offlineBackupRestoreScope(), undefined);
  fs.unlinkSync(production);
});
