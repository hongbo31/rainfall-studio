import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(path.dirname(repo), `${path.basename(repo)}-build`, "pule-popup-recovery", "automation.cjs");
const require = createRequire(import.meta.url);
const playwrightPath = require.resolve("playwright-core");
await fs.mkdir(path.dirname(output), { recursive: true });
await build({
  stdin: { resolveDir: repo, contents: [
    'export { refreshPulePageForExitPrompt, dismissPuleStartupPopups, inspectPuleSession } from "./src/main/pule-session";',
    'export { PlatformBrowserSessions, accountBrowserDirectory } from "./src/main/browser-accounts";',
    'export { capturePuleTaskLogin } from "./src/main/task-music-windows";',
    'export { runPuleBrowser } from "./src/main/pule-browser-page";',
  ].join("\n") },
  outfile: output, bundle: true, platform: "node", format: "cjs",
  alias: { "playwright-core": playwrightPath },
  external: [playwrightPath],
});
const { refreshPulePageForExitPrompt, dismissPuleStartupPopups, inspectPuleSession,
  PlatformBrowserSessions, accountBrowserDirectory, capturePuleTaskLogin, runPuleBrowser } =
  require(output);

const account = '<aside><button aria-haspopup="dialog" aria-label="测试账号 · 更多">个人空间</button></aside>';
const prompt = '<div role="dialog" aria-hidden="true" style="position:fixed;left:40%;top:35%;z-index:1100;pointer-events:none;background:#fff;width:400px;height:350px"><h2>新用户登录即送积分</h2><img alt="新用户登录即送积分" width="100" height="100"><button id="login">登录领取积分</button><button id="dismiss">关闭</button></div>';
const announcement = '<div role="dialog" style="position:fixed;left:25%;top:25%;z-index:1000;pointer-events:auto;background:#111;color:white;width:600px;height:450px"><h2>谱乐 AI 上线 Nano Banana 3</h2><button aria-label="关闭" id="dismiss-announcement">×</button></div>';
const pageHtml = (modal, stacked = false) => `<!doctype html><html><body style="pointer-events:none">${account}${stacked ? announcement : ""}${modal ? prompt : ""}<script>document.getElementById('dismiss')?.addEventListener('click', () => document.getElementById('dismiss').closest('[role=dialog]').remove());document.getElementById('dismiss-announcement')?.addEventListener('click', () => document.getElementById('dismiss-announcement').closest('[role=dialog]').remove())</script></body></html>`;
const origin = "https://app.yourmusic.fun";
const guestAccount = account.replace("测试账号 · 更多", "登录 · 更多");

