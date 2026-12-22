import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assetPath } from "../../src/core/assets";
import { providerAudioStagingFile, providerAudioStagingFolder } from "../../src/shared/music-download";

const dayMs = 86_400_000;
const mibBytes = 1024 * 1024;

// PCM at 44.1 kHz, stereo, 16 bit. Unique sample data forces a new write for
// every staged transfer instead of exercising only the deduplication path.
function wav(sampleBytes, marker) {
  const data = Buffer.alloc(sampleBytes + 44);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(44_100, 24);
  data.writeUInt32LE(176_400, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(sampleBytes, 40);
  data.writeUInt32LE(marker, 44);
  return data;
}

const digest = bytes => createHash("sha256").update(bytes).digest("hex");

export function createTaskIoPressure(studio, { count = 250, importCount = 4, mib = 32 } = {}) {
  const { repo, root } = studio;
  const expired = [];
  const staged = [];
  let protectedWork;
  let marker = 0;

  function seedExpired() {
    assert.equal(studio.mode, "production");
    const stamp = studio.now().getTime() - 9 * dayMs;
    const oldTime = new Date(stamp);
    expired.length = 0;
    function addWork(variants) {
      const id = randomUUID();
      const assets = {};
      const audio = Array.from({ length: variants }, (_, index) => {
        const bytes = wav(16 * 1024, ++marker);
        const asset = { id: randomUUID(), kind: "audio", ext: "wav", bytes: bytes.length,
          sha256: digest(bytes), createdAt: oldTime.toISOString() };
        const file = assetPath(studio, asset);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes, { flag: "wx" });
        fs.utimesSync(file, oldTime, oldTime);
        repo.save("assets", asset);
        assets[index === 0 ? "audio_A" : "audio_B"] = asset.id;
        return { assetId: asset.id, providerSongId: randomUUID(), file, bytes: asset.bytes };
      });
      repo.save("works", { id, title: "Expired synthetic WAV", lyrics: "Fixture lyrics remain", source: "external",
        provider: "suno_cn", revision: 1, assets, assetHistory: Object.values(assets),
        providerSongIds: audio.map(row => row.providerSongId),
        audioVersions: audio.map(({ assetId, providerSongId }) => ({ assetId, providerSongId })) });
      return { id, audio };
    }
    repo.transaction(() => {
      for (let index = 0; index < count; index++) expired.push(addWork(2));
      if (!protectedWork) {
        protectedWork = addWork(1);
        const itemId = randomUUID();
        repo.save("settings", { id: "simple-publishing:request:v1:" + itemId,
          value: { id: itemId, workId: protectedWork.id, state: "unknown" } });
      }
    });
    return { eligibleWorks: expired.length, eligibleFiles: expired.length * 2 };
  }

  function seed() {
    assert.equal(studio.mode, "production");
    // Initialize the service before creating in-flight jobs to avoid treating
    // these freshly staged fixture operations as interrupted on startup.
    studio.productionFlowService();
    const planId = randomUUID();
    const plan = { id: planId, title: "Offline original WAV", enabled: false, revision: 1 };
    repo.save("settings", { id: "production-flow:plan:" + planId, value: plan });
    for (let index = 0; index < importCount; index++) {
      const transferId = randomUUID();
      const folder = path.join(root, "staging", providerAudioStagingFolder, transferId);
      fs.mkdirSync(folder, { recursive: true });
      const bytes = wav(mib * mibBytes, ++marker);
      fs.writeFileSync(path.join(folder, providerAudioStagingFile), bytes, { flag: "wx" });
      const id = randomUUID();
      const operationId = randomUUID();
      const providerSongId = randomUUID();
      const ordinal = index % 2;
      const songIds = [randomUUID(), randomUUID()];
      songIds[ordinal] = providerSongId;
      repo.transaction(() => {
        repo.save("settings", { id: "production-flow:run:" + id, value: { id, planId, plan, operationId, songIds,
          state: "dispatching", stage: "assets", revision: 1 } });
        repo.save("operations", { id: operationId, kind: "production_flow", runId: id, taskType: "music_assets",
          provider: "yourmusic", state: "dispatching", createdAt: studio.now().toISOString() });
      });
      staged.push({ id, operationId, providerSongId, ordinal,
        stagedAudio: { transferId, bytes: bytes.length, sha256: digest(bytes) }, mime: "audio/wav",
        providerMetadata: { id: providerSongId, title: "Offline original WAV", duration: null, lyric: null } });
    }
    return { stagedTransfers: staged.length,
      stagedBytes: staged.reduce((sum, entry) => sum + entry.stagedAudio.bytes, 0) };
  }

  function importInput(index = 0) {
    const input = staged[index];
    assert.ok(input, "the isolated staged transfer must exist");
    return input;
  }

  function verify(cleanupReport, importedAssets = []) {
    if (cleanupReport) {
      const recordings = expired.flatMap(work => work.audio);
      assert.deepEqual(cleanupReport, { works: expired.length, files: recordings.length,
        bytes: recordings.reduce((sum, audio) => sum + audio.bytes, 0), failures: 0 });
      for (const work of expired) {
        const saved = repo.get("works", work.id);
        assert.equal(saved.lyrics, "Fixture lyrics remain");
        assert.ok(saved.localAudioExpiredAt);
        assert.deepEqual(saved.assets, {});
        for (const audio of work.audio) {
          assert.equal(repo.maybe("assets", audio.assetId), undefined);
          assert.equal(fs.existsSync(audio.file), false);
        }
      }
    }
    if (protectedWork) {
      const kept = repo.get("works", protectedWork.id);
      assert.equal(kept.assets.audio_A, protectedWork.audio[0].assetId);
      assert.equal(fs.existsSync(protectedWork.audio[0].file), true);
    }
    assert.equal(new Set(importedAssets.map(asset => asset.assetId)).size, importedAssets.length);
    let importedBytes = 0;
    for (const result of importedAssets) {
      const asset = repo.get("assets", result.assetId);
      assert.equal(asset.ext, "wav");
      const input = staged.find(transfer => transfer.stagedAudio.sha256 === asset.sha256);
      assert.ok(input, "the committed asset must match one staged input");
      const expected = input.stagedAudio;
      const key = "production-flow:download:" + input.id + ":" + input.providerSongId;
      const receipt = repo.get("settings", key);
      assert.equal(receipt.assetId, result.assetId);
      assert.equal(receipt.sha256, expected.sha256);
      const file = assetPath(studio, asset);
      assert.equal(fs.statSync(file).size, expected.bytes);
      assert.equal(digest(fs.readFileSync(file)), expected.sha256);
      importedBytes += expected.bytes;
    }
    return { verifiedImports: importedAssets.length, importedBytes, retainedUnconfirmed: protectedWork ? 1 : 0 };
  }

  return { seed, seedExpired, importInput, verify };
}
