import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { miguPortalFixture } from "./fixtures/migu-portal.mjs";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright-core");
const portalFile = fileURLToPath(new URL("../src/main/migu/portal.ts", import.meta.url));
const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const buildRoot = join(dirname(projectRoot), `${basename(projectRoot)}-build`);
let portal;
async function loadPortal() {
  assert.ok(existsSync(portalFile), "Migu portal entry must exist");
  portal ??= build({ entryPoints: [portalFile], bundle: true, platform: "node", format: "esm", write: false })
    .then(result => import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64")));
  return portal;
}

async function fixture(t, options = {}) {
  const { runMiguPortal } = await loadPortal();
  const browser = await chromium.launch({ channel: "chrome", headless: true, chromiumSandbox: true });
  t.after(() => browser.close());
  await mkdir(buildRoot, { recursive: true });
  const root = await mkdtemp(join(buildRoot, "migu-headless-"));
  const files = [];
  t.after(async () => {
    for (const file of files) await unlink(file);
    await rmdir(root);
  });
  const write = async (name) => {
    const file = join(root, name);
    assert.equal(dirname(file), root);
    await writeFile(file, "mock upload");
    files.push(file);
    return file;
  };
  const songs = await Promise.all(["模拟歌曲一", "模拟歌曲二"].map(async (title, index) => ({
    title,
    audioPath: await write(title + ".wav"),
    lyricsPath: index === 0 ? await write(title + ".lrc") : null,
    coverPath: await write(title + ".png"),
  })));
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.isNavigationRequest() && request.method() === "GET"
      && url.origin === "https://poke.migu.cn" && url.pathname === "/" && url.search === "?page=13&type=song") {
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: miguPortalFixture(options) });
    }
    return route.abort();
  });
  const page = await context.newPage();
  const steps = [];
  const input = {
    accountName: "模拟账号",
    template: { name: "模拟模版", language: "中文", genres: ["流行"], copyrightScope: "全球", creatorDeclaration: "AI工具原创生成", copyrightProofPath: null },
    songs,
    onStep: (step, detail) => { steps.push([step, detail]); },
  };
  return { page, input, steps, runMiguPortal, report: () => page.evaluate(() => window.miguFixtureLog) };
}

test("publishes only verified batch rows and deletes only the explicitly failed batch row", { timeout: 30_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { failedTitle: "模拟歌曲二" });
  const checks = [];
  const captures = [];
  input.onFailure = async (failedPage, error) => {
    assert.equal(failedPage, page);
    assert.equal(page.isClosed(), false);
    assert.deepEqual((await report()).deleted, []);
    captures.push(error.message);
  };
  input.verifyLogin = async marker => {
    assert.equal(marker, "account:模拟账号");
    assert.deepEqual((await report()).uploads, []);
    checks.push("login");
  };
  input.beforeFileUpload = async paths => {
    assert.equal((await report()).uploads.length, checks.length - 1);
    checks.push(paths.map(file => basename(file)));
  };
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result, { publishedTitles: ["模拟歌曲一"], failedTitles: ["模拟歌曲二"] });
  assert.deepEqual(captures, ["MIGU_BATCH_PARTIAL_FAILED"]);
  assert.deepEqual(checks, ["login", ["模拟歌曲一.wav", "模拟歌曲二.wav"], ["模拟歌曲一.lrc"], ["模拟歌曲一.png", "模拟歌曲二.png"]]);
  assert.deepEqual(await report(), {
    uploads: [
      ["audio", ["模拟歌曲一.wav", "模拟歌曲二.wav"]],
      ["lyrics", ["模拟歌曲一.lrc"]],
      ["cover", ["模拟歌曲一.png", "模拟歌曲二.png"]],
    ],
    submitted: ["模拟歌曲一", "模拟歌曲二"],
    deleted: ["模拟歌曲二"],
    allClicks: 0,
    template: "模拟模版",
    acceptedAgreement: false,
  });
  await page.locator(".audio-name span").filter({ hasText: /^已有草稿$/u }).waitFor({ timeout: 2_000 });
  assert.equal(await page.evaluate(() => window.miguAudioTabClicks), 0);
});

test("selects the audio tab on the video publishing page even with the sidebar menu open", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { videoPublishingPage: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual(await page.evaluate(() => window.miguPublishEntryClicks), ["page-tab", "publish-menu"]);
  assert.deepEqual((await report()).uploads.map(([kind]) => kind), ["audio", "lyrics", "cover"]);
});

