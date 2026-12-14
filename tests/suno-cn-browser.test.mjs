import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { headlessChromiumOptions, launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const bundle = path.join(process.env.RAINFALL_TEST_OUTPUT_DIR
  ? path.resolve(process.env.RAINFALL_TEST_OUTPUT_DIR) : path.resolve("output"), "suno-cn-browser-test.cjs");
await fs.mkdir(path.dirname(bundle), { recursive: true });
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { runSunoCnBrowser } from './src/main/suno-cn-browser-page';
  export { createPuleBrowserJobs } from './src/main/pule-browser';
  export { PlatformBrowserSessions } from './src/main/browser-accounts';
  export { platformPageUrls, sunoCnOrigin } from './src/shared/platform-directory';
  export { cleanPuleGeneratedText } from './src/shared/pule-browser';
` }, bundle: true, platform: "node", format: "cjs", packages: "external", outfile: bundle });
const { runSunoCnBrowser, createPuleBrowserJobs, PlatformBrowserSessions, platformPageUrls, sunoCnOrigin, cleanPuleGeneratedText } = createRequire(import.meta.url)(bundle);
const html = await fs.readFile(new URL("./fixtures/suno-cn-browser.html", import.meta.url), "utf8");

test("苏诺之音新歌已生成但更多按钮缺失时先保存歌曲身份", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "text-result-no-more") })
    : route.abort());
  const page = await context.newPage();
  const requestId = randomUUID();
  const checkpoints = [];
  await assert.rejects(() => runSunoCnBrowser(page, {
    requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠",
    lyrics: "", instrumental: true,
  }, {
    guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: () => {},
    identify: (ids, rows) => checkpoints.push({ ids, rows }),
    approveCover: () => assert.fail("No cover requested"), generateCover: () => {},
    saveWave: () => assert.fail("Generation phase cannot download WAVs"),
  }, { control: 350, generation: 800, lyricPreflight: 50, poll: 20, prepareOnly: true }),
  { message: "SUNO_CN_RENAME_MENU_UNAVAILABLE" });
  assert.deepEqual(checkpoints, [{
    ids: [requestId + ":A", requestId + ":B"],
    rows: [
      { providerId: "A", title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
      { providerId: "B", title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
    ],
  }]);
});

test("苏诺之音按 A 改名下载再 B 改名下载", { timeout: 12_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "text-sequential") })
    : route.abort());
  const page = await context.newPage(), traces = [], saved = [];
  page.on("console", message => {
    if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
  });
  const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    creationMode: "text", title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠",
    inspiration: "五音助眠", lyrics: "", instrumental: true };
  await runSunoCnBrowser(page, input, {
    guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: () => {}, identify: () => {},
    approveCover: () => assert.fail("Unexpected cover credits"), generateCover: () => {},
    saveWave: async (version, _id, file) => {
      const bytes = await fs.readFile(await file.path());
      saved.push([version, bytes.readInt16LE(44)]);
    },
  }, { control: 1200, generation: 2000, lyricPreflight: 80, prepare: 1600, downloadStart: 750, menuOpen: 0, poll: 25 });
  assert.deepEqual(traces, ["text-mode", "text-create", "rename:A:窗边的灯", "download:A", "rename:B:灯外的雨", "download:B"]);
  assert.deepEqual(saved, [["A", 100], ["B", 200]]);
});

test("苏诺之音文生音乐在 B 版改名失败前保存原曲检查点，重开后只下载原 WAV", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  let scenario = "text-rename-partial";
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", scenario) })
    : route.abort());
  const traces = [], rowCheckpoints = [];
  let checkpointBeforeSecondRename;
  const observe = page => page.on("console", message => {
    if (!message.text().startsWith("fixture:")) return;
    const trace = JSON.parse(message.text().slice(8));
    traces.push(trace);
    if (trace === "rename-menu-unavailable:B") checkpointBeforeSecondRename = rowCheckpoints.at(-1);
  });
  const page = await context.newPage();
  observe(page);
  const requestId = randomUUID();
  const input = {
    requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠",
    lyrics: "", instrumental: true,
  };
  const time = { control: 1200, generation: 2000, lyricPreflight: 80, prepare: 1600, downloadStart: 750, poll: 25 };
  const charges = [];
  const hooks = {
    guard: () => {}, step: () => {}, validateAudio: () => {},
    beforeCharge: kind => charges.push(kind),
    identify: (ids, rows) => {
      assert.deepEqual(ids, [requestId + ":A", requestId + ":B"]);
      rowCheckpoints.push(rows);
    },
    approveCover: () => assert.fail("This test does not request cover credits"),
    generateCover: () => {},
    saveWave: () => assert.fail("Generation phase cannot download WAVs"),
  };
  await assert.rejects(() => runSunoCnBrowser(page, input, hooks, { ...time, prepareOnly: true }),
    { message: "SUNO_CN_RENAME_MENU_UNAVAILABLE" });
  assert.deepEqual(charges, ["generation"]);
  assert.deepEqual(traces, ["text-mode", "text-create", "rename:A:窗边的灯", "rename-menu-unavailable:B"]);
  assert.equal(rowCheckpoints[0], undefined);
  const resumeRows = rowCheckpoints.at(-1);
  assert.deepEqual(resumeRows, [
    { title: input.title, createdAt: "2026-01-02 03:04:05" },
    { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
  ]);
  assert.deepEqual(checkpointBeforeSecondRename, resumeRows);

  await page.close();
  scenario = "text-rename-resume";
  const resumed = await context.newPage();
  observe(resumed);
  const saved = [];
  await runSunoCnBrowser(resumed, input, {
    ...hooks,
    beforeGeneration: () => assert.fail("Recovery must not start another generation"),
    beforeCharge: () => assert.fail("Recovery must not charge generation credits"),
    identify: () => assert.fail("Recovery must use the saved original pair"),
    saveWave: async (version, id, file, title) => {
      const bytes = await fs.readFile(await file.path());
      saved.push({ version, id, title, sample: bytes.readInt16LE(44) });
    },
  }, { ...time, resumeRows });
  assert.deepEqual(traces.slice(4), ["download:A", "download:B"]);
  assert.deepEqual(saved, [
    { version: "A", id: requestId + ":A", title: input.title, sample: 100 },
    { version: "B", id: requestId + ":B", title: input.alternateTitle, sample: 200 },
  ]);
});


for (const scenario of ["recovers", "exhausts", "identity changes"]) {
  test(`苏诺之音原 WAV 菜单重试 ${scenario}`, { timeout: 15_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    let documents = 0;
    await context.route("**/*", route => {
      if (route.request().url() !== sunoCnOrigin + "/home/") return route.abort();
      documents++;
      const missing = scenario === "recovers"
        ? (documents < 4 ? "B" : null)
        : scenario === "exhausts" ? (documents < 3 ? "A" : "B")
        : (documents === 1 ? "B" : null);
      const body = html.replace("SCENARIO", "default").replace("</script>", `
        const first = song("A", firstTitle);
        const second = song("B", originalTitle, createdAt);
        list.replaceChildren(${documents === 1
          ? "first, second"
          : 'song("other", originalTitle, "2026-01-02 01:00:00"), second, first'});
        const openExport = byId("export").onmouseenter;
        byId("export").onmouseenter = event => {
          openExport(event);
          const id = rowKeys.get(activeSong);
          log("menu:" + id);
          byId("wave-request").textContent = id === ${JSON.stringify(missing)}
            ? "下载原始音频" : "下载WAV音频";
        };
      </script>`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    const page = await context.newPage();
    const trace = [], steps = [], saved = [], covers = [];
    page.on("console", message => {
      if (message.text().startsWith("fixture:")) trace.push(JSON.parse(message.text().slice(8)));
    });
    const requestId = randomUUID();
    const input = {
      requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "窗边的灯", alternateTitle: "灯外的雨", lyrics: "", style: "五音助眠", instrumental: true,
    };
    const run = runSunoCnBrowser(page, input, {
      guard: () => {}, step: step => steps.push(step), validateAudio: () => {},
      beforeGeneration: () => assert.fail("Recovery started another generation"),
      beforeCharge: () => assert.fail("Recovery consumed generation credits"),
      identify: () => assert.fail("Recovery lost the original receipt"),
      audioProgress: async (phase, version) => {
        if (scenario === "identity changes" && documents === 2 && phase === "preparing" && version === "B") {
          await page.locator(".song-meta").filter({ hasText: "2026-01-02 03:04:05" }).evaluate(meta => {
            meta.textContent = "2026-01-02 05:00:00";
          });
        }
      },
      approveCover: () => assert.fail("Recovery requested cover credits"),
      generateCover: async (version, id, title) => covers.push({ version, id, title }),
      saveWave: async (version, id, file, title) => {
        const bytes = await fs.readFile(await file.path());
        saved.push({ version, id, title, sample: bytes.readInt16LE(44) });
      },
    }, {
      control: 750, prepare: 1600, downloadStart: 700, poll: 25,
      resumeRows: [
        { providerId: "A", title: input.title },
        { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
      ],
    });
    const first = { version: "A", id: requestId + ":A", title: input.title };
    const second = { version: "B", id: requestId + ":B", title: input.alternateTitle };
    if (scenario === "recovers") {
      await run;
      assert.deepEqual(trace, ["menu:A", "download:A", "menu:B", "menu:B", "menu:B", "menu:B", "download:B"]);
      assert.deepEqual(saved, [{ ...first, sample: 100 }, { ...second, sample: 200 }]);
      assert.deepEqual(covers, [first, second]);
    } else if (scenario === "identity changes") {
      await assert.rejects(run, { message: "SUNO_CN_RESULT_UNCLEAR" });
      assert.deepEqual(saved, [{ ...first, sample: 100 }]);
      assert.deepEqual(trace, ["menu:A", "download:A", "menu:B"]);
      assert.deepEqual(covers, []);
    } else {
      await assert.rejects(run, { message: "SUNO_CN_WAV_MENU_UNAVAILABLE" });
      assert.deepEqual(saved, [{ ...first, sample: 100 }]);
      assert.deepEqual(trace, ["menu:A", "menu:A", "menu:A", "download:A", "menu:B", "menu:B"]);
      assert.deepEqual(covers, []);
    }
    const expectedLoads = scenario === "identity changes" ? 2 : 4;
    assert.equal(documents, expectedLoads);
    assert.equal(steps.filter(step => step === "opening").length, expectedLoads);
  });
}

test("苏诺之音续取拒绝将同一条官网作品用于 A、B 两版", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const createdAt = "2026-01-02 03:04:05";
  const body = html.replace("SCENARIO", "default").replace("</script>", `
    const original = song("A", "窗边的灯", ${JSON.stringify(createdAt)});
    original.dataset.id = "fixture-a";
    list.replaceChildren(original);
  </script>`);
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body })
    : route.abort());
  const page = await context.newPage();
  const downloads = [];
  const input = {
    requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", lyrics: "", instrumental: true,
  };
  await assert.rejects(() => runSunoCnBrowser(page, input, {
    guard: () => {}, step: () => {}, validateAudio: () => {},
    beforeGeneration: () => assert.fail("Recovery must not start another generation"),
    beforeCharge: () => assert.fail("Recovery must not charge generation credits"),
    identify: () => assert.fail("Recovery must use the saved original pair"),
    approveCover: () => assert.fail("Recovery does not request cover credits"),
    generateCover: () => {},
    saveWave: version => { downloads.push(version); },
  }, {
    control: 1800, prepare: 1700, downloadStart: 800, poll: 25,
    resumeRows: [{ providerId: "fixture-a", title: "原 A 版", createdAt }, { title: input.title, createdAt }],
  }), { message: "SUNO_CN_WAV_RECOVERY_PAIR_CONFLICT" });
  assert.deepEqual(downloads, []);
});

for (const scenario of ["vocal", "instrumental", "structured-lyrics-preflight-both", "structured-lyrics-preflight-original",
  "structured-lyrics-preflight-pronunciation", "structured-lyrics-preflight-checked-only",
  "structured-lyrics-no-preflight", "structured-lyrics-instrumental",
  "create-label-vocal", "create-label-instrumental",
  "create-label-native-download", "current-ui", "latest-ui", "latest-ui-menu-scroll", "latest-ui-site-menu-preopened", "latest-ui-site-menu-second-preopened", "latest-ui-site-menu-rerender", "latest-ui-site-menu-accessible-label", "latest-ui-site-menu-nested-mega", "latest-ui-site-menu-aria-lag", "latest-ui-site-menu-with-legacy-list", "latest-ui-wav-timeout", "latest-ui-wav-timeout-b", "latest-ui-wav-exhausted", "create-label-three", "long-cover-prompt", "cover-rejection", "wav-label-variant", "wav-menu-missing", "wav-menu-retry-b",
  "wav-menu-shared-budget", "wav-menu-replaced-b", "wav-menu-stop-b", "wav-prepare-timeout",
  "wav-prepare-rejected", "wav-download-not-started", "unchanged", "signed-out", "account-origin", "login-hydration", "layout-overflow", "generation-repaint", "already-pending",
  "submit-blocked", "vocal-conflict", "insufficient-credits"]) {
  test(`苏诺之音 ${scenario} uses scoped controls and archives only the confirmed pair`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    const temp = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-cn-"));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(root)), temp);
      await fs.rm(root, { recursive: true, force: true });
    });
    const archiveRoot = path.join(root, "归档");
    await fs.mkdir(archiveRoot);
    const page = await context.newPage();
    const navigations = [], traces = [];
    const invite = new URL(platformPageUrls.suno_cn);
    const creation = sunoCnOrigin + "/home/#/create?from=invite&invite_id=11619989&model=suno";
    await context.route("**/*", async route => {
      const url = route.request().url();
      if (scenario === "vocal" && url === invite.origin + "/home/") {
        await route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(creation)})</script>` });
      } else if (route.request().resourceType() === "document" && [invite.origin, sunoCnOrigin].some(origin => url === origin + "/home/")) {
        const state = scenario === "account-origin" && url.startsWith(invite.origin + "/") ? "signed-out" : scenario;
        await route.fulfill({ contentType: "text/html", body: html.replace("SCENARIO", state) });
      } else await route.abort();
    });
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    page.on("console", message => { if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8))); });
    page.on("pageerror", error => { traces.push(error.message); });

    const cover = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#222244" } }).png().toBuffer();
    const coverPrompts = [];
    const coverProfiles = [];
    const selectedCover = scenario === "cover-rejection" ? {
      profileId: randomUUID(), expectedRevision: 1, providerId: "zhipu_image", modelId: "glm-image",
    } : undefined;
    const miguArchive = scenario === "cover-rejection" ? {
      A: ["咪咕音乐", "账号", "民谣", "甲名称"], B: ["咪咕音乐", "账号", "民谣", "乙名称"],
    } : undefined;
    const structured = scenario.startsWith("structured-lyrics-");
    const instrumental = ["instrumental", "create-label-instrumental", "structured-lyrics-instrumental", "latest-ui-site-menu-preopened", "latest-ui-site-menu-second-preopened", "latest-ui-site-menu-rerender"].includes(scenario);
    let pageRuns = 0, stopRequested = false;
    const jobs = createPuleBrowserJobs({
      root, provider: "suno_cn", captureWorkspace: () => () => {}, chooseAudio: async () => null,
      scope: async (_accountId, _artistId, _publication, coverImage) => ({ accountName: "账号", gender: "female", timbre: "小川",
        timbreWeight: 0, styleWeight: 63.4, songType: instrumental ? "instrumental" : "vocal",
        archiveRoot, archiveFolderNames: { A: "账号_甲_引擎", B: "账号_乙_引擎" }, singers: { A: "甲", B: "乙" },
        archiveFolderParts: miguArchive,
        coverProfile: coverImage ? { profileId: coverImage.profileId, expectedRevision: coverImage.expectedRevision, modelId: coverImage.modelId }
          : { profileId: randomUUID(), expectedRevision: 1 } }),
      coverScope: async (folders, choice) => {
        assert.equal(folders, undefined);
        const { expectedRevision, ...image } = selectedCover;
        assert.deepEqual(choice, image);
        return { archiveRoot, coverProfile: { profileId: image.profileId, expectedRevision: expectedRevision + 1, modelId: image.modelId } };
      },
      credentials: { apiCredentialStatus: async () => ({ configured: true }),
        generatePlanCover: async (profile, prompt, before) => {
          await before();
          coverProfiles.push(profile);
          coverPrompts.push(prompt);
          if (scenario === "cover-rejection" && coverPrompts.length === 1) throw Error("IMAGE_HTTP_400", { cause: "1301" });
          if (Array.from(prompt).length > 256 || Buffer.byteLength(prompt) > 900) throw Error("IMAGE_HTTP_400");
          return cover;
        } },
      withPage: async (_id, _signal, run) => { pageRuns++; await run(page); },
      run: (page, input, hooks) => runSunoCnBrowser(page, input, {
        ...hooks,
        guard: () => {
          if (scenario === "wav-menu-stop-b" && traces.includes("menu:B:1") && !stopRequested) {
            stopRequested = true;
            jobs.stop({ id: jobs.status()[0].id });
          }
          return hooks.guard();
        },
        beforeCharge: async (...args) => {
          await hooks.beforeCharge(...args);
          if (scenario === "submit-blocked") await page.locator(".suno-custom-create-action").evaluate(button => { button.disabled = true; });
        },
      }, { control: scenario === "latest-ui-site-menu-with-legacy-list" ? 900
        : scenario.startsWith("wav-menu-") ? 600 : 2000, generation: 2200, lyricPreflight: 150,
        prepare: scenario.startsWith("latest-ui-wav-") ? 650 : 15 * 60_000,
        download: 3600, downloadStart: 550, menuOpen: 20, poll: 30 }),
    });
    const title = scenario === "unchanged" ? "旧歌" : "窗边的灯";
    const lyrics = structured
      ? ["", "  [Verse 1 | 慢板 | 中阮 | 弱]", "歌词~‿∧，  还有  一句。", "", "[Interlude · 过门]", "（收声）", "> 还有一行...  ", ""].join("\n")
      : scenario === "long-cover-prompt" ? "[Verse]\n我在窗边等你\n" + "雨滴落在窗台上\n".repeat(93) : "我在窗边等你";
    const style = scenario === "long-cover-prompt" ? "怀旧慢板，老电影的褪色光影".repeat(40) : "怀旧慢板";
    const alternateTitle = "灯外的雨";
    const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: structured ? `《${title}》` : title,
      alternateTitle: structured ? `《${alternateTitle}》` : alternateTitle,
      lyrics: structured ? lyrics.replaceAll("\n", "\r\n") : instrumental ? "" : lyrics, style, instrumental,
      ...(selectedCover && { coverImage: selectedCover }),
      ...(miguArchive && { publication: { platform: "migu", accountId: randomUUID(), templateId: randomUUID() } }) };
    await jobs.start(input);
    if (structured) await jobs.start(input);
    for (let attempt = 0; attempt < 160 && jobs.status()[0]?.status === "running"; attempt++) await delay(40);
    const job = jobs.status()[0];
    if (scenario === "account-origin" || scenario === "login-hydration") assert.equal(job.status, "completed", job.code);
    assert.equal(navigations[0], creation);
    if (scenario.startsWith("wav-menu-")) {
      const expectedLoads = ["wav-menu-missing", "wav-menu-retry-b"].includes(scenario) ? 4
        : scenario === "wav-menu-shared-budget" ? 2 : 1;
      assert.deepEqual(navigations, Array(expectedLoads).fill(creation));
    }
    if (["latest-ui-wav-timeout", "latest-ui-wav-timeout-b"].includes(scenario))
      assert.deepEqual(navigations, [creation, creation]);
    if (scenario === "latest-ui-wav-exhausted") assert.deepEqual(navigations, Array(4).fill(creation));
    if (scenario === "signed-out" || scenario === "already-pending") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, scenario === "signed-out" ? "SUNO_CN_LOGIN_REQUIRED" : "SUNO_CN_EXISTING_GENERATION");
      assert.equal(job.chargeAttempts, undefined);
      assert.deepEqual(traces, []);
      return;
    }
    if (scenario === "submit-blocked") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_SUBMIT_UNCONFIRMED");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(traces, []);
      assert.deepEqual(job.files, []);
      return;
    }
    if (scenario === "create-label-three") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, "SUNO_CN_SUBMIT_UNAVAILABLE");
      assert.equal(job.chargeAttempts, undefined);
      assert.deepEqual(traces, []);
      return;
    }
    if (scenario === "vocal-conflict" || scenario === "insufficient-credits") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, scenario === "vocal-conflict" ? "SUNO_CN_VOCAL_STYLE_CONFLICT" : "SUNO_CN_INSUFFICIENT_CREDITS");
      assert.deepEqual(traces, ["preflight"]);
      assert.deepEqual(job.files, []);
      return;
    }
    if (scenario === "layout-overflow")
      assert.equal(await page.locator(".main-shell").getAttribute("data-scroll-after-mode"), "0,0");
    if (scenario.startsWith("create-label-")) assert.equal(job.status, "completed", job.code);
    assert.deepEqual(traces[0], { title, lyrics: instrumental ? "" : lyrics, style: cleanPuleGeneratedText(input.style), instrumental,
      voice: instrumental ? "随机" : "女声", timbre: instrumental ? "" : "小川", weights: instrumental ? [25, 50] : [0, 63] },
    `submission for ${scenario}: ${JSON.stringify({ job, traces })}`);
    if (scenario === "unchanged") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_FIRST_TITLE_UNCHANGED");
      assert.equal(job.files.length, 0);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "wav-menu-missing" || scenario === "wav-menu-shared-budget") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_WAV_MENU_UNAVAILABLE");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(job.songIds, [input.requestId + ":A", input.requestId + ":B"]);
      assert.deepEqual(traces.slice(1), scenario === "wav-menu-missing"
        ? ["menu:A:1", "menu:A:2", "menu:A:3", "menu:A:4"]
        : ["menu:A:1", "menu:A:2", "prepare:A:1", "menu:A:3", "prepare:A:2", "download:A", "menu:A:4"]);
      assert.equal(job.files.length, 0);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "latest-ui-wav-exhausted") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_WAV_UNAVAILABLE");
      assert.equal(job.files.length, 0);
      assert.deepEqual(traces.slice(1), ["prepare:A:1", "prepare:A:2", "prepare:A:3", "prepare:A:4"]);
      return;
    }
    if (scenario === "wav-menu-replaced-b" || scenario === "wav-menu-stop-b") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, scenario === "wav-menu-replaced-b" ? "SUNO_CN_RESULT_UNCLEAR" : "PULE_STOPPED");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(job.songIds, [input.requestId + ":A", input.requestId + ":B"]);
      assert.deepEqual(job.files.map(file => file.version), ["A"]);
      assert.deepEqual(traces.slice(1), ["menu:A:1", "download:A", "rename:B:灯外的雨", "menu:B:1"]);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "cover-rejection") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "PULE_COVER_HTTP_400");
      assert.equal(job.coverErrorCode, "1301");
      assert.deepEqual(job.files.map(file => file.version), ["A", "B"]);
      assert.deepEqual(job.files.map(file => path.dirname(file.path)), [
        path.join(archiveRoot, ...miguArchive.A), path.join(archiveRoot, ...miguArchive.B),
      ]);
      assert.deepEqual(job.coverAttempts, ["A"]);
      assert.deepEqual(job.coverImage, { providerId: "zhipu_image", modelId: "glm-image" });
      await jobs.retryCovers({ id: job.id });
      for (let attempt = 0; attempt < 100 && jobs.status()[0].status === "running"; attempt++) await delay(20);
      const retried = jobs.history()[0];
      assert.equal(retried.status, "completed", retried.code);
      assert.equal(pageRuns, 1);
      assert.deepEqual(coverPrompts, [coverPrompts[0], coverPrompts[0]]);
      assert.deepEqual(coverProfiles.map(profile => [profile.profileId, profile.expectedRevision, profile.modelId]),
        [1, 2].map(revision => [selectedCover.profileId, revision, selectedCover.modelId]));
      assert.ok(retried.files.every(file => file.cover?.path === file.path.replace(/\.wav$/u, ".png")));
      assert.deepEqual(await fs.readFile(retried.files[1].cover.path), await fs.readFile(retried.files[0].cover.path));
      return;
    }
    assert.equal(job.status, "completed", `${job.code ?? ""} ${JSON.stringify(traces)}`);
    if (scenario === "latest-ui-site-menu-with-legacy-list") assert.deepEqual(navigations, [creation]);
    assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
    const downloadTrace = scenario === "wav-menu-retry-b"
      ? ["menu:A:1", "download:A", "menu:B:1", "menu:B:2", "menu:B:3", "menu:B:4", "download:B"]
      : scenario === "wav-prepare-timeout" || scenario === "wav-prepare-rejected"
      ? ["prepare:A:1", "prepare:A:2", "download:A", "prepare:B:1", "download:B"]
      : scenario === "latest-ui-wav-timeout"
      ? ["prepare:A:1", "prepare:A:2", "download:A", "download:B"]
      : scenario === "latest-ui-wav-timeout-b"
      ? ["download:A", "prepare:B:1", "prepare:B:2", "download:B"]
      : scenario === "wav-download-not-started" ? ["download:A", "download:A", "download:B"] : ["download:A", "download:B"];
    const usesCheckedLyrics = ["structured-lyrics-preflight-both", "structured-lyrics-preflight-checked-only"].includes(scenario);
    const usesOriginalLyrics = ["structured-lyrics-preflight-original", "structured-lyrics-preflight-pronunciation"].includes(scenario);
    const preflightTrace = usesCheckedLyrics ? ["lyrics-confirm:checked"] : usesOriginalLyrics ? ["lyrics-confirm:original"] : [];
    if (scenario === "latest-ui-menu-scroll") assert.equal(traces.filter(trace => trace === "scroll:menu").length, 1);
    const firstB = downloadTrace.findIndex(trace => /^(?:menu|prepare|download):B/u.test(trace));
    assert.deepEqual(traces.slice(1).filter(trace => trace !== "scroll:menu"), [
      ...preflightTrace, ...downloadTrace.slice(0, firstB), "rename:B:灯外的雨", ...downloadTrace.slice(firstB),
    ]);
    if (structured) {
      assert.equal(pageRuns, 1);
      assert.equal(traces.filter(trace => typeof trace === "object").length, 1);
      if (usesCheckedLyrics) assert.equal(await page.locator("#lyrics").inputValue(), "网站校验后的歌词");
    }
    assert.deepEqual(job.files.map(file => file.name), [title + ".wav", alternateTitle + ".wav"]);
    for (const [index, file] of job.files.entries()) {
      const folder = ["账号_甲_引擎", "账号_乙_引擎"][index];
      const recording = path.parse(file.path);
      assert.equal(recording.dir, path.join(archiveRoot, folder));
      const companion = instrumental ? cleanPuleGeneratedText(style) : input.lyrics;
      assert.deepEqual(await fs.readFile(file.lyrics.path), Buffer.from(companion, "utf8"));
      assert.equal(file.cover.path, path.join(recording.dir, recording.name + ".png"));
    }
    if (structured) return;
    assert.equal(coverPrompts.length, 1);
    assert.deepEqual(await fs.readFile(job.files[0].cover.path), await fs.readFile(job.files[1].cover.path));
    if (scenario === "long-cover-prompt") {
      for (const prompt of coverPrompts) assert.match(prompt, /我在窗边等你/u);
    }
  });
}

