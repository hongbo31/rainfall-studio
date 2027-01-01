import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const origin = "http://127.0.0.1/";
const accountA = { id: "945b2b6b-7e79-4089-bac7-50b4c976f703", name: "咪咕甲", provider: "migu" };
const accountB = { id: "a0c2707a-8176-4d3a-98ad-f2ca832560aa", name: "咪咕乙", provider: "migu" };
const template = { id: "template-b", name: "乙风格模板", accountId: accountB.id, batchLimit: 10 };
const folder = "E:\\fixture\\migu";
const project = path.resolve(import.meta.dirname, "..");
const bundle = build({
  absWorkingDir: project,
  stdin: { resolveDir: project, loader: "tsx", contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { Context } from "./src/renderer/context";
    import PlatformAccounts from "./src/renderer/pages/PlatformAccounts";
    import MiguAutomation from "./src/renderer/components/MiguAutomation";
    import "./src/renderer/ui-system.css";
    import "./src/renderer/themes.css";
    import "./src/renderer/account-style.css";
    import "./src/renderer/plan-center.css";

    window.rainfall = { call: window.fixtureCall };
    const root = createRoot(document.getElementById("root"));
    const call = async (method, input, options) => {
      const result = await window.fixtureCall(method, input, options);
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
      return result.value;
    };
    window.showFixture = (view, accounts, mode, offlineAcceptance = false) => {
      const context = { data: { mode, accounts, accountLocalArtists: [] }, runtime: { offlineAcceptance }, call,
        go: (...args) => { window.fixtureNavigation = args; } };
      root.render(<Context.Provider value={context}>
        {view === "accounts" ? <PlatformAccounts initialProvider={accounts[0].provider} />
          : <MiguAutomation accountId={accounts.at(-1).id} onBusy={() => {}} />}
      </Context.Provider>);
    };
  ` },
  bundle: true, write: false, outdir: "build",
});

const ok = value => ({ ok: true, value });
const fail = (code, message = code) => ({ ok: false, error: { code, message } });
async function start(t, view, handler, accounts = [accountA, accountB]) {
  const { outputFiles } = await bundle;
  const browser = await launchHeadlessChromium(chromium, { args: ["--disable-background-networking", "--disable-sync"] });
  const page = await browser.newPage({ viewport: { width: 340, height: 490 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const calls = [];
  await page.exposeFunction("fixtureCall", async (method, input, options) => {
    calls.push({ method, input, options });
    if (method === "accountSession.status") return ok({ opened: false });
    if (method === "migu.templates.list") return ok(input.accountId === accountB.id ? [template] : []);
    return handler(method, input);
  });
  await page.route("**/*", route => route.request().url() === origin
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: '<!doctype html><html lang="zh-CN"><div id="root"></div></html>' })
    : route.abort());
  await page.goto(origin);
  await page.addStyleTag({ content: outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.evaluate(({ view, accounts }) => window.showFixture(view, accounts, "production"), { view, accounts });
  return { page, calls };
}

for (const provider of ["netease", "netease_tianyin"]) test(provider + " 账号管理仅在明确授权后保存，重开只显示脱敏号码", async t => {
  const account = { ...accountA, provider, name:"网易测试账号" };
  let configured = false;
  const { page, calls } = await start(t, "accounts", (method, input) => {
    if (!method.startsWith("netease.credentials.")) return fail("UNEXPECTED");
    assert.equal(input.accountId, account.id);
    if (method.endsWith(".save")) configured = true;
    if (method.endsWith(".clear")) configured = false;
    return ok({ configured, available:true, maskedPhone:configured ? "130****0001" : undefined });
  }, [account]);
  const open = page.getByRole("button", {name:"账号密码", exact:true});
  await open.click();
  const dialog = page.getByRole("dialog", {name:"网易账号密码"});
  await dialog.getByLabel("手机号", {exact:true}).fill("13000000001");
  await dialog.getByLabel("密码", {exact:true}).fill("fixture-password");
  const save = dialog.getByRole("button", {name:"保存",exact:true});
  await expect(save).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await save.click();
  await expect(dialog.getByRole("status")).toHaveText("已配置 130****0001");
  await expect(dialog.getByLabel("密码", {exact:true})).toHaveValue("");
  await dialog.getByRole("button", {name:"关闭"}).click();
  await open.click();
  await expect(dialog.getByLabel("密码", {exact:true})).toHaveValue("");
  await dialog.getByRole("button",{name:"清除配置"}).click();
  await expect(dialog.getByRole("status")).toHaveText("未配置");
  assert.deepEqual(calls.filter(row=>row.input?.password).map(row=>row.method),["netease.credentials.save"]);
});

test("Migu credentials stay account-specific and send the reentered password only once on Save", async t => {
  const statuses = new Map();
  let failStatus = true;
  const password = "fixture-private-secret!";
  const username = "artist@example.test";
  const maskedUsername = "ar***@example.test";
  const { page, calls } = await start(t, "accounts", (method, input) => {
    if (method === "migu.credentials.status") {
      if (failStatus) { failStatus = false; return fail("UNEXPECTED", password); }
      return ok({ configured: statuses.has(input.accountId), available: true, ...statuses.get(input.accountId) });
    }
    if (method === "migu.credentials.read" && statuses.has(input.accountId)) {
      return ok({ username, password });
    }
    if (method === "migu.credentials.save") {
      statuses.set(input.accountId, { maskedUsername });
      return ok({ configured: true, available: true, maskedUsername });
    }
    if (method === "migu.credentials.clear") {
      statuses.delete(input.accountId);
      return ok({ configured: false, available: true });
    }
    return fail("UNEXPECTED");
  });
  const settings = page.getByRole("button", { name: "账号密码", exact: true });
  const dialog = page.getByRole("dialog", { name: "咪咕账号密码", exact: true });
  assert.equal(calls.filter(row => row.method.startsWith("migu.credentials.")).length, 0);
  await settings.press("Enter");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog).not.toContainText(password);
  await dialog.getByRole("button", { name: "重试读取配置" }).click();
  const user = dialog.getByLabel("账号", { exact: true });
  const secret = dialog.getByLabel("密码", { exact: true });
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await expect(secret).toHaveAttribute("type", "password");
  await expect(secret).toHaveValue("");
  await expect(dialog.getByRole("link", { name: "咪咕用户服务协议" })).toHaveAttribute("href", /^https:\/\/passport\.migu\.cn\//);
  await expect(dialog.getByRole("link", { name: "咪咕隐私政策" })).toHaveAttribute("href", /^https:\/\/passport\.migu\.cn\//);
  await user.fill(username);
  await secret.fill(password);
  await expect(save).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /授权/ }).check();
  await save.press("Enter");
  await expect(dialog.getByText(maskedUsername, { exact: false })).toBeVisible();
  await expect(secret).toHaveValue(password);
  await expect(user).toHaveValue(username);
  await page.setViewportSize({ width: 340, height: 310 });
  assert.equal(await dialog.evaluate(element => element.scrollHeight > element.clientHeight), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 340);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();

  await page.getByRole("button", { name: accountB.name, exact: true }).click();
  await settings.click();
  await expect(dialog.getByText("未配置", { exact: true })).toBeVisible();
  await expect(secret).toHaveValue("");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: accountA.name, exact: true }).click();
  await settings.click();
  await expect(dialog.getByText(maskedUsername, { exact: false })).toBeVisible();
  await expect(secret).toHaveValue(password);
  await expect(user).toHaveValue(username);
  assert.deepEqual(calls.filter(row => row.method === "migu.credentials.read").map(row => row.input), [{ accountId: accountA.id }]);
  await dialog.getByRole("button", { name: "清除配置" }).click();
  await expect(secret).toHaveValue("");
  await expect(user).toHaveValue("");
  await expect(dialog.getByRole("checkbox", { name: /授权/ })).not.toBeChecked();
  await expect(dialog.getByText("未配置", { exact: true })).toBeVisible();
  assert.deepEqual(calls.filter(row => JSON.stringify(row.input ?? {}).includes(password)).map(({ method, input }) => ({ method, input })),
    [{ method: "migu.credentials.save", input: { accountId: accountA.id, username, password, consent: true } }]);
  assert.deepEqual(calls.find(row => row.method === "migu.credentials.clear").input, { accountId: accountA.id });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();

  await page.evaluate(accounts => window.showFixture("accounts", accounts, "production", true), [accountA, accountB]);
  await expect(settings).toHaveCount(0);
  await page.evaluate(accounts => window.showFixture("accounts", accounts, "demo"), [accountA, accountB]);
  await expect(settings).toHaveCount(0);
});

test("Migu account management binds a verified creator only after a separate explicit action", async t => {
  const creatorId = "987654321";
  let identity = null;
  const { page, calls } = await start(t, "accounts", (method, input) => {
    if (method === "migu.identity.read") return ok(identity);
    if (method === "migu.identity.confirm") return ok(identity = { creatorId: input.creatorId, confirmed: true });
    return fail("UNEXPECTED");
  });
  await page.getByRole("button", { name: accountB.name, exact: true }).click();
  const check = page.getByRole("button", { name: "核对发布后台", exact: true });
  const confirm = page.getByRole("button", { name: "确认绑定", exact: true });
  await expect(confirm).toHaveCount(0);
  assert.equal(calls.some(row => row.method.startsWith("migu.identity.")), false);
  await check.click();
  await expect(page.getByText("未能读取官网达人 ID。", { exact: true })).toBeVisible();
  identity = { creatorId, confirmed: false };
  await check.press("Enter");
  await expect(page.getByText(creatorId, { exact: true })).toBeVisible();
  assert.equal(calls.some(row => row.method === "migu.identity.confirm"), false);
  await confirm.press("Enter");
  await expect(page.getByText("官网账号已核对", { exact: true })).toBeVisible();
  assert.deepEqual(calls.find(row => row.method === "migu.identity.confirm").input, { accountId: accountB.id, creatorId });
});

test("Migu publication confirms the existing batch and opens the failed account without losing the rescan inputs", async t => {
  const startedAt = "2026-12-04T04:30:00.000Z";
  const base = { startedAt, publishedTitles: [], failedTitles: [], removedFiles: 0 };
  const identityConfirmation = { confirmationId: "a4e9e9f3-f2e6-4d59-b748-8a24acb5c3c9", creatorId: "987654321", maskedAccount: "陈**" };
  const batchKey = "a".repeat(64);
  let status = null;
  let nextRun = "confirming-identity";
  let openFailed = true;
  let confirmFailed = true;
  const { page, calls } = await start(t, "automation", (method, input) => {
    if (method === "migu.status") return ok(status);
    if (method === "migu.path") return ok({ path: folder });
    if (method === "migu.chooseDirectory") return ok({ path: `${folder}\\chosen` });
    if (method === "migu.preview") return ok({ path: input.directory ?? folder, batchKey, songs: ["离线歌曲"], skipped: 0, blocked: 0 });
    if (method === "migu.run") return ok(status = nextRun === "confirming-identity"
      ? { ...base, state: "running", step: nextRun, identityConfirmation }
      : nextRun === "checking-login" ? { ...base, state: "running", step: nextRun }
      : { ...base, state: "failed", step: "failed", reason: nextRun, message: "站点内部错误详情" });
    if (method === "migu.run.confirmIdentity") {
      if (confirmFailed) {
        confirmFailed = false;
        return fail("UNEXPECTED", "站点内部错误详情");
      }
      status = { ...base, state: "running", step: "uploading-audio" };
      return ok(null);
    }
    if (method === "migu.stop") return ok(status = { ...base, state: "stopped", step: "stopped" });
    if (method === "accountSession.open") {
      if (openFailed) { openFailed = false; return fail("UNEXPECTED", "站点内部错误详情"); }
      return ok({ opened: true });
    }
    return fail("UNEXPECTED");
  });
  const select = page.getByRole("combobox", { name: /风格模板/ });
  const scan = page.getByRole("button", { name: "扫描上传目录" });
  const confirm = page.getByRole("button", { name: "确认发布账号" });
  const stop = page.getByRole("button", { name: "停止发布" });
  const startBatch = async () => {
    await scan.click();
    await page.getByRole("checkbox", { name: /确认发布本批歌曲/ }).check();
    await page.getByRole("button", { name: "开始发布" }).press("Enter");
  };
  await select.selectOption(template.id);
  await expect(page.getByRole("region", { name: "上传目录" })).toBeVisible();
  const directory = page.getByRole("textbox", { name: "上传目录", exact: true });
  const chosen = `${folder}\\chosen`;
  if (await directory.count()) await directory.fill(chosen);
  else await page.getByRole("button", { name: "选择上传目录", exact: true }).click();
  await startBatch();
  await expect(page.getByText(identityConfirmation.creatorId, { exact: true })).toBeVisible();
  await expect(page.getByText(identityConfirmation.maskedAccount, { exact: true })).toBeVisible();
  await expect(stop).toBeEnabled();
  assert.equal(calls.some(row => row.method === "migu.run.confirmIdentity"), false);
  await confirm.press("Enter");
  await expect(page.getByRole("alert")).toContainText("确认发布账号失败");
  await expect(stop).toBeEnabled();
  await confirm.press("Enter");
  await expect(page.getByText("正在上传音频", { exact: true })).toBeVisible();
  assert.equal(calls.filter(row => row.method === "migu.run").length, 1);
  assert.deepEqual(calls.filter(row => row.method === "migu.run.confirmIdentity").map(row => row.input), [
    { accountId: accountB.id, confirmationId: identityConfirmation.confirmationId },
    { accountId: accountB.id, confirmationId: identityConfirmation.confirmationId },
  ]);
  await stop.press("Enter");

  nextRun = "MIGU_LOGIN_CHALLENGE_REQUIRED";
  await startBatch();
  await expect(page.getByText(/需要人工验证/)).toBeVisible();
  await expect(page.getByText("站点内部错误详情", { exact: true })).toHaveCount(0);
  const open = page.getByRole("button", { name: "打开专属登录窗口" });
  await open.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: /打开专属登录窗口失败/ })).toBeVisible();
  await open.press("Enter");
  await expect(page.getByText(/登录后重新扫描/)).toBeVisible();
  assert.deepEqual(calls.filter(row => row.method === "accountSession.open").map(row => row.input),
    [{ accountId: accountB.id }, { accountId: accountB.id }]);
  assert.equal(await page.evaluate(() => window.fixtureNavigation), undefined);
  await expect(select).toHaveValue(template.id);
  if (await directory.count()) await expect(directory).toHaveValue(chosen);
  await expect(page.getByRole("button", { name: "开始发布" })).toHaveCount(0);
  await scan.click();
  await expect(page.getByRole("checkbox", { name: /确认发布本批歌曲/ })).not.toBeChecked();
  const runs = calls.filter(row => row.method === "migu.run");
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1].input, runs[0].input);
  const scans = calls.filter(row => row.method === "migu.preview");
  assert.deepEqual(scans.at(-1).input, scans[0].input);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 340);

  nextRun = "checking-login";
  await page.getByRole("checkbox", { name: /确认发布本批歌曲/ }).check();
  await page.getByRole("button", { name: "开始发布" }).click();
  await expect(page.getByText("正在核对官网登录", { exact: true })).toBeVisible();
  status = { ...base, state: "running", step: "waiting-login" };
  await expect(page.getByText("正在等待官网登录结果", { exact: true })).toBeVisible();
  status = { ...base, state: "running", step: "confirming-identity",
    identityConfirmation: { ...identityConfirmation, confirmationId: "7c522c23-8c29-4fa8-a397-b45731a66443" } };
  await expect(confirm).toBeEnabled();
  await stop.press("Enter");
  await expect(page.getByText("发布已停止", { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  assert.equal(calls.filter(row => row.method === "migu.run.confirmIdentity").length, 2);
});
