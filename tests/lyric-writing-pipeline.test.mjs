import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: [
    "export { Repository } from './src/core/database';",
    "export { LyricWritingService } from './src/core/lyric-writing';",
    "export { readLyricGeneration } from './src/core/lyric-pipeline';",
    "export { workflowLyricComposition } from './src/shared/plan-workflow-fields';",
    "export { LyricReferenceHistory } from './src/core/lyric-reference-history';",
  ].join("\n"), resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, LyricWritingService, LyricReferenceHistory, readLyricGeneration, workflowLyricComposition } = compiled.exports;
const style = "中阮、骨笛 | 慢板叙事";
const referenceHeading = "借鉴蓝本需要排除的歌名：";
const titleHeading = "需要排除的歌名：";
const initial = "  [Verse 1 | 慢板 · 中阮]\n\n箱底压着一件红~\n> 你走那年‿\n（收声）\n";
const optimized = " [Pre-Chorus | 中阮]\r\n箱底还压着那件红~\r\n\r\n[Interlude · 骨笛独奏]\r\n> 旧针脚仍在‿\r\n（收声）\r\n";

function setup(t, template = "真实完整引擎\n请参考一首真实歌曲。\n保留 [Verse | 编曲] 的结构。") {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const profileId = randomUUID(), artistId = randomUUID(), templateId = randomUUID();
  repo.save("settings", {
    id: "api-profile:" + profileId, kind: "text", providerId: "deepseek", label: "隔离文本 API",
    modelId: "mock-model", revision: 1, executionEnabled: false,
    textPricing: { currency: "USD", modelId: "mock-model", inputMicrosPerMillionTokens: 1_000_000,
      outputMicrosPerMillionTokens: 1_000_000, source: "fixture", version: "1", responseModelIds: ["mock-model"] },
  });
  repo.save("promptTemplates", { id: templateId, name: "隔离模板", revision: 1, content: template });
  repo.save("accountLocalArtists", { id: artistId, name: "隔离艺人", revision: 1, promptTemplateId: templateId,
    defaults: { language: "中文", genre: "民谣" } });
  const clock = () => new Date("2026-12-08T00:00:00Z");
  const service = new LyricWritingService(repo, clock);
  const history = new LyricReferenceHistory(repo);
  const input = (overrides = {}) => ({ id: randomUUID(), profileId, profileRevision: 1, artistId,
    mode: "musician", inspiration: "重逢", consent: true, ...overrides });
  function record(request, output, overrides = {}, target = service) {
    return target.record({ id: request.jobId, operationId: request.operationId, result: {
      operationId: request.operationId, providerId: request.providerId, requestedModelId: request.modelId,
      providerRequestId: "mock-receipt", providerModel: request.modelId, finishReason: "stop", httpStatus: 200,
      usage: { promptTokens: 20, completionTokens: 30, cachedTokens: 0 }, content: JSON.stringify(output),
      status: "complete", reason: null, ...overrides,
    } });
  }
  return { repo, template, artistId, engine: "template:" + templateId, history, input, service, record, clock };
}

function exclusions(request, heading) {
  const line = request.messages[1].content.split("\n").find(value => value.startsWith(heading));
  assert.ok(line, "请求必须有排除列表");
  return JSON.parse(line.slice(heading.length));
}