test("selects audio only in the menu belonging to the publish trigger", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input } = await fixture(t, { duplicatePublishMenu: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual(await page.evaluate(() => window.miguPublishEntryClicks), ["publish-menu", "publish-menu"]);
});

test("a video-only uploads page reports missing audio access before touching any files", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input, steps, report } = await fixture(t, { videoOnly: true });
  const captures = [];
  input.onFailure = async (failedPage, error) => {
    assert.equal(failedPage, page);
    assert.equal(page.isClosed(), false);
    captures.push(error.message);
  };
  await assert.rejects(() => runMiguPortal(page, input), { message: "MIGU_AUDIO_TAB_UNAVAILABLE" });
  assert.deepEqual(captures, ["MIGU_AUDIO_TAB_UNAVAILABLE"]);
  assert.deepEqual(steps, [
    ["checking-login", undefined], ["checking-login", "already-authenticated"],
    ["opening-audio-upload", undefined], ["checking-duplicate-titles", undefined],
  ]);
  const log = await report();
  assert.deepEqual(log.uploads, []);
  assert.deepEqual(log.submitted, []);
  assert.deepEqual(log.deleted, []);
});

test("waits for the official audio tab to become visible and verifies the uploaded drafts again", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input, steps, report } = await fixture(t, { audioTabDelay: 400 });
  const recordStep = input.onStep;
  input.onStep = async (step, detail) => {
    if (step === "checking-duplicate-titles") {
      assert.equal(await page.locator(".publish-audio-home").isVisible(), true);
      assert.deepEqual((await report()).uploads, []);
    }
    await recordStep(step, detail);
  };
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual((await report()).submitted, result.publishedTitles);
  assert.equal(await page.evaluate(() => window.miguAudioTabClicks), 2);
  assert.deepEqual(steps.slice(0, 6).map(([step]) => step), [
    "checking-login", "checking-login", "opening-audio-upload", "checking-duplicate-titles", "uploading-audio", "checking-uploaded-audio",
  ]);
});

test("opens the icon-labelled Migu material menu for both lyrics and cover", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { officialMaterialsMenu: true });
  const result = await runMiguPortal(page, input);

  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual((await report()).uploads, [
    ["audio", ["模拟歌曲一.wav", "模拟歌曲二.wav"]],
    ["lyrics", ["模拟歌曲一.lrc"]],
    ["cover", ["模拟歌曲一.png", "模拟歌曲二.png"]],
  ]);
});

test("returns to Creator Home to find the collapsed Works menu before uploading", { timeout: 25_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, {
    collapsedWorksMenu: true,
    creatorIdDelayAfterReload: 650,
    oldTitles: ["较新草稿", "另一草稿", "模拟歌曲一"],
    pageSize: 2,
  });
  input.passwordLogin = async () => { assert.fail("Refreshing a valid session must not read the password"); };
  let homeRequests = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.url().startsWith("https://poke.migu.cn/?page=13&type=song")) {
      homeRequests++;
    }
  });
  input.onStep = async step => {
    if (step !== "opening-audio-upload") return;
    await page.locator("section.publish-audio-home").evaluate(section => { section.hidden = false; });
    await page.locator(".video-menu .el-submenu__title, .video-menu li.el-menu-item").evaluateAll(items => {
      for (const item of items) item.hidden = true;
    });
  };
  await assert.rejects(() => runMiguPortal(page, input), /已有同名音频草稿/u);
  assert.equal(homeRequests, 2);
  const log = await report();
  assert.deepEqual(log.uploads, []);
  assert.deepEqual(log.submitted, []);
  assert.deepEqual(log.deleted, []);
});

