import assert from "node:assert/strict";
import { createWriteStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { ZipArchive } from "archiver";
import { fingerprintSquirrelPayload } from "../src/shared/squirrel-update-payload.mjs";

async function scratch(t) {
  const parent = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(parent, "rainfall-squirrel-payload-"));
  t.after(async () => {
    const resolved = await fs.realpath(directory);
    assert.equal(path.relative(parent, path.dirname(resolved)), "");
    assert.match(path.basename(resolved), /^rainfall-squirrel-payload-/u);
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 3 });
  });
  return directory;
}

const runtimeFiles = {
  "lib/net45/RainfallStudio.exe": "application",
  "lib/net45/resources/app/config.json": "configuration",
  "lib/net45/resources/app/empty.txt": "",
  "RainfallStudioClient.nuspec": "package metadata",
  "_rels/.rels": "package relationships",
};

async function archive(directory, name, files, options = {}) {
  const file = path.join(directory, name + ".nupkg");
  const zip = new ZipArchive(options);
  const output = createWriteStream(file, { flags: "wx" });
  zip.pipe(output);
  const done = finished(output);
  zip.on("error", error => output.destroy(error));
  for (const [entry, bytes] of Object.entries(files)) zip.append(bytes, { name: entry });
  await zip.finalize();
  await done;
  return file;
}

test("the same installed payload keeps its fingerprint after Squirrel repacks ZIP metadata", async t => {
  const directory = await scratch(t);
  const official = await archive(directory, "official", {
    ...runtimeFiles,
    "[Content_Types].xml": "original type registry",
    "package/services/metadata/core-properties/11111111111111111111111111111111.psmdcp": "package metadata",
  }, { store: true });
  const rebuilt = await archive(directory, "rebuilt", {
    ...Object.fromEntries(Object.entries(runtimeFiles).reverse()),
    "[Content_Types].xml": "rebuilt type registry",
    "package/services/metadata/core-properties/11111111111111111111111111111111.psmdcp": "package metadata",
    "package/services/metadata/core-properties/22222222222222222222222222222222.psmdcp": "previous package metadata",
  });
  assert.notDeepEqual(await fs.readFile(official), await fs.readFile(rebuilt));
  const expected = await fingerprintSquirrelPayload(official);
  assert.equal(expected.files, Object.keys(runtimeFiles).length);
  assert.deepEqual(await fingerprintSquirrelPayload(rebuilt, {
    maximumFiles: expected.files,
    maximumSize: expected.size,
  }), expected);
});

test("changes to installed files or package identity change the fingerprint", async t => {
  const directory = await scratch(t);
  const original = await archive(directory, "original", runtimeFiles);
  const changed = await archive(directory, "changed", {
    ...runtimeFiles, "lib/net45/resources/app/config.json": "tampered",
  });
  const wrongIdentity = await archive(directory, "wrong-id", {
    ...runtimeFiles, "RainfallStudioClient.nuspec": "different package",
  });
  const expected = await fingerprintSquirrelPayload(original);
  assert.notEqual((await fingerprintSquirrelPayload(changed)).sha256, expected.sha256);
  assert.notEqual((await fingerprintSquirrelPayload(wrongIdentity)).sha256, expected.sha256);
  await assert.rejects(fingerprintSquirrelPayload(original, { maximumSize: expected.size - 1 }), /size/i);
  await assert.rejects(fingerprintSquirrelPayload(original, { maximumFiles: expected.files - 1 }), /files/i);
});

test("the fingerprint refuses unrelated and Windows-aliased package paths", async t => {
  const directory = await scratch(t);
  const outside = await archive(directory, "outside", {
    ...runtimeFiles, "tools/extra.dll": "unverified",
  });
  const alias = await archive(directory, "alias", {
    ...runtimeFiles, "lib/net45/RAINFALLSTUDIO.EXE": "aliased executable",
  });
  await assert.rejects(fingerprintSquirrelPayload(outside), /package path/i);
  await assert.rejects(fingerprintSquirrelPayload(alias), /duplicate/i);
});