test("人声统一经过初稿、优化评分、命名，分数低也只评审一次，符号和空行原样保留", t => {
  const f = setup(t);
  f.history.accept(f.engine, randomUUID(), ["先前蓝本"]);
  const input = f.input({ targetScore: 99, maxRewrites: 10 });
  f.service.start(input);
  const generate = f.service.claim(input.id);
  assert.equal(generate.phase, "generate");
  assert.ok(generate.messages[0].content.includes("所有不应被唱出的内容都必须用半角方括号 [] 完整包住"));
  assert.ok(generate.messages[0].content.includes("[间奏：古琴独奏]"));
  assert.ok(generate.messages[1].content.startsWith(f.template + "\n\n"));
  assert.deepEqual(exclusions(generate, referenceHeading), ["先前蓝本"]);
  const draft = f.record(generate, { style, lyrics: initial, language: "中文", referenceTitles: ["原曲甲"], title: "旧一次取名应忽略" });
  assert.deepEqual(draft.referenceTitles, ["原曲甲"]);
  assert.equal(draft.draft.lyrics, initial);
  assert.equal(draft.versions.length, 0);
  const review = f.service.claim(input.id);
  assert.equal(review.phase, "score");
  assert.ok(review.messages[0].content.includes("所有不应被唱出的内容都必须用半角方括号 [] 完整包住"));
  assert.ok(review.messages[0].content.includes("提交前检查并补齐遗漏的方括号"));
  assert.ok(review.messages[1].content.includes("[歌词]\n" + initial));
  const reviewed = f.record(review, { analysis: "保留段落，精简第一句。", lyrics: optimized, score: 67 });
  assert.equal(reviewed.phase, "title");
  assert.equal(reviewed.draft.review.score, 67);
  const naming = f.service.claim(input.id);
  assert.equal(naming.phase, "title");
  assert.ok(naming.messages[1].content.includes("[优化后的歌词]\n" + optimized));
  assert.ok(exclusions(naming, titleHeading).includes("原曲甲"));
  const done = f.record(naming, { title: "〈旧衣 柔光〉", alternateTitle: "针脚~仍亮" });
  assert.equal(done.state, "complete");
  assert.deepEqual(done.versions.map(({ title, alternateTitle, style, lyrics }) =>
    ({ title, alternateTitle, style, lyrics })), [{ title: "旧衣柔光", alternateTitle: "针脚仍亮", style, lyrics: optimized }]);
  assert.equal(done.draft.review.analysis, "保留段落，精简第一句。");
  assert.equal(done.requestLogs.length, 3);
  assert.deepEqual(f.history.recent(f.engine), ["先前蓝本", "原曲甲"]);
});

test("作词格式不完整最多重试三次，第四次合格后才生成两个歌名", t => {
  const f = setup(t, "无需参考任何蓝本。");
  const input = f.input();
  f.service.start(input);
  const replies = [{ 歌词: initial }, { 风格描述: null }, { 风格描述: " " }];
  const operations = [];
  for (const [index, reply] of replies.entries()) {
    const request = f.service.claim(input.id);
    operations.push(request.operationId);
    const waiting = f.record(request, reply);
    assert.equal(waiting.state, "ready");
    assert.equal(waiting.textIssue?.reason, "LYRIC_FORMAT_STYLE_REQUIRED");
    assert.equal(waiting.textIssue?.retries, index);
    assert.equal(waiting.phase, "generate");
    assert.deepEqual(waiting.versions, []);
    assert.equal(waiting.requestLogs.at(-1).reason, "LYRIC_FORMAT_STYLE_REQUIRED");
  }
  const restored = new LyricWritingService(f.repo, f.clock);
  const fourth = restored.claim(input.id);
  operations.push(fourth.operationId);
  assert.equal(new Set(operations).size, 4);
  assert.match(fourth.messages[1].content, /缺少有效的风格描述[\s\S]*最外层直接填写 "style"/u);
  const accepted = f.record(fourth, { 风格描述: style }, {}, restored);
  assert.equal(accepted.phase, "score");
  assert.equal(accepted.draft.lyrics, initial);
  assert.equal(f.record(restored.claim(input.id), { analysis: "保留", lyrics: optimized, score: 95 }, {}, restored).phase, "title");
  const incomplete = f.record(restored.claim(input.id), { 歌名1: "骨笛过山" }, {}, restored);
  assert.equal(incomplete.phase, "title");
  assert.deepEqual(incomplete.versions, []);
  const done = f.record(restored.claim(input.id), { 歌名2: "临窗系线" }, {}, restored);
  assert.equal(done.state, "complete");
  assert.deepEqual(done.versions.map(({ title, alternateTitle, style, lyrics }) => ({ title, alternateTitle, style, lyrics })),
    [{ title: "骨笛过山", alternateTitle: "临窗系线", style, lyrics: optimized }]);
});