test("谱乐计划从已保存 profile 的创作页等待登录载入，再启动隔离任务", async t => {
  const root = await fs.mkdtemp(path.join(path.dirname(output), "profile-"));
  const browser = await launchHeadlessChromium(chromium);
  const accountId = randomUUID();
  await fs.mkdir(accountBrowserDirectory(root, accountId), { recursive: true });
  const requests = [];
  let taskOpened = false;
  const sessions = new PlatformBrowserSessions(root, async (_profile, provider, headless) => {
    assert.equal(provider, "yourmusic");
    assert.equal(headless, true);
    const context = await browser.newContext();
    await context.route("**/*", route => {
      const url = route.request().url();
      requests.push(url);
      if (url === origin + "/create") return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<h1>创作音乐</h1>${guestAccount}<script>
          setTimeout(() => {
            document.querySelector("aside button").setAttribute("aria-label", "已登录账号 · 更多");
            sessionStorage.setItem("fixture-session", "ready");
          }, 1500);
        </script>`,
      });
      if (url === origin + "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<h1>公开首页</h1>" });
      return route.abort();
    });
    return context;
  }, async (_provider, state, headless) => {
    assert.equal(headless, true);
    taskOpened = true;
    const context = await browser.newContext({ storageState: state });
    await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>隔离任务</h1>" }));
    return { context, close: () => context.close() };
  }, () => "background");
  t.after(async () => {
    await sessions.close();
    await browser.close();
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(path.dirname(output)));
    await fs.rm(root, { recursive: true, force: true });
  });
  const scope = { runId: randomUUID(), accountId, provider: "yourmusic" };
  await sessions.withTaskMusicPage(scope, new AbortController().signal, async page => {
    await page.goto(origin + "/create");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("fixture-session")), "ready");
  });
  assert.equal(taskOpened, true);
  assert.deepEqual(requests, [origin + "/create"]);
});

test("谱乐登录快照只采信已登录的同站标签，并保留退出和未确认的区别", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route("**/*", route => {
    const pagePath = new URL(route.request().url()).pathname;
    const body = pagePath === "/signed-in" ? account : pagePath === "/signed-out" ? guestAccount : "<h1>页面加载中</h1>";
    return route.fulfill({ contentType: "text/html; charset=utf-8", body });
  });
  const pending = await context.newPage();
  const signedOut = await context.newPage();
  const signedIn = await context.newPage();
  await Promise.all([pending.goto(origin + "/pending"), signedOut.goto(origin + "/signed-out"),
    signedIn.goto(origin + "/signed-in")]);
  await signedIn.evaluate(() => sessionStorage.setItem("fixture-session", "verified"));
  const snapshot = await capturePuleTaskLogin(context);
  assert.deepEqual(snapshot.sessionStorage, [["fixture-session", "verified"]]);
  await signedIn.close();
  const unverified = await browser.newContext();
  await unverified.route("**/*", route => route.fulfill({ contentType: "text/html", body: "<h1>页面加载中</h1>" }));
  await (await unverified.newPage()).goto(origin + "/pending");
  await Promise.all([
    assert.rejects(capturePuleTaskLogin(context), { message: "PULE_LOGIN_REQUIRED" }),
    assert.rejects(capturePuleTaskLogin(unverified), { message: "PULE_LOGIN_SNAPSHOT_UNVERIFIED" }),
  ]);
});

test("积分离开弹窗触发一次刷新并重新核对账号", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  let loads = 0;
  await page.route("https://app.yourmusic.fun/create", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: pageHtml(++loads === 1),
  }));
  await page.goto("https://app.yourmusic.fun/create");
  const codes = [];
  assert.equal(await refreshPulePageForExitPrompt(page, () => undefined, 10_000, event => codes.push(event.code)), true);
  assert.equal(loads, 2);
  assert.equal(await refreshPulePageForExitPrompt(page, () => undefined, 10_000), false);
  assert.equal(loads, 2);
  assert.equal(await inspectPuleSession(page), "signed_in");
  assert.deepEqual(codes, ["PULE_EXIT_PROMPT_REFRESH_STARTED", "PULE_EXIT_PROMPT_REFRESHED"]);
});

test("Radix 指针锁下只点击积分弹窗的关闭按钮", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://app.yourmusic.fun/create", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: pageHtml(true, true),
  }));
  await page.goto("https://app.yourmusic.fun/create");
  const events = [];
  assert.equal(await dismissPuleStartupPopups(page, () => undefined, 8_000, true, event => events.push(event)), true);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.equal(await page.locator("#login").count(), 0);
  assert.equal(await inspectPuleSession(page), "signed_in");
  const codes = events.map(event => event.code);
  assert.ok(codes.includes("PULE_POPUP_POINTER_CLICK_DISPATCHED"));
  assert.equal(codes.filter(code => code === "PULE_POPUP_DISMISSED").length, 2);
  assert.deepEqual(events.filter(event => event.code === "PULE_POPUP_DISMISSED").map(event => event.popupKind),
    ["announcement", "leave_prompt"]);
});

test("谱乐关闭控件被重绘时重新扫描原弹窗", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(pageHtml(true));
  let replaced = false;
  const dismissed = await dismissPuleStartupPopups(page, () => undefined, 2_500, true, async event => {
    if (replaced || event.code !== "PULE_POPUP_PAGE_ACTIVATION_STARTED") return;
    replaced = true;
    await page.locator("#dismiss").evaluate(button => {
      button.disabled = true;
      setTimeout(() => {
        const replacement = button.cloneNode(true);
        replacement.disabled = false;
        replacement.onclick = () => replacement.closest('[role="dialog"]').remove();
        button.replaceWith(replacement);
      }, 130);
    });
  });
  assert.equal(replaced, true);
  assert.equal(dismissed, true);
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
});

test("谱乐圣诞活动的两个遮挡层只使用各自的关闭控件", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://app.yourmusic.fun/create", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<body style="pointer-events:none">
    <div id="campaign" role="dialog" aria-hidden="true" style="position:fixed;inset:20%;z-index:1000;background:#fff">
      <h2 style="position:absolute;clip-path:inset(50%)">圣诞音乐盲盒</h2>
      <button aria-label="关闭" style="position:absolute;right:0;top:0">×</button>
      <button>活动规则</button><button>我的礼物</button><h1>圣诞音乐盲盒</h1><button>去创作</button>
    </div>
    <div id="invite" role="dialog" aria-hidden="true" style="position:fixed;inset:25%;z-index:1100;background:#fff">
      <span>圣诞邀请函</span><h1>写首歌，拆个盲盒</h1>
      <button aria-label="关闭" style="position:absolute;right:0;top:0">×</button>
      <button>看看怎么玩</button><button>去创作</button>
    </div>
    <div id="safe" role="dialog" style="position:fixed;bottom:0;right:0">
      <h2>音频处理失败</h2><button>重试</button><button aria-label="关闭">×</button>
    </div>
    ${account}<script>
      window.clicks = [];
      document.querySelectorAll('[role="dialog"] button').forEach(button => button.onclick = () => {
        const dialog = button.closest('[role="dialog"]');
        window.clicks.push([dialog.id, button.getAttribute("aria-label") || button.textContent]);
        if (button.getAttribute("aria-label") === "关闭") dialog.remove();
      });
    </script>`,
  }));
  await page.goto("https://app.yourmusic.fun/create");
  assert.equal(await dismissPuleStartupPopups(page, () => undefined, 5_000), true);
  assert.deepEqual(await page.evaluate(() => window.clicks), [["invite", "关闭"], ["campaign", "关闭"]]);
  assert.equal(await page.locator("#safe").count(), 1);
  assert.equal(await inspectPuleSession(page), "signed_in");
});

test("谱乐创作页圣诞邀请函延迟重绘后只关闭已核实的公告", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const invite = '<header>圣诞邀请函<span>12/21 – 1/3</span><h2>写首歌，拆个盲盒</h2></header><button aria-label="关闭">×</button>' +
    '<button>继续创作</button><button>看看怎么玩</button>';
  await page.setContent(account + '<button id="custom">自定义模式</button><script>window.clicks = [];' +
    'document.addEventListener("click", e => { window.clicks.push(e.target.getAttribute("aria-label") || e.target.innerText);' +
    'if (e.target.getAttribute("aria-label") === "关闭") e.target.closest("[role=dialog]").remove(); });</script>');
  await page.evaluate(markup => {
    setTimeout(() => document.body.insertAdjacentHTML("beforeend",
      '<div role="dialog" aria-hidden="true" style="position:fixed;inset:20%;z-index:1000;background:#fff">' + markup + '</div>'), 70);
  }, invite);
  let redrawn = false;
  const dismissed = await dismissPuleStartupPopups(page, () => {}, 5_000, false, async event => {
    if (redrawn || event.code !== "PULE_POPUP_PAGE_ACTIVATION_STARTED") return;
    redrawn = true;
    await page.locator('[role="dialog"]').evaluate((element, markup) => { element.innerHTML = markup; }, invite);
  });
  assert.equal(dismissed, true);
  assert.equal(redrawn, true);
  await page.locator("#custom").click({ timeout: 1500 });
  assert.deepEqual(await page.evaluate(() => window.clicks), ["关闭", "自定义模式"]);
  for (const extra of ['<button>下载 WAV</button>', '<button>微信登录</button>', '<button>确认支付</button>',
    '<button>签约</button>', '<button>重试</button>', '<button aria-label="关闭">×</button>']) {
    await page.setContent(account + `<div role="dialog" id="blocked">${invite}${extra}</div>`);
    assert.equal(await dismissPuleStartupPopups(page, () => {}, 1_500), false, extra);
    assert.equal(await page.locator("#blocked").count(), 1);
  }
});


