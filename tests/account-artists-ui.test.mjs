import test from "node:test";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import { build } from "esbuild";
import sharp from "sharp";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";
import { scrollWithPinnedClose } from "./fixtures/pinned-close.mjs";

test("account management scopes the artist roster and edits it in a right panel", async t => {
  const [core, renderer] = await Promise.all([
    build({
      stdin: {
        contents: "export {Studio, baseDefaults} from './src/core/studio'; export {Repository} from './src/core/database';",
        resolveDir: process.cwd(),
      },
      bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
    }),
    build({ entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build" }),
  ]);
  const compiled = { exports: {} };
  compileFunction(core.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
    compiled, compiled.exports, createRequire(import.meta.url), path.resolve("build"),
  );
  const { Studio, Repository, baseDefaults } = compiled.exports;
  const studio = Object.create(Studio.prototype);
  studio.repo = new Repository(":memory:");
  studio.mode = "simulation";
  studio.now = () => new Date();
  t.after(() => studio.repo.close());
  const call = studio.call.bind(studio);
  const addAccount = (name, provider = "fanqie") => call("account.save", { name, provider, dailyLimit: 3 });
  const first = await addAccount("素素");
  const second = await addAccount("其他账号");
  const pule = await addAccount("谱乐原账号", "yourmusic");
  const netease = await addAccount("网易云账号甲", "netease");
  const otherNetease = await addAccount("网易云账号乙", "netease");
  const openedAccounts = [];
  const deletedAccounts = [];
  const createdProfiles = [];
  const avatarProfiles = [
    { id: randomUUID(), kind: "image", providerId: "zhipu_image", label: "默认图像 API",
      modelId: "cogview-3-flash", revision: 1, executionEnabled: false },
    { id: randomUUID(), kind: "image", providerId: "doubao_image", label: "方舟图像 API",
      modelId: "doubao-seedream-5-5-261028", revision: 3, executionEnabled: false },
  ];
  const loginStates = new Map([[first.id, "valid"], [second.id, "expired"]]);
  await call("platformConfig.setAccount", { target: "fanqie", accountId: second.id, expectedRevision: 0 });
  await call("downloadArchive.setAccount", { accountId: second.id, expectedRevision: 0 });
  const uploadCalls = [];
  const savePrompt = name => call("promptLibrary.save", { id: randomUUID(), name, content: "测试引擎提示词", expectedRevision: null });
  const firstPrompt = await savePrompt("国风作词引擎");
  const secondPrompt = await savePrompt("民谣作词引擎");
  const addArtist = (singer, accountId, promptTemplateId = null) => call("accountLocalArtist.save", {
    defaults: baseDefaults,
    profile: { lyricist: "词作者甲", composer: "曲作者乙", singer, contractMode: "non_exclusive" },
    promptTemplateId,
    ...(accountId ? { accountId } : {}),
  });
  await addArtist("素素的歌手", first.id, firstPrompt.id);
  const secondArtist = await addArtist("另一位歌手", second.id, secondPrompt.id);
  const legacy = await addArtist("未关联的旧艺人");
  const puleArtist = await addArtist("谱乐原有艺人", pule.id);
  const neteaseArtist = await addArtist("网易云原有配置", netease.id, firstPrompt.id);

  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1663, height: 900 } });
  page.setDefaultTimeout(4500);
  await page.exposeFunction("fanqieFixtureUpload", (action, input) => {
    uploadCalls.push({ action, input });
    return { ok: true, value: { configuration: null } };
  });
  await page.exposeFunction("artistFixtureCredentialStatus", ({ profileId }) => {
    const configured = profileId === avatarProfiles[1].id;
    return { ok: true, value: { profileId, configured, state: configured ? "stored_unverified" : "absent" } };
  });
  await page.exposeFunction("artistFixtureCall", async (method, input = {}) => {
    if (method === "runtime") return { ok: true, value: {} };
    if (method === "fanqie.artistCreate") {
      createdProfiles.push(input);
      return { ok: true, value: { artists: [
        { version: "A", name: "素素的歌手", status: "existing" },
        { version: "B", name: "B 版演唱者", status: "created" },
      ] } };
    }
    if (method === "accountSession.open" || method === "accountSession.status") {
      if (method === "accountSession.open") openedAccounts.push(input);
      const opened = openedAccounts.some(entry => entry.accountId === input.accountId);
      return { ok: true, value: { opened, savedProfile: opened,
        loginState: loginStates.get(input.accountId),
        ...(studio.get("accounts", input.accountId).provider === "yourmusic" ?
          { puleState: opened ? input.accountId === pule.id ? "signed_in" : "login_required" : "closed" } : {}) } };
    }
    if (method === "apiProfile.list" || method === "textConfig.list") return { ok: true, value: [] };
    if (method === "generationConfig.get") return { ok: true, value: { roles: {}, revision: 0 } };
    if (method === "snapshot" || method === "snapshot.workspace") return { ok: true, value: {
      mode: "production", accounts: studio.all("accounts"), works: [], series: [], exceptions: [],
      resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, reserved: 0, spent: 0 } },
      accountLocalArtists: await call("accountLocalArtist.list"), artists: studio.all("artists"),
      platformConfigurations: await call("platformConfig.list"),
      platformWorkflow: { profiles: avatarProfiles, defaults: { image: avatarProfiles[0].id } },
    } };
    try {
      if (!method.startsWith("accountLocalArtist.") && !["account.save", "account.delete", "promptLibrary.list"].includes(method))
        throw Error("Unexpected fixture call");
      if (method === "account.delete") deletedAccounts.push(input);
      return { ok: true, value: await call(method, input) };
    } catch (error) {
      return { ok: false, error: { code: error.message, message: error.message } };
    }
  });
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.addInitScript(() => { window.rainfall = { call: window.artistFixtureCall, fanqieUpload: window.fanqieFixtureUpload,
    apiCredentialStatus: window.artistFixtureCredentialStatus }; });
  await page.goto(url);
  await page.addStyleTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByRole("button", { name: "配置中心", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "配置分类" }).getByRole("tab");
  await expect(tabs).toHaveText(["模型 API", "提示词管理", "下载目录", "浏览器自动化", "外观", "客户端更新"]);
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "账号管理", exact: true }).click();

  const roster = page.getByRole("region", { name: "风格模板", exact: true });
  const accountList = page.getByRole("region", { name: "平台账号列表" });
  const drawer = page.getByRole("region", { name: "风格模板编辑", exact: true });
  await expect(accountList.getByRole("heading", { name: "平台账号", exact: true })).toBeVisible();
  await expect(accountList.getByRole("button", { name: "＋ 添加账号", exact: true })).toBeVisible();
  const accountDot = name => accountList.getByRole("button", { name, exact: true }).locator(".account-login-dot");
  await expect(accountDot("素素")).toHaveAttribute("data-state", "valid");
  await expect(accountDot("其他账号")).toHaveAttribute("data-state", "expired");
  const activeColor = await accountDot("素素").evaluate(dot => getComputedStyle(dot).backgroundColor);
  const expiredColor = await accountDot("其他账号").evaluate(dot => getComputedStyle(dot).backgroundColor);
  expect(activeColor).not.toEqual(expiredColor);
  await expect(roster.getByText(firstPrompt.name, { exact: true })).toBeVisible({ timeout: 2000 });
  await expect(roster.getByText(secondPrompt.name, { exact: true })).toHaveCount(0);
  await expect(roster.getByText("素素的歌手", { exact: true })).toHaveCount(0);
  await expect(roster.getByText("未关联提示词引擎", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "平台配置", exact: true })).toHaveCount(0);
  await expect(page.getByText("番茄上传授权", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "同步官网资料", exact: true })).toBeVisible();

  await roster.getByRole("button", { name: "编辑 素素的歌手" }).click();
  const editor = drawer.getByRole("form", { name: /编辑风格模板/ });
  await expect(editor).toBeVisible();
  const generateCover = editor.getByRole("combobox", { name: "是否生成封面" });
  await expect(generateCover).toHaveValue("true");
  await expect(editor.locator('input[type="file"]')).toHaveCount(1);
  await generateCover.selectOption("false");
  await editor.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("请先填写封面分辨率");
  await editor.getByRole("textbox", { name: "封面分辨率", exact: true }).fill("1024 × 1024");
  await editor.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("请选择与封面分辨率一致的静态封面");
  await generateCover.selectOption("true");
  const musicType = editor.getByRole("combobox", { name: "音乐类型", exact: true });
  await expect(musicType.locator("option")).toHaveText(["原创", "翻唱"]);
  await expect(musicType).toHaveValue("original");
  await musicType.selectOption("cover");
  await editor.getByRole("textbox", { name: "原唱", exact: true }).fill("原艺人");
  const songAttribute = editor.getByRole("combobox", { name: "歌曲属性", exact: true });
  const aiWork = editor.getByRole("combobox", { name: "是否为 AI 作品", exact: true });
  await expect(songAttribute.locator("option")).toHaveText(["请选择", "原版歌曲", "多版本歌曲"]);
  await expect(aiWork.locator("option")).toHaveText(["请选择", "是", "否"]);
  await expect(songAttribute).toHaveValue("");
  await expect(aiWork).toHaveValue("");
  await songAttribute.selectOption({ label: "多版本歌曲" });
  await editor.getByRole("textbox", { name: "关联原作品 ID", exact: true }).fill("987654321012345678");
  await aiWork.selectOption({ label: "是" });
  const copyrightProof = editor.getByRole("combobox", { name: "版权证明", exact: true });
  await expect(copyrightProof.locator("option")).toHaveText(["请选择", "是", "否"]);
  await expect(copyrightProof).toHaveValue("");
  await copyrightProof.selectOption({ label: "是" });
  const drawerBounds = await drawer.boundingBox();
  expect(drawerBounds.x + drawerBounds.width).toBe(1663);
  const timbre = await editor.getByLabel("音色", { exact: true }).boundingBox();
  const author = await editor.getByLabel("默认词作者", { exact: true }).boundingBox();
  expect(timbre.height).toBeLessThanOrEqual(author.height + 4);
  await editor.getByLabel("歌手数量").selectOption("2");
  await expect(editor.getByLabel("A 版歌手", { exact: true })).toHaveValue("素素的歌手");
  await editor.getByLabel("B 版歌手", { exact: true }).fill("B 版演唱者");
  await expect(editor.getByLabel(/性别/u)).toHaveCount(1);
  await editor.getByRole("combobox", { name: "性别", exact: true }).selectOption("female");
  await expect(editor.getByLabel(/^(音色|声线人设)$/u)).toHaveCount(1);
  await editor.getByLabel("音色", { exact: true }).fill("清亮");
  const timbreWeight = editor.getByRole("spinbutton", { name: "音色权重", exact: true });
  const styleWeight = editor.getByRole("spinbutton", { name: "风格权重", exact: true });
  await expect(timbreWeight).toHaveValue("");
  await expect(styleWeight).toHaveValue("");
  await timbreWeight.fill("-1");
  await styleWeight.fill("101");
  expect(await timbreWeight.evaluate(input => input.validity.rangeUnderflow)).toBe(true);
  expect(await styleWeight.evaluate(input => input.validity.rangeOverflow)).toBe(true);
  await timbreWeight.fill("0");
  await styleWeight.fill("72.5");
  await editor.getByRole("combobox", { name: /提示词引擎/ }).selectOption(secondPrompt.id);
  await editor.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(roster.getByText(secondPrompt.name, { exact: true })).toBeVisible();
  await roster.getByRole("button", { name: "编辑 素素的歌手" }).click();
  await expect(musicType).toHaveValue("cover");
  await expect(songAttribute).toHaveValue("multi_version");
  await expect(editor.getByRole("textbox", { name: "原唱", exact: true })).toHaveValue("原艺人");
  await expect(editor.getByRole("textbox", { name: "关联原作品 ID", exact: true })).toHaveValue("987654321012345678");
  await expect(aiWork).toHaveValue("true");
  await expect(copyrightProof).toHaveValue("true");
  await expect(timbreWeight).toHaveValue("0");
  await expect(styleWeight).toHaveValue("72.5");
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 560 });
  const closeEditor = await scrollWithPinnedClose(styleWeight, editor.getByRole("button", { name: "关闭", exact: true }));
  await page.mouse.click(closeEditor.x, closeEditor.y);
  await expect(drawer).toHaveCount(0);
  await page.setViewportSize(viewport);

  await roster.getByRole("button", { name: "复制 素素的歌手", exact: true }).click();
  await expect(roster.getByText(secondPrompt.name, { exact: true })).toHaveCount(2);
  const copy = studio.all("accountLocalArtists").find(row => row.name === "素素的歌手（副本）");
  expect(copy.musicType).toBe("cover");
  expect(copy).toMatchObject({ songAttribute: "multi_version", isAiWork: true,
    originalSinger: "原艺人", originalWorkId: "987654321012345678" });
  expect(copy.hasCopyrightProof).toBe(true);
  expect(studio.get("artists", copy.id).musicType).toBe("cover");
  expect(copy.secondSinger).toEqual({ name: "B 版演唱者" });
  expect(copy.profile).toMatchObject({
    singer: "素素的歌手", gender: "female", voicePersona: "清亮", timbreWeight: 0, styleWeight: 72.5,
  });
  const original = studio.all("accountLocalArtists").find(row => row.name === "素素的歌手");
  const createProfile = roster.getByRole("button", { name: "艺人创建 素素的歌手", exact: true });
  await createProfile.click();
  const creation = page.getByRole("dialog", { name: "番茄艺人创建" });
  await expect(creation.getByText("A 版 · 素素的歌手", { exact: true })).toBeVisible();
  await expect(creation.getByText("B 版 · B 版演唱者", { exact: true })).toBeVisible();
  await expect(creation.getByText("女性头像", { exact: true })).toBeVisible();
  const model = creation.getByRole("combobox", { name: "图像模型", exact: true });
  const confirmCreation = creation.getByRole("button", { name: "确认创建", exact: true });
  await expect(model).toHaveValue("");
  await expect(confirmCreation).toBeDisabled();
  await model.selectOption("cogview-3-flash");
  await expect(creation.getByText(/保存该提供商的 API Key/)).toBeVisible();
  await expect(confirmCreation).toBeDisabled();
  expect(createdProfiles).toEqual([]);
  await model.selectOption("doubao-seedream-5-0-pro-260628");
  await confirmCreation.click();
  await expect(roster.getByRole("status")).toContainText("A 版已存在 · B 版已创建");
  expect(createdProfiles).toEqual([{ accountId: first.id, artistId: original.id, expectedRevision: original.revision, confirmed: true,
    avatarImage: { profileId: avatarProfiles[1].id, expectedRevision: 3, providerId: "doubao_image",
      modelId: "doubao-seedream-5-0-pro-260628" } }]);
  await accountList.getByRole("button", { name: "其他账号", exact: true }).click();
  await expect(roster.getByText(secondPrompt.name, { exact: true })).toHaveCount(1);

  await expect(page.getByText("番茄上传授权", { exact: true })).toHaveCount(0);

  await roster.getByRole("button", { name: "关联已有风格模板", exact: true }).click();
  await expect(drawer.getByText("未关联提示词引擎", { exact: true })).toBeVisible();
  await drawer.getByRole("button", { name: "关联 未关联的旧艺人", exact: true }).click();
  await expect(roster.getByText("未关联提示词引擎", { exact: true })).toBeVisible();
  expect(studio.get("accountLocalArtists", legacy.id).accountId).toBe(second.id);

  await roster.getByRole("button", { name: /新增风格模板/ }).click();
  const newArtist = drawer.getByRole("form", { name: "新增风格模板", exact: true });
  const newMusicType = newArtist.getByRole("combobox", { name: "音乐类型", exact: true });
  await expect(newMusicType).toHaveValue("original");
  await newMusicType.selectOption("cover");
  const newSongAttribute = newArtist.getByRole("combobox", { name: "歌曲属性", exact: true });
  const newAiWork = newArtist.getByRole("combobox", { name: "是否为 AI 作品", exact: true });
  await newSongAttribute.selectOption({ label: "原版歌曲" });
  await newAiWork.selectOption({ label: "否" });
  const newCopyrightProof = newArtist.getByRole("combobox", { name: "版权证明", exact: true });
  await expect(newCopyrightProof).toHaveValue("");
  await newCopyrightProof.selectOption({ label: "否" });
  await newArtist.getByLabel("默认词作者").fill("词作者新");
  await newArtist.getByLabel("默认曲作者").fill("曲作者新");
  await newArtist.getByLabel("默认歌手", { exact: true }).fill("新增歌手");
  await newArtist.getByLabel("签约模式").selectOption("non_exclusive");
  const newTimbreWeight = newArtist.getByRole("spinbutton", { name: "音色权重", exact: true });
  const newStyleWeight = newArtist.getByRole("spinbutton", { name: "风格权重", exact: true });
  await expect(newTimbreWeight).toHaveValue("");
  await expect(newStyleWeight).toHaveValue("");
  await newTimbreWeight.fill("37.5");
  await newStyleWeight.fill("100");
  await newArtist.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(roster.getByRole("button", { name: "编辑 新增歌手", exact: true })).toBeVisible();
  const createdArtist = studio.all("accountLocalArtists").find(row => row.name === "新增歌手");
  expect(createdArtist.musicType).toBe("cover");
  expect(createdArtist).toMatchObject({ songAttribute: "original", isAiWork: false });
  expect(createdArtist.hasCopyrightProof).toBe(false);
  expect(createdArtist.profile).toMatchObject({ timbreWeight: 37.5, styleWeight: 100 });
  await roster.getByRole("button", { name: /新增风格模板/ }).click();
  await newArtist.getByRole("button", { name: "复制上一个风格模板", exact: true }).click();
  await expect(newMusicType).toHaveValue("cover");
  await expect(newSongAttribute).toHaveValue("original");
  await expect(newAiWork).toHaveValue("false");
  await expect(newCopyrightProof).toHaveValue("false");
  await expect(newTimbreWeight).toHaveValue("37.5");
  await expect(newStyleWeight).toHaveValue("100");
  await newArtist.getByRole("button", { name: "取消", exact: true }).click();
  await roster.getByRole("button", { name: "编辑 新增歌手", exact: true }).click();
  await expect(copyrightProof).toHaveValue("false");
  await expect(timbreWeight).toHaveValue("37.5");
  await expect(styleWeight).toHaveValue("100");
  await timbreWeight.fill("");
  await musicType.selectOption("original");
  await editor.getByRole("button", { name: "保存风格模板", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  const editedArtist = studio.get("accountLocalArtists", createdArtist.id);
  expect(editedArtist.musicType).toBe("original");
  expect(editedArtist.profile.timbreWeight).toBeUndefined();
  expect(editedArtist.profile.styleWeight).toBe(100);
  await accountList.getByRole("button", { name: "素素", exact: true }).click();
  await expect(roster.getByRole("button", { name: "编辑 新增歌手", exact: true })).toHaveCount(0);

  const provider = page.getByRole("combobox", { name: "账号平台" });
  const session = page.getByRole("region", { name: "账号会话" });
  const login = session.getByRole("button", { name: "打开专属登录窗口" });
  await provider.selectOption("yourmusic");
  await expect(session.getByRole("heading")).toHaveText("谱乐原账号");
  await expect(roster).toHaveCount(0);
  await login.click();
  await expect(session.getByText("登录有效", { exact: true })).toBeVisible();
  await expect(accountDot("谱乐原账号")).toHaveAttribute("data-state", "valid");

  await accountList.getByRole("button", { name: "＋ 添加账号", exact: true }).click();
  await accountList.getByLabel("新账号备注").fill("谱乐新账号");
  await accountList.getByRole("button", { name: "保存账号", exact: true }).click();
  await expect(accountList.getByText("2 个账号", { exact: true })).toBeVisible();
  await expect(session.getByRole("heading")).toHaveText("谱乐新账号");
  await expect(session.getByText("窗口未打开", { exact: true })).toBeVisible();
  await expect(accountDot("谱乐新账号")).toHaveAttribute("data-state", "unknown");
  await expect(roster).toHaveCount(0);
  await login.click();
  await expect(session.getByText("请在窗口登录", { exact: true })).toBeVisible();
  await expect(accountDot("谱乐新账号")).toHaveAttribute("data-state", "expired");

  const added = studio.all("accounts").find(account => account.name === "谱乐新账号");
  expect(added.provider).toBe("yourmusic");
  expect(openedAccounts).toEqual([{ accountId: pule.id }, { accountId: added.id }]);
  expect(await call("accountLocalArtist.list", { accountId: added.id })).toEqual([]);
  expect(studio.get("accountLocalArtists", puleArtist.id).accountId).toBe(pule.id);
  await accountList.getByRole("button", { name: "谱乐原账号", exact: true }).click();
  await expect(session.getByText("登录有效", { exact: true })).toBeVisible();
  await provider.selectOption("fanqie");
  await expect(roster.getByText(secondPrompt.name, { exact: true })).toHaveCount(2);

  const remove = accountList.getByRole("button", { name: "删除账号 其他账号", exact: true });
  const confirmation = page.getByRole("dialog", { name: "删除平台账号" });
  await remove.click();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(deletedAccounts).toEqual([]);
  await accountList.getByRole("button", { name: "其他账号", exact: true }).click();
  await remove.click();
  await confirmation.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(accountList.getByRole("button", { name: "其他账号", exact: true })).toHaveCount(0);
  await expect(session.getByRole("heading")).toHaveText("素素");
  expect(deletedAccounts).toEqual([{ accountId: second.id, confirmed: true }]);
  expect(studio.repo.maybe("accounts", second.id)).toBeUndefined();
  expect(studio.get("accountLocalArtists", secondArtist.id).accountId).toBeUndefined();
  expect(studio.get("artists", secondArtist.id).accountId).toBeUndefined();
  expect((await call("platformConfig.list")).find(row => row.target === "fanqie").accountId).toBeNull();
  expect(uploadCalls).toEqual([]);
  expect((await call("downloadArchive.read")).accountId).toBeNull();

  await provider.selectOption({ label: "网易云音乐" });
  await accountList.getByRole("button", { name: netease.name, exact: true }).click();
  await expect(page.getByRole("button", { name: "打开网易天音", exact: true })).toHaveCount(0);
  await expect(roster.getByText(neteaseArtist.name, { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "艺人信息", exact: true })).toHaveCount(0);
  await roster.getByRole("button", { name: `编辑 ${neteaseArtist.name}`, exact: true }).click();
  const neteaseForm = drawer.getByRole("form", { name: `编辑风格模板 · ${neteaseArtist.name}` });
  await expect(neteaseForm.getByRole("button", { name: "保存风格模板", exact: true })).toBeVisible();
  await neteaseForm.getByRole("button", { name: "关闭", exact: true }).click();
  await login.click();
  await accountList.getByRole("button", { name: otherNetease.name, exact: true }).click();
  await expect(roster.getByText("此账号暂无风格模板", { exact: true })).toBeVisible();
  await login.click();
  expect(openedAccounts.slice(-2)).toEqual([{ accountId: netease.id }, { accountId: otherNetease.id }]);
  expect(studio.get("accountLocalArtists", neteaseArtist.id).accountId).toBe(netease.id);

  await provider.selectOption({ label: "网易天音" });
  await expect(accountList.getByRole("button", { name: netease.name, exact: true })).toHaveCount(0);
  await expect(roster).toHaveCount(0);
  await accountList.getByRole("button", { name: "＋ 添加账号", exact: true }).click();
  await accountList.getByRole("textbox", { name: "新账号备注" }).fill("网易天音测试账号");
  await accountList.getByRole("button", { name: "保存账号", exact: true }).click();
  await page.getByRole("button", { name: "打开网易天音", exact: true }).click();
  const tianyin = studio.all("accounts").find(row => row.provider === "netease_tianyin");
  expect(openedAccounts.at(-1)).toEqual({ accountId: tianyin.id });
  await expect(page.getByText("默认发布账号", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "编辑账号备注" }).click();
  await page.getByRole("textbox", { name: "账号备注", exact: true }).fill("网易天音备注");
  await page.getByRole("button", { name: "保存备注" }).click();
  await expect(accountList.getByRole("button", { name: "网易天音备注", exact: true })).toBeVisible();
  await accountList.getByRole("button", { name: "删除账号 网易天音备注", exact: true }).click();
  await page.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(accountList.getByRole("button", { name: "网易天音备注", exact: true })).toHaveCount(0);
  expect(studio.repo.maybe("accounts", tianyin.id)).toBeUndefined();

  await provider.selectOption({ label: "网易云音乐" });
  await expect(accountList.getByRole("button", { name: netease.name, exact: true })).toBeVisible();
  await expect(accountList.getByRole("button", { name: otherNetease.name, exact: true })).toBeVisible();
});