test("苏诺任务使用同一账号的持久登录会话，并各自拥有浏览器窗口", { timeout: 12_000 }, async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-task-windows-"));
  const official = sunoCnOrigin + "/home/";
  const route = context => context.route("**/*", request => request.request().url() === official
    ? request.fulfill({ contentType: "text/html", body: "<h1>本地账号网页替身</h1>" }) : request.abort());
  let accountContext;
  const sessions = new PlatformBrowserSessions(root, async profile => {
    accountContext = await chromium.launchPersistentContext(profile, headlessChromiumOptions(chromium));
    await route(accountContext);
    return accountContext;
  }, async (_provider, storageState) => {
    const browser = await launchHeadlessChromium(chromium);
    const context = await browser.newContext({ storageState });
    await route(context);
    return { context, close: () => browser.close() };
  });
  t.after(async () => {
    await sessions.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const account = { id: randomUUID(), name: "测试账号", provider: "suno_cn", dailyLimit: 1 };
  await sessions.open(account, official, () => {});
  const accountPage = accountContext.pages()[0];
  await accountPage.evaluate(() => localStorage.setItem("fixture-login", "current"));

  const scopes = [randomUUID(), randomUUID()].map(runId => ({ runId, accountId: account.id, provider: account.provider }));
  const signal = new AbortController().signal;
  const firstReady = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const first = sessions.withTaskMusicPage(scopes[0], signal, async page => {
    await page.goto(official);
    assert.equal(await page.evaluate(() => localStorage.getItem("fixture-login")), "current");
    await page.evaluate(() => {
      localStorage.setItem("fixture-login", "renewed");
      sessionStorage.setItem("fixture-page", "A");
    });
    firstReady.resolve(page);
    await finish.promise;
  });
  const windowId = async page => {
    const client = await page.context().newCDPSession(page);
    try { return (await client.send("Browser.getWindowForTarget")).windowId; }
    finally { await client.detach(); }
  };
  try {
    const pageA = await Promise.race([firstReady.promise, first.then(() => assert.fail("missing task window"))]);
    await sessions.withTaskMusicPage(scopes[1], signal, async pageB => {
      await pageB.goto(official);
      assert.equal(await pageB.evaluate(() => localStorage.getItem("fixture-login")), "renewed");
      assert.equal(await pageB.evaluate(() => sessionStorage.getItem("fixture-page")), null);
      assert.notEqual(await windowId(pageA), await windowId(pageB));
      assert.notEqual(await windowId(accountPage), await windowId(pageB));
      await sessions.closeTaskWindow(scopes[0].runId);
      assert.equal(pageA.isClosed(), true);
      assert.equal(pageB.isClosed(), false);
      assert.equal(accountPage.isClosed(), false);
    });
    await sessions.closeTaskWindow(scopes[1].runId);
  } finally {
    finish.resolve();
    await first;
  }
  await sessions.closeAccount(account.id);
  const reopened = { ...scopes[0], runId: randomUUID() };
  await sessions.withTaskMusicPage(reopened, signal, async page => {
    await page.goto(official);
    assert.equal(await page.evaluate(() => localStorage.getItem("fixture-login")), "renewed");
    await sessions.open(account, official, () => {});
    const accountTab = accountContext.pages().find(tab => tab !== page);
    assert.equal(accountTab.url(), official);
    assert.notEqual(await windowId(page), await windowId(accountTab));
  });
});

test("苏诺之音历史封面失败可复用已保存的 WAV 和歌词，补齐缺失的封面", async t => {
  for (const priorCover of [false, true]) await t.test(priorCover ? "保留已生成的 B 版封面" : "恢复两版旧记录", async t => {
    const temp = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-cover-"));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(root)), temp);
      await fs.rm(root, { recursive: true, force: true });
    });
    const archiveRoot = path.join(root, "归档");
    const journalRoot = path.join(root, "runtime", "suno-cn-browser-jobs");
    await fs.mkdir(journalRoot, { recursive: true });
    const wav = Buffer.alloc(48);
    wav.write("RIFF", 0);
    wav.write("WAVE", 8);
    const image = await sharp({ create: { width: 768, height: 768, channels: 3, background: "#222244" } }).png().toBuffer();
    const folders = { A: "账号_甲_引擎", B: "账号_乙_引擎" };
    const songIds = ["saved-a", "saved-b"];
    const files = await Promise.all(["窗边的灯", "灯外的雨"].map(async (title, index) => {
      const version = index ? "B" : "A";
      const parent = path.join(archiveRoot, folders[version]);
      const directory = index ? path.join(parent, title + " (2)") : parent;
      await fs.mkdir(directory, { recursive: true });
      const saved = extension => ({ path: path.join(directory, title + extension), name: title + extension });
      const file = { ...saved(".wav"), version, songId: songIds[index], lyrics: saved(".txt") };
      await Promise.all([fs.writeFile(file.path, wav), fs.writeFile(file.lyrics.path, "我在窗边等你")]);
      if (priorCover && index) {
        file.cover = saved(".png");
        await fs.writeFile(file.cover.path, image);
      }
      return file;
    }));
    const id = randomUUID();
    const chargeAttempts = [{ kind: "generation" }];
    const job = { id, accountId: randomUUID(), title: "窗边的灯", status: priorCover ? "running" : "needs_review", step: "cover",
      code: "PULE_COVER_HTTP_400", updatedAt: new Date().toISOString(), files, songIds,
      possibleCharge: "generation", chargeAttempts, coverAttempts: ["A"] };
    const journal = path.join(journalRoot, id + ".json");
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job }));
    const prompts = [];
    const jobs = createPuleBrowserJobs({ root, provider: "suno_cn", captureWorkspace: () => () => {},
      coverScope: async requestedFolders => {
        assert.deepEqual(requestedFolders, folders);
        return { archiveRoot, coverProfile: { profileId: randomUUID(), expectedRevision: 1 },
          coverResolution: 1440, singers: { A: "甲", B: "乙" } };
      },
      scope: async () => assert.fail("cover recovery must not start song generation"),
      withPage: async () => assert.fail("cover recovery must not open a Suno page"),
      credentials: { apiCredentialStatus: async () => ({ configured: true }),
        generatePlanCover: async (_profile, prompt, before) => { await before(); prompts.push(prompt); return image; } },
    });
    const outside = path.join(root, "unrelated.txt");
    await fs.writeFile(outside, "unrelated text");
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job: { ...job, files: [
      { ...files[0], lyrics: { ...files[0].lyrics, path: outside } }, files[1],
    ] } }));
    await assert.rejects(jobs.retryCovers({ id }), /PULE_COVER_SOURCE_UNAVAILABLE/u);
    assert.deepEqual(prompts, []);
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job }));
    await jobs.retryCovers({ id });
    for (let attempt = 0; attempt < 100 && jobs.status()[0].status === "running"; attempt++) await delay(20);
    const result = jobs.history()[0];
    assert.equal(result.status, "completed", result.code);
    assert.equal(result.id, id);
    assert.deepEqual(result.chargeAttempts, chargeAttempts);
    assert.deepEqual(result.songIds, songIds);
    assert.equal(prompts.length, priorCover ? 0 : 1);
    if (!priorCover) assert.match(prompts[0], /窗边的灯.*我在窗边等你/u);
    for (const [index, file] of result.files.entries()) {
      assert.deepEqual(await fs.readFile(file.path), wav);
      assert.equal(await fs.readFile(file.lyrics.path, "utf8"), "我在窗边等你");
      assert.equal(file.cover.path, file.path.replace(/\.wav$/u, ".png"));
      const bytes = await fs.readFile(file.cover.path);
      if (priorCover && index) assert.deepEqual(bytes, image);
      else assert.equal((await sharp(bytes).metadata()).width, 1440);
    }
  });
});