test("谱乐重试 WAV 渲染为下载文件时不得关闭原弹窗", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(account + `<dialog open id="wav"><p>处理失败</p>
    <button id="action">重试</button><button aria-label="关闭" onclick="this.closest('dialog').remove()">×</button></dialog>`);
  assert.equal(await dismissPuleStartupPopups(page, () => undefined, 1_000), false);
  await page.locator("#action").evaluate(action => action.remove());
  let rendered = false;
  const dismissed = await dismissPuleStartupPopups(page, () => undefined, 1_000, true, async event => {
    if (rendered || event.code !== "PULE_POPUP_PAGE_ACTIVATION_STARTED") return;
    rendered = true;
    await page.locator("#wav").evaluate(dialog => {
      dialog.querySelector("p").textContent = "下载 WAV";
      dialog.insertAdjacentHTML("beforeend", "<button>下载文件</button>");
    });
  });
  assert.equal(rendered, true);
  assert.equal(dismissed, false);
  assert.equal(await page.getByRole("button", { name: "下载文件" }).count(), 1);
});

test("谱乐 WAV 下载框在扫描过程中自动消失时继续后续控制", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(1_000);
  await page.setContent(account + '<div role="dialog" id="download"><p>下载 WAV</p><button>下载文件</button></div>');
  const locate = page.locator.bind(page);
  let disappeared = false;
  page.locator = (...args) => {
    const result = locate(...args);
    if (!String(args[0]).includes('section[aria-label="创作指南与活动"]')) return result;
    const count = result.count.bind(result);
    result.count = async () => {
      const length = await count();
      if (!disappeared && length === 1) {
        disappeared = true;
        await locate("#download").evaluate(dialog => dialog.remove());
        await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div role="status">下载完成</div>'));
      }
      return length;
    };
    return result;
  };
  assert.equal(await dismissPuleStartupPopups(page, () => undefined, 1_000), false);
  assert.equal(disappeared, true);
  assert.equal(await page.getByRole("status").textContent(), "下载完成");
  assert.equal(await locate("#download").count(), 0);
});

