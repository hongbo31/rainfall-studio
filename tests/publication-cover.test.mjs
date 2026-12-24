import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";
import sharp from "sharp";

const project = path.resolve(import.meta.dirname, "..");
const browserWorkspace = path.join(path.dirname(project), path.basename(project) + "-browser-dev");
const probeName = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
const toolRoot = fs.existsSync(path.join(project, "tools", "media", probeName)) ? project : browserWorkspace;
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: `
    export { Repository } from './src/core/database';
    export { ffprobe } from './src/core/assets';
    export { uploadPublicationCoverChunk, publicationCoverFile, verifyPublicationCover } from './src/core/publication-cover';
    export { saveMiguTemplate, listMiguTemplates } from './src/core/migu-templates';
    export { saveQishuiStyle, listQishuiStyles, qishuiStudioSettings, readQishuiStudioRun, recordQishuiStudioCheckpoint, requeueQishuiArchiveSourceFailure } from './src/core/qishui-studio';
    export { QishuiStudio } from './src/main/qishui-studio';
    export { archiveQishuiStudioExport, saveQishuiStudioCover, saveQishuiStudioStaticCover, setDownloadDirectory } from './src/core/download-archive';
    export { prepareImageCredentialProfile } from './src/core/platform-image';
    export { materialEntries } from './src/core/materials';
    export { platformTargets } from './src/shared/platform-config';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(mod, mod.exports,
  createRequire(import.meta.url), path.join(toolRoot, "build"));
const { Repository, ffprobe, archiveQishuiStudioExport, uploadPublicationCoverChunk, publicationCoverFile, verifyPublicationCover,
  saveMiguTemplate, listMiguTemplates, saveQishuiStyle, listQishuiStyles, qishuiStudioSettings,
  saveQishuiStudioCover, saveQishuiStudioStaticCover, prepareImageCredentialProfile, materialEntries, platformTargets,
  setDownloadDirectory, QishuiStudio, readQishuiStudioRun, recordQishuiStudioCheckpoint, requeueQishuiArchiveSourceFailure } = mod.exports;

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-static-cover-")));
  const repo = new Repository(path.join(root, "production", "studio.sqlite"));
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const studio = { root, repo, now: () => new Date(), save: (table, row) => repo.save(table, row),
    get: (table, id) => repo.get(table, id) };
  const accountId = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "migu", name: "咪咕账号" });
  repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "提示词", content: "内容" });
  const fields = { accountId, promptTemplateId, name: "测试模板", language: "中文", instrumental: false,
    genres: ["流行"], copyrightScope: "全球", creatorDeclaration: "AI工具原创生成", aName: "A版", bName: "B版",
    coverResolution: 512 };
  return { root, repo, studio, accountId, fields };
}

test("static cover upload stores a verified image asset across multiple browser-sized chunks", async t => {
  const { studio, repo, accountId, fields } = fixture(t);
  const bytes = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } }).png().toBuffer();
  assert.ok(bytes.length > 400_000);
  const uploadId = randomUUID(), total = Math.ceil(bytes.length / 400_000);
  let result;
  for (let index = 0; index < total; index++) {
    result = await uploadPublicationCoverChunk(studio, { uploadId, index, total, resolution: 512,
      base64: bytes.subarray(index * 400_000, (index + 1) * 400_000).toString("base64") });
  }
  assert.ok(result.assetId);
  assert.deepEqual(await publicationCoverFile(studio, result.assetId, 512), bytes);
  assert.throws(() => saveMiguTemplate(repo, { ...fields, generateCover: false }), /PUBLICATION_COVER_REQUIRED/u);
  const template = saveMiguTemplate(repo, { ...fields, generateCover: false, coverAssetId: result.assetId });
  assert.equal(listMiguTemplates(repo, { accountId })[0].coverAssetId, result.assetId);
  assert.equal(template.generateCover, false);
  const qishuiId = randomUUID(), requestId = randomUUID();
  repo.save("accounts", { id: qishuiId, provider: "qishui", name: "汽水账号" });
  const settings = { accountId: qishuiId, promptTemplateId: null, songType: "instrumental", region: "global",
    artistLink: "none", voice: "female" };
  const styleCover = { assetId: result.assetId, resolution: 512 };
  const defaultStyle = saveQishuiStyle(repo, { ...settings, name: "带封面风格", cover: styleCover });
  assert.equal(defaultStyle.isDefault, true);
  saveQishuiStyle(repo, { ...settings, name: "已改名", templateId: defaultStyle.id });
  const namedStyle = saveQishuiStyle(repo, { ...settings, name: "第二个风格", cover: styleCover });
  assert.equal(namedStyle.isDefault, false);
  assert.deepEqual(listQishuiStyles(repo, qishuiId).map(style => style.cover), [styleCover, styleCover]);
  assert.deepEqual(qishuiStudioSettings(repo, qishuiId), settings);
  assert.throws(() => saveQishuiStyle(repo, { ...settings, name: "尺寸不匹配", cover: { ...styleCover, resolution: 1024 } }),
    /PUBLICATION_COVER_RESOLUTION/u);
  repo.save("settings", { id: `qishui-studio-run:${qishuiId}:${requestId}`, value: {
    accountId: qishuiId, requestId, phase: "generated", title: "静态封面测试", candidateId: "123_1",
    publication: { platform: "migu", accountId, templateId: template.id }, promptTemplateId: null,
    at: new Date().toISOString(),
  } });
  const downloads = path.join(studio.root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(repo, { root: downloads, expectedRevision: 0 });
  const input = { accountId: qishuiId, requestId, title: "静态封面测试", variant: "A",
    target: { platform: "migu", accountId, templateId: template.id } };
  const prepared = await saveQishuiStudioStaticCover(studio, { ...input, prepareOnly: true });
  assert.equal((await sharp(Buffer.from(prepared.base64, "base64")).metadata()).format, "jpeg");
  assert.deepEqual(fs.readdirSync(downloads), []);
  const covers = await saveQishuiStudioStaticCover(studio, input);
  assert.equal(covers.length, 1);
  assert.equal(path.basename(covers[0]), "静态封面测试.jpg");
  assert.equal((await sharp(covers[0]).metadata()).format, "jpeg");
  assert.deepEqual(await saveQishuiStudioStaticCover(studio, input), covers);
  assert.throws(() => saveMiguTemplate(repo, { ...fields, templateId: template.id, expectedRevision: template.revision,
    coverResolution: 1024 }), /PUBLICATION_COVER_RESOLUTION/u);
  for (const style of listQishuiStyles(repo, qishuiId)) {
    saveQishuiStyle(repo, { ...settings, name: style.name, templateId: style.id, cover: null });
  }
  assert.deepEqual(listQishuiStyles(repo, qishuiId).map(style => style.cover), [undefined, undefined]);
  saveMiguTemplate(repo, { ...fields, templateId: template.id, expectedRevision: template.revision,
    coverAssetId: null, generateCover: true });
  assert.equal(listMiguTemplates(repo, { accountId })[0].coverAssetId, null);
  assert.deepEqual(await publicationCoverFile(studio, result.assetId, 512), bytes);
});

test("both staged Fanqie downloads finish archiving after the old source rejection without opening the browser", {
  skip: fs.existsSync(ffprobe) ? false : "ffprobe is required for the media acceptance test",
}, async t => {
  const { repo, root } = fixture(t);
  const dataRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(project, "fixture-qishui-staged-")));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const accountId = randomUUID(), requestId = randomUUID();
  const target = { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() };
  repo.save("accounts", { id: accountId, provider: "miaoxiang", name: "隔离妙响" });
  repo.save("accounts", { id: target.accountId, provider: "fanqie", name: "隔离番茄" });
  repo.save("accountLocalArtists", { id: target.artistId, accountId: target.accountId, name: "隔离歌手", defaults: { coverResolution: 512 } });
  const output = path.join(root, "downloads");
  fs.mkdirSync(output);
  setDownloadDirectory(repo, { root: output, expectedRevision: 0 });
  const stage = path.join(dataRoot, "staging", "qishui-exports", accountId, requestId);
  fs.mkdirSync(stage, { recursive: true });
  const wav = Buffer.alloc(44 + 16_000);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(16_000, 40);
  const entries = ["验收甲", "验收乙"].map((title, ordinal) => {
    const token = randomUUID();
    fs.writeFileSync(path.join(stage, `${token}.wav`), wav);
    return { candidate: { messageId: "original-reply", ordinal, title }, title, state: ordinal === 0 ? "archiving" : "downloaded",
      artifact: { token, extension: "wav", sha256: createHash("sha256").update(wav).digest("hex"), lyrics: `第 ${ordinal + 1} 首的歌词` } };
  });
  const digest = createHash("sha256").update("original-reply:0").digest("hex");
  repo.save("settings", { id: `qishui-studio-run:${accountId}:${requestId}`, value: {
    accountId, requestId, phase: "exporting", title: entries[0].title, candidateId: `0_${BigInt("0x" + digest.slice(0, 20))}`,
    publication: target, promptTemplateId: null, at: new Date().toISOString(), aiExport: entries,
    conversationUrl: "https://music.douyin.com/studio/agent?session_id=original",
  } });
  const cover = await sharp({ create: { width: 512, height: 512, channels: 3, background: "teal" } }).jpeg().toBuffer();
  const archive = (file, variant, title, lyrics) => archiveQishuiStudioExport(repo, { accountId, strictRequestId: requestId, target,
    variant, title, lyrics, sourceFile: file, coverBase64: cover.toString("base64") }, dataRoot);
  const first = entries[0];
  await assert.rejects(archive(path.join(stage, `${entries[1].artifact.token}.wav`), "A", first.title, first.artifact.lyrics), /DOWNLOAD_SOURCE_INVALID/u);
  const firstPath = path.join(stage, `${first.artifact.token}.wav`);
  const modified = Buffer.from(wav);
  modified[44] = 1;
  fs.writeFileSync(firstPath, modified);
  await assert.rejects(archive(firstPath, "A", first.title, first.artifact.lyrics), /QISHUI_AI_EXPORT_STAGING_INVALID/u);
  fs.writeFileSync(firstPath, wav);
  assert.deepEqual(fs.readdirSync(output), []);
  requeueQishuiArchiveSourceFailure(repo, accountId, requestId, "HTTP_ERROR", ["archiving", "downloaded"]);
  assert.equal(readQishuiStudioRun(repo, accountId, requestId).exportCanResume, false);
  requeueQishuiArchiveSourceFailure(repo, accountId, requestId, "DOWNLOAD_SOURCE_INVALID", ["archiving", "downloaded"]);
  const saved = readQishuiStudioRun(repo, accountId, requestId);
  assert.deepEqual(saved.exportProgress, ["downloaded", "downloaded"]);
  const service = new QishuiStudio(dataRoot, checkpoint => recordQishuiStudioCheckpoint(repo, checkpoint));
  const settings = { accountId, promptTemplateId: null, songType: "vocal", region: "global", artistLink: "none", voice: "female" };
  let browserOpens = 0;
  const archived = [];
  service.start({ accountId, requestId, publication: target, titleA: first.title, titleB: entries[1].title, writingMode: "ai", aiSong: {} },
    settings, () => {}, async () => { browserOpens++; throw Error("unexpected browser open"); }, undefined, undefined, undefined,
    async (...args) => { archived.push(await archive(...args)); }, saved);
  const deadline = Date.now() + 15_000;
  while (service.status(accountId)?.state === "running" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(service.status(accountId)?.state, "completed", JSON.stringify(service.status(accountId)));
  assert.equal(browserOpens, 0);
  assert.deepEqual(archived.map(receipt => path.basename(receipt.audioPath)), ["验收甲.wav", "验收乙.wav"]);
  assert.equal(fs.readdirSync(path.dirname(archived[0].audioPath)).length, 6);
  assert.equal(readQishuiStudioRun(repo, accountId, requestId)?.state, "completed");
});

test("legacy templates keep image generation and malformed static covers are rejected", async t => {
  const { studio, repo, accountId, fields } = fixture(t);
  const template = saveMiguTemplate(repo, fields);
  assert.equal(template.generateCover, true);
  assert.equal(template.coverAssetId, null);
  assert.deepEqual(await saveQishuiStudioStaticCover(studio, { accountId: randomUUID(), requestId: randomUUID(),
    target: { platform: "migu", accountId, templateId: template.id } }), []);
  assert.equal(await saveQishuiStudioStaticCover(studio, { accountId: randomUUID(), requestId: randomUUID(),
    target: { platform: "migu", accountId, templateId: template.id }, prepareOnly: true }), null);
  const wrongSize = await sharp({ create: { width: 512, height: 512, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(verifyPublicationCover(wrongSize, 1024), /PUBLICATION_COVER_RESOLUTION/u);
  await assert.rejects(verifyPublicationCover(Buffer.from("not an image"), 512), /PUBLICATION_COVER_INVALID/u);
});

test("Fanqie archives the configured cover beside each export using the song title", async t => {
  const { root, repo, studio } = fixture(t);
  const fanqieId = randomUUID(), artistId = randomUUID(), accountId = randomUUID(), requestId = randomUUID();
  const target = { platform: "fanqie", accountId: fanqieId, artistId };
  const bytes = await sharp({ create: { width: 512, height: 512, channels: 3, background: "teal" } }).png().toBuffer();
  const cover = await uploadPublicationCoverChunk(studio, { uploadId: randomUUID(), index: 0, total: 1,
    resolution: 512, base64: bytes.toString("base64") });
  repo.save("accounts", { id: accountId, provider: "qishui", name: "汽水账号" });
  repo.save("accounts", { id: fanqieId, provider: "fanqie", name: "周周" });
  repo.save("accountLocalArtists", { id: artistId, accountId: fanqieId, name: "嘟轻语", secondSinger: { name: "第二歌手" },
    defaults: { generateCover: false, coverAssetId: cover.assetId, coverResolution: 512 } });
  repo.save("settings", { id: `qishui-studio-run:${accountId}:${requestId}`, value: {
    accountId, requestId, phase: "exporting", title: "胸前拍一拍", candidateId: "123_1", publication: target,
    promptTemplateId: null, at: new Date().toISOString(),
  } });
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(repo, { root: downloads, expectedRevision: 0 });
  const sourceFile = path.join(root, "source.wav");
  fs.writeFileSync(sourceFile, "audio export fixture");

  for (const [variant, title] of [["A", "胸前拍一拍"], ["B", "另一首歌"]]) {
    const archive = await archiveQishuiStudioExport(repo, { accountId, target, variant, title, sourceFile, lyrics: "测试歌词" });
    const input = { accountId, target, requestId, variant, title, audioPath: archive.audioPath };
    const paths = await saveQishuiStudioStaticCover(studio, input);
    assert.deepEqual(paths, [path.join(path.dirname(archive.audioPath), title + ".jpg")]);
    assert.deepEqual(fs.readdirSync(path.dirname(archive.audioPath)).sort(), [title + ".jpg", title + ".txt", title + ".wav"]);
    assert.equal((await sharp(paths[0]).metadata()).format, "jpeg");
    assert.deepEqual(await saveQishuiStudioStaticCover(studio, input), paths);
  }

  // A later export with the same title uses the actual conflict-resolved audio name.
  const title = "胸前拍一拍";
  fs.writeFileSync(sourceFile, "different recording");
  const archive = await archiveQishuiStudioExport(repo, { accountId, target, variant: "A", title, sourceFile, lyrics: "测试歌词" });
  assert.notEqual(path.parse(archive.audioPath).name, title);
  const profile = prepareImageCredentialProfile(repo, { providerId: "doubao_image" });
  const generated = await sharp(bytes).jpeg().toBuffer();
  const coverInput = { accountId, target, requestId, variant: "A", title,
    audioPath: archive.audioPath, prompt: "封面测试", base64: generated.toString("base64"),
    image: { providerId: profile.providerId, profileId: profile.id, modelId: profile.modelId, expectedRevision: profile.revision },
  };
  const coverPath = path.join(path.dirname(archive.audioPath), path.parse(archive.audioPath).name + ".jpg");
  fs.writeFileSync(coverPath, "existing cover");
  await assert.rejects(saveQishuiStudioCover(repo, coverInput), /DOWNLOAD_FILE_CONFLICT/u);
  assert.equal(fs.readFileSync(coverPath, "utf8"), "existing cover");
  fs.unlinkSync(coverPath);
  assert.deepEqual(await saveQishuiStudioCover(repo, coverInput), [coverPath]);
  assert.equal(path.parse(coverPath).name, path.parse(archive.audioPath).name);
  assert.deepEqual(fs.readFileSync(coverPath), generated);
});

test("every publication target uses sanitized, version-specific cover names in new manual packages", t => {
  const { root, repo, studio } = fixture(t);
  const snapshot = { id: randomUUID(), revision: 1, title: "同名/歌曲", alternateTitle: "同名:歌曲", lyrics: "歌词", assets: {} };
  for (const role of ["cover", "cover_B"]) {
    const id = randomUUID();
    repo.save("assets", { id, ext: "jpg" });
    snapshot.assets[role] = id;
  }
  studio.locate = id => ({ file: path.join(root, id) });
  const batch = repo.save("batches", { id: randomUUID(), mode: "production" });
  for (const target of platformTargets) repo.save("units", { id: randomUUID(), batchId: batch.id, workId: snapshot.id,
    snapshot, payload: { lyrics: { plainText: snapshot.lyrics } }, destinations: [target] });
  const entries = materialEntries(studio, batch.id);
  const manifest = JSON.parse(entries.find(entry => entry.name === "manifest.json").text);
  assert.equal(manifest.formatVersion, 2);
  assert.deepEqual(new Set(manifest.units.flatMap(unit => unit.destinations)), new Set(platformTargets));
  for (const unit of manifest.units) assert.deepEqual(unit.assetFiles, { cover: "A/同名_歌曲.jpg", cover_B: "B/同名_歌曲.jpg" });
  assert.deepEqual(entries.filter(entry => entry.file).map(entry => entry.name), [
    `${manifest.units[0].dataPrefix}/A/同名_歌曲.jpg`, `${manifest.units[0].dataPrefix}/B/同名_歌曲.jpg`,
  ]);
});

test("AI songwriting requires an actual audio file, lyrics and a matching cover before archiving", {
  skip: fs.existsSync(ffprobe) ? false : "ffprobe is required for the media acceptance test",
}, async t => {
  const { root, repo, accountId, fields } = fixture(t);
  const template = saveMiguTemplate(repo, fields);
  const sourceId = randomUUID(), requestId = randomUUID();
  const target = { platform: "migu", accountId, templateId: template.id };
  repo.save("accounts", { id: sourceId, provider: "qishui", name: "汽水账号" });
  repo.save("settings", { id: `qishui-studio-run:${sourceId}:${requestId}`, value: {
    accountId: sourceId, requestId, phase: "exporting", title: "归档歌曲", candidateId: "123_1",
    publication: target, promptTemplateId: null, at: new Date().toISOString(),
  } });
  const downloads = path.join(root, "downloads");
  fs.mkdirSync(downloads);
  setDownloadDirectory(repo, { root: downloads, expectedRevision: 0 });
  const sourceFile = path.join(root, "audio.wav");
  fs.writeFileSync(sourceFile, "<html>并非音频</html>");
  const cover = await sharp({ create: { width: 512, height: 512, channels: 3, background: "teal" } }).jpeg().toBuffer();
  const input = { accountId: sourceId, strictRequestId: requestId, target, variant: "A", title: "归档歌曲",
    sourceFile, lyrics: "第一行歌词\n第二行歌词", coverBase64: cover.toString("base64") };
  await assert.rejects(archiveQishuiStudioExport(repo, { ...input, lyrics: " \n " }), /QISHUI_ARCHIVE_LYRICS_REQUIRED/u);
  await assert.rejects(archiveQishuiStudioExport(repo, { ...input, coverBase64: undefined }), /QISHUI_ARCHIVE_COVER_REQUIRED/u);
  await assert.rejects(archiveQishuiStudioExport(repo, input), /QISHUI_ARCHIVE_AUDIO_INVALID/u);
  assert.deepEqual(fs.readdirSync(downloads), []);

  const pcm = Buffer.alloc(44 + 16_000);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(8000, 24);
  pcm.writeUInt32LE(16_000, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(16_000, 40);
  fs.writeFileSync(sourceFile, pcm);
  const first = await archiveQishuiStudioExport(repo, input);
  assert.deepEqual(fs.readdirSync(path.dirname(first.audioPath)).sort(), ["归档歌曲.jpg", "归档歌曲.txt", "归档歌曲.wav"]);
  assert.equal(fs.readFileSync(first.lyricPath, "utf8"), input.lyrics);
  assert.deepEqual(fs.readFileSync(first.coverPath), cover);
  assert.deepEqual(await archiveQishuiStudioExport(repo, input), first);

  pcm.writeInt16LE(2300, 44);
  fs.writeFileSync(sourceFile, pcm);
  const second = await archiveQishuiStudioExport(repo, input);
  assert.deepEqual([second.audioPath, second.coverPath, second.lyricPath].map(file => path.parse(file).name),
    ["归档歌曲 (2)", "归档歌曲 (2)", "归档歌曲 (2)"]);
  assert.equal(fs.readFileSync(first.audioPath).readInt16LE(44), 0);
  assert.equal(fs.readFileSync(second.audioPath).readInt16LE(44), 2300);
});
