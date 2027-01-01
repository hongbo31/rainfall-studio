import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

// Keep the real task machine, card matching, navigation and checkpoint code.
// Only the provider's mutating controls and editor/download boundary are replaced.
const { outputFiles } = await build({
  entryPoints: ["src/main/qishui-studio.ts"], bundle: true, write: false,
  packages: "external", platform: "node", format: "cjs",
  plugins: [{
    name: "offline-classic-export",
    setup(build) {
      build.onResolve({ filter: /^\.\/qishui-studio-page$/ }, () => ({ path: "classic", namespace: "fixture" }));
      build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        resolveDir: process.cwd(),
        contents: `
          export * from "./src/main/qishui-studio-page";
          import { restoreQishuiClassicPair as restore } from "./src/main/qishui-studio-page";
          export function prepareQishuiCreation() { return fixture.forbidden("prepare"); }
          export function generateQishuiCandidate() { return fixture.forbidden("generate"); }
          export function restoreQishuiClassicPair(page, source, guard) {
            fixture.reads.push(source.candidateId);
            return restore(page, source, guard, 1200);
          }
          export const exportQishuiCandidate = (page, candidate, title) => fixture.download(candidate, title);
          export const deleteQishuiUnlinkedProjects = async () => {};
        `,
      }));
    },
  }],
});

const sourceA = { id: "401_410", title: "原作甲" };
const sourceB = { id: "401_411", title: "目标名称乙" };
const cards = [sourceB, { id: "402_412", title: sourceA.title }, sourceA];

async function run(t, rows) {
  const root = await mkdtemp(path.join(os.tmpdir(), "classic-rename-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = [], reads = [], requests = [], forbidden = [], checkpoints = [];
  const fixture = {
    reads,
    forbidden(action) {
      forbidden.push(action);
      throw Error("Unexpected creation during export recovery");
    },
    async download(candidate, title) {
      events.push(["export", candidate.id, candidate.title, title]);
      const file = path.join(root, candidate.id + ".fixture");
      await writeFile(file, candidate.id, { flag: "wx" });
      return { file, lyrics: "回放-" + candidate.id };
    },
  };
  const mod = { exports: {} };
  new Function("require", "module", "exports", "__dirname", "fixture", outputFiles[0].text)(
    createRequire(import.meta.url), mod, mod.exports, import.meta.dirname, fixture);
  const studio = new mod.exports.QishuiStudio(root, async row => checkpoints.push(row));
  const accountId = randomUUID(), requestId = randomUUID();
  const input = { accountId, requestId, writingMode: "classic", creationMode: "professional", style: "离线",
    inspiration: "", lyrics: "隔离用例", titleA: "目标名称甲", titleB: "目标名称乙",
    publication: { platform: "fanqie", accountId: randomUUID(), artistId: randomUUID() } };
  const settings = { accountId, promptTemplateId: null, songType: "vocal", voice: "female", region: "china" };
  const plan = { runId: randomUUID(), attemptId: randomUUID(), check: async () => {}, resumeClassicRename: true };
  const receipt = { requestId, state: "unknown", step: "exporting-first", reason: "QISHUI_EXPORT_RECEIPT_UNKNOWN",
    candidateId: sourceA.id, title: sourceA.title, alternateTitle: sourceB.title };
  let opened = 0;
  const open = async () => {
    if (!rows) return fixture.forbidden("open");
    opened++;
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET" || url.origin !== "https://music.douyin.com" || url.pathname !== "/studio/create") {
        requests.push(request.method());
        return route.abort();
      }
      return route.fulfill({ contentType: "text/html; charset=utf-8", body:
        '<button>来自PC</button>' + rows.map(({ id, title }) =>
          `<div data-library-material-id="${id}" data-title="${title}" data-duration="123000" data-vid="fixture">${title}</div>`).join("") });
    });
    const page = await context.newPage();
    await page.goto("https://music.douyin.com/studio/create");
    return page;
  };
  const archive = async (file, variant, title, lyrics) => {
    events.push(["archive", variant, await readFile(file, "utf8"), title, lyrics]);
  };
  const start = (saved, flags) => studio.start(input, settings, () => {}, open, { ...plan, ...flags },
    undefined, undefined, archive, saved);
  const verifyNoGeneration = () => {
    assert.deepEqual(requests, []);
    assert.deepEqual(forbidden, []);
    assert.ok(!checkpoints.some(row => row.phase === "generating"));
  };
  const finish = async () => {
    const deadline = Date.now() + 12_000;
    let view;
    do {
      view = studio.status(accountId, requestId);
      if (view && view.state !== "running") return view;
      await delay(50);
    } while (Date.now() < deadline);
    assert.fail("Unhandled recovery step: " + view?.step);
  };
  return { start, finish, receipt, events, reads, checkpoints, verifyNoGeneration, root, plan, opened: () => opened };
}