for (const scenario of [
  { name: "waits for the full-page uploaded-works load before checking audio drafts", view: "uploaded-works", error: /已有同名音频草稿/u },
  { name: "waits for the full-page audio-tab load before checking audio drafts", view: "audio-tab", error: /已有同名音频草稿/u },
  { name: "rejects a changed creator after the full-page audio-tab load before checking audio drafts", view: "audio-tab", accountChanged: true, error: /MIGU_IDENTITY_UNVERIFIED/u },
]) {
  test(scenario.name, { timeout: 25_000 }, async t => {
    const { view, accountChanged } = scenario;
    const { runMiguPortal, page, input, report } = await fixture(t, {
      audioTabDelay: view === "audio-tab" ? 120 : undefined,
      oldTitles: ["较新草稿", "另一草稿", "模拟歌曲一"],
      pageSize: 2,
    });
    input.passwordLogin = async () => { assert.fail("A valid session must not read the password"); };
    input.onStep = async step => {
      if (step !== "opening-audio-upload") return;
      await page.evaluate(({ view, accountChanged }) => {
        const audioTab = document.querySelector(".content-tabs button:last-child");
        const trigger = view === "audio-tab" ? audioTab : document.querySelector(".video-menu li.el-menu-item");
        trigger.addEventListener("click", () => {
          const mask = document.createElement("div");
          mask.className = "el-loading-mask is-fullscreen";
          mask.style.cssText = "position:fixed;inset:0;z-index:3000";
          document.body.append(mask);
          const label = audioTab.textContent;
          const list = document.querySelector(".audio-list");
          const rows = [...list.children];
          const next = document.querySelector(".el-pagination .btn-next");
          const previousDisabled = next.disabled;
          const total = document.querySelector(".el-pagination__total");
          const previousTotal = total.textContent;
          if (view === "audio-tab") {
            audioTab.textContent = "音频（0）";
            total.textContent = "共 0 条";
            next.disabled = true;
            list.replaceChildren();
          }
          setTimeout(() => {
            if (view === "audio-tab") {
              audioTab.textContent = label;
              total.textContent = previousTotal;
              next.disabled = previousDisabled;
              list.replaceChildren(...rows);
            }
            if (accountChanged) document.querySelector(".head-number2").textContent = "达人ID : 9999990003";
            mask.remove();
          }, 1_200);
        }, { once: true });
      }, { view, accountChanged });
    };
    input.beforeFileUpload = () => { assert.fail("Draft check must complete before handing over any files"); };

    await assert.rejects(() => runMiguPortal(page, input), scenario.error);
    const log = await report();
    assert.deepEqual(log.uploads, []);
    assert.deepEqual(log.submitted, []);
    assert.deepEqual(log.deleted, []);
  });
}

test("finds same-title older work beyond the first page before supplying files to the upload input", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { oldTitles: ["较新草稿", "另一草稿", "模拟歌曲一"], pageSize: 2 });
  await assert.rejects(() => runMiguPortal(page, input), /同名/u);
  assert.deepEqual((await report()).uploads, []);
  assert.deepEqual((await report()).deleted, []);
});

test("retries every failed audio row and follows the original batch when the popup closes", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, {
    audioRetryFailures: [1, 3], audioDialogAutoCloses: true,
  });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(await page.evaluate(() => window.miguAudioRetries), [
    "模拟歌曲一.wav", "模拟歌曲二.wav", "模拟歌曲二.wav", "模拟歌曲二.wav",
  ]);
  assert.deepEqual((await report()).uploads.map(([kind]) => kind), ["audio", "lyrics", "cover"]);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
});

test("waits for a blocked audio retry control before consuming the batch rounds", { timeout: 120_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, {
    audioRetryFailures: [3, 1], audioRetryControlDelay: 4_000,
  });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(await page.evaluate(() => window.miguAudioRetries), [
    "模拟歌曲一.wav", "模拟歌曲二.wav", "模拟歌曲一.wav", "模拟歌曲一.wav",
  ]);
  assert.deepEqual((await report()).uploads.map(([kind]) => kind), ["audio", "lyrics", "cover"]);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
});

test("stops after three batch retry rounds and captures the failure before release", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { audioRetryFailures: [4, 5] });
  const captures = [];
  input.onFailure = async (failedPage, error) => {
    assert.equal(failedPage, page);
    assert.equal(await page.locator(".batch-audio-upload-dialog").isVisible(), true);
    captures.push(error.message);
  };
  await assert.rejects(() => runMiguPortal(page, input), /整批已重试 3 轮/u);
  assert.deepEqual(await page.evaluate(() => window.miguAudioRetries), [
    "模拟歌曲一.wav", "模拟歌曲二.wav", "模拟歌曲一.wav", "模拟歌曲二.wav", "模拟歌曲一.wav", "模拟歌曲二.wav",
  ]);
  assert.equal(captures.length, 1);
  assert.deepEqual((await report()).submitted, []);
  assert.deepEqual((await report()).uploads.map(([kind]) => kind), ["audio"]);
});

test("waits for the whole retry round and gives a late failure only the remaining batch rounds", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, {
    audioRetryFailures: [4, 3],
    audioRetryInitialDelays: [0, 600],
    audioRetryResultDelays: [1_400, 150],
  });
  await assert.rejects(() => runMiguPortal(page, input), /整批已重试 3 轮/u);
  assert.deepEqual(await page.evaluate(() => window.miguAudioRetries), [
    "模拟歌曲一.wav",
    "模拟歌曲一.wav", "模拟歌曲二.wav",
    "模拟歌曲一.wav", "模拟歌曲二.wav",
  ]);
  assert.deepEqual((await report()).submitted, []);
});

