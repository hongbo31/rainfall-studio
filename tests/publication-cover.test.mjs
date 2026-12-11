import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";
import sharp from "sharp";

const { outputFiles } = await build({
  stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), contents: `
    export { Repository } from './src/core/database';
    export { uploadPublicationCoverChunk, publicationCoverFile, verifyPublicationCover } from './src/core/publication-cover';
    export { saveMiguTemplate, listMiguTemplates } from './src/core/migu-templates';
    export { saveQishuiStudioStaticCover, setDownloadDirectory } from './src/core/download-archive';
  ` },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(mod, mod.exports,
  createRequire(import.meta.url), path.resolve(import.meta.dirname, "../build"));
const { Repository, uploadPublicationCoverChunk, publicationCoverFile, verifyPublicationCover,
  saveMiguTemplate, listMiguTemplates, saveQishuiStudioStaticCover, setDownloadDirectory } = mod.exports;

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
  const covers = await saveQishuiStudioStaticCover(studio, input);
  assert.equal(covers.length, 1);
  assert.equal((await sharp(covers[0]).metadata()).format, "jpeg");
  assert.deepEqual(await saveQishuiStudioStaticCover(studio, input), covers);
  assert.throws(() => saveMiguTemplate(repo, { ...fields, templateId: template.id, expectedRevision: template.revision,
    coverResolution: 1024 }), /PUBLICATION_COVER_RESOLUTION/u);
});

test("legacy templates keep image generation and malformed static covers are rejected", async t => {
  const { studio, repo, accountId, fields } = fixture(t);
  const template = saveMiguTemplate(repo, fields);
  assert.equal(template.generateCover, true);
  assert.equal(template.coverAssetId, null);
  assert.deepEqual(await saveQishuiStudioStaticCover(studio, { accountId: randomUUID(), requestId: randomUUID(),
    target: { platform: "migu", accountId, templateId: template.id } }), []);
  const wrongSize = await sharp({ create: { width: 512, height: 512, channels: 3, background: "red" } }).png().toBuffer();
  await assert.rejects(verifyPublicationCover(wrongSize, 1024), /PUBLICATION_COVER_RESOLUTION/u);
  await assert.rejects(verifyPublicationCover(Buffer.from("not an image"), 512), /PUBLICATION_COVER_INVALID/u);
});
