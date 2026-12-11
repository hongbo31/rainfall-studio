import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: 'export { QishuiFillSchema } from "./src/shared/qishui";', resolveDir: process.cwd() },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { QishuiFillSchema } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));
const base = () => ({ accountId: randomUUID(), workId: randomUUID(), variant: "A",
  performer: "歌手", lyricist: "词作者", composer: "曲作者", ai: true, aiTool: "其他" });

test("existing Qishui publisher inputs remain classic", () => {
  assert.equal(QishuiFillSchema.parse(base()).writingMode, "classic");
});

test("AI publisher requires an official console release URL", () => {
  assert.equal(QishuiFillSchema.safeParse({ ...base(), writingMode: "ai" }).success, false);
  assert.equal(QishuiFillSchema.safeParse({ ...base(), writingMode: "ai",
    publishUrl: "https://example.com/console/complete-publish?id=1" }).success, false);
  assert.equal(QishuiFillSchema.safeParse({ ...base(), writingMode: "ai",
    publishUrl: "https://music.douyin.com/console/complete-publish?id=1" }).success, true);
  assert.equal(QishuiFillSchema.safeParse({ ...base(), writingMode: "ai",
    publishUrl: "https://music.douyin.com/console/complete-publish-astra?id=1" }).success, true);
  assert.equal(QishuiFillSchema.safeParse({ ...base(), writingMode: "ai",
    publishUrl: "https://music.douyin.com/console/songs" }).success, false);
});
