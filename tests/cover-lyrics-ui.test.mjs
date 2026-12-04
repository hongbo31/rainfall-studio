import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
test("lyric publication UI renders its initial preview controls and loading state", () => {
  const html = require("../build/cover-lyrics-ui.cjs").renderLyrics();
  for (const text of [
    "歌词发布预览",
    "导入歌词 TXT",
    "没有同步时间戳",
    "正在读取歌词",
  ])
    assert(html.includes(text), text);
  assert(!html.includes('checked=""'));
});
