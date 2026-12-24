import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { _electron, chromium } from "playwright-core";
import { createQaArtifactDirectory } from "./lib/qa-artifact-directory.mjs";

const project = path.resolve(import.meta.dirname, "..");
const build = path.resolve(process.argv[2] || path.join(project, "build"));
const native = process.argv.includes("--native");
const membershipPaused = process.argv.includes("--membership-paused");
const slowCenters = process.argv.includes("--slow-centers");
const slowTaskExpansion = process.argv.includes("--slow-task-expansion");
const measureBaseline = process.argv.includes("--center-baseline");
if ((slowCenters || slowTaskExpansion) && !membershipPaused) throw Error("Center timing requires --membership-paused");
const executablePath = process.env.RAINFALL_TEST_BROWSER;
await fs.access(path.join(build, "main.cjs"));
const run = createQaArtifactDirectory("membership-ui-");
function seedTaskExpansion() {
  const db = new DatabaseSync(path.join(run, "data", "production", "library.sqlite"));
  const at = new Date().toISOString();
  const taskId = randomUUID();
  const title = "十计划执行验收";
  try {
    db.exec("PRAGMA busy_timeout=2000; BEGIN IMMEDIATE");
    const save = db.prepare("INSERT INTO settings(id,data) VALUES(?,?)");
    const put = (id, value) => save.run(id, JSON.stringify({ id, value }));
    const plans = [], linked = [];
    for (let index = 0; index < 10; index++) {
      const planId = randomUUID(), runId = randomUUID();
      const reason = index === 0 ? "FIXTURE_STAGE_FAILED" : undefined;
      const plan = { id: planId, revision: 1, title: `验收计划 ${index + 1}`, artistId: randomUUID(),
        schedule: { kind: "daily", localTime: "06:00" }, count: 24,
        material: { source: "manual" }, text: {}, music: { route: "manual" },
        outputs: { music: true, lyrics: true, cover: false }, createdAt: at, updatedAt: at };
      put(`plan-center:plan:${planId}`, plan);
      put(`plan-center:run:${runId}`, { id: runId, planId, planRevision: 1, snapshot: plan, summaryHash: randomUUID(),
        requestId: randomUUID(), source: "publication_task", state: reason ? "failed" : "completed",
        stopRequested: false, reason, createdAt: at, updatedAt: at });
      plans.push({ id: planId, revision: 1, title: plan.title });
      linked.push({ id: runId, planId, owned: true });
      for (let ordinal = 1; ordinal <= plan.count; ordinal++) {
        const itemId = randomUUID();
        put(`plan-center:item:${itemId}`, { id: itemId, runId, planId, ordinal, state: "completed",
          expectedExternalItemId: randomUUID(), versions: [], createdAt: at, updatedAt: at });
        for (let attempt = 1; attempt <= 6; attempt++) {
          const id = randomUUID();
          put(`plan-center:stage:${id}`, { id, itemId, runId, ordinal: attempt, stage: "lyric_write", state: "succeeded",
            idempotencyKey: id, requestHash: id, result: { fixture: "合成阶段记录".repeat(300) }, createdAt: at, updatedAt: at });
        }
      }
    }
    const task = { id: taskId, title, revision: 1, enabled: true, cursor: "", consent: true,
      execution: { kind: "manual" }, steps: [{ kind: "plans", planIds: plans.map(plan => plan.id) }] };
    put(`publication-task:definition:${taskId}`, task);
    const id = randomUUID();
    put(`publication-task:run:${id}`, { id, taskId, snapshot: task, requestId: randomUUID(), source: "manual",
      state: "partial", detail: "成功 9 个 · 失败 1 个", plans, linked, logs: [], startedAt: at, updatedAt: at });
    db.exec("COMMIT");
  } finally { db.close(); }
  return { taskId, title };
}
const memberFixtures = new Map([
  ["fixture-primary", { id: "00000000-0000-4000-8000-000000000123", phone: "13900001001", inviteCode: "QRROOT1A" }],
  ["fixture-invited", { id: "00000000-0000-4000-8000-000000000124", phone: "13900001002", inviteCode: "FOLLOW2B" }],
]);
const oauthAttempts = new Map();
const memberSessions = new Map();
const passwordMember = {
  inviteCode: "PASS0001",
  snapshot: {
    id: randomUUID(), username: "fixture_member", phone: null, state: membershipPaused ? "expired" : "trial",
    serverTime: new Date().toISOString(), expiresAt: new Date(Date.now() + (membershipPaused ? -86_400_000 : 86_400_000)).toISOString(),
  },
};
let checkoutId;
const calls = [];
const localQuery = "仅本地检索的计划";
const localDataSent = [];
const replacedTokens = new Set();
let nextAccountFailures = 0;
let accountServiceInterrupted = false;
let accountDelayMs = 0;
const devices = [];
const slots = new Map();
const platformPolicy = {
  protocolVersion: 1, policyRevision: 1,
  modules: Object.fromEntries([["plans", "计划中心"], ["publish", "任务中心"], ["overview", "总览"],
    ["platform-management", "平台管理"], ["platform-accounts", "账号管理"]].map(([key, label]) => [key, { enabled: true, label }])),
  platforms: { netease_tianyin: { enabled: false, label: "网易天音" }, netease: { enabled: true, label: "网易云音乐" } },
};
function signedIn(member, attempt) {
  if (member.token) {
    replacedTokens.add(member.token);
    memberSessions.delete(member.token);
  }
  devices.push(attempt.deviceId);
  member.token = randomBytes(32).toString("hex");
  memberSessions.set(member.token, member);
  oauthAttempts.delete(attempt.id);
  return { stage: "signed-in", token: member.token, account: member.snapshot };
}
const service = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  calls.push(req.url);
  if (raw.includes(localQuery) || decodeURIComponent(req.url).includes(localQuery)) localDataSent.push(req.url);
  function json(status, value) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  }
  if (req.url === "/v1/status") return json(200, { passwordSignIn: true, wechatSignIn: true, paymentChannels: ["wechat"] });
  if (req.url === "/v1/auth/password") {
    const { username, password, deviceId } = JSON.parse(raw);
    if (username !== "fixture_member" || password !== "test password 123" || !deviceId) {
      return json(401, { code: "CREDENTIALS_INVALID", message: "账号或密码不正确。" });
    }
    return json(200, signedIn(passwordMember, { deviceId }));
  }
  if (req.url === "/v1/auth/wechat/start") {
    const { deviceId } = JSON.parse(raw);
    if (typeof deviceId !== "string") return json(400, { code: "DEVICE_ID_REQUIRED", message: "设备号不可用。" });
    const id = randomUUID(), state = randomBytes(32).toString("hex"), pollToken = randomBytes(32).toString("hex");
    oauthAttempts.set(id, { id, deviceId, state, pollToken });
    return json(200, {
      attemptId: id, pollToken, expiresAt: new Date(Date.now() + 300_000).toISOString(),
      authorizeUrl: "https://open.weixin.qq.com/connect/qrconnect?appid=fixture-app&state=" + state + "#wechat_redirect",
    });
  }
  if (req.url === "/__fixture/wechat/authorize") {
    const { state, identity } = JSON.parse(raw);
    const attempt = [...oauthAttempts.values()].find(value => value.state === state && !value.identity);
    if (!attempt || !memberFixtures.has(identity)) return json(400, { code: "INVALID_FIXTURE_AUTHORIZATION" });
    attempt.identity = identity;
    return json(200, { ok: true });
  }
  if (["/v1/auth/wechat/poll", "/v1/auth/wechat/sms", "/v1/auth/wechat/bind"].includes(req.url)) {
    const { attemptId, pollToken, phone, code, password, inviteCode } = JSON.parse(raw);
    const attempt = oauthAttempts.get(attemptId);
    if (!attempt || attempt.pollToken !== pollToken) return json(409, { code: "WECHAT_ATTEMPT_EXPIRED", message: "请重新扫码。" });
    const member = memberFixtures.get(attempt.identity);
    if (req.url === "/v1/auth/wechat/poll") {
      if (!member) return json(200, { stage: "waiting" });
      return json(200, member.snapshot ? signedIn(member, attempt) : { stage: "bind-phone" });
    }
    if (!member || phone !== member.phone) return json(400, { code: "PHONE_INVALID", message: "手机号与模拟账号不符。" });
    if (req.url === "/v1/auth/wechat/sms") {
      attempt.smsPhone = phone;
      return json(200, { retryAfterSeconds: 60 });
    }
    if (member.snapshot || attempt.smsPhone !== phone || code !== "123456" || password !== "test password 123" ||
        !["", "QRROOT1A", "MORE2026"].includes(inviteCode)) {
      return json(400, { code: "REGISTRATION_INVALID", message: "未收到有效的短信验证码、设置密码和邀请码。" });
    }
    member.inviterCode = inviteCode || "ROOT2026";
    member.snapshot = {
      id: member.id, phone: "+86139****" + phone.slice(-4),
      state: "trial", serverTime: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    return json(200, signedIn(member, attempt));
  }
  const bearer = req.headers.authorization?.slice(7);
  const member = memberSessions.get(bearer);
  if (!member) {
    return json(401, replacedTokens.has(bearer)
      ? { code: "SESSION_REPLACED", message: "此账号已在另一处登录，请重新登录。" }
      : { code: "SIGN_IN_REQUIRED", message: "请登录后继续。" });
  }
  const { snapshot } = member;
  switch (req.url) {
    case "/v1/account":
      if (accountDelayMs) await delay(accountDelayMs);
      if (accountServiceInterrupted || nextAccountFailures > 0) {
        if (nextAccountFailures > 0) nextAccountFailures--;
        return json(503, { code: "MEMBERSHIP_SERVICE_UNAVAILABLE", message: "隔离账号服务暂不可用" });
      }
      return json(200, snapshot);
    case "/v1/member/referral-summary": return json(200, {
      inviteCode: member.inviteCode, inviterCode: member.inviterCode ?? null,
      isRoot: false, direct: 2, downstream: 3, asOf: new Date().toISOString(),
    });
    case "/v1/member/referral-profile": return json(200, {
      inviteCode: member.inviteCode, inviterCode: member.inviterCode,
      inviteUrl: "https://membership.example.com/invite/" + member.inviteCode,
      loginMethod: member === passwordMember ? "password" : "wechat", passwordSet: true,
    });
    case "/v1/member/capabilities": {
      const usedAccounts = [...slots.values()].filter(slot => slot.status === "active").length;
      const reservedAccounts = [...slots.values()].filter(slot => slot.status === "reserved").length;
      return json(200, { ...platformPolicy, accounts: { netease: { enabled: true, label: "网易云音乐",
        maxAccounts: 1, usedAccounts, reservedAccounts, remainingAccounts: Math.max(0, 1 - usedAccounts - reservedAccounts) } } });
    }
    case "/v1/member/operation-check": {
      const { platformKeys } = JSON.parse(raw);
      if (platformKeys.includes("netease_tianyin")) {
        return json(403, { code: "MODULE_NOT_OPEN", message: "网易天音模块暂时未开放" });
      }
      return json(200, { allowed: true, policyRevision: platformPolicy.policyRevision });
    }
    case "/v1/member/account-slots/reserve": {
      const { localAccountId } = JSON.parse(raw);
      const existing = [...slots.values()].find(slot => slot.localAccountId === localAccountId && slot.status !== "released");
      if (existing) return json(200, existing);
      if ([...slots.values()].some(slot => slot.status !== "released")) {
        return json(409, { code: "ACCOUNT_LIMIT_REACHED", message: "网易云音乐账号名额已满（上限 1）" });
      }
      const slot = { slotId: randomUUID(), localAccountId, status: "reserved" };
      slots.set(slot.slotId, slot);
      return json(200, slot);
    }
    case "/v1/member/account-slots/confirm":
    case "/v1/member/account-slots/release": {
      const slot = slots.get(JSON.parse(raw).slotId);
      if (!slot) return json(404, { code: "ACCOUNT_SLOT_MISSING", message: "账号名额不存在。" });
      slot.status = req.url.endsWith("confirm") ? "active" : "released";
      return json(200, slot);
    }
    case "/v1/auth/logout":
      memberSessions.delete(bearer);
      member.token = undefined;
      return json(200, { ok: true });
    case "/v1/member/packages": return json(200, [{ code: "monthly", label: "月度会员", months: 1, amountFen: 9900 }]);
    case "/v1/member/orders": {
      if (req.method === "GET") return json(200, []);
      checkoutId = "a".repeat(32);
      return json(200, { id: checkoutId, label: "月度会员", provider: "wechat", amountFen: 9900, status: "pending",
        checkoutUrl: "weixin://wxpay/bizpayurl?test=local" });
    }
    case "/v1/member/order-status": {
      assert.equal(JSON.parse(raw).id, checkoutId);
      Object.assign(snapshot, { state: "member", expiresAt: new Date(Date.now() + 31 * 86_400_000).toISOString() });
      return json(200, { id: checkoutId, label: "月度会员", provider: "wechat", amountFen: 9900, status: "paid" });
    }
    case "/v1/member/wallet": return json(200, {
      availableFen: 0, pendingFen: 0, adjustmentFen: 0, inviteUrl: "http://127.0.0.1/invite/fixture",
      withdrawalAvailable: false, commissions: [], withdrawals: [],
    });
    default: return json(404, { code: "ROUTE_MISSING", message: "接口不存在。" });
  }
});
service.listen(0, "127.0.0.1");
await once(service, "listening");
const serviceOrigin = "http://127.0.0.1:" + service.address().port;

