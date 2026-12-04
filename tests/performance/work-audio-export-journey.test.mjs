import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exerciseWorkAudioExport, recordWorkAudioExportTelemetry } from "../../scripts/performance/work-audio-export-journey.mjs";

function mockFixture(t, alter) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "rainfall-work-audio-export-test-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const outputRoot = path.join(root, "downloads"), managed = path.join(root, "source.wav");
  const bytes = Buffer.from("synthetic bytes");
  const fixture = { selection: { workId: "work", assetId: "asset", version: "A" }, outputRoot, managed,
    filename: "export.wav", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  fs.mkdirSync(outputRoot);
  fs.writeFileSync(path.join(outputRoot, "existing-download.txt"), "existing");
  fs.writeFileSync(managed, bytes);
  const output = path.join(outputRoot, fixture.filename);
  const state = { work: { id: "work", assets: { audio_A: "asset" } }, asset: { id: "asset", sha256: fixture.sha256 } };
  let saved = 0;
  const invoke = async (kind, input) => {
    if (kind !== "workAudio" || JSON.stringify(input) !== JSON.stringify(fixture.selection))
      return { ok: false, error: { code: "OFFLINE_ACCEPTANCE_ACTION_DISABLED" } };
    if (++saved === 1) fs.writeFileSync(output, bytes);
    const reply = { ok: true, value: { path: output, notice: "已保存 A 版原始音频" } };
    alter?.({ fixture, state, output, saved, reply });
    return reply;
  };
  return { fixture, invoke, readState: async () => structuredClone(state) };
}

test("audio export checks bridge denials, matching bytes, one durable result, and read-only work state", async t => {
  const { fixture, invoke, readState } = mockFixture(t);
  const report = await exerciseWorkAudioExport(fixture, invoke, readState);
  assert.equal(report.sha256, fixture.sha256);
  assert.equal(report.resultFiles, 1);
  assert.ok(report.rejectedInvocations >= 5);
  assert.ok(Number.isFinite(report.coldMs) && Number.isFinite(report.repeatMs));
  assert.deepEqual(report.failures, []);
});

test("audio export rejects an outside path, duplicate file, changed bytes, or changed work", async t => {
  const cases = [
    [({ fixture, reply }) => { reply.value.path = fixture.managed; }, /outside output directory/u],
    [({ fixture, saved }) => { if (saved === 2) fs.writeFileSync(path.join(fixture.outputRoot, "duplicate.wav"), "duplicate"); }, /durable output/u],
    [({ fixture, output, saved }) => { if (saved === 1) fs.writeFileSync(output, Buffer.alloc(fixture.bytes)); }, /exported SHA-256/u],
    [({ state }) => { state.work.assets.audio_A = "other"; }, /work and asset records/u],
  ];
  for (const [alter, failure] of cases) {
    const { fixture, invoke, readState } = mockFixture(t, alter);
    await assert.rejects(exerciseWorkAudioExport(fixture, invoke, readState), failure);
  }
});

test("audio export telemetry requires two real Main and Core requests", () => {
  const main = { source: "main", kind: "main-rpc", name: "internal.export", durationMs: 100 };
  const core = { ...main, source: "core", kind: "core-request", durationMs: 90, queueWaitMs: 0 };
  const report = { failures: [] };
  recordWorkAudioExportTelemetry(report, [main, core, main, core]);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.coreExportMs, [90, 90]);
  const invalid = { failures: [] };
  recordWorkAudioExportTelemetry(invalid, [main, core]);
  assert.equal(invalid.failures[0].name, "workAudioExport.transportCalls");
});
