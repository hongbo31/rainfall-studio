import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: { contents: [
    "export { DoubaoLyrics } from './src/core/doubao-lyrics';",
    "export { Repository } from './src/core/database';",
  ].join("\n"), resolveDir: process.cwd() },
  bundle: true, platform: "node", packages: "external", format: "cjs", write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { DoubaoLyrics, Repository } = compiled.exports;

test("旧配置兼容新任务低分只诊断、改写后达标再命名", t => {
  const repo = new Repository(":memory:");
  t.after(() => repo.close());
  const core = new DoubaoLyrics(repo);
  const accountId = randomUUID(), promptTemplateId = randomUUID();
  repo.save("accounts", { id: accountId, provider: "doubao_web", name: "测试账号" });
  repo.save("promptTemplates", { id: promptTemplateId, content: "生成国风歌词", name: "测试引擎" });
  const receive = (job, packet) => {
    const turn = core.next(job.requestId);
    assert.ok(turn);
    return core.answer(job.requestId, JSON.stringify(packet), turn.turnId);
  };
  const lyrics = "[Verse 1 | 中阮]\r\n等蓝灯‿\r\n";
  const reviewSettings = { maxRounds: 4, targetScore: 90 };
  const input = { requestId: randomUUID(), accountId, promptTemplateId, mode: "expert", ...reviewSettings,
    reviewSettings, reviewPolicy: "configured" };
  let job = core.start(input);
  assert.equal(job.reviewSettings, undefined);
  job = receive(job, { kind: "vocal", style: "国风", lyrics });
  const finalLyrics = "[Outro · 骨笛]\r\n你回来~\r\n（收声）";
  job = receive(job, { analysis: "补全尾声", lyrics: finalLyrics, score: 81 });
  assert.equal(job.phase, "rewrite");
  job = receive(job, { lyrics: finalLyrics });
  assert.equal(job.phase, "review");
  job = receive(job, { analysis: "保留", score: 90 });
  assert.equal(job.phase, "title");
  assert.deepEqual(job.reviews.map(r => [r.round, r.score]), [[1, 81], [2, 90]]);
  job = receive(job, { title: "明月微风", alternateTitle: "绿雨听歌" });
  assert.equal(job.state, "completed");
  assert.equal(job.result.lyrics, finalLyrics);
});
