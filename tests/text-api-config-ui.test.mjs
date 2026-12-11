import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("text API settings save multiple compact configurations with editable metadata and encrypted-key requests", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const renderer = await build({
    absWorkingDir: project, entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build",
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 950, height: 650 } });
  page.setDefaultTimeout(2500);
  const profiles = new Map();
  const keys = new Map();
  const saves = [];
  const writes = [];
  const legacy = {
    id: "2c4568d3-9331-42fe-82f3-013534be63a9", kind: "text", providerId: "deepseek",
    label: "旧版自定义配置", modelId: "legacy-chat", revision: 2, executionEnabled: false,
    textPricing: { currency: "USD", modelId: "legacy-chat", inputMicrosPerMillionTokens: 123_000,
      outputMicrosPerMillionTokens: 456_000, source: "fixture", version: "legacy", responseModelIds: ["legacy-chat"] },
  };
  profiles.set(legacy.id, legacy);
  let failNextKey = false;
  const ok = value => ({ ok: true, value });
  const failure = code => ({ ok: false, error: { code, message: code } });
  const status = profileId => ({ profileId, configured: keys.has(profileId),
    state: keys.has(profileId) ? "stored_unverified" : "absent" });
  let defaults = { revision: 0, roles: { text: null, image: null, music: null } };
  await page.exposeFunction("fixtureCall", (method, input = {}) => {
    switch (method) {
      case "runtime": return ok({ mode: "production" });
      case "snapshot": case "snapshot.workspace": return ok({ mode: "production", revisionToken: "fixture",
        accounts: [], artists: [], works: [], assets: [], series: [], exceptions: [], resources: { candidate: {}, cost: {} } });
      case "snapshot.revision": return ok({ revisionToken: "fixture" });
      case "apiProfile.list": return ok([...profiles.values()]);
      case "generationConfig.read": return ok(defaults);
      case "generationConfig.save":
        defaults = { revision: defaults.revision + 1, roles: { ...defaults.roles, [input.role]: input.profileId } };
        return ok(defaults);
      case "textConfig.list": return ok([]);
      case "apiProfile.save": {
        const { profile, expectedRevision } = input;
        assert.equal(Object.hasOwn(profile, "secret"), false);
        assert.equal(expectedRevision, profiles.get(profile.id)?.revision ?? null);
        const saved = { ...profile, revision: (expectedRevision ?? 0) + 1 };
        profiles.set(profile.id, saved);
        saves.push(saved);
        return ok(saved);
      }
      default: return failure("UNEXPECTED_FIXTURE_CALL");
    }
  });
  await page.exposeFunction("fixtureCredentialStatus", ({ profileId }) => ok(status(profileId)));
  await page.exposeFunction("fixtureCredentialWrite", input => {
    assert.equal(profiles.get(input.profileId).revision, input.expectedRevision);
    writes.push(input);
    if (failNextKey) {
      failNextKey = false;
      return failure("CREDENTIAL_SAVE_FAILED");
    }
    keys.set(input.profileId, input.secret);
    return ok(status(input.profileId));
  });
  const url = "http://127.0.0.1/";
  await page.route("**/*", route => route.request().url() === url
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.addInitScript(() => {
    window.rainfall = {
      call: window.fixtureCall,
      apiCredentialStatus: window.fixtureCredentialStatus,
      writeApiCredential: window.fixtureCredentialWrite,
    };
  });
  await page.goto(url);
  await page.addStyleTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByRole("navigation").getByRole("button", { name: "配置中心", exact: true }).click();
  const settings = page.getByRole("region", { name: "生成 API 配置", exact: true });
  const add = settings.getByRole("button", { name: "添加 API 配置", exact: true });
  const editor = page.getByRole("dialog");
  const save = editor.getByRole("button", { name: "保存", exact: true });
  const name = editor.getByLabel("配置显示名称", { exact: true });
  const model = editor.getByLabel("官方模型", { exact: true });
  const input = editor.getByLabel("模型 ID / 推理接入点 ID", { exact: true });
  const endpoint = editor.getByLabel("官方 baseURL", { exact: true });
  const key = editor.getByLabel("新的 API Key", { exact: true });
  const row = label => settings.getByRole("article", { name: label, exact: true });

  await add.click();
  await expect(editor).toHaveAccessibleName("新增 API 配置");
  await expect(editor.locator("input, select, textarea")).toHaveCount(5);
  await expect(endpoint).toHaveValue("https://api.deepseek.com");
  await expect(endpoint).toHaveAttribute("readonly", "");
  await expect(key).toHaveAttribute("type", "password");
  await page.setViewportSize({ width: 390, height: 430 });
  const bounds = await editor.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 430);
  await expect(editor.getByRole("button", { name: "关闭", exact: true })).toBeInViewport();
  await page.setViewportSize({ width: 950, height: 650 });
  await name.fill("DeepSeek 主账号");
  await model.selectOption("deepseek-v4-pro");
  await expect(input).toHaveValue("deepseek-v4-pro");
  await key.fill("fixture-only-primary");
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(row("DeepSeek 主账号")).toHaveText("DeepSeek 主账号编辑");
  assert.equal(saves[0].textPricing.outputMicrosPerMillionTokens, 3_960_000);
  assert.equal(keys.get(saves[0].id), "fixture-only-primary");

  await add.click();
  await name.fill("DeepSeek 备用账号");
  failNextKey = true;
  await key.fill("fixture-only-backup");
  await save.click();
  await expect(editor.getByRole("alert")).toContainText("配置已保存");
  await expect(editor.getByRole("alert")).toContainText("新 Key 写入失败");
  await save.click();
  await expect(editor).toHaveCount(0);
  assert.equal(profiles.size, 3);
  assert.equal(saves.length, 2);
  assert.equal(writes[1].profileId, writes[2].profileId);
  await expect(row("DeepSeek 备用账号")).toBeVisible();
  await expect(settings.locator('article input, article select')).toHaveCount(0);

  await row("DeepSeek 主账号").getByRole("button", { name: "编辑 DeepSeek 主账号" }).click();
  await expect(editor).toHaveAccessibleName("编辑 API 配置");
  await expect(key).toHaveValue("");
  await name.fill("DeepSeek 正式账号");
  await save.click();
  await expect(editor).toHaveCount(0);
  assert.equal(writes.length, 3);
  assert.equal(saves[2].id, saves[0].id);
  assert.deepEqual(saves[2].textPricing, saves[0].textPricing);
  await expect(row("DeepSeek 正式账号")).toBeVisible();

  await settings.getByLabel("API 平台", { exact: true }).selectOption("doubao");
  await add.click();
  await name.fill("豆包写词");
  await model.selectOption("doubao-seed-2-1-lite-260915");
  await input.fill("ep-fixture-lyrics");
  await expect(model).toHaveValue("doubao-seed-2-1-lite-260915");
  await expect(endpoint).toHaveValue("https://ark.cn-beijing.volces.com/api/v3");
  await save.click();
  await expect(editor).toHaveCount(0);
  assert.equal(saves[3].modelId, "ep-fixture-lyrics");
  assert.equal(saves[3].textPricing.modelId, "ep-fixture-lyrics");
  assert.deepEqual(saves[3].textPricing.responseModelIds, ["doubao-seed-2-1-lite-260915"]);
  const defaultProfile = settings.getByLabel("默认歌词与提示词", { exact: true });
  await defaultProfile.selectOption(saves[3].id);
  await expect(defaultProfile).toHaveValue(saves[3].id);
  await expect(defaultProfile.getByRole("option", { name: "豆包写词", exact: true })).toHaveCount(1);
  await row("豆包写词").getByRole("button", { name: "编辑 豆包写词" }).click();
  await expect(input).toHaveValue("ep-fixture-lyrics");
  await expect(model).toHaveValue("doubao-seed-2-1-lite-260915");
  await editor.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(editor).toHaveCount(0);
  assert.equal(saves.length, 4);

  await row(legacy.label).getByRole("button", { name: "编辑 " + legacy.label, exact: true }).click();
  await expect(input).toHaveValue(legacy.modelId);
  await name.fill("旧版保留计费");
  await save.click();
  await expect(editor).toHaveCount(0);
  assert.deepEqual(profiles.get(legacy.id).textPricing, legacy.textPricing);

  await page.getByRole("navigation").getByRole("button", { name: "平台管理", exact: true }).click();
  await page.getByRole("button", { name: "配置模型 API", exact: true }).click();
  const platformSettings = page.getByRole("dialog", { name: "配置文本模型", exact: true });
  await platformSettings.getByRole("button", { name: "编辑 DeepSeek 正式账号", exact: true }).click();
  const nestedEditor = page.getByRole("dialog", { name: "编辑 API 配置", exact: true });
  await expect(nestedEditor.getByLabel("配置显示名称", { exact: true })).toHaveValue("DeepSeek 正式账号");
  await nestedEditor.getByLabel("配置显示名称", { exact: true }).fill("DeepSeek 共用账号");
  await nestedEditor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(nestedEditor).toHaveCount(0);
  await expect(platformSettings.getByRole("button", { name: "编辑 DeepSeek 共用账号", exact: true })).toBeFocused();
  assert.equal(saves.at(-1).id, saves[0].id);
  assert.equal(writes.length, 3);
});