test("可见模式的谱乐快照未确认时接续同一账号，仍要求重新验证登录", async t => {
  const root = await fs.mkdtemp(path.join(path.dirname(output), "unverified-profile-"));
  const browser = await launchHeadlessChromium(chromium);
  const accountId = randomUUID();
  const profile = accountBrowserDirectory(root, accountId);
  await fs.mkdir(profile, { recursive: true });
  const launches = [];
  const submissions = [];
  const sessions = new PlatformBrowserSessions(root, async (directory, provider, headless) => {
    assert.equal(directory, profile);
    assert.equal(provider, "yourmusic");
    launches.push(headless);
    const context = await browser.newContext();
    await context.route("**/*", route => {
      assert.equal(new URL(route.request().url()).origin, origin);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: headless ? "<h1>页面加载中</h1>"
        : guestAccount + '<button onclick="window.reportUnexpectedSubmit()">立即制作</button>' });
    });
    return context;
  }, async () => { assert.fail("unverified session opened an isolated task"); }, () => "visible");
  t.after(async () => {
    await sessions.close();
    await browser.close();
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(path.dirname(output)));
    await fs.rm(root, { recursive: true, force: true });
  });
  const scope = { runId: randomUUID(), accountId, provider: "yourmusic" };
  await assert.rejects(sessions.withTaskMusicPage(scope, new AbortController().signal, async page => {
    assert.equal(await inspectPuleSession(page), "login_required");
    await page.exposeFunction("reportUnexpectedSubmit", () => submissions.push("clicked"));
    await runPuleBrowser(page, { accountId, title: "隔离测试" }, {
      guard() {}, step() {}, beforeCharge() { submissions.push("billed"); },
    }, { form: 2_000, control: 180, login: 200, poll: 10 }, { kind: "submit" });
  }), { message: "PULE_LOGIN_TIMEOUT" });
  assert.deepEqual(launches, [true, false]);
  assert.deepEqual(submissions, []);
});
test("谱乐公告重绘后跳过视口外的活动栏，继续自定义模式", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  for (const width of [990, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 810 } });
    await page.setContent(`
      <section aria-label="创作指南与活动" style="position:absolute;top:22000px">
        <button aria-label="关闭" onclick="throw Error('offscreen')">×</button>
      </section>
      <button id="mode">自定义模式</button>
      <script>
        window.clicks = [];
        document.addEventListener("click", e => {
          clicks.push(e.target.getAttribute("aria-label") || e.target.textContent);
          e.target.closest("#invite")?.remove();
        });
      </script>`);
    const invite = '<div id="invite" role="dialog" style="position:fixed;inset:20%;z-index:9999;background:white">' +
      '<header>圣诞邀请函<span>12/21 – 1/3</span><h2>写首歌，拆个盲盒</h2></header>' +
      '<button aria-label="关闭">×</button><button>继续创作</button><button>看看怎么玩</button></div>';
    await page.evaluate(html => setTimeout(() => document.body.insertAdjacentHTML("beforeend", html), 80), invite);
    let redrawn = false;
    await dismissPuleStartupPopups(page, () => {}, 5000, false, async event => {
      if (!redrawn && event.code === "PULE_POPUP_PAGE_ACTIVATION_STARTED") {
        redrawn = true;
        await page.locator("#invite").evaluate((node, html) => { node.outerHTML = html; }, invite);
      }
    });
    await page.locator("#mode").click({ timeout: 1500 });
    assert.deepEqual(await page.evaluate(() => window.clicks), ["关闭", "自定义模式"]);
    assert.equal(await page.locator("section button").count(), 1);
    await page.close();
  }
});
