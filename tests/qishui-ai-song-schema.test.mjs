import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export { qishuiStudioSchemas, QishuiStudioCheckpointSchema } from "./src/shared/qishui";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { qishuiStudioSchemas, QishuiStudioCheckpointSchema } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

const base = () => ({ accountId: randomUUID(), requestId: randomUUID(), creationMode: "inspiration",
  inspiration: "", style: "", lyrics: "", publication: { platform: "qishui" } });
const ai = () => ({ modelCategory: "music", model: "Sodance v3.0", inspiration: "创作一首歌",
  materials: { referenceImages: [], characters: [], scenes: [] } });

test("saved classic inputs default to classic writing mode", () => {
  const input = qishuiStudioSchemas["qishui.studio.start"].parse(base());
  assert.equal(input.writingMode, "classic");
});

test("AI writing accepts 50k inspiration and bounded material paths", () => {
  const parsed = qishuiStudioSchemas["qishui.studio.start"].parse({ ...base(), writingMode: "ai",
    aiSong: { ...ai(), inspiration: "字".repeat(50_000), materials: {
      referenceImages: ["D:/images/cover.png"], audio: { path: "D:/audio", range: "highlight2" },
      characters: [{ path: "D:/faces/one.png", name: "甲" }], scenes: [],
      style: { path: "D:/styles/one.png", name: "国风", description: "水墨" },
    } } });
  assert.equal(parsed.aiSong.inspiration.length, 50_000);
  assert.equal(parsed.aiSong.materials.audio.range, "highlight2");
});

test("AI writing rejects invalid model and excess materials", () => {
  const schema = qishuiStudioSchemas["qishui.studio.start"];
  assert.equal(schema.safeParse({ ...base(), writingMode: "ai", aiSong: {
    ...ai(), modelCategory: "video", model: "Sodance v3.0" } }).success, false);
  assert.equal(schema.safeParse({ ...base(), writingMode: "ai", aiSong: {
    ...ai(), materials: { ...ai().materials, referenceImages: Array(31).fill("D:/a.png") } } }).success, false);
  assert.equal(schema.safeParse({ ...base(), writingMode: "ai", aiSong: { ...ai(), inspiration: "字".repeat(50_001) } }).success, false);
});

test("AI release link is preserved in a durable Qishui checkpoint", () => {
  const checkpoint = QishuiStudioCheckpointSchema.parse({ accountId: randomUUID(), requestId: randomUUID(),
    phase: "exported", publication: { platform: "qishui" }, title: "第一首",
    candidateId: "0_123456", promptTemplateId: null, at: new Date().toISOString(),
    releaseUrl: "https://music.douyin.com/console/complete-publish?source=agent" });
  assert.match(checkpoint.releaseUrl, /complete-publish/);
});

test("publication accepts official project and conversation addresses and rejects malformed jump links", () => {
  const schema = qishuiStudioSchemas["qishui.studio.releaseConversation"];
  const input = { accountId: randomUUID(), requestId: randomUUID(), publicationAccountId: randomUUID() };
  const origin = "https://music.douyin.com";
  const conversationUrl = origin + "/studio/agent?session_id=fixture";
  const projectUrl = conversationUrl + "&locate_type=music_project&locate_payload=" +
    encodeURIComponent(JSON.stringify({ project_id: "7718520900253223720" }));
  for (const url of [conversationUrl, projectUrl])
    assert.equal(schema.parse({ ...input, conversationUrl: url }).conversationUrl, url);
  for (const url of ["歌名", conversationUrl + "&locate_type=music_project",
    projectUrl.replace(origin, "https://example.com")])
    assert.equal(schema.safeParse({ ...input, conversationUrl: url }).success, false);
});
