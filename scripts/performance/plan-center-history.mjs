import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { seedManagedAsset, seedMediaRangeFixture } from "./media-range-journey.mjs";

export const planHistoryFixtureIndex = 4;
export const planHistoryMethod = "planCenter.historyPage";
export const planRunDetailMethod = "planCenter.runDetail";
export const planMaterialConfirmationMethod = "planCenter.confirmMaterials";
export const lyricPreviewMethod = "lyrics.preview";
export const lyricPreviewSamples = 10;
const workAssetSelectionMethod = "work.selectAsset";
export const audioSelectionMethods = ["planCenter.bindWork", "planCenter.selectVersion", "work.selectAudioVersion", workAssetSelectionMethod];
const audioBytes = 44 * 1024 * 1024 + 44;
const historyPageSize = 20;
const readyBudgetMs = 750;
const runDetailBudgetMs = 1000;
const materialConfirmationBudgetMs = 1000;
const lyricPreviewP95BudgetMs = 150;
const audioSelectionBudgetMs = 1_000;
const pageBytesBudget = 24 * 1024;

function seedDetailMaterials(studio, plan) {
  const wav = Buffer.alloc(audioBytes);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  const audio = seedManagedAsset(studio, wav, "audio", "wav", "audio/wav");
  wav.writeInt16LE(1_234, wav.length - 2);
  const alternateAudio = seedManagedAsset(studio, wav, "audio", "wav", "audio/wav");
  const mediaRange = seedMediaRangeFixture(studio, wav);
  const cover = seedManagedAsset(studio,
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYgAAAABJRU5ErkJggg==", "base64"),
    "image", "png", "image/png");
  let work = studio.saveWork({ artistId: plan.artistId, title: "合成执行材料校验", lyrics: "本地测试歌词初稿",
    story: "", prompt: "", parameters: {}, rights: "", ai: "none" });
  const lyricIds = [work.lyricsVersionId];
  for (const lyrics of ["本地测试歌词第二稿", "本地合成的测试歌词"]) {
    work = studio.saveWork({ ...work, expected: work.revision, lyrics });
    lyricIds.push(work.lyricsVersionId);
  }
  studio.save("works", { ...work, assets: { audio_A: audio.id, audio_B: alternateAudio.id, cover: cover.id },
    assetHistory: [audio.id, alternateAudio.id, cover.id] });
  return { work, audio, alternateAudio, cover, lyricIds, mediaRange };
}

function seedWorkAssetSelection(studio, artistId, audio, alternateAudio) {
  const lyrics = "确认过的历史录音歌词";
  const work = studio.saveWork({ artistId, title: "合成历史录音选择", lyrics,
    story: "", prompt: "", parameters: {}, rights: "", ai: "none" });
  studio.save("works", { ...work, assets: { audio_A: audio.id }, assetHistory: [audio.id, alternateAudio.id] });
  studio.lyricService().confirm({ workId: work.id, versionId: work.lyricsVersionId, confirmed: true,
    plainHash: createHash("sha256").update(lyrics).digest("hex"), audioHash: audio.sha256 });
  return { workId: work.id, assetId: alternateAudio.id, role: "audio_A" };
}