test("故事引擎的五段报告可以回收风格和歌词，再使用原有评分和取名流程", t => {
  const template = "## 完整输出模板\n必须输出本次生成报告、风格描述、歌词与排练谱、Suno Prompt、文学校验报告。";
  const f = setup(t, template);
  const input = f.input();
  f.service.start(input);
  const generate = f.service.claim(input.id);
  assert.match(generate.messages[0].content, /本系统消息规定返回格式/u);
  assert.ok(generate.messages[1].content.startsWith(template));
  assert.match(generate.messages[1].content, /本次回传格式[\s\S]*最外层直接填写 "style"/u);
  const report = [
    "========", "【本次生成报告】", "========", "简短叙事摘要",
    "========", "【风格描述】", "========", style,
    "========", "【歌词与排练谱】", "========", initial.trim(),
    "========", "【Suno Prompt 技法指令追加版】", "========", "报告中的说明",
    "========", "【文学校验报告】", "========", "校验完成",
  ].join("\r\n");
  const accepted = f.record(generate, { 完整输出: report });
  assert.equal(accepted.phase, "score");
  assert.equal(accepted.draft.style, style);
  assert.equal(accepted.draft.lyrics, initial.trim());
  f.record(f.service.claim(input.id), { analysis: "保留", lyrics: optimized, score: 95 });
  const result = f.record(f.service.claim(input.id), { title: "旧针脚", alternateTitle: "红衣箱底" });
  assert.equal(result.state, "complete");
  assert.equal(result.versions[0].style, style);
});

test("结构化回包兼容明确的外层包装与中文模块，仍拒绝空字段和歧义报告", () => {
  const data = { "【风格描述】": style, "歌词与排练谱": initial, referenceTitles: ["参考曲目"] };
  const expected = { style, lyrics: initial };
  for (const response of [data, { result: data }, { output: JSON.stringify(data) }]) {
    const generation = readLyricGeneration(JSON.stringify(response), "vocal", 1);
    assert.deepEqual(generation.draft, expected);
    assert.deepEqual(generation.referenceTitles, ["参考曲目"]);
  }
  const report = ["【风格描述】", style, "【歌词】", initial].join("\n");
  assert.deepEqual(readLyricGeneration(report, "vocal").draft, { style, lyrics: initial.trim() });
  assert.equal(readLyricGeneration(report + "\n【歌词】\n其他内容", "auto"), null);
  assert.equal(readLyricGeneration("【风格描述】\n_____\n【歌词】\n" + initial, "auto"), null);
  assert.equal(readLyricGeneration(JSON.stringify({ ...data, "【风格描述】": "长".repeat(1001) }), "vocal"), null);
  assert.equal(readLyricGeneration('{"report":"风格和歌词都已完成"}', "vocal"), null);
});

