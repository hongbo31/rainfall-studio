import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { ZipArchive } from "archiver";
import { resolvePublishedSquirrelBase, selectVerifiedSquirrelBase, verifyDeltaPayload } from "../scripts/build-windows-update-delta.mjs";

const digest = (algorithm, content) => createHash(algorithm).update(content).digest("hex");

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "rainfall-build-delta-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.relative(parent, path.dirname(resolved)), "");
    assert.match(path.basename(resolved), /^rainfall-build-delta-/);
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3 });
  });
  const recordsDirectory = path.join(root, "records");
  await fs.mkdir(recordsDirectory);
  return { root, recordsDirectory };
}

async function writeVerifiedBase({ root, recordsDirectory }, version, id, overrides = {}, content = "verified " + version) {
  const outputDirectory = path.join(root, "out");
  const updateFeedDirectory = "update-feed/" + version + "-" + id;
  const dir = path.join(outputDirectory, updateFeedDirectory);
  const bytes = Buffer.from(content);
  const updatePackageName = "RainfallStudioClient-" + version.replace("-preview.", "-preview") + "-full.nupkg";
  const archive = path.join(dir, updatePackageName);
  const releases = digest("sha1", bytes) + " " + updatePackageName + " " + bytes.length + "\n";
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(archive, bytes);
  await fs.writeFile(path.join(dir, "RELEASES"), releases);
  const record = {
    kind: "rainfall-studio-verified-build", id: "rsb-" + id, lane: "local",
    outputDirectory, installerVerifiedFiles: 5, sourceCommit: "a".repeat(40),
    updateFeedDirectory, updatePackageName,
    updatePackageSha256: digest("sha256", bytes),
    updateReleasesSha256: digest("sha256", releases), ...overrides,
  };
  await fs.writeFile(path.join(recordsDirectory, record.id + ".json"), JSON.stringify(record));
  return { archive, record };
}

async function writeZip(file, files, options) {
  const archive = new ZipArchive(options);
  const output = createWriteStream(file, { flags: "wx" });
  archive.pipe(output);
  const done = finished(output);
  archive.on("error", error => output.destroy(error));
  const packageFiles = {
    ...files,
    "RainfallStudioClient.nuspec": files["RainfallStudioClient.nuspec"] ?? "<package/>",
    "_rels/.rels": files["_rels/.rels"] ?? "<Relationships/>",
  };
  for (const [name, content] of Object.entries(packageFiles)) archive.append(content, { name });
  await archive.finalize();
  await done;
}

test("chooses the newest earlier baseline with verified artifacts, regardless of record order", async t => {
  const env = await fixture(t);
  await writeVerifiedBase(env, "0.12.0-preview.20", "00000000");
  const previous = await writeVerifiedBase(env, "0.12.0-preview.18", "00000003");
  const altered = await writeVerifiedBase(env, "0.12.0-preview.19", "00000002");
  await fs.writeFile(altered.archive, "altered");
  await writeVerifiedBase(env, "0.12.0-preview.17", "00000004");
  await writeVerifiedBase(env, "0.12.0-preview.21", "00000001");
  const selected = await selectVerifiedSquirrelBase(env.recordsDirectory, "0.12.0-preview.20");
  assert.equal(selected.version, "0.12.0-preview.18");
  assert.equal(selected.file, previous.archive);
  assert.equal(selected.name, previous.record.updatePackageName);
  assert.equal(selected.sha256, previous.record.updatePackageSha256);
});

test("omits delta when a candidate has an unsafe location or missing release proof", async t => {
  const env = await fixture(t);
  await writeVerifiedBase(env, "0.12.0-preview.19", "00000001", {
    updateFeedDirectory: "update-feed/../update-feed/0.12.0-preview.19-00000001",
  });
  const old = await writeVerifiedBase(env, "0.12.0-preview.18", "00000002");
  await fs.writeFile(path.join(path.dirname(old.archive), "RELEASES"), "invalid RELEASES");
  assert.equal(await selectVerifiedSquirrelBase(env.recordsDirectory, "0.12.0-preview.20"), undefined);
});

test("pinned public digest wins over a newer local build at the same version", async t => {
  const env = await fixture(t);
  const published = await writeVerifiedBase(env, "0.12.0-preview.19", "00000001", {}, "public build");
  const local = await writeVerifiedBase(env, "0.12.0-preview.19", "00000002", {}, "local rebuild");
  const localTime = new Date(Date.now() + 1000);
  await fs.utimes(path.join(env.recordsDirectory, local.record.id + ".json"), localTime, localTime);
  const automatic = await selectVerifiedSquirrelBase(env.recordsDirectory, "0.12.0-preview.20");
  assert.equal(automatic.file, local.archive);
  const selected = await selectVerifiedSquirrelBase(env.recordsDirectory, "0.12.0-preview.20", published.record.updatePackageSha256);
  assert.equal(selected.file, published.archive);
  assert.equal(await selectVerifiedSquirrelBase(env.recordsDirectory, "0.12.0-preview.20", "0".repeat(64)), undefined);
});

