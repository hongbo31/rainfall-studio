import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: "export { Repository } from './src/core/database'; export { LyricWritingService } from './src/core/lyric-writing'; export { LyricBlueprintLibrary } from './src/core/lyric-blueprints';",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, LyricWritingService, LyricBlueprintLibrary } = compiled.exports;
const now = () => new Date("2026-12-04T18:00:00Z");

function setup(t) {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const id = randomUUID();
  const template = { id, name: "测试国风", content: "随机抽取2首蓝本。格式示例：《固定示范曲》。", revision: 1 };
  repo.save("promptTemplates", template);
  const library = new LyricBlueprintLibrary(repo, now);
  return { repo, id, template, library };
}

const sourceUrl = "https://music.163.com/discover/toplist?id=5059642708";
const track = (n, title = "候选原曲" + n, artist = "原唱甲", url = "https://music.163.com/song?id=" + (n + 1)) =>
  [title, artist, url, sourceUrl, "国风热歌榜", "经核对的风格笔记"].join("\t");
const list = (count) => Array.from({ length: count }, (_, n) => track(n)).join("\n");
const selectedTitle = (use) => use.tracks[0]?.title;

test("第501首排除前500首，第502首才释放最早的曲目", t => {
  const { repo, id, template, library } = setup(t);
  assert.equal(library.import({ id, text: list(501) }).candidates, 501);
  const select = () => repo.transaction(() => library.select(id, 1));
  const first = Array.from({ length: 500 }, () => selectedTitle(select()));
  assert.equal(new Set(first).size, 500);
  repo.save("promptTemplates", { ...template, name: "国风测试改名", revision: 2 });
  const next = selectedTitle(select());
  assert.ok(next && !first.includes(next));
  assert.equal(selectedTitle(select()), first[0]);
  assert.equal(library.read(id).recent, 500);
});

test("两首按曲目滚动记入，多个引擎各使用自己的窗口", t => {
  const { repo, id, template, library } = setup(t);
  const other = randomUUID();
  repo.save("promptTemplates", { ...template, id: other });
  library.import({ id, text: list(501) });
  const order = Array.from({ length: 250 }, () => repo.transaction(() => library.select(id, 2))).flatMap(entry => entry.tracks);
  assert.equal(new Set(order.map(x => x.title)).size, 500);
  const next = repo.transaction(() => library.select(id, 2)).tracks;
  assert.equal(next.length, 2);
  assert.ok(!order.some(item => item.title === next[0].title));
  assert.equal(next[1].title, order[0].title);

  library.import({ id: other, text: track(600, order[1].title) });
  assert.equal(selectedTitle(repo.transaction(() => library.select(other, 1))), order[1].title);
  assert.equal(library.read(id).recent, 500);
  assert.equal(library.read(other).recent, 1);
});

test("重复导入合并同一原曲，候选耗尽时保留空位且不会跨引擎取曲", t => {
  const { repo, id, library } = setup(t);
  assert.equal(library.import({ id, text: track(0) + "\n" +
    track(500, "候选原曲０", "原唱 甲", "https://example.com/track/unique") + "\n" +
    track(700, "更名曲目", "另一歌手", "https://music.163.com/#/song?id=1") }).candidates, 1);
  const picked = repo.transaction(() => library.select(id, 2));
  assert.equal(picked.tracks.length, 1);
  assert.deepEqual(repo.transaction(() => library.select(id, 1)).tracks, []);
  assert.equal(library.read(id).recent, 1);
  assert.equal(library.read(id).available, 0);
  assert.equal(picked.tracks[0].observedOn, "2026-12-05");
});

function startFixture(repo, id) {
  const profileId = randomUUID(), artistId = randomUUID(), modelId = "mock-model";
  repo.save("settings", { id: "api-profile:" + profileId, kind: "text", providerId: "deepseek", label: "测试", modelId,
    revision: 1, executionEnabled: false, textPricing: {
      currency: "USD", modelId, inputMicrosPerMillionTokens: 10_000, outputMicrosPerMillionTokens: 10_000,
      source: "fixture", version: "fixture", responseModelIds: [modelId],
    } });
  repo.save("accountLocalArtists", { id: artistId, name: "原创艺人", promptTemplateId: id,
    defaults: { voice: "instrumental", language: "中文" } });
  return { id: randomUUID(), mode: "musician", artistId, profileId, profileRevision: 1,
    inspiration: "", maxRewrites: 0, consent: true };
}

