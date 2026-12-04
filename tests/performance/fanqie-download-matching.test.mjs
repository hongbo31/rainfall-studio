import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";
import { createPerformanceFixture, removePerformanceFixture } from "../../scripts/performance/fixture-location.mjs";

const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `export { Repository } from './src/core/database';
    export { setDownloadDirectory } from './src/core/download-archive';
    export { readFanqieDownloadArchive } from './src/core/fanqie-downloads';` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const compiled = { exports: {} };
const requireSource = createRequire(import.meta.url);
let inspectedFiles;
const observedFs = {
  ...fs,
  lstatSync(file, options) {
    const info = fs.lstatSync(file, options);
    if (inspectedFiles && options?.bigint && info?.isFile()) inspectedFiles.push(file);
    return info;
  },
};
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, name => name === "node:fs" ? observedFs : requireSource(name), process.cwd(),
);
const { Repository, setDownloadDirectory, readFanqieDownloadArchive } = compiled.exports;

test("large Fanqie archives resolve hashed sidecars and proofs without renormalizing the directory for each song", t => {
  const prefix = "rainfall-core-perf-fixture-", root = createPerformanceFixture(prefix);
  const repo = new Repository(":memory:");
  t.after(() => {
    repo.close();
    removePerformanceFixture(root, prefix);
  });
  const accountId = randomUUID(), folder = path.join(root, "合成账号_合成歌手_测试引擎");
  const proofs = path.join(folder, "授权附件");
  fs.mkdirSync(proofs, { recursive: true });
  repo.save("accounts", { id: accountId, name: "合成账号", provider: "fanqie" });
  repo.save("accountLocalArtists", { id: randomUUID(), accountId, name: "合成歌手", hasCopyrightProof: true,
    profile: { singer: "合成歌手", lyricist: "离线词作", composer: "离线曲作" } });
  setDownloadDirectory(repo, { expectedRevision: 0, root });

  const write = (name, directory = folder) => fs.writeFileSync(path.join(directory, name), "synthetic fixture");
  const songs = 360;
  for (let i = 0; i < songs; i++) {
    const title = "合成归档" + String(i).padStart(3, "0");
    const version = i === 0 ? "B" : "A";
    const audio = `${title}_${version}_aaaaaaaaaaaa`;
    write(audio + ".wav");
    write(title + "_封面_bbbbbbbbbbbb.png");
    write(title + "_歌词_cccccccccccc.txt");
    write(audio + ".pdf", proofs);
  }
  write("合成归档000_封面 B_dddddddddddd.jpg");
  write("合成归档000_B_aaaaaaaaaaaa_版权证明.pdf");
  write("合成归档001_封面_eeeeeeeeeeee.png");
  write("合成归档002_A_aaaaaaaaaaaa.png");
  write("合成归档003_封面_ffffffffffff.jpg");
  write("合成归档004_封面_123.jpg");
  write("合成归档Cafe\u0301_A_aaaaaaaaaaaa.wav");
  write("合成归档Café_封面_bbbbbbbbbbbb.png");
  write("合成归档Café_A_aaaaaaaaaaaa.pdf", proofs);
  write("合成归档The\u0301_A_aaaaaaaaaaaa.wav");
  write("合成归档The\u0301_封面_bbbbbbbbbbbb.png");

  const normalize = String.prototype.normalize;
  let filenameNormalizations = 0;
  let archive;
  let fullFileChecks;
  const phases = [];
  try {
    inspectedFiles = [];
    String.prototype.normalize = function (form) {
      if (String(this).startsWith("合成归档")) filenameNormalizations++;
      return normalize.call(this, form);
    };
    archive = readFanqieDownloadArchive({ mode: "production", repo,
      recordCorePerformancePhase: (name, startedAt, count) => phases.push({ name, startedAt, count }) }, { accountId });
    fullFileChecks = inspectedFiles.length;
  } finally {
    inspectedFiles = undefined;
    String.prototype.normalize = normalize;
  }
  assert.equal(archive.scanDiagnostics.failureCode, undefined);
  assert.equal(archive.items.length, songs + 2);
  const byFilename = new Map(archive.items.map(item => [item.audioName, item]));
  const selected = byFilename.get("合成归档000_B_aaaaaaaaaaaa.wav");
  assert.equal(path.basename(selected.source.cover.file), "合成归档000_封面 B_dddddddddddd.jpg");
  assert.equal(path.basename(selected.source.lyrics.file), "合成归档000_歌词_cccccccccccc.txt");
  assert.equal(path.dirname(selected.source.proof.file), fs.realpathSync.native(proofs));
  assert.equal(byFilename.get("合成归档001_A_aaaaaaaaaaaa.wav").issue, "FANQIE_DOWNLOAD_MATERIALS_AMBIGUOUS");
  assert.equal(byFilename.get("合成归档002_A_aaaaaaaaaaaa.wav").formTitle ?? byFilename.get("合成归档002_A_aaaaaaaaaaaa.wav").title, "合成归档002_A_aaaaaaaaaaaa");
  assert.equal(path.basename(byFilename.get("合成归档003_A_aaaaaaaaaaaa.wav").source.cover.file), "合成归档003_封面_bbbbbbbbbbbb.png");
  assert.equal(path.basename(byFilename.get("合成归档Cafe\u0301_A_aaaaaaaaaaaa.wav").source.cover.file), "合成归档Café_封面_bbbbbbbbbbbb.png");
  assert.equal(byFilename.get("合成归档The\u0301_A_aaaaaaaaaaaa.wav").issue, "FANQIE_DOWNLOAD_COVER_REQUIRED");
  assert.equal(archive.items.filter(item => item.source).length, songs);
  assert.deepEqual(phases.map(sample => sample.name), [
    "fanqie.downloadScan.account-settings", "fanqie.downloadScan.download-root", "fanqie.downloadScan.root-enumeration",
    "fanqie.downloadScan.account-folders", "fanqie.downloadScan.artist-folders", "fanqie.downloadScan.audio-files",
    "fanqie.downloadScan.material-validation",
  ]);
  assert.equal(phases.find(sample => sample.name.endsWith("audio-files")).count, songs + 2);
  assert.ok(phases.every(sample => Number.isFinite(sample.startedAt) && sample.startedAt >= 0));
  t.diagnostic(`${archive.items.length} synthetic tracks, ${filenameNormalizations} filename normalizations`);
  assert.ok(filenameNormalizations <= 20 * songs, "sidecar lookup must scale with the number of filenames");

  const studio = { mode: "production", repo };
  const targets = [selected, byFilename.get("合成归档003_A_aaaaaaaaaaaa.wav")];
  const scope = { tracks: targets.map(({ id, folder }) => ({ id, folder })) };
  let preflight;
  try {
    inspectedFiles = [];
    preflight = readFanqieDownloadArchive(studio, { accountId, scope });
    const expected = targets.flatMap(track => Object.values(track.source).filter(Boolean).map(attachment => attachment.file));
    assert.deepEqual([...inspectedFiles].sort(), expected.sort());
    assert.equal(inspectedFiles.length, 8);
    t.diagnostic(`${fullFileChecks} full-scan file identity checks, ${inspectedFiles.length} for ${targets.length} selected tracks`);
  } finally {
    inspectedFiles = undefined;
  }
  assert.deepEqual(preflight.items, targets, "scoped and full scans must produce identical tracks");
  assert.equal(preflight.scanDiagnostics.failureCode, undefined);
  assert.deepEqual(readFanqieDownloadArchive(studio, { accountId, scope: scope.tracks[0] }).items, [selected]);

  const otherFolder = path.join(root, "合成账号_合成歌手_其他引擎");
  fs.mkdirSync(path.join(otherFolder, "授权附件"), { recursive: true });
  write("另一目录.wav", otherFolder);
  write("另一目录.png", otherFolder);
  write("另一目录.pdf", path.join(otherFolder, "授权附件"));
  const other = readFanqieDownloadArchive(studio, { accountId }).items.find(track => track.audioName === "另一目录.wav");
  assert.ok(other.source);
  const mixedScope = { tracks: [scope.tracks[0], { folder: other.folder, id: other.id }] };
  const mixed = readFanqieDownloadArchive(studio, { accountId, scope: mixedScope });
  assert.equal(mixed.scanDiagnostics.failureCode, undefined);
  assert.deepEqual(new Map(mixed.items.map(track => [track.id, track])), new Map([[selected.id, selected], [other.id, other]]));
  assert.equal(mixed.promptEngines[other.id], "其他引擎");
  const wrongFolder = readFanqieDownloadArchive(studio, { accountId,
    scope: { tracks: [scope.tracks[0], { folder: selected.folder, id: other.id }] } });
  assert.equal(wrongFolder.scanDiagnostics.failureCode, "FANQIE_DOWNLOADS_CHANGED");

  write("合成归档000_封面 B_eeeeeeeeeeee.jpg");
  const changed = readFanqieDownloadArchive(studio, { accountId, scope });
  assert.equal(changed.items.find(track => track.id === selected.id).issue, "FANQIE_DOWNLOAD_MATERIALS_AMBIGUOUS");
  assert.equal(changed.items.find(track => track.id === selected.id).source, undefined);
  fs.unlinkSync(targets[1].source.audio.file);
  const missing = readFanqieDownloadArchive(studio, { accountId, scope });
  assert.equal(missing.scanDiagnostics.failureCode, "FANQIE_DOWNLOADS_CHANGED");
  assert.deepEqual(missing.items.map(track => track.id), [selected.id]);
});
