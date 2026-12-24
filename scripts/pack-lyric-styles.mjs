import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const input = join(root, "output", "output");
const folders = dir => readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory())
  .map(entry => entry.name).sort();
const pairs = [];
for (const category of folders(input)) {
  for (const title of folders(join(input, category))) {
    const read = filename => new TextDecoder("utf-8", { fatal: true })
      .decode(readFileSync(join(input, category, title, filename))).trim();
    const music = read("风格描述词.txt"), analysis = read("歌词分析.txt");
    if (!music || !analysis) throw Error("风格文件为空 " + join(category, title));
    pairs.push([category, title, music, analysis]);
  }
}
if (!pairs.length) throw Error("没有风格目录");
const gzip = gzipSync(JSON.stringify(pairs), { level: 9 }).toString("base64");
writeFileSync(join(root, "src", "core", "lyric-style-pairs.json"), JSON.stringify({ gzip }) + "\n");
console.log("已打包 " + pairs.length + " 组风格资料");