test("AI作词请求先登记蓝本，再发送已选曲并继续独立拦重名", t => {
  const { repo, id, library } = setup(t);
  library.import({ id, text: track(0) + "\n" + track(1) });
  const service = new LyricWritingService(repo, now);
  const input = startFixture(repo, id);
  service.start(input);
  assert.equal(library.read(id).recent, 0);
  const request = service.claim(input.id);
  const prompt = JSON.parse(request.messages[1].content);
  assert.equal(prompt.referenceTracks.length, 2);
  assert.match(request.messages[0].content, /referenceTracks/u);
  assert.doesNotMatch(prompt.promptTemplate, /固定示范曲/u);
  assert.equal(prompt.titleAvoidance, undefined);
  const selected = service.read(input.id).blueprint;
  assert.equal(selected.tracks.length, 2);
  assert.equal(library.read(id).recent, 2);
  assert.deepEqual(service.start(input).blueprint, selected);
  assert.throws(() => service.claim(input.id), /LYRIC_STATE_NOT_READY/u);
  assert.equal(library.read(id).recent, 2);
});

test("预算失败会回滚蓝本选择，同一引擎下次和另一作词可继续", t => {
  const { repo, id, library } = setup(t);
  library.import({ id, text: track(0) });
  const service = new LyricWritingService(repo, now);
  const input = { ...startFixture(repo, id), budgetMicros: 1 };
  service.start(input);
  assert.throws(() => service.claim(input.id), /TEXT_BUDGET_INSUFFICIENT/u);
  assert.equal(library.read(id).recent, 0);
  const next = { ...input, id: randomUUID(), budgetMicros: undefined };
  service.start(next);
  assert.equal(JSON.parse(service.claim(next.id).messages[1].content).referenceTracks.length, 1);
  const exhausted = { ...next, id: randomUUID() };
  service.start(exhausted);
  const request = service.claim(exhausted.id);
  assert.deepEqual(JSON.parse(request.messages[1].content).referenceTracks, []);
  assert.match(request.messages[0].content, /为空时跳过模板中的选曲、检索、提炼、分析/u);
  assert.equal(library.read(id).recent, 1);
});

test("公开榜累计真实候选，部分来源失败后保留已选记录", async t => {
  const { repo, id, template, library } = setup(t);
  const extra = "https://music.163.com/discover/toplist?id=71385702";
  library.save({ id, count: 2, sources: [sourceUrl, extra] });
  const snapshotTrack = (n, source) => ({
    title: "榜单曲目" + n, artist: "原唱甲", trackUrl: "https://music.163.com/song?id=" + n,
    sourceUrl: source, sourceName: "国风榜", observedOn: "2026-12-05", rank: n,
  });
  const first = await library.sync(id, async source => {
    if (source === extra) throw Error("LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED");
    return [snapshotTrack(12, source), snapshotTrack(34, source)];
  });
  assert.equal(first.candidates, 2);
  assert.equal(first.failedSources, 1);
  repo.transaction(() => library.select(id, 1));

  const next = await library.sync(id, async source =>
    source === extra ? [snapshotTrack(34, source), snapshotTrack(56, source)] : [snapshotTrack(56, source)]);
  assert.equal(next.candidates, 3);
  assert.equal(next.available, 2);
  assert.equal(next.recent, 1);
  assert.equal(next.failedSources, undefined);

  await assert.rejects(library.sync(id, async () => { throw Error("LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED"); }),
    /LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED/u);
  assert.equal(library.read(id).candidates, 3);
  library.save({ id, count: 2, sources: [extra] });
  assert.equal(library.read(id).candidates, 2);
  assert.equal(library.read(id).recent, 1);
  repo.save("promptTemplates", { ...template, name: "新的提示词名称", revision: 2 });
  assert.equal(library.read(id).candidates, 2);
});

test("默认榜单同步后，模板改名仍可继续使用积累的榜单曲目", async t => {
  const { repo, id, template, library } = setup(t);
  assert.deepEqual(library.read(id).sources, [sourceUrl]);
  await library.sync(id, async source => [{
    title: "国风榜单曲目", artist: "原唱甲", trackUrl: "https://music.163.com/song?id=135",
    sourceUrl: source, sourceName: "国风榜", observedOn: "2026-12-05",
  }]);
  repo.save("promptTemplates", { ...template, name: "改名后的引擎", revision: 2 });
  assert.equal(library.read(id).available, 1);
});

test("榜单同步期间修改来源，旧请求的响应不会写入曲库", async t => {
  const { id, library } = setup(t);
  const response = Promise.withResolvers();
  const sync = library.sync(id, () => response.promise);
  library.save({ id, count: 1, sources: [] });
  response.resolve([{
    title: "旧来源曲目", artist: "原唱甲", trackUrl: "https://music.163.com/song?id=135",
    sourceUrl, sourceName: "国风榜", observedOn: "2026-12-05",
  }]);
  await assert.rejects(sync, /LYRIC_BLUEPRINT_CONFIG_CHANGED/u);
  library.save({ id, count: 1, sources: [sourceUrl] });
  assert.equal(library.read(id).candidates, 0);
});

