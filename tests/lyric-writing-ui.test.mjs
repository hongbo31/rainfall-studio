import test from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const { outputFiles } = await build({
  entryPoints: ["src/renderer/main.tsx"],
  bundle: true,
  write: false,
  outdir: "build",
});

async function lyricPage(t) {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><div id="root"></div>' })
    : route.abort());
  const mount = async () => {
    await page.goto(url);
    await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
    await page.getByRole("button", { name: "AI作词", exact: true }).click();
  };
  return { page, mount };
}

test("AI lyric history loads older records in bounded pages", async t => {
  const { page, mount } = await lyricPage(t);
  await page.addInitScript(() => {
    const first = { id: "first", state: "complete", phase: "generate", inspiration: "第一首", createdAt: "2026-12-02T00:00:00.000Z", versions: [] };
    const second = { ...first, id: "second", inspiration: "第二首" };
    let pageCalls = 0;
    const snapshot = { mode: "production", artists: [], works: [], series: [], exceptions: [], revisions: [], runs: [], assets: [],
      accountLocalArtists: [], resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } } };
    const responses = {
      snapshot: () => snapshot,
      runtime: () => ({}),
      "apiProfile.list": () => [],
      "generationConfig.read": () => ({ roles: { text: null, image: null, music: null } }),
      "promptLibrary.list": () => [],
    };
    window.rainfall = { call: async (method, input) => {
      if (method === "lyricWriting.list") {
        pageCalls++;
        window.historyPageCalls = pageCalls;
        return { ok: true, value: { items: input?.cursor ? [second] : [first], hasMore: !input?.cursor,
          nextCursor: input?.cursor ? null : { createdAt: first.createdAt, table: "lyricJobs", rowId: 1 } } };
      }
      if (!(method in responses)) throw Error("Unexpected call: " + method);
      return { ok: true, value: responses[method]() };
    } };
  });
  await mount();
  await expect(page.getByText("第一首 · 已完成", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "加载更多", exact: true }).click();
  await expect(page.getByText("第二首 · 已完成", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.historyPageCalls)).toBe(2);
});