test("不同引擎共用文本配置时，各自使用选定的模板和蓝本历史，评分只接收本首初稿", t => {
  const f = setup(t, "苦情叙事。请选取一首真实歌曲作为蓝本。");
  const nextTemplateId = randomUUID();
  const nextEngine = "template:" + nextTemplateId;
  const nextTemplate = "请随机选取两首真实歌曲作为蓝本。\n格式示例：《风过旧巷》《檐下灯影》。\n用国风技法写春日庙会。";
  const nextLyric = "[Verse 1 | 唢呐渐入]\n\n广场上的纸鸢追过鼓点~\n";
  f.repo.save("promptTemplates", { id: nextTemplateId, name: "国风模板", revision: 1, content: nextTemplate });
  f.history.accept(f.engine, randomUUID(), ["苦情旧蓝本"]);
  f.history.accept(nextEngine, randomUUID(), ["国风旧蓝本"]);

  const previous = f.input({ inspiration: "苦情故事设定" });
  f.service.start(previous);
  f.record(f.service.claim(previous.id), { style, lyrics: initial, referenceTitles: ["苦情新蓝本"] });
  f.record(f.service.claim(previous.id), { analysis: "", lyrics: optimized, score: 90 });
  f.record(f.service.claim(previous.id), { title: "苦情旧歌名", alternateTitle: "另一首旧歌名" });

  const current = f.input({ templateId: nextTemplateId, inspiration: "孩子追纸鸢" });
  f.service.start(current);
  const generate = f.service.claim(current.id);
  const prompt = generate.messages[1].content;
  assert.ok(prompt.startsWith(nextTemplate + "\n\n"));
  assert.match(prompt, /孩子追纸鸢/u);
  assert.match(prompt, /随机选蓝本时跳过仅用于演示的曲名/u);
  assert.match(prompt, /当前引擎的创作要求为准/u);
  assert.deepEqual(exclusions(generate, referenceHeading), ["国风旧蓝本"]);
  assert.doesNotMatch(generate.messages.map(message => message.content).join("\n"), /苦情|旧针脚|箱底压着/u);

  f.record(generate, { style: "锣鼓和唢呐的明快国风", lyrics: nextLyric, referenceTitles: ["国风新曲甲", "国风新曲乙"] });
  const review = f.service.claim(current.id);
  assert.match(review.messages[0].content, /只修订本稿/u);
  assert.ok(review.messages[1].content.includes("[歌词]\n" + nextLyric));
  assert.ok(review.messages[1].content.includes(nextTemplate));
  assert.doesNotMatch(review.messages[1].content, /苦情|旧针脚|箱底压着/u);
});

test("评分使用冻结的创作资料，出现不匹配标记时仍继续命名", t => {
  const f = setup(t, "创作欢快的国风节庆歌曲，选取一首真实歌曲作为蓝本。");
  const templateId = f.engine.slice(9);
  const artist = f.repo.get("accountLocalArtists", f.artistId);
  f.repo.save("accountLocalArtists", { ...artist, defaults: { ...artist.defaults, mood: "艺人默认悲凉" } });
  f.history.accept(f.engine, randomUUID(), ["历史排除曲"]);
  const input = f.input({ inspiration: "少年逛庙会" });
  f.service.start(input);
  const generation = f.service.claim(input.id);
  assert.match(generation.messages[1].content, /艺人默认悲凉/u);
  assert.match(generation.messages[1].content, /只补充引擎未指定的内容/u);
  const original = "[Verse 1 | 锣鼓]\n灯彩照着赶庙会的人~\n";
  const theme = "乡亲相聚庆祝新年";
  f.record(generation, { style: "欢快国风锣鼓", lyrics: original, language: "中文", referenceTitles: ["本轮参考曲"], referenceTheme: theme });
  f.repo.save("promptTemplates", { id: templateId, revision: 2, name: "测试修改", content: "另一版本的苦情提示" });

  const review = f.service.claim(input.id);
  for (const text of [f.template, "少年逛庙会", "本轮参考曲", theme, "欢快国风锣鼓", "[歌词]\n" + original, "[本次语种]\n中文"]) {
    assert.ok(review.messages[1].content.includes(text), text);
  }
  assert.doesNotMatch(review.messages[1].content, /历史排除曲|另一版本|艺人默认悲凉/u);
  assert.doesNotMatch(review.messages[0].content, /styleMatches|themeMatches/u);
  const revised = "[Verse 1]\n苦等归期，只见孤灯\n";
  const staged = f.record(review, { analysis: "换了叙事方向", lyrics: revised, score: 99, styleMatches: false, themeMatches: false });
  assert.equal(staged.phase, "title");
  assert.deepEqual(staged.draft.review, { analysis: "换了叙事方向", score: 99 });
  assert.equal(staged.draft.lyrics, revised);
  const naming = f.service.claim(input.id);
  assert.ok(naming.messages[1].content.includes(revised));
  const done = f.record(naming, { title: "雪落灯前", alternateTitle: "等到灯凉" });
  assert.equal(done.state, "complete");
  assert.equal(done.versions[0].lyrics, revised);
  assert.equal(done.versions[0].style, "欢快国风锣鼓");
  assert.deepEqual(done.requestLogs.map(log => log.phase), ["generate", "score", "title"]);
});