test("continues after the official upload dialog removes successful rows and closes itself", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { audioDialogAutoCloses: true });
  const controller = new AbortController();
  input.signal = controller.signal;
  let deadline;
  const recordStep = input.onStep;
  input.onStep = async (step, detail) => {
    if (step === "uploading-audio") deadline = setTimeout(() => controller.abort(), 8_000);
    if (step === "checking-uploaded-audio") clearTimeout(deadline);
    await recordStep(step, detail);
  };
  t.after(() => clearTimeout(deadline));
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual((await report()).submitted, result.publishedTitles);
});

test("an automatically closed audio dialog does not confirm a missing draft", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { audioDialogAutoCloses: true, audioDraftMissing: true });
  await assert.rejects(() => runMiguPortal(page, input), /未能在音频列表逐首确认/u);
  const log = await report();
  assert.deepEqual(log.uploads.map(([kind]) => kind), ["audio"]);
  assert.deepEqual(log.submitted, []);
  assert.deepEqual(log.deleted, []);
});

test("leaves the upload input untouched when Main rejects the file snapshots", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t);
  input.beforeFileUpload = () => { throw Error("MIGU_BATCH_CHANGED"); };
  await assert.rejects(() => runMiguPortal(page, input), { message: "MIGU_BATCH_CHANGED" });
  assert.deepEqual((await report()).uploads, []);
});

test("a generic success message leaves the individual publication outcomes unresolved", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { genericOutcome: true, oldTitles: [] });
  input.template.language = "纯音乐";
  for (const song of input.songs) song.lyricsPath = null;
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, []);
  assert.match(result.warning, /逐曲发布结果/u);
  assert.equal((await report()).allClicks, 1);
  assert.equal((await report()).uploads.some(([kind]) => kind === "lyrics"), false);
  assert.deepEqual((await report()).submitted, ["模拟歌曲一", "模拟歌曲二"]);
  assert.deepEqual((await report()).deleted, []);
});

test("an explicit agreement prompt preserves the batch for manual confirmation", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { agreement: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, []);
  assert.match(result.warning, /确认发布协议/u);
  assert.equal((await report()).acceptedAgreement, false);
  assert.deepEqual((await report()).deleted, []);
});

test("rechecks the chosen rows after persisting the submission boundary", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t);
  input.onStep = async step => {
    if (step === "submitting") {
      assert.deepEqual((await report()).submitted, []);
      await page.locator(".audio-row").filter({ hasText: "已有草稿" }).locator("input[type=checkbox]").check();
    }
  };
  await assert.rejects(() => runMiguPortal(page, input), /勾选范围/u);
  assert.deepEqual((await report()).submitted, []);
  assert.deepEqual((await report()).deleted, []);
});

test("waits for template selection loading and an enabled confirmation button before clicking once", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { slowPublishDialogs: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  assert.equal(await page.evaluate(() => window.miguConfirmClicks), 1);
  assert.equal(await page.evaluate(() => window.miguDialogOperationsWhileLoading), 0);
  assert.deepEqual((await report()).submitted, result.publishedTitles);
});

test("reports remaining publication quota after the portal loading mask clears without clicking again", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { quotaRejected: true });
  const result = await runMiguPortal(page, input);
  assert.match(result.warning, /剩余发布额度为 1 首，本批 2 首超出上限/u);
  assert.equal(await page.locator(".el-loading-mask").isVisible(), false);
  assert.equal(await page.evaluate(() => window.miguConfirmClicks), 1);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual((await report()).deleted, []);
});

test("fills the exact fields of a newly created publication template", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { newTemplate: true, oldTitles: [] });
  Object.assign(input.template, {
    language: "英语",
    genres: ["古典", "世界音乐"],
    copyrightScope: "中国大陆",
    creatorDeclaration: "AI工具二次演绎、改编生成",
  });
  assert.deepEqual(await runMiguPortal(page, input), { publishedTitles: ["模拟歌曲一", "模拟歌曲二"], failedTitles: [] });
  const { copyrightProofPath, ...fields } = input.template;
  assert.deepEqual((await report()).created, fields);
  assert.equal((await report()).template, input.template.name);
});