export function seedPlanHistory(records, plan, count, studio) {
  const runs = [];
  const { work, audio, alternateAudio, cover, lyricIds, mediaRange } = seedDetailMaterials(studio, plan);
  const workAssetSelection = seedWorkAssetSelection(studio, plan.artistId, audio, alternateAudio);
  const materialItemId = randomUUID();
  const audioSelection = { workId: work.id, itemId: randomUUID(), runId: randomUUID() };
  const base = Date.UTC(2026, 11, 1, 0, 0, 0);
  const unrelatedLyricVersions = count * 3;
  const fixtureLyrics = "其他合成作品的历史歌词";
  const fixtureHash = createHash("sha256").update(fixtureLyrics).digest("hex");
  const lyricCreatedAt = new Date(base).toISOString();
  for (let index = 0; index < unrelatedLyricVersions; index++) {
    const id = randomUUID();
    records.push({ id: `lyrics-version:${id}`, kind: "lyrics-version", version: { id, workId: randomUUID(),
      raw: fixtureLyrics, rawHash: fixtureHash, plainHash: fixtureHash, parentId: null, source: { kind: "manual" }, createdAt: lyricCreatedAt } });
  }
  for (let index = 0; index < count; index++) {
    const opensUnboundWork = index === count - 2;
    const id = opensUnboundWork ? audioSelection.runId : randomUUID();
    const createdAt = new Date(base + index * 1_000).toISOString();
    const snapshot = opensUnboundWork ? { ...plan, music: { ...plan.music, versionPolicy: "manual" } } : plan;
    const run = { id, planId: plan.id, planRevision: plan.revision, snapshot, summaryHash: "offline-fixture",
      requestId: randomUUID(), source: "manual", state: "completed", stopRequested: false, createdAt, updatedAt: createdAt };
    const hasMaterials = index === count - 1;
    const itemId = hasMaterials ? materialItemId : opensUnboundWork ? audioSelection.itemId : randomUUID();
    records.push({ id: `plan-center:run:${id}`, value: run },
      { id: `plan-center:item:${itemId}`, value: { id: itemId, planId: plan.id, runId: id, ordinal: 1,
        state: "completed", expectedExternalItemId: itemId, versions: [], createdAt, updatedAt: createdAt,
        ...(hasMaterials ? {
          workId: work.id, selectedVersion: "A",
          material: { title: work.title, lyrics: work.lyrics },
          versions: [{ version: "A", assetId: audio.id, sha256: audio.sha256 }],
        } : opensUnboundWork ? { material: { title: work.title, lyrics: work.lyrics } }
          : { material: { lyrics: "Synthetic lyric lines\n".repeat(32) } }) } });
    runs.push({ id, createdAt });
  }
  return { planId: plan.id, title: plan.title, total: count, runs: runs.slice(-2 * historyPageSize).reverse(),
    materialItemId, audioAssetId: audio.id, audioBytes: audio.bytes, audioHash: audio.sha256,
    coverAssetId: cover.id, coverBytes: cover.bytes,
    lyricWorkId: work.id, lyricIds, unrelatedLyricVersions, audioSelection, alternateAudio, workAssetSelection, mediaRange };
}

export function planHistoryFixtureCoverage(fixture) {
  return fixture ? { planHistoryExecutions: fixture.total, planHistoryAudioBytes: fixture.audioBytes,
    planHistoryCoverBytes: fixture.coverBytes, planHistoryUnrelatedLyricVersions: fixture.unrelatedLyricVersions,
    planHistoryTargetLyricVersions: fixture.lyricIds.length, planHistoryAlternateAudioBytes: fixture.alternateAudio.bytes,
    planHistoryMediaRangeBytes: fixture.mediaRange.bytes, planHistoryCorruptMediaBytes: fixture.mediaRange.corruptBytes } : {};
}