for (const kind of ["instrumental", "inspiration"]) test(kind + " 直达命名，最终含必填风格，缺省歌词和蓝本", t => {
  const f = setup(t, "无需使用任何蓝本。请独立生成风格。");
  const start = kind === "instrumental" ? f.input() : f.input({ mode: "inspiration", artistId: null, templateId: f.engine.slice(9) });
  if (kind === "instrumental") f.repo.save("accountLocalArtists", {
    ...f.repo.get("accountLocalArtists", f.artistId), defaults: { voice: "instrumental" },
  });
  f.service.start(start);
  const output = kind === "instrumental"
    ? { kind: "inspiration", 风格描述: style, language: "", title: "初稿歌名" }
    : { title: "初稿歌名", alternateTitle: "初稿备选名", styleDescription: style };
  const first = f.record(f.service.claim(start.id), output);
  assert.equal(first.phase, "title");
  assert.equal(Object.hasOwn(first, "referenceTitles"), false);
  const naming = f.service.claim(start.id);
  assert.doesNotMatch(naming.messages[1].content, /\[优化后的歌词\]/u);
  const done = f.record(naming, { title: "风归林", alternateTitle: "骨笛过山" });
  assert.equal(done.state, "complete");
  assert.equal(done.versions[0].style, style);
  assert.equal(Object.hasOwn(done.versions[0], "lyrics"), false);
  assert.equal(done.requestLogs.length, 2);
  assert.deepEqual(f.history.recent(f.engine), []);
});

test("无词回复兼容缺省类型和占位，带词回复仍必须提供有效歌词", () => {
  for (const lyrics of [undefined, null, "", "  ", "无歌词", "不适用", "N/A"]) {
    const content = JSON.stringify({ style, lyrics });
    const noLyrics = readLyricGeneration(content);
    assert.equal(noLyrics.kind, "inspiration");
    assert.deepEqual(noLyrics.draft, { style });
    assert.equal(readLyricGeneration(content, "vocal"), null);
  }
  assert.equal(readLyricGeneration(JSON.stringify({ title: "只有标题" }), "instrumental"), null);
  assert.deepEqual(readLyricGeneration(JSON.stringify({ style, lyrics: initial }), "instrumental").draft, { style });
  assert.equal(readLyricGeneration(JSON.stringify({ style, lyrics: initial })).draft.lyrics, initial);
  assert.equal(readLyricGeneration(JSON.stringify({ kind: "inspiration", style, lyrics: initial }), "auto").draft.lyrics, initial);
  assert.deepEqual(readLyricGeneration(JSON.stringify({ kind: "vocal", style }), "auto").draft, { style });
});

test("固定草稿契约补齐缺失歌词并保留已校验风格", t => {
  const f = setup(t, "无需使用任何蓝本。请写带词歌曲。");
  const {id} = f.input();
  f.service.start(f.input({ id }));
  const first = f.service.claim(id);
  assert.match(first.messages[0].content, /"lyrics"\s*:/);
  const rejected = f.record(first, { style, lyrics: null });
  assert.equal(rejected.state, "ready");
  assert.equal(rejected.textIssue?.reason, "LYRIC_FORMAT_LYRICS_REQUIRED");
  const next = new LyricWritingService(f.repo, f.clock).claim(id);
  assert.equal(next.phase, "generate");
  assert.ok(next.messages[1].content.includes(style));
  const recovered = f.record(next, { lyrics: initial });
  assert.equal(recovered.phase, "score");
  assert.deepEqual(recovered.draft, { style, lyrics: initial, language: undefined });
});

test("草稿格式错误首次请求后只追加三次，并保留明确失败字段", t => {
  const f = setup(t, "无需使用任何蓝本。");
  const input = f.input();
  f.service.start(input);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = f.record(f.service.claim(input.id), { style: ["中阮"], lyrics: initial });
    assert.equal(result.state, attempt < 4 ? "ready" : "blocked");
    assert.equal(result.textIssue?.reason, "LYRIC_FORMAT_STYLE_REQUIRED");
    assert.equal(result.textIssue?.retries, attempt - 1);
  }
  assert.equal(f.service.read(input.id).reason, "LYRIC_FORMAT_STYLE_REQUIRED");
});