test("vocal writing shows draft, review and naming, then all actions use the optimized lyrics verbatim", async t => {
  const { page, mount } = await lyricPage(t);
  const original = { style: "民谣", language: "中文", lyrics: "[Verse 1 | 慢板 | 中阮]\n我在窗边等你~\n\n（收声）" };
  const optimized = { ...original, lyrics: "[Verse 1 | 慢板 | 中阮]\n我把门灯调亮了一格~\n\n（收声）",
    review: { score: 86, analysis: "把等人的动作写具体，保留句尾气口。" } };
  const final = { ...original, id: "named", title: "等灯", alternateTitle: "夜路的光", lyrics: optimized.lyrics, review: null };
  const startingJob = {
    id: "job", pipelineVersion: 1, state: "ready", phase: "generate", songType: "vocal", musicianName: "带歌词艺人",
    profileLabel: "离线夹具", modelId: "fixture", currency: "CNY", inspiration: "雨夜归家",
    spentMicros: 1000, budgetMicros: 10000, versions: [],
  };
  await page.addInitScript(job => {
    window.fixture = { job, copied: "" };
    const snapshot = {
      mode: "production", artists: [], works: [], series: [], exceptions: [], revisions: [], runs: [], assets: [],
      accountLocalArtists: [{ id: "vocal", name: "带歌词艺人", defaults: { voice: "female" } },
        { id: "instrumental", name: "纯音乐艺人", defaults: { voice: "instrumental" } }],
      resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
    };
    const responses = {
      snapshot: () => snapshot, runtime: () => ({}),
      "apiProfile.list": () => [],
      "generationConfig.read": () => ({ roles: { text: null, image: null, music: null } }),
      "promptLibrary.list": () => [],
      "lyricWriting.list": () => [window.fixture.job],
      "lyricWriting.read": () => window.fixture.job,
      "creationTasks.taskStatus": () => [],
    };
    window.rainfall = {
      call: async method => {
        if (!(method in responses)) throw Error("Unexpected call: " + method);
        return { ok: true, value: responses[method]() };
      },
      exportFile: async (kind, input) => {
        window.fixture.download = { kind, input };
        return { ok: true, value: { notice: "已保存到下载目录" } };
      },
    };
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async value => { window.fixture.copied = value; } },
    });
  }, startingJob);

  await mount();
  const target = page.getByRole("spinbutton", { name: "目标评分" });
  await expect(target).toHaveCount(0);
  await page.getByRole("button", { name: "按艺人信息", exact: true }).click();
  const artist = page.getByLabel("艺人信息", { exact: true });
  await artist.selectOption("instrumental");
  await expect(target).toHaveCount(0);
  await artist.selectOption("vocal");
  await expect(target).toHaveCount(0);
  await expect(page.getByLabel("最多改写次数")).toHaveCount(0);
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(page.getByText("等待执行 · 生成初稿", { exact: true })).toBeVisible();
  const lyrics = page.getByRole("textbox", { name: "歌词", exact: true });
  const scoring = { ...startingJob, phase: "score", draft: original };
  await page.evaluate(job => { window.fixture.job = job; }, scoring);
  await expect(page.getByText("等待执行 · 优化与评分", { exact: true })).toBeVisible();
  await expect(lyrics).toHaveValue(original.lyrics);

  const naming = { ...scoring, phase: "title", draft: optimized };
  await page.evaluate(job => { window.fixture.job = job; }, naming);
  await expect(page.getByText("等待执行 · 生成歌名", { exact: true })).toBeVisible();
  await expect(page.getByText("歌词评分 · 86 分", { exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "歌词分析", exact: true })).toHaveValue(optimized.review.analysis);
  await expect(lyrics).toHaveValue(final.lyrics);
  await page.evaluate(job => { window.fixture.job = job; }, {
    ...naming, state: "complete", resultVersionId: final.id, versions: [final],
  });
  await expect(page.getByRole("heading", { name: "创作结果", exact: true })).toBeVisible();
  await expect(lyrics).toHaveValue(final.lyrics);

  await page.getByRole("button", { name: "复制歌词", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.copied)).toBe(final.lyrics);
  await page.getByRole("button", { name: "下载 TXT", exact: true }).click();
  expect(await page.evaluate(() => window.fixture.download)).toEqual({
    kind: "lyricResult", input: { jobId: startingJob.id, versionId: final.id },
  });

  await page.getByRole("button", { name: "返回 AI作词", exact: true }).click();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(lyrics).toHaveValue(final.lyrics);
  await page.getByRole("button", { name: "快速生成", exact: true }).click();
  const editor = page.getByRole("form", { name: "歌曲编辑器" });
  await expect(editor.getByRole("textbox", { name: "歌词", exact: true })).toHaveValue(final.lyrics);
  await expect(editor.getByRole("textbox", { name: "A 版歌名", exact: true })).toHaveValue(final.title);
  await expect(editor.getByRole("textbox", { name: "B 版歌名", exact: true })).toHaveValue(final.alternateTitle);
});