test("reopens the genre textbox for each selection when the popup closes after each pick", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { newTemplate: true, oldTitles: [], closeGenreMenuAfterPick: true });
  Object.assign(input.template, { genres: ["世界音乐", "流行"], creatorDeclaration: "二次演绎、改编" });
  await runMiguPortal(page, input);
  const { genres, creatorDeclaration } = (await report()).created;
  assert.deepEqual(genres, input.template.genres);
  assert.equal(creatorDeclaration, input.template.creatorDeclaration);
});

test("opens creator declaration and saves on the current portal form with a fixed worldwide scope", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { newTemplate: true, oldTitles: [], fixedCopyrightScope: true });
  input.template.creatorDeclaration = "AI工具二次演绎、改编生成";
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一", "模拟歌曲二"]);
  const { copyrightScope, creatorDeclaration } = (await report()).created;
  assert.equal(copyrightScope, "全球");
  assert.equal(creatorDeclaration, input.template.creatorDeclaration);
});

test("does not save or submit a mainland-only template when the portal offers only worldwide scope", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { newTemplate: true, oldTitles: [], fixedCopyrightScope: true });
  input.template.copyrightScope = "中国大陆";
  await assert.rejects(() => runMiguPortal(page, input), /当前模板编辑页未提供「中国大陆」/u);
  const log = await report();
  assert.equal(log.created, undefined);
  assert.deepEqual(log.submitted, []);
  assert.deepEqual(log.deleted, []);
});

test("never uploads an archived proof even if the template form exposes a file control", { timeout: 20_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { newTemplate: true, oldTitles: [], proofPicker: true });
  input.template.copyrightProofPath = input.songs[0].coverPath;
  assert.deepEqual(await runMiguPortal(page, input), { publishedTitles: ["模拟歌曲一", "模拟歌曲二"], failedTitles: [] });
  const log = await report();
  assert.equal(log.created.name, input.template.name);
  assert.deepEqual(log.uploads.map(([kind]) => kind), ["audio", "lyrics", "cover"]);
  assert.equal(log.acceptedAgreement, false);
});

test("retains a confirmed failure without deleting a replacement audio row", { timeout: 30_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { failedTitle: "模拟歌曲二", replaceAfterSubmission: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, ["模拟歌曲一"]);
  assert.deepEqual(result.failedTitles, ["模拟歌曲二"]);
  assert.match(result.warning, /草稿仍需在官网核对/u);
  assert.deepEqual((await report()).deleted, []);
});

test("correlates the official counted success toast with the exact submitted batch", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input } = await fixture(t, { officialOutcome: true, newAudioDialog: true });
  assert.deepEqual(await runMiguPortal(page, input), { publishedTitles: ["模拟歌曲一", "模拟歌曲二"], failedTitles: [] });
});

test("matches the official partial toast by filename, then keeps deletion scoped to that failed row", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { officialOutcome: true, failedTitle: "模拟歌曲二" });
  assert.deepEqual(await runMiguPortal(page, input), { publishedTitles: ["模拟歌曲一"], failedTitles: ["模拟歌曲二"] });
  assert.deepEqual((await report()).deleted, ["模拟歌曲二"]);
});

test("an official partial count without names leaves all outcomes unresolved", { timeout: 30_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { officialOutcome: true, failedTitle: "模拟歌曲二", namesOmitted: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, []);
  assert.match(result.warning, /逐曲发布结果/u);
  assert.deepEqual((await report()).deleted, []);
});

test("an unexpected failure name prevents inferring accepted titles from a partial count", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, {
    officialOutcome: true, failedTitle: "模拟歌曲二", extraFailureName: true,
  });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, ["模拟歌曲二"]);
  assert.match(result.warning, /逐曲发布结果/u);
  assert.deepEqual((await report()).deleted, ["模拟歌曲二"]);
});

test("an official toast from before the submit click does not count as a receipt", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { genericOutcome: true, staleReceipt: true });
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, []);
  assert.match(result.warning, /逐曲发布结果/u);
  assert.deepEqual((await report()).deleted, []);
});

test("reports the official missing-lyrics notice without switching publication categories", { timeout: 15_000 }, async t => {
  const { runMiguPortal, page, input, report } = await fixture(t, { missingLyricsWarning: true });
  input.template.language = "纯音乐";
  for (const song of input.songs) song.lyricsPath = null;
  const result = await runMiguPortal(page, input);
  assert.deepEqual(result.publishedTitles, []);
  assert.deepEqual(result.failedTitles, []);
  assert.match(result.warning, /补充歌词/u);
  const log = await report();
  assert.deepEqual(log.submitted, []);
  assert.deepEqual(log.deleted, []);
});