test("缺少歌名二时保留草稿和歌名一，仅补名并兼容中文字段", t => {
  const f = setup(t, "无需使用任何蓝本。");
  const input = f.input({ mode: "inspiration", artistId: null, templateId: f.engine.slice(9) });
  f.service.start(input);
  f.record(f.service.claim(input.id), { style, lyrics: null });
  const partial = f.record(f.service.claim(input.id), { 歌名一: "檐下雨" });
  assert.equal(partial.textIssue?.reason, "LYRIC_FORMAT_TITLE_B_REQUIRED");
  const repair = f.service.claim(input.id);
  assert.equal(repair.phase, "title");
  assert.match(repair.messages[1].content, /檐下雨/u);
  const done = f.record(repair, { 歌名二: "纸灯微亮" });
  assert.equal(done.state, "complete");
  assert.equal(done.versions[0].title, "檐下雨");
  assert.equal(done.versions[0].style, style);
});

test("妙响按字段关联区分仅风格、仅歌词和混合灵感", () => {
  const mode = (inspiration, songType = "vocal") => workflowLyricComposition(songType,
    { qishuiStudio: { writingMode: "ai", aiInputs: { inspiration } } });
  assert.equal(mode(["style"]), "inspiration");
  assert.equal(mode(["lyrics"]), "vocal");
  assert.equal(mode(["style", "lyrics"]), "auto");
  assert.equal(mode(["style", "lyrics"], "instrumental"), "instrumental");
});

test("并行生成时记录重复蓝本，保留有效初稿并更新后续窗口", t => {
  const f = setup(t);
  const a = f.input(), b = f.input();
  f.service.start(a);
  f.service.start(b);
  const first = f.service.claim(a.id), second = f.service.claim(b.id);
  assert.deepEqual(exclusions(second, referenceHeading), []);
  f.record(first, { lyrics: initial, style, referenceTitles: ["Ａ曲"] });
  const duplicate = f.record(second, { lyrics: optimized, style, referenceTitles: ["A 曲"] });
  assert.equal(duplicate.phase, "score");
  assert.equal(duplicate.draft.lyrics, optimized);
  assert.deepEqual(duplicate.referenceIssue, { kind: "recent", titles: ["A 曲"] });
  const following = f.input();
  f.service.start(following);
  assert.deepEqual(exclusions(f.service.claim(following.id), referenceHeading), ["A 曲"]);
});

test("第501次创作收到前500首蓝本，入账后第一个才释放", t => {
  const f = setup(t);
  for (let index = 1; index <= 500; index++)
    assert.equal(f.history.accept(f.engine, "fixture-" + index, ["曲" + index]), true);
  const input = f.input();
  f.service.start(input);
  const request = f.service.claim(input.id);
  const previous = exclusions(request, referenceHeading);
  assert.equal(previous.length, 500);
  assert.equal(previous[0], "曲1");
  f.record(request, { lyrics: initial, style, referenceTitles: ["曲501"] });
  assert.deepEqual(f.history.recent(f.engine), [...previous.slice(1), "曲501"]);
  assert.equal(f.history.accept(f.engine, "next-fixture", ["曲1"]), true);
});

test("命名前发送历史歌名，只补撞名字段并保留最终歌词", t => {
  const f = setup(t, "直接原创。");
  const first = f.input(), second = f.input();
  for (const input of [first, second]) {
    f.service.start(input);
    f.record(f.service.claim(input.id), { style, lyrics: initial });
    f.record(f.service.claim(input.id), { analysis: "", lyrics: optimized, score: 88 });
  }
  f.record(f.service.claim(first.id), { title: "雪夜回家", alternateTitle: "寒窗等候" });
  const naming = f.service.claim(second.id);
  assert.deepEqual(exclusions(naming, titleHeading).sort(), ["寒窗等候", "雪夜回家"].sort());
  const partial = f.record(naming, { title: "雪 夜回家", alternateTitle: "钟声绕城" });
  assert.equal(partial.phase, "title");
  assert.equal(partial.draft.lyrics, optimized);
  const repair = f.service.claim(second.id);
  assert.match(repair.messages[1].content, /保留的歌名：.*钟声绕城/u);
  const done = f.record(repair, { title: "长街等信", alternateTitle: "模型误改已保留名称" });
  assert.equal(done.versions[0].title, "长街等信");
  assert.equal(done.versions[0].alternateTitle, "钟声绕城");
  assert.equal(done.versions[0].lyrics, optimized);
  assert.equal(done.titleRepaired, true);
});