test("Netease publication opens and closes only the selected account session", async t => {
  const accounts = ["网易云甲", "网易云乙"].map(name => ({ id: randomUUID(), name, provider: "netease" }));
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { Context } from "./src/renderer/context";
      import PublicationAutomationDialog from "./src/renderer/components/PublicationAutomationDialog";
      createRoot(document.body).render(<Context.Provider value={{ data: { mode: "production" }, runtime: {} }}>
        <PublicationAutomationDialog node={{ label: "网易云音乐" }} platform="netease"
          accounts={${JSON.stringify(accounts)}} onClose={() => {}} />
      </Context.Provider>);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const actions = [], opened = new Set();
  await page.exposeFunction("neteaseFixtureSession", (action, { accountId }) => {
    if (action !== "status") actions.push([action, accountId]);
    if (action === "open") opened.add(accountId);
    if (action === "close") opened.delete(accountId);
    return { ok: true, value: { opened: opened.has(accountId), loggedIn: opened.has(accountId), url: "" } };
  });
  await page.evaluate(() => { window.rainfall = { neteaseSession: window.neteaseFixtureSession }; });
  await page.addScriptTag({ content: outputFiles[0].text });
  const dialog = page.getByRole("dialog");
  const select = dialog.getByRole("combobox", { name: "发布账号" });
  const open = dialog.getByRole("button", { name: "打开音乐人窗口" });
  const upload = dialog.getByRole("button", { name: "进入上传页" });
  await expect(dialog.getByText("执行前请选择发布账号。")).toBeVisible();
  await expect(open).toHaveCount(0);
  await select.selectOption(accounts[0].id);
  await open.click();
  await expect(upload).toBeEnabled();
  await select.selectOption(accounts[1].id);
  await expect(upload).toBeDisabled();
  await open.click();
  await upload.click();
  await dialog.getByRole("button", { name: "关闭窗口", exact: true }).click();
  await expect(upload).toBeDisabled();
  await select.selectOption(accounts[0].id);
  await expect(upload).toBeEnabled();
  expect(actions).toEqual([
    ["open", accounts[0].id], ["open", accounts[1].id], ["uploadPage", accounts[1].id], ["close", accounts[1].id],
  ]);
});