test("经典首轨改名中断按原始 A 和同批 B 续接，先取两份再依次归档，全程不重新生成", async t => {
  const f = await run(t, cards);
  f.start(f.receipt);
  const result = await f.finish();
  f.verifyNoGeneration();
  assert.equal(result.state, "completed", result.reason);
  assert.equal(result.requestId, f.receipt.requestId);
  assert.equal(f.opened(), 1);
  assert.deepEqual(f.reads, [sourceA.id]);
  assert.deepEqual(f.events, [
    ["export", sourceA.id, sourceA.title, "目标名称甲"],
    ["export", sourceB.id, sourceB.title, "目标名称乙"],
    ["archive", "A", sourceA.id, "目标名称甲", "回放-" + sourceA.id],
    ["archive", "B", sourceB.id, "目标名称乙", "回放-" + sourceB.id],
  ]);
  assert.deepEqual(f.checkpoints.map(row => [row.phase, row.exportVariant]), [["exporting", "B"], ["exported", undefined]]);
  assert.ok(f.checkpoints.every(row => row.requestId === f.receipt.requestId && row.candidateId === sourceA.id));
});

for (const [name, rows] of [
  ["原 A 同编号已改名", [sourceB, { ...sourceA, title: "无关候选" }]],
  ["原 B 被另一首替换", [sourceA, { ...sourceB, title: "无关候选" }]],
  ["同批出现三张同名卡", [...cards, { id: "401_413", title: sourceB.title }]],
  ["同名卡位于另一批次", [sourceA, { id: "402_411", title: sourceB.title }]],
]) test("经典恢复验证候选失败时不生成、不导出、不归档：" + name, async t => {
  const f = await run(t, rows);
  f.start(f.receipt);
  const result = await f.finish();
  f.verifyNoGeneration();
  assert.equal(f.reads[0], sourceA.id);
  assert.equal(result.state, "unknown");
  assert.equal(result.reason, "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED");
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.checkpoints, []);
  assert.ok(result.screenshotId, result.screenshotReason);
  const base = path.join(f.root, "diagnostics", "automation", result.screenshotId);
  const event = JSON.parse(await readFile(base + ".json", "utf8"));
  assert.equal(event.runId, f.plan.runId);
  assert.equal(event.attemptId, f.plan.attemptId);
  assert.equal(event.code, result.reason);
  for (const ext of [".png", ".html"]) assert.ok((await stat(base + ext)).size > 0);
});

test("经典改名恢复缺少可靠的首轨检查点或标志时拒绝启动，绝不落回生成入口", async t => {
  const f = await run(t);
  const error = { message: "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED" };
  assert.throws(() => f.start(undefined), error);
  assert.throws(() => f.start(undefined, { resumeClassicRename: undefined, classicRenameOnly: true }), error);
  for (const changed of [
    { requestId: randomUUID() }, { state: "completed" }, { step: "exporting-second" },
    { candidateId: undefined }, { title: undefined }, { alternateTitle: undefined },
    { screenshotId: randomUUID() }, { conversationUrl: "https://music.douyin.com/fixture" },
  ]) assert.throws(() => f.start({ ...f.receipt, ...changed }), error);
  f.verifyNoGeneration();
  assert.deepEqual(f.checkpoints, []);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.reads, []);
});