test("命名排除最近500首的两个歌名，且不会覆盖并行任务刚确认的名称", t => {
  const f = setup(t, "直接原创。");
  f.repo.transaction(() => {
    for (let index = 1; index <= 501; index++) {
      const id = randomUUID(), time = new Date(index * 1000).toISOString();
      f.repo.save("lyricJobs", { id, promptEngineId: f.engine, createdAt: time, titleRecordedAt: time, state: "complete",
        versions: [{ id, title: "历史歌甲" + index, alternateTitle: "历史歌乙" + index, style, review: null }] });
    }
  });
  const first = f.input(), second = f.input();
  for (const input of [first, second]) {
    f.service.start(input);
    f.record(f.service.claim(input.id), { style, lyrics: initial });
    f.record(f.service.claim(input.id), { analysis: "", lyrics: optimized, score: 99 });
  }
  const a = f.service.claim(first.id), b = f.service.claim(second.id);
  const names = exclusions(a, titleHeading);
  assert.equal(names.length, 1000);
  assert.ok(names.includes("历史歌乙501"));
  assert.ok(names.includes("历史歌甲2"));
  assert.ok(!names.includes("历史歌甲1"));
  f.record(a, { title: "独立新标题", alternateTitle: "原稿亮灯时" });
  const conflict = f.record(b, { title: "独立新标题", alternateTitle: "画梦成笺" });
  assert.equal(conflict.state, "ready");
  const retry = f.service.claim(second.id);
  assert.ok(exclusions(retry, titleHeading).includes("独立新标题"));
  const done = f.record(retry, { title: "曾写那一夜" });
  assert.equal(done.versions[0].alternateTitle, "画梦成笺");
});

test("不合格式的歌名补跑三次后保留原稿，并可手动补名", t => {
  const f = setup(t, "直接原创。");
  const start = f.input({ mode: "inspiration", artistId: null });
  f.service.start(start);
  f.record(f.service.claim(start.id), { style });
  for (const title of ["COM1", "夜".repeat(41), "《🎵！？》", ""]) {
    const naming = f.service.claim(start.id);
    assert.equal(naming.phase, "title");
    assert.equal(f.record(naming, { title, alternateTitle: "灯火长夜" }).versions.length, 0);
  }
  const service = new LyricWritingService(f.repo, f.clock);
  const blocked = service.read(start.id);
  assert.equal(blocked.reason, "LYRIC_FORMAT_TITLE_A_REQUIRED");
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.draft.style, style);
  assert.equal(blocked.requestLogs.filter(log => log.phase === "generate").length, 1);
  assert.deepEqual(service.ready(), []);
  const resumed = service.retryTitle({ id: start.id, consent: true });
  assert.equal(resumed.state, "ready");
  const done = f.record(service.claim(start.id), { title: "后巷来信" }, {}, service);
  assert.equal(done.versions[0].alternateTitle, "灯火长夜");
});