test("platform cards require a managed account and Tianyin opens the selected account only", async t => {
  const accounts = ["天音甲", "天音乙"].map(name => ({ id: randomUUID(), name, provider: "netease_tianyin" }));
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { Context } from "./src/renderer/context";
      import Header, { usePlatformPage } from "./src/renderer/components/PlatformCardHeader";
      import Tianyin from "./src/renderer/components/TianyinLyricAutomation";
      function Card({ provider, title }) {
        const page = usePlatformPage(provider);
        return <Header id={provider} title={title} page={page} />;
      }
      createRoot(document.body).render(<Context.Provider value={{ data: { mode: "production" }, runtime: {} }}>
        <Card provider="tme" title="腾讯音乐人" />
        <Card provider="deepseek" title="DeepSeek" />
        <Tianyin accounts={${JSON.stringify(accounts)}} />
      </Context.Provider>);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const links = [], sessions = [];
  await page.exposeFunction("openFixtureLink", provider => { links.push(provider); return { ok: true }; });
  await page.exposeFunction("openFixtureTianyin", (action, { accountId }) => {
    sessions.push([action, accountId]);
    return { ok: true, value: {} };
  });
  await page.evaluate(() => { window.rainfall = { openOfficial: window.openFixtureLink, neteaseTianyin: window.openFixtureTianyin }; });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.getByRole("button", { name: "打开 腾讯音乐人 页面" }).click();
  await expect(page.getByRole("alert")).toHaveText("请先添加并选择平台账号。");
  const tianyin = page.getByRole("button", { name: "打开 网易天音 页面" });
  const select = page.getByRole("combobox", { name: "网易天音账号" });
  await expect(tianyin).toBeDisabled();
  for (const { id } of accounts) {
    await select.selectOption(id);
    await tianyin.click();
    await expect(page.getByText("已打开网易天音。", { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "打开 DeepSeek 页面" }).click();
  await expect(page.getByText("页面已打开", { exact: true })).toBeVisible();
  expect(links).toEqual(["deepseek"]);
  expect(sessions).toEqual(accounts.map(account => ["open", account.id]));
});

test("Qishui lists style names and edits or creates templates in a right-side dialog without artist management", async t => {
  const qishui = { id: randomUUID(), name: "汽水原账号", provider: "qishui" };
  const otherQishui = { id: randomUUID(), name: "汽水另一账号", provider: "qishui" };
  const miaoxiang = { id: randomUUID(), name: "妙响账号", provider: "miaoxiang" };
  const sunoCn = { id: randomUUID(), name: "苏诺之音账号", provider: "suno_cn" };
  const suno = { id: randomUUID(), name: "Suno 账号", provider: "suno" };
  const fanqie = { id: randomUUID(), name: "番茄封面测试账号", provider: "fanqie" };
  const assetId = randomUUID();
  const uploadedId = randomUUID();
  const cover = (height) => sharp({ create: { width: 512, height, channels: 3, background: "#76539a" } }).png().toBuffer();
  const [square, landscape] = await Promise.all([cover(512), cover(256)]);
  const styleRequests = [];
  const artistSaves = [];
  let failCoverUpload = true;
  const templates = new Map([[qishui.id, [{ id: qishui.id, name: "原有模版", isDefault: true, settings: {
    accountId: qishui.id, promptTemplateId: null, songType: "instrumental", region: "china", artistLink: "none", voice: "male",
  }, cover: { assetId, resolution: 512 } }]]]);
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { Context } from "./src/renderer/context";
      import { connectBrowserStudio } from "./src/renderer/browser-studio";
      import PlatformAccounts from "./src/renderer/pages/PlatformAccounts";
      import "./src/renderer/account-style.css";
      window.renderAccounts = (accounts, artists) => {
        const call = window.fixtureCall;
        connectBrowserStudio();
        createRoot(document.body).render(<Context.Provider value={{
          data: { accounts, accountLocalArtists: artists, mode: "production" }, runtime: {}, call, notify: () => {}
        }}><PlatformAccounts initialProvider="qishui" /></Context.Provider>);
      };
    ` }, bundle: true, write: false, outdir: "build",
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.exposeFunction("fixtureCall", (method, input) => {
    if (method === "qishui.studio.styles.list") {
      styleRequests.push(input.accountId);
      return templates.get(input.accountId) ?? [];
    }
    if (method === "qishui.studio.styles.save") {
      const { accountId, templateId, name, cover, ...settings } = input;
      const previous = templates.get(accountId) ?? [];
      const index = previous.findIndex(row => row.id === templateId);
      const saved = { id: templateId ?? randomUUID(), name, isDefault: index === 0 || !previous.length,
        settings: { accountId, ...settings }, cover: cover === null ? undefined : cover ?? previous[index]?.cover };
      templates.set(accountId, index < 0 ? [...previous, saved] : previous.map((row, i) => i === index ? saved : row));
      return saved;
    }
    if (method === "publicationCover.uploadChunk") {
      expect(input.resolution).toBe(512);
      if (failCoverUpload) {
        failCoverUpload = false;
        throw Error("封面上传未完成，请重试。");
      }
      return { assetId: uploadedId };
    }
    if (method === "accountLocalArtist.save") {
      artistSaves.push(input);
      return { name: "番茄封面艺人" };
    }
    if (method === "accountSession.status") return { opened: false };
    if (method === "promptLibrary.list") return [];
    throw Error(method);
  });
  const origin = "http://127.0.0.1/";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" });
    if (url.pathname.endsWith(`/media/asset/${assetId}`) || url.pathname.endsWith(`/media/asset/${uploadedId}`))
      return route.fulfill({ contentType: "image/png", body: square });
    return route.abort();
  });
  await page.goto(`${origin}#${"1".repeat(64)}.${"2".repeat(64)}`);
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.evaluate(({ accounts, artists }) => window.renderAccounts(accounts, artists), {
    accounts: [qishui, otherQishui, miaoxiang, sunoCn, suno, fanqie],
    artists: [
      { id: randomUUID(), name: "汽水原有艺人", accountId: qishui.id },
      { id: randomUUID(), name: "苏诺之音原有艺人", accountId: sunoCn.id },
      { id: randomUUID(), name: "番茄封面艺人", revision: 1, accountId: fanqie.id,
        defaults: { coverAssetId: assetId, coverResolution: 512, generateCover: false },
        profile: { singer: "番茄封面艺人", lyricist: "词", composer: "曲", contractMode: "non_exclusive" } },
    ],
  });
  const accountList = page.getByRole("region", { name: "平台账号列表" });
  const promptPanel = page.getByRole("region", { name: "风格模版", exact: true });
  const artistPanel = page.getByRole("region", { name: "艺人信息", exact: true });
  const fanqieTemplates = page.getByRole("region", { name: "风格模板", exact: true });
  const platform = page.getByRole("combobox", { name: "账号平台" });
  const session = page.getByRole("region", { name: "账号会话" });
  for (const account of [miaoxiang, sunoCn]) {
    await platform.selectOption(account.provider);
    await expect(session.getByRole("heading")).toHaveText(account.name);
    await expect(session.getByRole("button", { name: "打开专属登录窗口" })).toBeEnabled();
    await expect(promptPanel).toHaveCount(0);
    await expect(artistPanel).toHaveCount(0);
  }
  await platform.selectOption(suno.provider);
  await expect(artistPanel).toBeVisible();
  await platform.selectOption(fanqie.provider);
  const artistRow = fanqieTemplates.getByRole("listitem").filter({ has: page.getByRole("button", { name: "编辑 番茄封面艺人", exact: true }) });
  await expect.poll(() => artistRow.locator(".publication-cover-avatar img").evaluate(image => image.naturalWidth)).toBe(512);
  await artistRow.getByRole("button", { name: "编辑 番茄封面艺人" }).click();
  const artistEditor = page.getByRole("region", { name: "风格模板编辑" });
  const artistCover = artistEditor.getByRole("button", { name: "更换静态封面" });
  await expect(artistCover.getByRole("img", { name: "静态封面预览" })).toBeVisible();
  expect((await artistCover.boundingBox()).y).toBeLessThan((await artistEditor.getByLabel("创作类型").boundingBox()).y);
  await artistEditor.getByRole("button", { name: "删除静态封面" }).click();
  await expect(artistEditor.getByRole("button", { name: "上传静态封面" })).toBeFocused();
  await expect(artistEditor.getByLabel("是否生成封面")).toHaveValue("true");
  await artistEditor.getByRole("button", { name: "保存风格模板" }).click();
  await expect(artistEditor).toHaveCount(0);
  expect(artistSaves[0].defaults.coverAssetId).toBeUndefined();
  expect(artistSaves[0].defaults.generateCover).toBe(true);
  await platform.selectOption(qishui.provider);
  await accountList.getByRole("button", { name: qishui.name, exact: true }).click();
  await expect(page.getByRole("region", { name: "艺人信息", exact: true })).toHaveCount(0);
  await expect(page.getByText("管理艺人", { exact: true })).toHaveCount(0);
  await expect(page.getByText("汽水原有艺人", { exact: true })).toHaveCount(0);
  await expect(promptPanel.getByRole("heading", { name: "风格模版", exact: true })).toBeVisible();
  await expect(promptPanel.getByRole("combobox")).toHaveCount(0);
  await expect.poll(() => promptPanel.locator(".publication-cover-avatar img").evaluate(image => image.naturalWidth)).toBe(512);
  const edit = promptPanel.getByRole("button", { name: "编辑 原有模版", exact: true });
  await edit.click();
  const editor = page.getByRole("dialog", { name: "编辑风格模版" });
  await expect(editor.getByRole("combobox", { name: "创作类型", exact: true })).toHaveValue("instrumental");
  const bounds = await editor.boundingBox();
  expect(bounds.x).toBeGreaterThan(0);
  expect(Math.abs(bounds.x + bounds.width - page.viewportSize().width)).toBeLessThanOrEqual(1);
  const region = editor.getByRole("combobox", { name: "发行范围", exact: true });
  await expect(editor.getByRole("img", { name: "静态封面预览" })).toBeVisible();
  await region.selectOption("mainland");
  await editor.getByRole("button", { name: "保存模版" }).click();
  await expect(editor).toHaveCount(0);
  await expect.poll(() => templates.get(qishui.id)[0].settings.region).toBe("mainland");
  const add = promptPanel.getByRole("button", { name: "新增模版", exact: true });
  await add.click();
  const creator = page.getByRole("dialog", { name: "新增风格模版" });
  const pickCover = async (label, name, buffer) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), creator.getByRole("button", { name: label }).click()]);
    await chooser.setFiles({ name, mimeType: "image/png", buffer });
  };
  expect((await creator.getByRole("button", { name: "上传静态封面" }).boundingBox()).y)
    .toBeLessThan((await creator.getByLabel("模版名称").boundingBox()).y);
  await creator.getByLabel("模版名称").fill("新的风格");
  await creator.getByLabel("封面分辨率").fill("512 × 512");
  await pickCover("上传静态封面", "横幅.png", landscape);
  const preview = creator.getByRole("img", { name: "静态封面预览" });
  await expect.poll(async () => {
    const bounds = await preview.boundingBox();
    return bounds.width / bounds.height;
  }).toBeCloseTo(2, 1);
  await creator.getByRole("button", { name: "保存模版" }).click();
  await expect(creator.getByRole("alert")).toContainText("封面须为 512 × 512");
  await creator.getByRole("button", { name: "删除静态封面" }).click();
  await expect(preview).toHaveCount(0);
  await pickCover("上传静态封面", "方形封面.png", square);
  await creator.getByRole("button", { name: "保存模版" }).click();
  await expect(creator.getByRole("alert")).toContainText("封面上传未完成");
  await expect(creator.getByRole("button", { name: "删除静态封面" })).toBeEnabled();
  await pickCover("更换静态封面", "方形封面.png", square);
  await creator.getByRole("button", { name: "保存模版" }).click();
  await expect(creator).toHaveCount(0);
  await expect(promptPanel.getByText("新的风格", { exact: true })).toBeVisible();
  const newRow = promptPanel.getByRole("listitem").filter({ hasText: "新的风格" });
  await expect.poll(() => newRow.locator(".publication-cover-avatar img").evaluate(image => image.naturalWidth)).toBe(512);
  expect(templates.get(qishui.id)[1].cover).toEqual({ assetId: uploadedId, resolution: 512 });
  await accountList.getByRole("button", { name: otherQishui.name, exact: true }).click();
  await expect(promptPanel.getByText("暂无风格模版")).toBeVisible();
  await accountList.getByRole("button", { name: qishui.name, exact: true }).click();
  await edit.click();
  await expect(region).toHaveValue("mainland");
  await editor.getByRole("button", { name: "删除静态封面" }).click();
  await editor.getByRole("button", { name: "保存模版" }).click();
  await expect(editor).toHaveCount(0);
  expect(templates.get(qishui.id)[0].cover).toBeUndefined();
  await edit.click();
  await expect(editor.getByRole("button", { name: "上传静态封面" })).toBeVisible();
  await expect(editor.getByRole("img", { name: "静态封面预览" })).toHaveCount(0);
  expect(styleRequests).not.toContain(miaoxiang.id);
});
