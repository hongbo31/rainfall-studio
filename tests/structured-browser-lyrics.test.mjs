import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: {
    contents: `
      export { cleanPuleGeneratedText, puleStartSchema, structuredLyricsFormat } from './src/shared/pule-browser';
      export { createPuleBrowserJobs } from './src/main/pule-browser';
    `,
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  platform: "node",
  format: "cjs",
  bundle: true,
  write: false,
  packages: "external",
}).outputFiles[0].text;
const module = { exports: {} };
compileFunction(bundle, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { cleanPuleGeneratedText, createPuleBrowserJobs, puleStartSchema, structuredLyricsFormat } = module.exports;

const input = {
  accountId: randomUUID(),
  artistId: randomUUID(),
  requestId: randomUUID(),
  mode: "custom",
  title: "《嫁衣》！",
  alternateTitle: "[衣角]",
  style: "国风，慢板",
  instrumental: false,
};
const structured = [
  "[Verse 1 | 慢板 | 中阮 | 弱]",
  "箱底压着一件红~",
  "",
  "[Interlude · 中阮过门]",
  "",
  "[Pre-Chorus]",
  "> 衣角收口那一针...‿∧",
  "（收声）",
  "她说：“回来。” Café กำลังมา",
].join("\n");

test("browser composition validates the lyric without changing even its whitespace and line endings", () => {
  const original = " \r\n" + structured.replaceAll("\n", "\r\n") + " \t\r\n";
  const parsed = puleStartSchema.parse({ ...input, lyrics: original });
  assert.equal(parsed.lyrics, original);
  assert.equal(parsed.title, "嫁衣");
  assert.equal(parsed.alternateTitle, "衣角");
  assert.equal(parsed.style, "国风 慢板");
  assert.equal(puleStartSchema.parse(parsed).lyrics, original);
});

test("browser composition rejects invisible control bytes before generating music", () => {
  for (const value of ["\0", "\u000b", "\u007f", "\u0085", "\ud800"]) {
    const invalid = puleStartSchema.safeParse({ ...input, lyrics: "箱底" + value + "压着一件红" });
    assert.equal(invalid.success, false, JSON.stringify(value));
  }
  assert.equal(puleStartSchema.parse({ ...input, lyrics: "箱底\t压着一件红" }).lyrics, "箱底\t压着一件红");
});

test("browser composition applies vocal empty and length limits and still accepts an instrumental", () => {
  const accepted = "吧".repeat(5000);
  assert.equal(puleStartSchema.parse({ ...input, lyrics: accepted }).lyrics, accepted);
  const lastLine = "吧".repeat(4998);
  assert.equal(puleStartSchema.parse({ ...input, lyrics: lastLine + "\r\n吧" }).lyrics, lastLine + "\r\n吧");
  assert.equal(puleStartSchema.safeParse({ ...input, lyrics: accepted + "~" }).success, false);
  assert.equal(puleStartSchema.safeParse({ ...input, lyrics: " \n\t" }).success, false);
  assert.equal(puleStartSchema.parse({ ...input, lyrics: "", instrumental: true }).lyrics, "");
});

test("a direct browser retry returns the existing legacy job and rejects edits to new structured requests", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-lyric-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const provider of [undefined, "suno_cn"]) {
    const jobs = createPuleBrowserJobs({
      root, provider, captureWorkspace: () => () => {},
      scope: () => assert.fail("Existing jobs must never claim a browser session again"),
    });
    const directory = path.join(root, "runtime", provider ? "suno-cn-browser-jobs" : "pule-browser-jobs");
    fs.mkdirSync(directory, { recursive: true });
    const saved = (format, beforeTextMode = false) => {
      const raw = { ...input, lyrics: structured, requestId: randomUUID() };
      const clean = puleStartSchema.parse(raw);
      const request = format ? clean : { ...clean, lyrics: cleanPuleGeneratedText(clean.lyrics) };
      if (beforeTextMode) {
        delete request.creationMode;
        delete request.inspiration;
      }
      const job = { id: request.requestId, title: request.title, status: "completed", files: [] };
      fs.writeFileSync(path.join(directory, job.id + ".json"), JSON.stringify({
        requestHash: createHash("sha256").update(JSON.stringify(request)).digest("hex"),
        job, ...(format ? { lyricsFormat: format } : {}),
      }));
      return { raw, job };
    };
    const legacy = saved();
    assert.deepEqual(await jobs.start(legacy.raw), legacy.job);
    const older = saved(undefined, true);
    assert.deepEqual(await jobs.start(older.raw), older.job);
    const current = saved(structuredLyricsFormat);
    assert.deepEqual(await jobs.start(current.raw), current.job);
    await assert.rejects(jobs.start({ ...current.raw, lyrics: current.raw.lyrics.replace("~", "？") }), /PULE_REQUEST_CONFLICT/);
  }
});