test("补名耗尽后以冻结的提示词引擎重作词，使用新稿和新歌名推进", t => {
  const f = setup(t);
  const input = f.input();
  f.service.start(input);
  f.record(f.service.claim(input.id), { lyrics: initial, style, referenceTitles: ["首轮蓝本"] });
  f.record(f.service.claim(input.id), { analysis: "", lyrics: optimized, score: 88 });
  for (let attempt = 0; attempt < 3; attempt++)
    f.record(f.service.claim(input.id), { title: "首轮蓝本", alternateTitle: "旧稿留名" });
  const pending = f.service.read(input.id);
  assert.equal(pending.state, "ready");
  assert.equal(pending.phase, "generate");
  assert.equal(pending.draft.lyrics, optimized);
  const newTemplate = "别的提示词引擎内容";
  f.repo.save("promptTemplates", { id: f.engine.slice(9), name: "改后的模板", content: newTemplate, revision: 2 });
  const generate = f.service.claim(input.id);
  assert.equal(generate.jobId, input.id);
  assert.equal(generate.profileId, input.profileId);
  assert.ok(generate.messages[1].content.startsWith(f.template + "\n\n"));
  assert.ok(generate.messages[1].content.includes(input.inspiration));
  assert.ok(!generate.messages[1].content.includes(newTemplate));
  assert.ok(exclusions(generate, referenceHeading).includes("首轮蓝本"));

  const fresh = "[Verse 1]\n石桥上遇见远归的你\n";
  f.record(generate, { style, lyrics: fresh, referenceTitles: ["新稿蓝本"] });
  f.record(f.service.claim(input.id), { analysis: "", lyrics: fresh, score: 92 });
  const done = f.record(f.service.claim(input.id), { title: "石桥相见", alternateTitle: "归程晴好" });
  assert.equal(done.state, "complete");
  assert.equal(done.versions[0].lyrics, fresh);
  assert.equal(done.versions[0].alternateTitle, "归程晴好");
  assert.deepEqual(f.history.recent(f.engine), ["首轮蓝本", "新稿蓝本"]);
});

test("停止请求或额度不足都不会触发完整重作词", t => {
  const f = setup(t, "直接原创。");
  for (const shouldStop of [true, false]) {
    const input = f.input({ mode: "inspiration", artistId: null });
    f.service.start(input);
    f.record(f.service.claim(input.id), { style });
    for (let attempt = 0; attempt < 2; attempt++)
      f.record(f.service.claim(input.id), { title: "同一歌名", alternateTitle: "同一歌名" });
    const naming = f.service.claim(input.id);
    if (shouldStop) f.service.stop(input.id);
    else {
      const job = f.repo.get("lyricJobs", input.id);
      f.repo.save("lyricJobs", { ...job, budgetMicros: job.spentMicros + 50 });
    }
    const result = f.record(naming, { title: "同一歌名", alternateTitle: "同一歌名" });
    assert.equal(result.state, shouldStop ? "stopped" : "blocked");
    assert.equal(result.draft.style, style);
    assert.equal(result.requestLogs.filter(log => log.phase === "generate").length, 1);
    assert.deepEqual(f.service.ready(), []);
  }
});

test("历史成稿仍可读，旧待发稿和新在途请求重启后不重发", t => {
  const f = setup(t, "直接原创。");
  const current = f.input();
  const pending = f.service.start(current);
  f.repo.save("lyricJobs", { ...pending, id: randomUUID(), pipelineVersion: undefined, phase: "rewrite" });
  const oldReady = f.repo.all("lyricJobs").find(job => job.pipelineVersion === undefined);
  const oldComplete = f.repo.save("inspirationJobs", { ...pending, kind: "inspiration", id: randomUUID(), pipelineVersion: undefined,
    state: "complete", inspirationResult: { id: randomUUID(), title: "旧歌名", alternateTitle: "旧曲名", inspiration: "旧灵感", review: null } });
  const sent = f.service.claim(current.id);
  const recovered = new LyricWritingService(f.repo, f.clock);
  assert.deepEqual(recovered.ready(), []);
  assert.equal(recovered.read(oldReady.id).reason, "LYRIC_PIPELINE_RESTART_REQUIRED");
  assert.equal(recovered.read(oldComplete.id).inspirationResult.inspiration, "旧灵感");
  const unknown = recovered.read(current.id);
  assert.equal(unknown.state, "unknown");
  assert.equal(unknown.operationId, sent.operationId);
  assert.equal(unknown.requestLogs[0].status, "unknown");
  assert.throws(() => f.record(sent, { style, lyrics: initial }, {}, recovered), /LYRIC_OPERATION_SCOPE/u);
});
