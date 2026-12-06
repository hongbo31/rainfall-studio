import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: "export { findLyricSimilarity } from './src/core/lyric-similarity';", resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { findLyricSimilarity } = compiled.exports;

test("flags a distinctive repeated line and ignores section labels and punctuation", () => {
  const match = findLyricSimilarity("[Verse 1]\n灯花落尽第三回！\n窗边落雨", [
    { title: "旧稿", lyrics: "[Verse 2]\n灯花落尽第三回\n雨还没停" },
  ]);
  assert.deepEqual(match, { referenceTitle: "旧稿", matchedLines: ["灯花落尽第三回！"] });
});

test("flags two adjacent exact lines when each line is short", () => {
  const match = findLyricSimilarity("窗边灯未灭\n风把雨声带进门", [
    { title: "旧稿", lyrics: "窗边灯未灭\n风把雨声带进门\n门外还有新雨" },
  ]);
  assert.equal(match?.referenceTitle, "旧稿");
  assert.equal(match?.matchedLines.length, 2);
});

test("does not treat short common phrases or headings as a duplicate", () => {
  assert.equal(findLyricSimilarity("[Chorus]\n你在哪里\n啦啦啦", [
    { title: "旧稿", lyrics: "[Chorus]\n你在哪里\n啦啦啦" },
  ]), undefined);
});

test("flags fully identical lyrics when they belong to a separate candidate", () => {
  const lyrics = "灯花落尽第三回\n窗沿雨声未停";
  assert.equal(findLyricSimilarity(lyrics, [{ title: "旧稿", lyrics: `灯花落尽第三回！\n窗沿雨声未停。` }])?.referenceTitle, "旧稿");
});