test("inspiration mode follows platform, account and artist, then shows names and style without lyrics or review", async t => {
  const { page, mount } = await lyricPage(t);
  await page.addInitScript(() => {
    const profile = { id: "text", kind: "text", providerId: "deepseek", label: "测试文本", modelId: "fixture", revision: 1, textPricing: {} };
    const snapshot = {
      mode: "production", artists: [], works: [], series: [], exceptions: [],
      resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
      accounts: [
        { id: "susu", name: "素素", provider: "fanqie" },
        { id: "other", name: "另一账号", provider: "fanqie" },
        { id: "tme", name: "腾讯账号", provider: "tme" },
      ],
      accountLocalArtists: [
        { id: "susu-artist", accountId: "susu", name: "檐音", revision: 3, promptTemplateId: "prompt",
          profile: { singer: "檐音", lyricist: "词作者", contractMode: "exclusive" },
          defaults: { voice: "female", genre: "轻民谣", seriesStory: "从晚班回家的人" } },
        { id: "other-artist", accountId: "other", name: "别人的艺人", revision: 1 },
        { id: "tme-artist", accountId: "tme", name: "月琴", revision: 1, secondSinger: { name: "雪落" },
          profile: { singer: "月琴", "创作方向": "闽南语叙事" }, defaults: { language: "闽南语", coverResolution: 2048 } },
      ],
    };
    const reply = {
      pipelineVersion: 1, state: "ready", phase: "generate", kind: "inspiration", musicianName: "檐音",
      profileLabel: "测试文本", modelId: "fixture", currency: "CNY", versions: [],
      inspiration: "", spentMicros: 0, stopRequested: false,
    };
    let started;
    window.rainfall = {
      apiCredentialStatus: async () => ({ ok: true, value: { profileId: profile.id, configured: true, state: "present" } }),
      call: async (method, input) => {
        const responses = {
          snapshot: () => snapshot, runtime: () => ({}),
          "apiProfile.list": () => [profile],
          "generationConfig.read": () => ({ roles: { text: profile.id } }),
          "promptLibrary.list": () => [{ id: "prompt", name: "叙事模板" }],
          "lyricWriting.list": () => started ? [started] : [],
          "lyricWriting.startInspiration": () => {
            window.inspirationRequest = input;
            return started = { ...reply, id: input.id };
          },
          "lyricWriting.read": () => ({
            ...started, state: "complete", phase: "title",
            draft: { style: "轻民谣，雨夜回家的灯影" },
            resultVersionId: "named", versions: [{ id: "named", title: "晚班归途", alternateTitle: "替你留一盏灯",
              style: "轻民谣，雨夜回家的灯影", review: null }],
          }),
        };
        if (!(method in responses)) throw Error("Unexpected call: " + method);
        return { ok: true, value: responses[method]() };
      },
    };
  });
  await mount();
  await expect(page.getByRole("button", { name: "灵感模式", exact: true })).toBeVisible({ timeout: 2000 });
  await expect(page.getByLabel("创作灵感", { exact: true })).toHaveCount(0);
  const platform = page.getByLabel("发布平台", { exact: true });
  const account = page.getByLabel("发布账号", { exact: true });
  const artist = page.getByLabel("艺人信息", { exact: true });
  const details = page.getByRole("region", { name: "艺人资料", exact: true });
  const styleTemplate = page.getByLabel("风格模板", { exact: true });
  const styleDetails = page.getByRole("region", { name: "风格模板", exact: true });
  await expect(account).toBeDisabled();
  await expect(artist).toBeDisabled();
  await platform.selectOption("fanqie");
  await expect(account.getByRole("option", { name: "腾讯账号", exact: true })).toHaveCount(0);
  await account.selectOption("susu");
  await expect(styleTemplate.getByRole("option", { name: "别人的艺人", exact: true })).toHaveCount(0);
  await styleTemplate.selectOption("susu-artist");
  for (const value of ["从晚班回家的人", "轻民谣", "叙事模板", "词作者", "独家签约"])
    await expect(styleDetails.getByText(value, { exact: true })).toBeVisible();
  const consent = page.getByRole("checkbox", { name: /同意发送创作资料/ });
  await consent.check();
  await account.selectOption("other");
  await expect(styleTemplate).toHaveValue("");
  await expect(styleTemplate.getByRole("option", { name: "檐音", exact: true })).toHaveCount(0);
  await expect(styleDetails).toHaveCount(0);
  await expect(consent).not.toBeChecked();

  await platform.selectOption("qqmusic");
  await expect(account).toHaveValue("");
  await account.selectOption("tme");
  await artist.selectOption("tme-artist");
  await expect(details.getByText("轻民谣", { exact: true })).toHaveCount(0);
  for (const value of ["雪落", "闽南语", "2048 × 2048", "闽南语叙事"])
    await expect(details.getByText(value, { exact: true })).toBeVisible();
  await platform.selectOption("fanqie");
  await account.selectOption("susu");
  await styleTemplate.selectOption("susu-artist");
  const generate = page.getByRole("button", { name: "开始创作", exact: true });
  await expect(generate).toBeDisabled();
  await consent.check();
  await generate.click();
  const result = page.getByRole("region", { name: "创作结果", exact: true });
  await expect(result.getByLabel("歌名一", { exact: true })).toHaveValue("晚班归途");
  await expect(result.getByLabel("歌名二", { exact: true })).toHaveValue("替你留一盏灯");
  const style = result.getByRole("textbox", { name: "风格描述", exact: true });
  await expect(style).toHaveValue("轻民谣，雨夜回家的灯影");
  await expect(result.getByRole("textbox")).toHaveCount(3);
  await expect(page.getByText(/歌词评分|借鉴蓝本/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "快速生成", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.inspirationRequest)).toEqual({
    id: expect.any(String), platform: "fanqie", accountId: "susu", artistId: "susu-artist", artistRevision: 3,
    profileId: "text", profileRevision: 1, followDefault: true, consent: true,
  });
  await page.getByRole("button", { name: "返回 AI作词" }).click();
  await expect(page.getByText("晚班归途 · 已完成", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  await expect(style).toHaveValue("轻民谣，雨夜回家的灯影");
});

test("AI lyric history continues a retained title draft through the text queue", async t => {
  const { page, mount } = await lyricPage(t);
  const job = {
    id: "title-repair", pipelineVersion: 1, state: "blocked", phase: "title", reason: "LYRIC_TITLE_DUPLICATE_EXHAUSTED",
    titleRepairPending: true, songType: "vocal", stopRequested: false, versions: [],
    profileLabel: "离线夹具", modelId: "fixture", currency: "CNY", inspiration: "雨幕夜车",
    targetScore: 90, spentMicros: 1000, budgetMicros: 10000, rewrites: 0, maxRewrites: 2,
  };
  await page.addInitScript(job => {
    const fixture = { job, requests: [], reads: 0 };
    window.titleRepairFixture = fixture;
    const snapshot = {
      mode: "production", artists: [], works: [], series: [], exceptions: [], revisions: [], runs: [], assets: [],
      accountLocalArtists: [], resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
    };
    const responses = {
      snapshot: () => snapshot, runtime: () => ({}),
      "apiProfile.list": () => [],
      "generationConfig.read": () => ({ roles: { text: null, image: null, music: null } }),
      "promptLibrary.list": () => [],
      "lyricWriting.list": () => [fixture.job],
      "lyricWriting.read": () => { fixture.reads++; return fixture.job; },
      "lyricWriting.retryTitle": input => {
        fixture.requests.push(input);
        fixture.job = { ...fixture.job, state: "ready", reason: null };
        return fixture.job;
      },
    };
    window.rainfall = { call: async (method, input) => {
      if (!(method in responses)) throw Error("Unexpected call: " + method);
      return { ok: true, value: responses[method](input) };
    } };
  }, job);

  await mount();
  await page.getByRole("button", { name: "查看", exact: true }).click();
  const retry = page.getByRole("button", { name: "继续补歌名", exact: true });
  await expect(retry).toBeVisible({ timeout: 2000 });
  await expect(page.getByRole("alert").filter({ hasText: "未能给出两个未重复的歌名" })).toBeVisible();
  await retry.click();
  expect(await page.evaluate(() => window.titleRepairFixture.requests)).toEqual([{ id: job.id, consent: true }]);
  await expect(page.getByRole("status").filter({ hasText: "正在重新取名" })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止后续调用" })).toBeVisible();
  await expect(retry).toHaveCount(0);

  const readsBeforeHidden = await page.evaluate(() => window.titleRepairFixture.reads);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await new Promise(resolve => setTimeout(resolve, 2200));
  expect(await page.evaluate(() => window.titleRepairFixture.reads)).toBe(readsBeforeHidden);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => page.evaluate(() => window.titleRepairFixture.reads), { timeout: 1000 }).toBeGreaterThan(readsBeforeHidden);

  const version = {
    id: "preserved-draft", title: "雨线落进第七站", alternateTitle: "雨幕里的末班车",
    lyrics: "[主歌]\n最后一班地铁越过桥面\n[副歌]\n我借着车窗等雨停", style: "Lo-fi 民谣", language: "中文", review: null,
  };
  await page.evaluate(version => {
    const fixture = window.titleRepairFixture;
    const { titleRepairPending, ...job } = fixture.job;
    fixture.job = { ...job, state: "complete", titleRepaired: true, versions: [version], resultVersionId: version.id };
  }, version);
  await expect(page.getByRole("textbox", { name: "歌词", exact: true })).toHaveValue(version.lyrics);
  await expect(page.getByRole("button", { name: "下载 TXT" })).toBeVisible();
});