test("支持带引号的 CSV 和 UTF-8 BOM，导入错误保持曲库原样", t => {
  const { id, library } = setup(t);
  const csv = '\uFEFF歌名,歌手,歌曲链接,来源链接,来源名称,风格笔记\r\n' +
    '"一个,带逗号的题名",原唱甲,https://music.163.com/song?id=29,' + sourceUrl + ',"榜单,甲","风格""甲"""';
  assert.equal(library.import({ id, text: csv }).candidates, 1);
  assert.throws(() => library.import({ id, text: track(8) + "\n无效行" }), /LYRIC_BLUEPRINT_IMPORT_INVALID/u);
  assert.equal(library.read(id).candidates, 1);
});

test("同曲跨来源合并后，已见链接和旧歌名作为别名继续参与查重", t => {
  const { repo, id, library } = setup(t);
  const alternateUrl = "https://example.com/song/1";
  library.import({ id, text: track(0) + "\n" + track(1, "候选原曲0", "原唱甲", alternateUrl) });
  assert.equal(library.read(id).candidates, 1);
  library.import({ id, text: track(2, "候选原曲现场版", "原唱甲", alternateUrl) + "\n" +
    track(3, "候选原曲现场版", "原唱甲", "https://example.com/song/2") });
  assert.equal(library.read(id).candidates, 1);
  assert.equal(repo.transaction(() => library.select(id, 2)).tracks.length, 1);
});

test("新增同曲证据可合并已登记的两条来源并保留两次选用顺序", t => {
  const { repo, id, library } = setup(t);
  const alternateUrl = "https://example.com/song/1";
  library.import({ id, text: track(0) + "\n" + track(1, "当时用的别名", "原唱甲", alternateUrl) });
  const original = repo.transaction(() => library.select(id, 2));
  assert.equal(original.tracks.length, 2);
  // This source now reports the same title and artist as the first platform.
  assert.equal(library.import({ id, text: track(1, "候选原曲0", "原唱甲", alternateUrl) }).candidates, 1);
  assert.equal(library.read(id).recent, 2);
  assert.equal(library.read(id).available, 0);
  assert.deepEqual(repo.transaction(() => library.select(id, 1)).tracks, []);
});

test("自动模式尊重不参考歌曲的模板，保留非歌曲创作约束", t => {
  const { repo, id, template, library } = setup(t);
  repo.save("promptTemplates", { ...template, content: "不得参考歌曲，所有意象只取自《诗经》。" });
  library.import({ id, text: track(0) });
  const service = new LyricWritingService(repo, now);
  const input = startFixture(repo, id);
  service.start(input);
  const brief = JSON.parse(service.claim(input.id).messages[1].content);
  assert.equal(brief.referenceTracks, undefined);
  assert.match(brief.promptTemplate, /《诗经》/u);
  assert.equal(library.read(id).recent, 0);
});

test("识别 Markdown 蓝本数量并移除曲名范例，保留原有意象指令和黑名单", t => {
  const { repo, id, template, library } = setup(t);
  repo.save("promptTemplates", { ...template, content: [
    "随机抽取 **2** 首蓝本。",
    "### 风格描述示例（以《固定甲》与《固定乙》为蓝本时）",
    "蓝本：《固定甲》（某人） + 《固定乙》（某人）。",
    "参考歌曲：《样曲》，固定副歌原样保留《潮水回到桥下》。",
    "DJ慢摇男性歌手的女声采样必须保留。",
    "| 蓝本歌曲 | 主题 |",
    "| 《表格固定曲》 | 温柔 |",
    "所有意象只取自《诗经》。",
    "永久黑名单：《固定禁用曲》及其所有版本。",
  ].join("\n") });
  library.import({ id, text: [track(0, "固定禁用曲"), track(1, "固定禁用曲DJ版"), track(2), track(3)].join("\n") });
  assert.equal(library.read(id).effectiveCount, 2);
  assert.equal(library.read(id).available, 2);
  const service = new LyricWritingService(repo, now);
  const input = startFixture(repo, id);
  service.start(input);
  const brief = JSON.parse(service.claim(input.id).messages[1].content);
  assert.equal(brief.referenceTracks.length, 2);
  assert.ok(brief.referenceTracks.every(track => !track.title.includes("固定禁用曲")));
  assert.match(brief.promptTemplate, /《诗经》/u);
  assert.match(brief.promptTemplate, /固定副歌原样保留《潮水回到桥下》/u);
  assert.match(brief.promptTemplate, /DJ慢摇男性歌手的女声采样必须保留/u);
  assert.match(brief.promptTemplate, /《固定禁用曲》/u);
  assert.doesNotMatch(brief.promptTemplate, /固定甲|固定乙|表格固定曲/u);
});