test("builds against the last public package despite newer local build receipts", async t => {
  const env = await fixture(t);
  const body = Buffer.from("official public build");
  const published = await writeVerifiedBase(env, "0.12.0-preview.21", "00000001", {}, body);
  await writeVerifiedBase(env, "0.12.0-preview.22", "00000002");
  const feedUrl = "https://github.com/rainfall-test/studio/releases/latest/download/";
  const tagged = "https://github.com/rainfall-test/studio/releases/download/v0.12.0-preview.21/";
  const { updatePackageName: name, updatePackageSha256: sha256 } = published.record;
  const sha1 = digest("sha1", body);
  const calls = [];
  const fetch = async url => {
    calls.push(String(url));
    if (String(url) === feedUrl + "RELEASES") return new Response(sha1 + " " + name + " " + body.length);
    if (String(url) === tagged + name + ".sha256") return new Response(sha256 + "  " + name);
    if (String(url) === tagged + name) return new Response(body);
    assert.fail("Unexpected asset: " + String(url));
  };
  const options = { recordsDirectory: env.recordsDirectory, workspace: env.root, targetVersion: "0.12.0-preview.23", feedUrl, fetch };
  const cached = await resolvePublishedSquirrelBase(options);
  assert.equal(cached.file, published.archive);
  assert.equal(cached.sha1, sha1);
  assert.deepEqual(calls, [feedUrl + "RELEASES", tagged + name + ".sha256"]);
  await fs.unlink(published.archive);
  const downloaded = await resolvePublishedSquirrelBase(options);
  assert.deepEqual(await fs.readFile(downloaded.file), body);
  assert.equal(downloaded.sha256, sha256);
  assert.equal(calls.at(-1), tagged + name);
});

test("rejects a public package when its downloaded contents disagree with the published checksum", async t => {
  const env = await fixture(t);
  const feedUrl = "https://github.com/rainfall-test/studio/releases/latest/download/";
  const name = "RainfallStudioClient-0.12.0-preview21-full.nupkg";
  const body = Buffer.from("official");
  const responses = [
    digest("sha1", body) + " " + name + " " + body.length,
    digest("sha256", body) + "  " + name,
    "modified",
  ];
  await assert.rejects(resolvePublishedSquirrelBase({
    recordsDirectory: env.recordsDirectory, workspace: env.root, targetVersion: "0.12.0-preview.23", feedUrl,
    fetch: async () => new Response(responses.shift()),
  }), /hash|checksum/iu);
});

test("accepts only reconstructed packages with an identical, complete Windows runtime", async t => {
  const { root } = await fixture(t);
  const expected = path.join(root, "expected.nupkg");
  const rebuilt = path.join(root, "rebuilt.nupkg");
  const corrupted = path.join(root, "corrupted.nupkg");
  const extra = path.join(root, "extra.nupkg");
  const missing = path.join(root, "missing.nupkg");
  const changedManifest = path.join(root, "changed-manifest.nupkg");
  await writeZip(expected, { "lib/net45/RainfallStudio.exe": "exe", "lib/net45/config.json": "abc", "[Content_Types].xml": "metadata" });
  await writeZip(rebuilt, { "lib/net45/config.json": "abc", "lib/net45/RainfallStudio.exe": "exe", "[Content_Types].xml": "normalized metadata" });
  await writeZip(corrupted, { "lib/net45/RainfallStudio.exe": "exe", "lib/net45/config.json": "abd" });
  await writeZip(extra, { "lib/net45/RainfallStudio.exe": "exe", "lib/net45/config.json": "abc", "lib/net45/unexpected.txt": "extra" });
  await writeZip(missing, { "lib/net45/RainfallStudio.exe": "exe" });
  await writeZip(changedManifest, { "lib/net45/RainfallStudio.exe": "exe", "lib/net45/config.json": "abc", "RainfallStudioClient.nuspec": "altered" });
  assert.equal(await verifyDeltaPayload(expected, rebuilt), 2);
  for (const candidate of [corrupted, extra, missing, changedManifest]) {
    await assert.rejects(verifyDeltaPayload(expected, candidate), /payload/i);
  }
});

test("verifies the zero-length deflate entry emitted by Squirrel's reconstructed archive", async t => {
  const { root } = await fixture(t);
  const expected = path.join(root, "empty-expected.nupkg");
  const rebuilt = path.join(root, "empty-rebuilt.nupkg");
  const files = { "lib/net45/nothing.c": "", "lib/net45/RainfallStudio.exe": "exe" };
  await writeZip(expected, files);
  await writeZip(rebuilt, files, { store: true });
  const zip = await fs.readFile(rebuilt);
  const central = zip.readUInt32LE(zip.length - 6);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(central), 0x02014b50);
  assert.equal(zip.readUInt32LE(central + 20), 0);
  assert.equal(zip.readUInt32LE(central + 24), 0);
  zip.writeUInt16LE(8, 8);
  zip.writeUInt16LE(8, central + 10);
  await fs.writeFile(rebuilt, zip);
  assert.equal(await verifyDeltaPayload(expected, rebuilt), 2);
});

test("Windows installer builds must run the client update progress regression tests", async () => {
  const buildScript = await fs.readFile(path.resolve(import.meta.dirname, "../Build-Latest.ps1"), "utf8");
  assert.match(buildScript, /RAINFALL_TEST_CHROME/u);
  assert.match(buildScript, /app-updater\.test\.mjs/u);
  assert.match(buildScript, /app-updater-ui\.test\.mjs/u);
});