async function postFixture(pathname, body) {
  const response = await fetch(serviceOrigin + pathname, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const value = await response.json();
  assert.equal(response.status, 200, pathname + " " + JSON.stringify(value));
  return value;
}

let host;
let browser;
let desktop;
let exitRequest;
let modulesLink;
async function closeTestClient() {
  await desktop?.close();
  desktop = undefined;
  await browser?.close();
  browser = undefined;
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = once(host, "exit");
    await fs.writeFile(exitRequest, "");
    let timer;
    try {
      await Promise.race([exited, new Promise(resolve => {
        timer = setTimeout(() => { host.kill(); resolve(); }, 5000);
      })]);
      await exited;
    } finally { clearTimeout(timer); }
  }
  host = undefined;
}
async function testClient() {
  const app = path.join(run, "app");
  exitRequest = path.join(app, "exit-request");
  await fs.mkdir(app);
  await fs.writeFile(path.join(app, "package.json"), JSON.stringify({ name: "rainfall-membership-test", version: "0.0.0", main: "test-host.cjs" }));
  await fs.writeFile(path.join(app, "test-host.cjs"), `
const { app, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const fail = error => { console.error(error); app.exit(1); };
process.on("uncaughtException", fail);
const exitRequest = path.join(__dirname, "exit-request");
setInterval(() => {
  if (!fs.existsSync(exitRequest)) return;
  fs.unlinkSync(exitRequest);
  app.quit();
}, 100).unref();
shell.openExternal = async raw => {
  const url = new URL(raw);
  if (url.origin !== "https://open.weixin.qq.com" || url.pathname !== "/connect/qrconnect" ||
      url.searchParams.get("appid") !== "fixture-app") throw Error("UNEXPECTED_EXTERNAL_BROWSER_LAUNCH");
  fs.appendFileSync(path.join(__dirname, "wechat-opens.log"), url.href + "\\n");
};
if (process.argv.includes("--membership-native-qa")) {
  app.on("browser-window-created", (_event, window) => {
    window.show = () => {};
    window.showInactive = () => {};
    window.focus = () => {};
  });
}
try { require("./build/main.cjs"); } catch (error) { fail(error); }
`);
  await fs.cp(build, path.join(app, "build"), { recursive: true });
  const appModules = path.join(app, "node_modules");
  await fs.symlink(path.join(project, "node_modules"), appModules, "junction");
  modulesLink = appModules;
  const electron = path.join(project, "node_modules", "electron", "dist", "electron.exe");
  const localProfile = path.join(run, "local-profile");
  const roamingProfile = path.join(run, "roaming-profile");
  const env = { ...process.env, NODE_PATH: path.join(project, "node_modules"),
    LOCALAPPDATA: localProfile, APPDATA: roamingProfile,
    RAINFALL_DATA_ROOT: path.join(run, "data"), RAINFALL_MODE: membershipPaused ? "production" : "simulation",
    RAINFALL_MEMBERSHIP_URL: serviceOrigin };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.RAINFALL_PREVIEW_DATA_ROOT;
  delete env.RAINFALL_OFFLINE_ACCEPTANCE;
  delete env.RAINFALL_MEMBERSHIP_RELEASE_URL;
  if (membershipPaused && native) {
    const oldConfig = path.join(localProfile, "RainfallStudio");
    await fs.mkdir(oldConfig, { recursive: true });
    await fs.writeFile(path.join(oldConfig, "membership-service.json"), JSON.stringify({ version: 1, url: serviceOrigin }));
    delete env.RAINFALL_MEMBERSHIP_URL;
  }
  let page;
  let browserLaunchUrl;
  const pageErrors = [];
  async function launchTestClient() {
    if (native) {
      desktop = await _electron.launch({ executablePath: electron, args: [app, "--membership-native-qa"], env, cwd: run });
      page = await desktop.firstWindow();
      assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible())), false);
    } else {
      host = spawn(electron, [app, "--rainfall-browser", "--rainfall-browser-no-open", "--rainfall-browser-fresh"], {
        env, windowsHide: true, cwd: run, stdio: ["ignore", "pipe", "pipe"],
      });
      browserLaunchUrl = await new Promise((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => reject(Error("Browser workbench startup timed out. " + output.slice(-3500))), 35_000);
        host.stderr.on("data", data => { output += data.toString(); });
        host.stdout.on("data", data => {
          output += data.toString();
          const match = /^RAINFALL_BROWSER_URL=(http:\/\/127\.0\.0\.1:\d+\/#\S+)/m.exec(output);
          if (match) { clearTimeout(timer); resolve(match[1]); }
        });
        host.once("exit", code => { clearTimeout(timer); reject(Error("Browser workbench exited " + code + ". " + output.slice(-3500))); });
        host.once("error", error => { clearTimeout(timer); reject(error); });
      });
      browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
      page = await browser.newPage();
      await page.goto(browserLaunchUrl);
    }
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.waitForFunction(() => typeof window.rainfall?.call === "function");
  }
  await launchTestClient();
  const publicStatus = await page.evaluate(() => window.rainfall.call("membership.status"));
  if (membershipPaused) {
    assert.equal(publicStatus.value?.required, true);
    assert.equal(publicStatus.value?.membershipEnabled, false);
    assert.equal(publicStatus.value?.access, false);
    await page.getByRole("heading", { name: "登录工作台" }).waitFor();
    await page.getByRole("button", { name: "微信扫码登录" }).waitFor();
    const blocked = await page.evaluate(() => window.rainfall.call("snapshot.workspace"));
    assert.equal(blocked.error?.code, "SIGN_IN_REQUIRED");
    await page.getByLabel("账号名或手机号", { exact: true }).fill("fixture_member");
    await page.getByLabel("密码", { exact: true }).fill("test password 123");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    const plans = page.getByRole("navigation").getByRole("button", { name: "计划中心" });
    await plans.waitFor();
    assert.equal(await plans.getAttribute("aria-disabled"), null);
    if (slowTaskExpansion) {
      const { taskId, title } = seedTaskExpansion();
      await page.getByRole("navigation").getByRole("button", { name: "任务中心", exact: true }).click();
      const task = page.getByRole("button", { name: title, exact: true });
      await task.waitFor();
      accountDelayMs = 1_000;
      const samples = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        const elapsedMs = await task.evaluate((button, taskId) => new Promise((resolve, reject) => {
          const started = performance.now();
          const observer = new MutationObserver(() => {
            const panel = document.getElementById(`task-plans-${taskId}`);
            if (panel?.querySelectorAll('article[data-state="completed"]').length !== 9 ||
                panel.querySelectorAll('article[data-state="failed"]').length !== 1) return;
            clearTimeout(timeout);
            observer.disconnect();
            resolve(performance.now() - started);
          });
          const timeout = setTimeout(() => { observer.disconnect(); reject(Error("Ten plan states did not render")); }, 8_000);
          observer.observe(document.body, { childList: true, attributes: true, subtree: true });
          button.click();
        }), taskId);
        samples.push(Math.round(elapsedMs));
        await task.evaluate(button => button.click());
        await page.locator(`#task-plans-${taskId}`).waitFor({ state: "detached" });
      }
      const result = { client: native ? "windows" : "browser", baseline: measureBaseline,
        membershipLatencyMs: accountDelayMs, plans: 10, stageAttempts: 1440, samples };
      await fs.writeFile(path.join(run, "slow-task-expansion.json"), JSON.stringify(result, null, 2));
      console.log(JSON.stringify(result));
      if (!measureBaseline) {
        assert.ok(samples.every(ms => ms < 250), JSON.stringify(result));
        await task.evaluate(button => button.click());
        const card = page.locator(`#task-plans-${taskId} article[data-state="failed"]`);
        assert.equal(await card.locator(".publication-plan-item").count(), 0);
        await card.getByText("阶段明细", { exact: true }).click();
        await card.locator(".publication-plan-item").first().waitFor();
        assert.equal(await card.locator(".publication-plan-item").count(), 24);
      }
      assert.deepEqual(pageErrors, []);
      return;
    }
    if (slowCenters) {
      const [taskResult, planResult] = [
        { name: "任务中心", container: '[aria-label="任务列表"]', ready: "暂无任务" },
        { name: "计划中心", container: '[aria-label="计划列表"]', ready: "暂无计划" },
      ];
      const navigation = name => page.getByRole("navigation").getByRole("button", { name, exact: true });
      const measureFirstPage = center => navigation(center.name).evaluate((button, { container, ready }) =>
        new Promise((resolve, reject) => {
          const started = performance.now();
          let sawLoading = false;
          const observer = new MutationObserver(() => {
            const list = document.querySelector(container);
            if (!list) return;
            if (list.getAttribute("aria-busy") === "true") sawLoading = true;
            if (list.getAttribute("aria-busy") !== "false" || !list.textContent.includes(ready)) return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve({ elapsedMs: Math.round(performance.now() - started), sawLoading });
          });
          const timeout = setTimeout(() => {
            observer.disconnect();
            reject(Error("Center first page did not render"));
          }, 10_000);
          observer.observe(document.body, { subtree: true, childList: true, attributes: true });
          button.click();
        }), center);
      const saved = await page.evaluate(() => window.rainfall.call("planCenter.saveListPreferences", { pageSize: 10 }));
      assert.equal(saved.value?.pageSize, 10);
      const measurements = [];
      for (const latencyMs of [500, 1_000]) {
        for (const center of [taskResult, planResult]) {
          for (let iteration = 0; iteration < 3; iteration++) {
            await navigation("配置中心").evaluate(button => button.click());
            await page.getByRole("heading", { name: "配置中心", exact: true }).waitFor();
            await delay(150);
            accountDelayMs = latencyMs;
            const initialChecks = calls.filter(url => url === "/v1/account").length;
            const { elapsedMs, sawLoading } = await measureFirstPage(center);
            const checks = calls.filter(url => url === "/v1/account").length - initialChecks;
            measurements.push({ center: center.name, latencyMs, elapsedMs, checks });
            if (center === planResult) assert.equal(await page.getByLabel("每页条数").inputValue(), "10");
            assert.ok(checks >= 1, "the first page must still check login");
            assert.equal(sawLoading, true);
            accountDelayMs = 0;
          }
        }
      }
      await page.getByLabel("账号菜单", { exact: true }).click();
      await page.getByRole("button", { name: "个人信息", exact: true }).click();
      await page.getByRole("dialog", { name: "个人信息" }).getByRole("button", { name: "退出登录" }).click();
      await page.getByRole("heading", { name: "登录工作台" }).waitFor();
      const denied = await page.evaluate(() => Promise.all([
        window.rainfall.call("planCenter.dashboard", { page: 1, query: "", useSavedPreferences: true }),
        window.rainfall.call("publicationTasks.page", { page: 1, query: "", status: "", pageSize: 50 }),
      ]));
      assert.ok(denied.every(result => result.error?.code === "SIGN_IN_REQUIRED"));
      assert.deepEqual(pageErrors, []);
      const report = { client: native ? "windows" : "browser", baseline: measureBaseline, measurements, loginRequired: true };
      await fs.writeFile(path.join(run, "slow-centers.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      if (!measureBaseline) {
        for (const latencyMs of [500, 1_000]) {
          for (const { name } of [taskResult, planResult]) {
            const sorted = measurements.filter(row => row.center === name && row.latencyMs === latencyMs)
              .map(row => row.elapsedMs).sort((left, right) => left - right);
            assert.ok(sorted[1] < latencyMs * 1.7 + 120, `${name} at ${latencyMs}ms: ${sorted}`);
          }
        }
      }
      return;
    }
    const passwordRequests = calls.filter(url => url === "/v1/auth/password").length;
    nextAccountFailures = 1;
    const recovered = await page.evaluate(() => window.rainfall.call("membership.status"));
    assert.equal(recovered.value?.access, true);
    assert.equal(nextAccountFailures, 0);
    accountServiceInterrupted = true;
    await page.getByRole("heading", { name: "账号验证暂不可用", exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.rainfall.call("snapshot.workspace"))).error?.code, "MEMBERSHIP_SERVICE_UNAVAILABLE");
    accountServiceInterrupted = false;
    await plans.waitFor();
    assert.equal(calls.filter(url => url === "/v1/auth/password").length, passwordRequests);
    await page.getByRole("navigation").getByRole("button", { name: "总览", exact: true }).click();
    await page.getByRole("region", { name: "我的推荐" }).getByText(passwordMember.inviteCode, { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "我的会员", exact: true }).count(), 0);
    await page.getByLabel("账号菜单", { exact: true }).click();
    await page.getByRole("button", { name: "个人信息", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "个人信息" });
    await profile.getByRole("heading", { name: "账户密码" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "推荐", exact: true }).count(), 0);
    const [workspace, status, checkout, withdraw, policy] = await page.evaluate(() => Promise.all([
      window.rainfall.call("snapshot.workspace"), window.rainfall.call("membership.status"),
      window.rainfall.call("membership.checkout", {}), window.rainfall.call("membership.withdraw", {}),
      window.rainfall.call("membership.capabilities"),
    ]));
    assert.equal(workspace.ok, true);
    assert.equal(status.value?.account?.state, "expired");
    assert.equal(status.value?.access, true);
    assert.deepEqual(status.value?.paymentChannels, []);
    assert.equal(checkout.error?.code, "MEMBERSHIP_PAUSED");
    assert.equal(withdraw.error?.code, "MEMBERSHIP_PAUSED");
    assert.deepEqual(policy.value, { required: false, policy: null });
    await profile.getByRole("button", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "登录工作台" }).waitFor();
    assert.equal((await page.evaluate(() => window.rainfall.call("snapshot.workspace"))).error?.code, "SIGN_IN_REQUIRED");
    assert.ok(calls.includes("/v1/auth/password") && calls.includes("/v1/auth/logout"));
    assert.deepEqual([...new Set(calls.filter(url => url.startsWith("/v1/member/")))], ["/v1/member/referral-summary"]);
    assert.deepEqual(pageErrors, []);
    console.log(native ? "Hidden Windows login with paused membership passed" : "Browser login with paused membership passed");
    return;
  }
  assert.equal(publicStatus.value?.required, true, "the enabled test build should use the configured membership backend");
  await page.getByRole("heading", { name: "登录工作台" }).waitFor();
  const blocked = await page.evaluate(() => window.rainfall.call("snapshot"));
  assert.equal(blocked.error?.code, "MEMBERSHIP_REQUIRED");
  let memberButton = page.getByRole("button", { name: "我的会员", exact: true });
  assert.equal(await page.getByRole("button", { name: "注册账号", exact: true }).count(), 0);
  const disabledRegistration = await page.evaluate(() => window.rainfall.call("membership.register", {}));
  assert.equal(disabledRegistration.ok, false);
  assert.ok(!calls.includes("/v1/auth/register"));
  const logoutPasswordMember = async () => {
    await memberButton.click();
    await page.getByRole("dialog", { name: "我的会员" }).getByRole("button", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "登录工作台" }).waitFor();
  };
  await page.getByLabel("账号名或手机号", { exact: true }).fill("fixture_member");
  await page.getByLabel("密码", { exact: true }).fill("bad password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "账号或密码不正确" }).waitFor();
  await page.getByLabel("密码", { exact: true }).fill("test password 123");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await memberButton.waitFor();
  assert.ok(!calls.some(url => url.startsWith("/v1/auth/wechat/")));
  const passwordStatus = await page.evaluate(() => window.rainfall.call("membership.status"));
  assert.equal(passwordStatus.value.account.username, "fixture_member");
  assert.equal(JSON.stringify(passwordStatus).includes(passwordMember.token), false);
  await logoutPasswordMember();
  const encrypted = await fs.readFile(path.join(localProfile, "RainfallStudio", "membership-login.bin"));
  assert.equal(encrypted.includes("test password 123"), false);
  assert.equal(encrypted.includes("fixture_member"), false);
  const passwordCalls = calls.filter(url => url === "/v1/auth/password").length;
  await closeTestClient();
  await launchTestClient();
  memberButton = page.getByRole("button", { name: "我的会员", exact: true });
  await page.getByRole("heading", { name: "登录工作台" }).waitFor();
  const loginName = page.getByLabel("账号名或手机号", { exact: true });
  const loginPassword = page.getByLabel("密码", { exact: true });
  await page.waitForFunction(() => document.querySelector('input[autocomplete="current-password"]')?.value === "test password 123");
  assert.equal(await loginName.inputValue(), "fixture_member");
  assert.equal(calls.filter(url => url === "/v1/auth/password").length, passwordCalls);
  await loginName.fill("another_member");
  assert.equal(await loginPassword.inputValue(), "");
  await page.getByRole("checkbox", { name: "记住账号密码" }).uncheck();
  await page.waitForFunction(async () => (await window.rainfall.call("membership.rememberedLogin")).value === null);
  await fs.access(path.join(localProfile, "RainfallStudio", "membership-login.bin")).then(
    () => assert.fail("remembered credential still exists"), error => assert.equal(error.code, "ENOENT"));
  async function captureBrowserOpens() {
    try {
      return (await fs.readFile(path.join(app, "wechat-opens.log"), "utf8")).trim().split("\n").filter(Boolean);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return [];
    }
  }
  async function waitForBrowserOpens(count) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const opens = await captureBrowserOpens();
      if (opens.length >= count) return opens;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error("The WeChat authorization page did not open.");
  }
  async function beginWeChat(identity, { reopen = false } = {}) {
    const prior = await captureBrowserOpens();
    await page.getByRole("button", { name: "微信扫码登录", exact: true }).click();
    await page.getByText("请在打开的微信页面扫码。", { exact: true }).waitFor();
    const next = await waitForBrowserOpens(prior.length + 1);
    assert.equal(next.length, prior.length + 1, "Main should open one WeChat authorization page");
    const authorizeUrl = new URL(next.at(-1));
    assert.equal(authorizeUrl.origin + authorizeUrl.pathname, "https://open.weixin.qq.com/connect/qrconnect");
    const state = authorizeUrl.searchParams.get("state");
    assert.match(state, /^[a-f0-9]{64}$/);
    if (reopen) {
      await page.getByRole("button", { name: "重新打开微信扫码页", exact: true }).click();
      const opens = await waitForBrowserOpens(prior.length + 2);
      assert.deepEqual(opens.slice(-2), [authorizeUrl.href, authorizeUrl.href]);
    }
    await postFixture("/__fixture/wechat/authorize", { state, identity });
  }
  async function completeRegistration(identity, inviteCode, expectedPrefill) {
    const member = memberFixtures.get(identity);
    await page.getByLabel("手机号", { exact: true }).fill(member.phone);
    await page.getByRole("button", { name: "获取验证码", exact: true }).click();
    await page.getByLabel("短信验证码", { exact: true }).fill("123456");
    await page.getByLabel("设置密码", { exact: true }).fill("test password 123");
    const invite = page.getByLabel("邀请码", { exact: true });
    if (expectedPrefill !== undefined) assert.equal(await invite.inputValue(), expectedPrefill);
    if (inviteCode !== undefined) await invite.fill(inviteCode);
    await page.getByRole("button", { name: "注册并登录", exact: true }).click();
    await page.getByRole("button", { name: "我的会员", exact: true }).waitFor();
  }
  await beginWeChat("fixture-primary", { reopen: true });
  await completeRegistration("fixture-primary", "");
  assert.equal(memberFixtures.get("fixture-primary").inviterCode, "ROOT2026", "a blank invite should use the server's configured root");
  assert.ok(calls.includes("/v1/auth/wechat/sms"));
  await page.getByLabel("会员账号菜单", { exact: true }).click();
  await page.getByText("个人信息", { exact: true }).click();
  const profile = page.getByRole("dialog", { name: "个人信息" });
  await profile.getByText("+86139****1001", { exact: true }).waitFor();
  await profile.getByRole("button", { name: "关闭" }).click();
  await page.getByLabel("会员账号菜单", { exact: true }).click();
  await page.getByText("推荐", { exact: true }).click();
  const referral = page.getByRole("dialog", { name: "推荐" });
  await referral.getByLabel("我的邀请码", { exact: true }).waitFor();
  assert.equal(await referral.getByLabel("我的邀请码", { exact: true }).inputValue(), "QRROOT1A");
  assert.equal(await referral.getByLabel("推荐链接", { exact: true }).inputValue(), "https://membership.example.com/invite/QRROOT1A");
  await referral.getByRole("button", { name: "关闭" }).click();
  await page.waitForFunction(async () => (await window.rainfall.call("membership.capabilities")).value?.policy?.policyRevision === 1);
  const closed = await page.evaluate(() => window.rainfall.openOfficial("netease_tianyin"));
  assert.deepEqual(closed, { ok: false, error: { code: "MODULE_NOT_OPEN", message: "该功能还未开发完成" } });
  const managedAccount = (name, requestId) => page.evaluate(({ name, requestId }) =>
    window.rainfall.call("account.save", { requestId, name, provider: "netease", dailyLimit: 10 }), { name, requestId });
  const draft = randomUUID();
  const first = await managedAccount("测试平台账号", draft);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  assert.equal(first.value.id, draft);
  assert.equal((await managedAccount("同一请求重试", draft)).value.id, draft);
  assert.equal((await managedAccount("超额账号", randomUUID())).error.code, "ACCOUNT_LIMIT_REACHED");
  const removal = await page.evaluate(accountId => window.rainfall.call("account.delete", { accountId, confirmed: true }), draft);
  assert.equal(removal.ok, true, JSON.stringify(removal.error));
  assert.equal([...slots.values()].filter(slot => slot.status === "released").length, 1);
  await page.getByRole("button", { name: "计划中心", exact: true }).click();
  await page.getByText("暂无计划", { exact: true }).waitFor();
  await page.getByRole("button", { name: "任务中心", exact: true }).click();
  await page.getByText("暂无任务", { exact: true }).waitFor();
  const localLists = await page.evaluate(async query => Promise.all([
    window.rainfall.call("planCenter.dashboard", { query, page: 1, pageSize: 50 }),
    window.rainfall.call("publicationTasks.page", { query, page: 1, pageSize: 50 }),
  ]), localQuery);
  assert.deepEqual(localLists.map(reply => reply.ok ? [] : reply.error), [[], []]);
  assert.deepEqual(localLists[0].value.rows, []);
  assert.deepEqual(localLists[1].value.tasks, []);
  assert.deepEqual(localDataSent, [], "local workspace queries must not reach the membership service");
  await page.getByRole("button", { name: "我的会员", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "我的会员" });
  await dialog.getByText("¥99.00").waitFor();
  await dialog.getByRole("button", { name: "购买", exact: true }).click();
  await dialog.getByAltText("微信支付二维码").waitFor();
  await dialog.getByRole("button", { name: "查询支付结果" }).click();
  await dialog.getByText(/会员有效/).waitFor();
  await dialog.getByRole("button", { name: "佣金与提现" }).click();
  await dialog.getByLabel("邀请链接").waitFor();
  const status = await page.evaluate(() => window.rainfall.call("membership.status"));
  assert.equal(status.value.account.state, "member");
  assert.equal(JSON.stringify(status).includes(memberFixtures.get("fixture-primary").token), false);
  const { membershipDevicePath, readMembershipDeviceId } = await import("../src/main/membership-device.ts");
  const filename = membershipDevicePath(roamingProfile, localProfile);
  const device = (await fs.readFile(filename, "utf8")).trim();
  assert.equal(devices[0], device);
  const otherProfile = membershipDevicePath(path.join(run, "additional-roaming"), path.join(run, "additional-local"));
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => readMembershipDeviceId(otherProfile)));
  assert.equal(new Set(concurrent).size, 1);
  assert.notEqual(concurrent[0], device);

  const secondAttempt = await postFixture("/v1/auth/wechat/start", { deviceId: randomUUID() });
  await postFixture("/__fixture/wechat/authorize", {
    state: new URL(secondAttempt.authorizeUrl).searchParams.get("state"), identity: "fixture-primary",
  });
  const secondDevice = await postFixture("/v1/auth/wechat/poll", {
    attemptId: secondAttempt.attemptId, pollToken: secondAttempt.pollToken,
  });
  assert.equal(secondDevice.stage, "signed-in");
  const replaced = await page.evaluate(() => window.rainfall.call("snapshot"));
  assert.equal(replaced.error?.code, "SESSION_REPLACED");
  await page.getByText("此账号已在另一处登录，请重新登录。", { exact: true }).waitFor();
  const previousBinds = calls.filter(url => url === "/v1/auth/wechat/bind").length;
  await beginWeChat("fixture-primary");
  await page.getByRole("button", { name: "我的会员", exact: true }).waitFor();
  assert.equal(devices.at(-1), device);
  assert.equal(calls.filter(url => url === "/v1/auth/wechat/bind").length, previousBinds);
  assert.equal(memberFixtures.get("fixture-primary").inviterCode, "ROOT2026");
  const secondReplaced = await fetch(serviceOrigin + "/v1/account", {
    headers: { Authorization: "Bearer " + secondDevice.token },
  });
  assert.equal(secondReplaced.status, 401);
  await page.getByRole("button", { name: "我的会员", exact: true }).click();
  await dialog.getByRole("button", { name: "退出登录" }).click();
  await page.getByRole("heading", { name: "登录工作台" }).waitFor();
  const afterLogout = await page.evaluate(() => window.rainfall.call("snapshot"));
  assert.equal(afterLogout.error?.code, "MEMBERSHIP_REQUIRED");
  assert.ok(calls.includes("/v1/auth/logout"));
  if (browserLaunchUrl) {
    const invitedUrl = new URL(browserLaunchUrl);
    invitedUrl.searchParams.set("invite", "QRROOT1A");
    await page.goto(invitedUrl.href);
  } else {
    await desktop.evaluate(({ app }) => {
      app.emit("second-instance", {}, ["rainfall-studio://invite/QRROOT1A"], "", {});
    });
  }
  await beginWeChat("fixture-invited");
  await completeRegistration("fixture-invited", native ? "more2026" : undefined, "QRROOT1A");
  assert.equal(memberFixtures.get("fixture-invited").inviterCode, native ? "MORE2026" : "QRROOT1A",
    native ? "an explicit invite should override the prefilled share link" : "the invite link should submit the prefilled inviter code");
  assert.deepEqual(pageErrors, []);
  console.log(native ? "Hidden Windows native password and WeChat membership smoke passed" : "Windows Browser Studio password and WeChat membership smoke passed");
}
try {
  await testClient();
} finally {
  try {
    await closeTestClient();
    const link = modulesLink && await fs.lstat(modulesLink).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (link?.isSymbolicLink() && await fs.realpath(modulesLink) === await fs.realpath(path.join(project, "node_modules"))) {
      await fs.unlink(modulesLink);
    }
  } finally {
    service.closeAllConnections();
    await new Promise(resolve => service.close(resolve));
  }
}
