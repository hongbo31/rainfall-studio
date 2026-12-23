import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), contents: `
    export { Repository } from './src/core/database';
    export { listMiguTemplates, saveMiguTemplate, deleteMiguTemplate, resolveMiguPublishScope } from './src/core/migu-templates';
    export { freezePlanWorkflow, refreshPlanArtist } from './src/core/plan-workflow';
    export { setDownloadDirectory } from './src/core/download-archive';
    export { MiguPublication } from './src/main/migu/publication';
    export { scanMiguMaterials } from './src/main/migu/materials';
    export { recordMiguUploadHistory } from './src/core/migu-publication-history';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(mod, mod.exports,
  createRequire(import.meta.url), path.join(import.meta.dirname, "../build"));
const { Repository, listMiguTemplates, saveMiguTemplate, deleteMiguTemplate, resolveMiguPublishScope,
  freezePlanWorkflow, refreshPlanArtist, setDownloadDirectory, MiguPublication, scanMiguMaterials, recordMiguUploadHistory } = mod.exports;

test("Migu prioritizes same-stem covers and can still match unambiguous older covers", async t => {
  const { downloads } = fixture(t);
  for (const name of ["第一首.wav", "第一首.txt", "第一首.jpg", "第一首-封面.jpg",
    "旧歌.wav", "旧歌.txt", "旧歌-封面.jpg", "另一首.wav", "另一首.txt", "另一首-封面.wav", "另一首-封面.jpg"])
    fs.writeFileSync(path.join(downloads, name), name);
  const result = await scanMiguMaterials([downloads], new Map(), 10);
  assert.deepEqual(Object.fromEntries(result.songs.map(song => [song.title, path.basename(song.cover.file)])),
    { 第一首: "第一首.jpg", 旧歌: "旧歌-封面.jpg" });
});

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-migu-")));
  const downloads = path.join(root, "downloads"), stateDirectory = path.join(root, "migu");
  fs.mkdirSync(downloads);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const accountId = randomUUID(), secondAccountId = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "migu", name: "咪咕账号" });
  repo.save("accounts", { id: secondAccountId, provider: "migu", name: "其他账号" });
  repo.save("promptTemplates", { id: promptTemplateId, revision: 1, name: "咪咕提示词", content: "根据曲风创作" });
  setDownloadDirectory(repo, { root: downloads, expectedRevision: 0 });
  const values = { accountId, name: "深夜模板", promptTemplateId, language: "中文", instrumental: false,
    genres: ["流行", "国风"], copyrightScope: "全球", copyrightProofPath: null, creatorDeclaration: "AI工具原创生成",
    aName: "首版", bName: "另版" };
  const template = saveMiguTemplate(repo, values);
  const selection = { accountId, templateId: template.id };
  const templateDir = path.join(downloads, "咪咕音乐", "咪咕账号", "深夜模板");
  function writeSong(directory, title, { lyrics = true, cover = true } = {}) {
    fs.mkdirSync(directory, { recursive: true });
    const audioPath = path.join(directory, title + ".wav");
    const lyricsPath = path.join(directory, title + ".txt");
    const coverPath = path.join(directory, title + ".jpg");
    fs.writeFileSync(audioPath, "audio " + title);
    if (lyrics) fs.writeFileSync(lyricsPath, "[Verse | 弱]\n测试歌词～");
    if (cover) fs.writeFileSync(coverPath, "cover " + title);
    return { audioPath, lyricsPath, coverPath };
  }
  const service = (openPortal, protectedDirectory) => new MiguPublication({
    stateDirectory, openPortal, protectedDirectory,
    recordUploadHistory: async receipt => recordMiguUploadHistory(repo, receipt),
    resolveScope: async (scope, configuredDirectory) =>
      resolveMiguPublishScope(repo, scope, configuredDirectory),
  });
  return { repo, downloads, values, template, selection, templateDir, secondAccountId, writeSong, service };
}

async function finished(service, accountId) {
  for (let i = 0; i < 150; i++) {
    const status = await service.status(accountId);
    if (status && status.state !== "running") return status;
    await delay(20);
  }
  throw Error("test run did not finish");
}

test("Migu templates are scoped to their accounts and reject a stale edit", t => {
  const f = fixture(t);
  const replacement = saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id,
    expectedRevision: f.template.revision, copyrightScope: "中国大陆" });
  assert.deepEqual(listMiguTemplates(f.repo, f.selection), [replacement]);
  assert.deepEqual(listMiguTemplates(f.repo, { accountId: f.secondAccountId }), []);
  assert.throws(() => resolveMiguPublishScope(f.repo, { ...f.selection, accountId: f.secondAccountId }), /MIGU_TEMPLATE_REQUIRED/);
  assert.throws(() => saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id,
    expectedRevision: f.template.revision }), /REVISION_CONFLICT/);
  deleteMiguTemplate(f.repo, { ...f.selection, expectedRevision: replacement.revision });
  assert.deepEqual(listMiguTemplates(f.repo, f.selection), []);
});

test("legacy Migu templates default to the unified agreement and keep archived proof paths on edits", t => {
  const f = fixture(t);
  const archivalProof = path.join(f.downloads, "历史版权文件.pdf");
  const { copyrightProofMode, batchLimit, ...stored } = f.template;
  const id = "migu-templates:" + f.selection.accountId;
  assert.equal(batchLimit, 10);
  f.repo.save("settings", { id, value: [{ ...stored, copyrightProofPath: archivalProof }] });
  assert.equal(listMiguTemplates(f.repo, f.selection)[0].copyrightProofMode, "统一发布协议");
  assert.equal(listMiguTemplates(f.repo, f.selection)[0].batchLimit, 10);

  const { copyrightProofPath, ...fields } = f.values;
  const edited = saveMiguTemplate(f.repo, { ...fields, templateId: f.template.id, expectedRevision: f.template.revision,
    copyrightProofMode: "统一发布协议" });
  assert.equal(edited.copyrightProofPath, archivalProof);
  assert.equal(edited.copyrightProofMode, "统一发布协议");
  assert.equal(Object.hasOwn(f.repo.maybe("settings", id).value[0], "copyrightProofMode"), false);
  const cleared = saveMiguTemplate(f.repo, { ...fields, templateId: f.template.id, expectedRevision: edited.revision,
    copyrightProofPath: null });
  assert.equal(cleared.copyrightProofPath, null);
  assert.equal(cleared.copyrightProofMode, "统一发布协议");
});

test("a missing archived copyright proof cannot block a Migu batch or reach the portal", async t => {
  const f = fixture(t);
  const absentProof = path.join(f.downloads, "已迁移的版权文件.pdf");
  saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id, expectedRevision: f.template.revision,
    copyrightProofPath: absentProof });
  f.writeSong(path.join(f.templateDir, "首版"), "隔离歌曲");
  const service = f.service(async ({ songs, template, onStep }) => {
    assert.equal(Object.hasOwn(template, "copyrightProofPath"), false);
    assert.equal(template.copyrightProofMode, "统一发布协议");
    await onStep("submitting");
    return { publishedTitles: songs.map(song => song.title), failedTitles: [] };
  });
  const { batchKey } = await service.preview(f.selection);
  await service.start({ ...f.selection, batchKey });
  const result = await finished(service, f.selection.accountId);
  assert.equal(result.state, "completed");
  assert.deepEqual(result.publishedTitles, ["隔离歌曲"]);
  assert.equal(result.removedFiles, 3);
  assert.equal(fs.existsSync(absentProof), false);
});

test("a generation plan obtains its song type and prompt from its current Migu template", t => {
  const f = fixture(t);
  const artistId = randomUUID(), creativeAccount = randomUUID(), artistPrompt = randomUUID();
  f.repo.save("accounts", { id: creativeAccount, provider: "fanqie", name: "创作账号" });
  f.repo.save("promptTemplates", { id: artistPrompt, revision: 1, name: "艺人默认词" });
  f.repo.save("accountLocalArtists", { id: artistId, revision: 1, accountId: creativeAccount, name: "创作艺人",
    defaults: { voice: "female", language: "中文" }, promptTemplateId: artistPrompt,
    profile: { singer: "创作艺人", lyricist: "词作者", composer: "曲作者", contractMode: "exclusive" } });
  const options = { id: randomUUID(), artistId, material: { source: "workflow" }, routing: {},
    outputs: { lyrics: true, cover: true, music: true },
    workflow: { accountId: creativeAccount, graph: { nodes: ["lyrics", "creation"], edges: [{ from: "lyrics", to: "creation" }] },
      downloadTarget: { platform: "migu", ...f.selection } } };
  const frozen = freezePlanWorkflow(f.repo, options);
  assert.equal(frozen.workflowSnapshot.template.name, "咪咕提示词");
  assert.equal(frozen.workflowSnapshot.downloadTemplateName, "深夜模板");
  const legacy = { ...frozen, workflow: { ...frozen.workflow, platform: "migu" } };
  assert.equal(refreshPlanArtist(f.repo, legacy).artistId, artistId);
  assert.throws(() => freezePlanWorkflow(f.repo, legacy), /MIGU_ACCOUNT_REQUIRED/);
  const selectedPlatform = freezePlanWorkflow(f.repo, { ...options, workflow: {
    ...options.workflow, platform: "migu", accountId: f.selection.accountId,
  } });
  assert.equal(selectedPlatform.workflow.platform, "migu");
  assert.equal(selectedPlatform.workflow.accountId, f.selection.accountId);
  assert.equal(selectedPlatform.artistId, "");
  assert.equal(selectedPlatform.artistSnapshot, undefined);
  assert.equal(selectedPlatform.workflowSnapshot.template.name, "咪咕提示词");
  const updatedPrompt = randomUUID();
  f.repo.save("promptTemplates", { id: updatedPrompt, revision: 1, name: "纯音乐提示词" });
  saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id, expectedRevision: f.template.revision,
    promptTemplateId: updatedPrompt, language: "日语", instrumental: true });
  const current = refreshPlanArtist(f.repo, frozen);
  assert.equal(current.songType, "instrumental");
  assert.equal(current.outputs.lyrics, false);
  assert.equal(current.artistSnapshot.defaults.voice, "instrumental");
  assert.equal(current.artistSnapshot.defaults.language, "日语");
  assert.equal(current.workflowSnapshot.template.name, "纯音乐提示词");
});

test("a pasted Migu directory is validated and bound to the preview and publish request", async t => {
  const f = fixture(t);
  const chosen = path.join(f.downloads, "我粘贴的 歌曲目录");
  const other = path.join(f.downloads, "另一目录");
  const protectedDirectory = path.join(f.downloads, "应用目录");
  f.writeSong(chosen, "自选歌曲");
  f.writeSong(other, "另一首歌");
  f.writeSong(protectedDirectory, "禁止扫描");
  f.writeSong(path.join(f.templateDir, f.template.aName), "模板歌曲");
  const uploaded = [];
  const service = f.service(async job => {
    uploaded.push(...job.songs.map(song => song.audioPath));
    job.verifyLogin("同一账号");
    await job.onStep("submitting");
    return { publishedTitles: job.songs.map(song => song.title), failedTitles: [] };
  }, protectedDirectory);

  assert.deepEqual((await service.preview(f.selection)).songs, ["模板歌曲"]);
  assert.deepEqual((await service.preview({ ...f.selection, directory: f.templateDir })).songs, ["模板歌曲"]);
  const preview = await service.preview({ ...f.selection, directory: chosen });
  assert.equal(preview.path, chosen);
  assert.deepEqual(preview.songs, ["自选歌曲"]);
  for (const directory of ["相对目录", "//example.invalid/share", "\\\\?\\C:\\Windows", protectedDirectory, path.join(chosen, "自选歌曲.wav")]) {
    await assert.rejects(service.preview({ ...f.selection, directory }), /MIGU_PATH_INVALID/);
  }
  await assert.rejects(service.start({ ...f.selection, directory: other, batchKey: preview.batchKey }), /MIGU_BATCH_CHANGED/);
  assert.deepEqual(uploaded, []);
  await service.preview({ ...f.selection, directory: other });
  await service.start({ ...f.selection, directory: chosen, batchKey: preview.batchKey });
  const result = await finished(service, f.selection.accountId);
  assert.equal(result.state, "completed", result.message);
  assert.deepEqual(uploaded, [path.join(chosen, "自选歌曲.wav")]);
  assert(fs.existsSync(path.join(other, "另一首歌.wav")));
});

test("a preview selects at most ten complete songs from the selected template's A/B folders", async t => {
  const f = fixture(t);
  for (let i = 1; i <= 12; i++) f.writeSong(path.join(f.templateDir, i % 2 ? "首版" : "另版"), "歌曲" + i);
  f.writeSong(path.join(f.templateDir, "首版"), "缺封面", { cover: false });
  f.writeSong(path.join(f.downloads, "咪咕音乐", "其他账号", "深夜模板", "首版"), "其他账号歌曲");
  f.writeSong(path.join(f.downloads, "番茄音乐", "咪咕账号", "首版"), "其他平台歌曲");
  const preview = await f.service(() => assert.fail("preview opened the portal")).preview(f.selection);
  assert.equal(preview.path, f.templateDir);
  assert.ok(preview.batchKey);
  assert.equal(preview.songs.length, 10);
  assert.ok(preview.songs.every(title => /^歌曲\d+$/u.test(title)));
  assert.equal(preview.skipped, 1);
});

test("the preview selects only one copy of the same recording even when its titles differ", async t => {
  const f = fixture(t);
  const first = f.writeSong(path.join(f.templateDir, "首版"), "同录音一");
  const second = f.writeSong(path.join(f.templateDir, "另版"), "同录音二");
  fs.copyFileSync(first.audioPath, second.audioPath);
  const service = f.service(() => assert.fail("preview opened the portal"));
  const { songs, skipped } = await service.preview(f.selection);
  assert.equal(songs.length, 1);
  assert.equal(skipped, 1);
});

test("a Migu template sets the default and a manual batch is bound to its selected limit", async t => {
  const f = fixture(t);
  for (const batchLimit of [0, 11, 2.5]) {
    assert.throws(() => saveMiguTemplate(f.repo, { ...f.values, batchLimit }));
  }
  const template = saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id,
    expectedRevision: f.template.revision, batchLimit: 2 });
  assert.equal(listMiguTemplates(f.repo, f.selection)[0].batchLimit, 2);
  assert.equal(Object.hasOwn(f.repo.maybe("settings", `migu-templates:${f.selection.accountId}`).value[0], "batchLimit"), false);
  const updated = saveMiguTemplate(f.repo, { ...f.values, templateId: template.id, expectedRevision: template.revision });
  assert.equal(updated.batchLimit, 2);
  const sources = [1, 2, 3].map(index => f.writeSong(path.join(f.templateDir, "首版"), `歌曲${index}`));
  const service = f.service(async ({ songs, onStep }) => {
    assert.deepEqual(songs.map(song => song.title), ["歌曲1"]);
    await onStep("submitting");
    return { publishedTitles: ["歌曲1"], failedTitles: [] };
  });
  assert.deepEqual((await service.preview(f.selection)).songs, ["歌曲1", "歌曲2"]);
  for (const batchLimit of [0, 11, 2.5]) await assert.rejects(service.preview({ ...f.selection, batchLimit }));
  const three = await service.preview({ ...f.selection, batchLimit: 3 });
  await assert.rejects(service.start({ ...f.selection, batchLimit: 4, batchKey: three.batchKey }), /MIGU_BATCH_CHANGED/);
  const one = await service.preview({ ...f.selection, batchLimit: 1 });
  await service.start({ ...f.selection, batchLimit: 1, batchKey: one.batchKey });
  assert.equal((await finished(service, f.selection.accountId)).state, "completed");
  assert.ok(sources.slice(1).every(source => Object.values(source).every(file => fs.existsSync(file))));
  assert.equal(listMiguTemplates(f.repo, f.selection)[0].batchLimit, 2);
});

test("a confirmed published song and confirmed rejected song are both cleaned without touching other files", async t => {
  const f = fixture(t);
  const accepted = f.writeSong(path.join(f.templateDir, "首版"), "接收");
  const rejected = f.writeSong(path.join(f.templateDir, "另版"), "拒绝");
  const unrelated = f.writeSong(path.join(f.templateDir, "其他"), "陌生文件");
  const service = f.service(async ({ songs, onStep }) => {
    assert.deepEqual(songs.map(song => song.title).sort(), ["接收", "拒绝"].sort());
    await onStep("submitting");
    return { publishedTitles: ["接收"], failedTitles: ["拒绝"] };
  });
  const { batchKey } = await service.preview(f.selection);
  await service.start({ ...f.selection, batchKey });
  const result = await finished(service, f.selection.accountId);
  assert.equal(result.state, "partial_failed");
  assert.deepEqual(result.failedTitles, ["拒绝"]);
  assert.equal(result.removedFiles, 6);
  assert.ok([...Object.values(accepted), ...Object.values(rejected)].every(file => !fs.existsSync(file)));
  assert.ok(Object.values(unrelated).every(file => fs.existsSync(file)));
  const history = () => f.repo.settingsByPrefix("migu-upload-history:").map(({ value }) => value.titles);
  assert.deepEqual(history(), [["接收"]]);
  f.writeSong(path.dirname(accepted.audioPath), "接收");
  f.writeSong(path.dirname(rejected.audioPath), "拒绝");
  const reopened = await f.service(() => assert.fail("preview opened the portal")).preview(f.selection);
  assert.equal(reopened.blocked, 1);
  assert.deepEqual(reopened.songs, ["拒绝"]);
  const retry = f.service(async ({ onStep }) => {
    await onStep("submitting");
    return { publishedTitles: ["拒绝"], failedTitles: [] };
  });
  await retry.start({ ...f.selection, batchKey: reopened.batchKey });
  assert.equal((await finished(retry, f.selection.accountId)).state, "completed");
  assert.deepEqual(history(), [["接收"], ["拒绝"]]);
});

test("an unresolved submission keeps source files and blocks resubmission after reopening", async t => {
  const f = fixture(t);
  const source = f.writeSong(path.join(f.templateDir, "首版"), "结果不明");
  const first = f.service(async ({ onStep }) => {
    await onStep("submitting");
    throw Error("MIGU_OUTCOME_UNKNOWN");
  });
  const { batchKey } = await first.preview(f.selection);
  await first.start({ ...f.selection, batchKey });
  assert.equal((await finished(first, f.selection.accountId)).state, "failed");
  const files = Object.values(source).map(file => {
    const renamed = path.join(path.dirname(file), "改名后" + path.extname(file));
    fs.renameSync(file, renamed);
    return renamed;
  });
  const reopened = f.service(() => assert.fail("the same song could be submitted again"));
  const preview = await reopened.preview(f.selection);
  assert.equal(preview.batchKey, null);
  assert.equal(preview.blocked, 1);
  assert.ok(files.every(file => fs.existsSync(file)));
});

test("a changed creator identity is rejected before the first portal mutation", async t => {
  const f = fixture(t);
  const source = f.writeSong(path.join(f.templateDir, "首版"), "需保留的歌曲");
  const service = f.service(async ({ verifyLogin }) => {
    verifyLogin("creator:10000122222");
    assert.fail("a different creator logged into the managed profile");
  });
  service.bindLogin(f.selection.accountId, "creator:10000111111");
  const { batchKey } = await service.preview(f.selection);
  await service.start({ ...f.selection, batchKey });
  const status = await finished(service, f.selection.accountId);
  assert.match(status.message, /咪咕账号已变化/u);
  assert.ok(Object.values(source).every(file => fs.existsSync(file)));
});

test("the same official account also shares the submission guard through a different local profile", async t => {
  const f = fixture(t);
  const folder = path.join(f.templateDir, "首版");
  const source = f.writeSong(folder, "首发录音");
  const secondTemplate = saveMiguTemplate(f.repo, { ...f.values, accountId: f.secondAccountId });
  const other = { accountId: f.secondAccountId, templateId: secondTemplate.id };
  const duplicate = f.writeSong(path.join(f.downloads, "咪咕音乐", "其他账号", "深夜模板", "首版"), "另一标题");
  fs.copyFileSync(source.audioPath, duplicate.audioPath);
  const first = f.service(async ({ verifyLogin, onStep }) => {
    verifyLogin("creator:10000111111");
    await onStep("submitting");
    return { publishedTitles: ["首发录音"], failedTitles: [] };
  });
  const { batchKey } = await first.preview(f.selection);
  await first.start({ ...f.selection, batchKey });
  assert.equal((await finished(first, f.selection.accountId)).state, "completed");
  const second = f.service(async ({ verifyLogin }) => {
    verifyLogin("creator:10000111111");
    assert.fail("duplicate recording reached the second profile's portal");
  });
  const after = await second.preview(other);
  await second.start({ ...other, batchKey: after.batchKey });
  assert.match((await finished(second, other.accountId)).message, /已提交或待核对的音频/u);
  assert.ok(fs.existsSync(duplicate.audioPath));
});

test("replacing lyrics after the audio stage prevents attaching the changed text", async t => {
  const f = fixture(t);
  const source = f.writeSong(path.join(f.templateDir, "首版"), "原始歌词");
  const service = f.service(async ({ onStep, beforeFileUpload }) => {
    await onStep("uploading-audio");
    fs.appendFileSync(source.lyricsPath, "修改过的文本");
    beforeFileUpload([source.lyricsPath]);
    assert.fail("changed lyrics reached the attachment control");
  });
  const { batchKey } = await service.preview(f.selection);
  await service.start({ ...f.selection, batchKey });
  const status = await finished(service, f.selection.accountId);
  assert.match(status.message, /本批歌曲、材料、模板或上传上限已变化/u);
  assert.ok(Object.values(source).every(file => fs.existsSync(file)));
});

test("changing a material after preview invalidates the batch before opening the browser", async t => {
  const f = fixture(t);
  const source = f.writeSong(path.join(f.templateDir, "首版"), "更换封面");
  const service = f.service(() => assert.fail("changed file reached the portal"));
  const { batchKey } = await service.preview(f.selection);
  fs.appendFileSync(source.coverPath, "new cover");
  await assert.rejects(service.start({ ...f.selection, batchKey }), /MIGU_BATCH_CHANGED/);
  assert.ok(Object.values(source).every(file => fs.existsSync(file)));
});

test("a pure music template still requires the official lyric sidecar and submits the pure music language", async t => {
  const f = fixture(t);
  saveMiguTemplate(f.repo, { ...f.values, templateId: f.template.id, expectedRevision: f.template.revision, instrumental: true });
  const folder = path.join(f.templateDir, "首版");
  const incomplete = f.writeSong(folder, "缺匹配材料", { lyrics: false });
  const complete = f.writeSong(folder, "有配套材料");
  const service = f.service(async ({ template, songs, onStep }) => {
    assert.equal(template.language, "纯音乐");
    assert.deepEqual(songs.map(song => song.lyricsPath), [complete.lyricsPath]);
    await onStep("submitting");
    return { publishedTitles: ["有配套材料"], failedTitles: [] };
  });
  const preview = await service.preview(f.selection);
  assert.deepEqual(preview.songs, ["有配套材料"]);
  assert.equal(preview.missingLyrics, 1);
  await service.start({ ...f.selection, batchKey: preview.batchKey });
  assert.equal((await finished(service, f.selection.accountId)).removedFiles, 3);
  assert.ok(fs.existsSync(incomplete.audioPath));
  assert.ok(fs.existsSync(incomplete.coverPath));
});

test("cleanup of a replaced file leaves the replacement and all of that song's materials intact", async t => {
  const f = fixture(t);
  const source = f.writeSong(path.join(f.templateDir, "首版"), "更新中的作品");
  const service = f.service(async ({ onStep }) => {
    await onStep("submitting");
    fs.appendFileSync(source.coverPath, "replacement cover");
    return { publishedTitles: ["更新中的作品"], failedTitles: [] };
  });
  const { batchKey } = await service.preview(f.selection);
  await service.start({ ...f.selection, batchKey });
  const result = await finished(service, f.selection.accountId);
  assert.equal(result.removedFiles, 0);
  assert.ok(result.cleanupErrors.length);
  assert.ok(Object.values(source).every(file => fs.existsSync(file)));
  assert.equal((await service.preview(f.selection)).blocked, 1);
});