async function verifyWorkAssetSelection(page, fixture, invoke) {
  const input = fixture.workAssetSelection;
  async function readWork() {
    const reply = await page.evaluate(workId => window.rainfall.call("works.readMany", { ids: [workId] }), input.workId);
    assert.equal(reply?.ok, true, JSON.stringify(reply?.error));
    assert.equal(reply.value.length, 1);
    assert.equal(reply.value[0].id, input.workId);
    return reply.value[0];
  }
  const before = await readWork();
  assert.equal(before.assets.audio_A, fixture.audioAssetId);
  assert.deepEqual(before.assetHistory, [fixture.audioAssetId, input.assetId]);
  assert.equal(before.lyricsConfirmation?.audioHash, fixture.audioHash);
  assert.equal(before.lyricsConfirmation?.versionId, before.lyricsVersionId);

  const mismatches = [
    { ...input, workId: fixture.lyricWorkId },
    { ...input, assetId: fixture.audioAssetId },
    { ...input, role: "audio_B" },
  ];
  for (const denied of mismatches) {
    const reply = await page.evaluate(({ method, input }) => window.rainfall.call(method, input),
      { method: workAssetSelectionMethod, input: denied });
    assert.equal(reply?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", workAssetSelectionMethod);
  }

  const selected = await invoke(workAssetSelectionMethod, input);
  assert.equal(selected.id, before.id);
  assert.equal(selected.revision, before.revision);
  assert.deepEqual(selected.assets, { ...before.assets, [input.role]: input.assetId });
  assert.deepEqual(selected.assetHistory, before.assetHistory);
  assert.equal(selected.lyricsVersionId, before.lyricsVersionId);
  assert.equal(selected.lyricsConfirmation, null);
  assert.deepEqual(await readWork(), selected);
  return { unrelatedCallsBlocked: mismatches.length, referencePersisted: true, alignmentInvalidated: true };
}

async function verifyAudioSelection(page, fixture, material, observeCall) {
  const { itemId, workId, runId } = fixture.audioSelection;
  const [bindWork, selectPlanVersion, selectWorkAudio] = audioSelectionMethods;
  const [otherItem, otherWork] = [randomUUID(), randomUUID()];
  const expectedWorkRevision = material.workRevision + 1;
  const rejectedCalls = [
    [bindWork, { itemId: otherItem, workId, expectedWorkRevision }],
    [bindWork, { itemId, workId: otherWork, expectedWorkRevision }],
    [selectPlanVersion, { itemId: otherItem, version: "B" }],
    [selectWorkAudio, { workId: otherWork, expectedRevision: expectedWorkRevision, version: "A" }],
  ];
  for (const [method, input] of rejectedCalls) {
    const reply = await page.evaluate(({ method, input }) => window.rainfall.call(method, input), { method, input });
    assert.equal(reply?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED", method);
  }

  async function readRun(id) {
    const reply = await page.evaluate(({ method, runId }) => window.rainfall.call(method, { runId }),
      { method: planRunDetailMethod, runId: id });
    assert.equal(reply?.ok, true, JSON.stringify(reply?.error));
    return reply.value;
  }

  const timings = {};
  async function invoke(method, input) {
    const observed = observeCall?.(method, input);
    const [{ reply, durationMs }, httpPayload] = await Promise.all([page.evaluate(async ({ method, input }) => {
      const started = performance.now();
      const reply = await window.rainfall.call(method, input);
      return { reply, durationMs: Number((performance.now() - started).toFixed(1)) };
    }, { method, input }), observed]);
    assert.equal(reply?.ok, true, JSON.stringify(reply?.error));
    if (httpPayload) assert.deepEqual(httpPayload, reply.value);
    timings[method] = durationMs;
    return reply.value;
  }

  const unbound = await readRun(runId);
  assert.equal(unbound.items.find(item => item.id === itemId).workId, undefined);
  assert.notEqual(material.audio.sha256, fixture.alternateAudio.sha256);
  const expectedVersions = [
    { version: "A", assetId: material.audio.assetId, sha256: material.audio.sha256 },
    { version: "B", assetId: fixture.alternateAudio.id, sha256: fixture.alternateAudio.sha256 },
  ];
  const bound = await invoke(bindWork, { itemId, workId, expectedWorkRevision });
  assert.equal(bound.id, itemId);
  assert.equal(bound.workId, workId);
  assert.deepEqual(bound.versions, expectedVersions);

  const selected = await invoke(selectPlanVersion, { itemId, version: "B" });
  assert.equal(selected.id, itemId);
  assert.equal(selected.workId, workId);
  assert.equal(selected.selectedVersion, "B");
  assert.deepEqual(selected.versions, expectedVersions);
  const savedPlanVersion = (await readRun(runId)).execution.materials.find(item => item.itemId === itemId);
  assert.equal(savedPlanVersion.workRevision, expectedWorkRevision + 1);
  assert.equal(savedPlanVersion.selectedVersion, "B");
  assert.equal(savedPlanVersion.audio.assetId, fixture.alternateAudio.id);
  assert.equal(savedPlanVersion.audio.sha256, fixture.alternateAudio.sha256);
  assert.equal(savedPlanVersion.lyrics.alignmentConfirmed, false);

  const switched = await invoke(selectWorkAudio, { workId, expectedRevision: savedPlanVersion.workRevision, version: "A" });
  assert.equal(switched.id, workId);
  assert.equal(switched.revision, savedPlanVersion.workRevision + 1);
  assert.equal(switched.selectedAudioVariant, "A");
  assert.equal(switched.assets.audio_A, fixture.audioAssetId);
  assert.equal(switched.lyricsConfirmation, null);
  const savedWorkVersion = (await readRun(fixture.runs[0].id)).execution.materials.find(item => item.itemId === fixture.materialItemId);
  assert.equal(savedWorkVersion.workRevision, switched.revision);
  assert.equal(savedWorkVersion.audio.assetId, fixture.audioAssetId);
  assert.equal(savedWorkVersion.lyrics.alignmentConfirmed, false);

  const historyAsset = await verifyWorkAssetSelection(page, fixture, invoke);
  return { timings, budgetMs: audioSelectionBudgetMs, unrelatedCallsBlocked: rejectedCalls.length,
    bindingPersisted: true, selectedPlanVersion: "B", selectedWorkVersion: "A", alignmentInvalidated: true,
    historyAsset };
}

async function verifyLyricPreview(page, fixture, material, observeCall) {
  const input = { workId: fixture.lyricWorkId };
  const rejected = await page.evaluate(({ method, workId }) => window.rainfall.call(method, { workId }),
    { method: lyricPreviewMethod, workId: randomUUID() });
  assert.equal(rejected?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED");
  const samples = [];
  for (let index = 0; index < lyricPreviewSamples; index++) {
    const observed = observeCall?.(lyricPreviewMethod, input);
    const [{ reply, durationMs }, httpPayload] = await Promise.all([page.evaluate(async ({ method, input }) => {
      const started = performance.now();
      const reply = await window.rainfall.call(method, input);
      return { reply, durationMs: performance.now() - started };
    }, { method: lyricPreviewMethod, input }), observed]);
    assert.equal(reply?.ok, true);
    if (httpPayload) assert.deepEqual(httpPayload, reply.value);
    const { versions, versionId, cleaned, audioHash, alignmentConfirmed } = reply.value;
    assert.equal(versionId, fixture.lyricIds.at(-1));
    assert.equal(cleaned, material.lyrics.plainText);
    assert.equal(audioHash, material.audio.sha256);
    assert.equal(alignmentConfirmed, true);
    assert.deepEqual(versions.map(({ id, workId, parentId }) => ({ id, workId, parentId })),
      fixture.lyricIds.map((id, i) => ({ id, workId: input.workId, parentId: fixture.lyricIds[i - 1] ?? null })));
    samples.push(durationMs);
  }
  const warm = samples.slice(1).sort((a, b) => a - b);
  const p95Ms = Number(warm[Math.ceil(warm.length * 0.95) - 1].toFixed(1));
  return { firstPreviewMs: Number(samples[0].toFixed(1)), warmP95Ms: p95Ms,
    budgetMs: lyricPreviewP95BudgetMs, sampleCount: samples.length, unrelatedWorkBlocked: true,
    returnedVersions: fixture.lyricIds.length };
}

async function verifyMaterialConfirmation(page, dialog, fixture, material, runId, observeCall) {
  assert.equal(material.itemId, fixture.materialItemId);
  assert.equal(material.cover?.assetId, fixture.coverAssetId);
  assert.equal(material.cover?.bytes, fixture.coverBytes);
  assert.equal(material.lyrics.alignmentConfirmed, false);
  assert.equal(material.consent, null);
  const statement = "本人已核对本地合成测试音频、歌词与封面，并确认拥有这些测试素材的授权。";
  const input = { itemId: fixture.materialItemId, expectedWorkRevision: material.workRevision,
    audioHash: material.audio.sha256, coverHash: material.cover.sha256, lyricsHash: material.lyrics.plainHash,
    rightsStatement: statement, confirmed: true };
  const rejected = await page.evaluate(async ({ method, input, foreignItemId }) =>
    window.rainfall.call(method, { ...input, itemId: foreignItemId }),
  { method: planMaterialConfirmationMethod, input, foreignItemId: randomUUID() });
  assert.equal(rejected?.error?.code, "OFFLINE_ACCEPTANCE_ACTION_DISABLED");

  const button = dialog.getByRole("button", { name: "确认材料并继续", exact: true });
  assert.equal(await button.isDisabled(), true);
  await dialog.getByRole("textbox", { name: "材料授权依据 1", exact: true }).fill(statement);
  assert.equal(await button.isDisabled(), true);
  await dialog.getByRole("checkbox", { name: "确认本版材料 1", exact: true }).evaluate(input => input.click());
  const response = observeCall?.(planMaterialConfirmationMethod, input);
  const started = performance.now();
  const [, received] = await Promise.all([(async () => {
    await button.evaluate(element => {
      if (element.disabled) throw Error("PLAN_MATERIAL_CONFIRMATION_DISABLED");
      element.click();
    });
    await page.waitForFunction(() => {
      const materials = document.querySelector(".plan-material-review");
      return materials?.textContent.includes("歌词对齐 已确认") && materials.textContent.includes("已有用户声明记录");
    }, undefined, { polling: 20 });
  })(), response]);
  const durationMs = Number((performance.now() - started).toFixed(1));
  const persisted = await page.evaluate(async ({ method, runId }) => window.rainfall.call(method, { runId }),
    { method: planRunDetailMethod, runId });
  assert.equal(persisted?.ok, true);
  const saved = persisted.value.execution.materials.find(row => row.itemId === input.itemId);
  assert.equal(saved.workRevision, material.workRevision + 1);
  assert.equal(saved.lyrics.alignmentConfirmed, true);
  assert.equal(saved.consent?.source, "user-attestation");
  assert.equal(saved.consent?.providerLicenseVerified, false);
  assert.equal(saved.consent?.rightsStatement, statement);
  assert.equal(saved.consent?.audioHash, input.audioHash);
  assert.equal(saved.consent?.coverHash, input.coverHash);
  assert.equal(saved.consent?.lyricsHash, input.lyricsHash);
  if (received) assert.deepEqual(received, saved.consent);
  return { durationMs, budgetMs: materialConfirmationBudgetMs, unrelatedItemBlocked: true,
    alignmentConfirmed: true, providerLicenseVerified: false };
}

export async function exercisePlanHistory(page, fixture, observeCall) {
  const planRow = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: fixture.title, exact: true }) });
  const dialog = page.getByRole("dialog", { name: "计划详情", exact: true });
  const pager = dialog.getByRole("navigation", { name: "执行记录分页", exact: true });
  const total = fixture.total;
  const samples = [], failures = [];
  async function verifyPage(pageNumber, button) {
    const expected = total - (pageNumber - 1) * historyPageSize;
    const input = { id: fixture.planId, page: pageNumber };
    const response = observeCall?.(planHistoryMethod, input);
    const started = performance.now();
    const ready = button.evaluate(element => {
      if (element.disabled) throw Error("PLAN_HISTORY_CONTROL_DISABLED");
      element.click();
    }).then(() => page.waitForFunction(({ label, count }) => {
      const dialog = document.querySelector(".plan-detail-dialog");
      const rows = dialog?.querySelectorAll(".plan-run-list > li");
      return rows?.length === count && rows[0]?.querySelector("strong")?.textContent === label;
    }, { label: `第 ${expected} 次执行`, count: Math.min(expected, historyPageSize) }, { polling: 20 }))
      .then(() => Number((performance.now() - started).toFixed(1)));
    const durationMs = await ready;
    const payload = response ? await response : await page.evaluate(async input => {
      const reply = await window.rainfall.call("planCenter.historyPage", input);
      if (!reply?.ok) throw Error("PLAN_HISTORY_PAGE_IPC_FAILED");
      return reply.value;
    }, input);
    assert.equal(payload.total, total);
    assert.equal(payload.page, pageNumber);
    assert.equal(payload.pageSize, historyPageSize);
    const expectedRuns = fixture.runs.slice((pageNumber - 1) * historyPageSize, pageNumber * historyPageSize);
    assert.deepEqual(payload.runs.map(run => ({ id: run.id, createdAt: run.createdAt })), expectedRuns);
    assert.ok(payload.runs.every(run => run.count === 1 && run.completed === 1 && !Object.hasOwn(run, "snapshot")));
    assert.equal(Object.hasOwn(payload, "legacyHistory"), false);
    const bytes = Buffer.byteLength(JSON.stringify(payload));
    if (durationMs > readyBudgetMs) failures.push({ name: "planHistory.pageReadyMs", measured: durationMs, budget: readyBudgetMs });
    if (bytes > pageBytesBudget) failures.push({ name: "planHistory.pageBytes", measured: bytes, budget: pageBytesBudget });
    samples.push({ page: pageNumber, count: payload.runs.length, total, durationMs, bytes });
  }
  await verifyPage(1, planRow.getByRole("button", { name: "详情", exact: true }));
  const runId = fixture.runs[0].id;
  const detailResponse = observeCall?.(planRunDetailMethod, { runId });
  const started = performance.now();
  await dialog.getByRole("button", { name: new RegExp(`^第 ${total} 次执行`, "u") }).evaluate(button => button.click());
  await page.waitForFunction(() => {
    const materials = document.querySelector(".plan-material-review");
    return materials?.textContent.includes("已验证本地文件");
  }, undefined, { polling: 20 });
  const detailMs = Number((performance.now() - started).toFixed(1));
  const detail = detailResponse ? await detailResponse : await page.evaluate(async runId => {
    const reply = await window.rainfall.call("planCenter.runDetail", { runId });
    if (!reply?.ok) throw Error("PLAN_RUN_DETAIL_IPC_FAILED");
    return reply.value;
  }, runId);
  assert.equal(detail.run.id, runId);
  assert.equal(detail.executionNumber, total);
  const material = detail.execution.materials[0];
  assert.equal(material.audio?.assetId, fixture.audioAssetId);
  assert.equal(material.audio?.bytes, fixture.audioBytes);
  assert.equal(material.lyrics.audioHash, material.audio.sha256);
  if (detailMs > runDetailBudgetMs) failures.push({ name: "planHistory.runDetailReadyMs", measured: detailMs, budget: runDetailBudgetMs });
  const confirmation = await verifyMaterialConfirmation(page, dialog, fixture, material, runId, observeCall);
  if (confirmation.durationMs > confirmation.budgetMs)
    failures.push({ name: "planHistory.materialConfirmationReadyMs", measured: confirmation.durationMs, budget: confirmation.budgetMs });
  const lyricPreview = await verifyLyricPreview(page, fixture, material, observeCall);
  if (lyricPreview.warmP95Ms > lyricPreview.budgetMs)
    failures.push({ name: "planHistory.lyricPreviewWarmP95Ms", measured: lyricPreview.warmP95Ms, budget: lyricPreview.budgetMs });
  const audioSelection = await verifyAudioSelection(page, fixture, material, observeCall);
  for (const [method, measured] of Object.entries(audioSelection.timings)) {
    if (measured > audioSelection.budgetMs)
      failures.push({ name: `planHistory.${method}`, measured, budget: audioSelection.budgetMs });
  }
  await dialog.getByRole("button", { name: "返回执行记录", exact: true }).evaluate(button => button.click());
  await verifyPage(2, pager.getByRole("button", { name: "下一页", exact: true }));
  await dialog.getByRole("button", { name: "关闭", exact: true }).evaluate(button => button.click());
  assert.equal(await dialog.count(), 0);
  return { executions: total, readyBudgetMs, pageBytesBudget, observedRead: observeCall ? "http" : "preload",
    samples, detail: { durationMs: detailMs, budgetMs: runDetailBudgetMs, audioBytes: fixture.audioBytes, coverBytes: fixture.coverBytes },
    confirmation, lyricPreview, audioSelection, failures };
}
