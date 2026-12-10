import assert from "node:assert/strict";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { miguPortalFixture } from "./fixtures/migu-portal.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));
const buildRoot = join(dirname(project), basename(project) + "-build");
const creatorOrigin = "https://poke.migu.cn";
const passportOrigin = "https://passport.migu.cn";
const fakeOrigin = "https://unrelated.invalid";
const username = "synthetic-user@example.invalid";
const password = "synthetic-password-test-only";

const portalModule = () => build({ entryPoints: [join(project, "src/main/migu/portal.ts")], bundle: true, platform: "node", format: "esm", write: false })
  .then(result => import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].contents).toString("base64")));

function creatorPage(mode) {
  return miguPortalFixture({}) + `<script>
  document.addEventListener("DOMContentLoaded", () => {
    const mode = ${JSON.stringify(mode)};
    const account = document.querySelector(".video-login-head [role=button]");
    const id = document.querySelector(".head-number2");
    const menu = document.querySelector(".video-menu");
    const events = window.loginFixture = [];
    if (mode === "already" || mode === "late-identity" || mode.startsWith("identity-after-refresh")) {
      if (mode === "late-identity") {
        id.hidden = true;
        setTimeout(() => { id.hidden = false; }, 650);
      }
      if (mode.startsWith("identity-after-refresh")) {
        const visits = Number(sessionStorage.getItem("migu-fixture-visits") ?? 0) + 1;
        sessionStorage.setItem("migu-fixture-visits", String(visits));
        events.push("homepage:" + visits);
        id.hidden = visits === 1 || mode === "identity-after-refresh-missing";
      }
      return;
    }
    account.hidden = true;
    menu.hidden = true;
    if (mode === "unknown") return;
    const button = document.createElement("button");
    button.className = "video-right-btn";
    button.textContent = "登录/注册";
    document.querySelector(".video-header").append(button);
    button.onclick = () => {
      events.push("login-open");
      const frame = document.createElement("iframe");
      frame.className = "migu-auth-dialog__iframe";
      frame.src = (mode === "foreign-frame" ? "${fakeOrigin}" : "${passportOrigin}") + "/login?sourceid=220029";
      document.body.append(frame);
    };
    window.addEventListener("message", event => {
      if (event.origin !== "${passportOrigin}") return;
      if (event.data === "login-succeeded") {
        document.querySelector(".migu-auth-dialog__iframe").remove();
        button.remove();
        account.hidden = false;
        menu.hidden = false;
        id.hidden = true;
        setTimeout(() => { id.hidden = false; }, 450);
      } else events.push(event.data);
    });
  });
  </script>`;
}

function passportPage(mode) {
  const source = mode === "foreign-terms" ? "100001" : "220029";
  const agreementControl = mode.startsWith("rendered-checkbox")
    ? '<q class="checkbox" style="display:inline-block;width:14px;height:14px;vertical-align:middle"></q>'
    : '<button type="button" class="checkbox" aria-label="同意登录条款">□</button>';
  return `<!doctype html><meta charset="utf-8">
  <style>q.checkbox::before, q.checkbox::after { content: ""; }</style>
  <div class="form-tab J_Tabs"><ul><li class="accountLg">密码登录</li></ul></div>
  <div class="J_LoginTipMark" role="alert"></div>
  <form class="J_ValidPsdForm" action="${passportOrigin}/authn" method="post" hidden>
  <input type="hidden" name="sourceID" value="220029">
  <input type="text" id="J_AccountPsd" placeholder="手机号/邮箱/用户名">
  <input type="password" id="J_PasswordPsd" placeholder="密码">
  <input id="J_ImgCodePsd" hidden>
  <input type="submit" value="登录" class="login-submit">
  <div class="protocol protocol-privacy">
  <input type="checkbox" class="J_mobileIsReadPrivacy" style="display:none">
  ${agreementControl}
  <span>同意<a href="${passportOrigin}/portal/protocol?sourceid=${source}">《咪咕用户服务协议》</a>和<a href="${passportOrigin}/portal/privacy/protocol?sourceid=${source}">《咪咕隐私政策》</a></span>
  ${mode.endsWith("extra-terms") ? '<a href="/other">另一个协议</a>' : ""}
  </div></form><script>
  const form = document.querySelector("form");
  const send = data => parent.postMessage(data, "${creatorOrigin}");
  document.querySelector(".accountLg").onclick = () => {
    form.hidden = false;
    if ("${mode}" === "pre-challenge") document.querySelector("#J_ImgCodePsd").hidden = false;
  };
  document.querySelector(".checkbox").onclick = () => {
    const input = document.querySelector(".J_mobileIsReadPrivacy");
    input.checked = !input.checked;
    document.querySelector(".checkbox").classList.toggle("checked", input.checked);
    send("terms-checked");
    if ("${mode}" === "overlay") {
      const overlay = document.createElement("div");
      overlay.style.cssText = "position:fixed; inset:0; z-index:99999; background:white";
      document.body.append(overlay);
    }
  };
  for (const id of ["J_AccountPsd", "J_PasswordPsd"]) document.getElementById(id).addEventListener("input", () => send(id));
  form.onsubmit = event => {
    event.preventDefault();
    const accepted = document.querySelector(".J_mobileIsReadPrivacy").checked &&
      document.querySelector("#J_AccountPsd").value === "${username}" && document.querySelector("#J_PasswordPsd").value === "${password}";
    send(accepted ? "login-submit" : "unexpected-login-submit");
    const mode = "${mode}";
    if (mode === "rejected") document.querySelector("[role=alert]").textContent = "账号或密码错误";
    else if (mode === "challenge") document.querySelector("#J_ImgCodePsd").hidden = false;
    else if (mode !== "pending" && accepted) setTimeout(() => send("login-succeeded"), 250);
  };
  </script>`;
}

test("Migu password sign-in is scoped to the official form and confirmed batch", { timeout: 120_000, concurrency: 3 }, async t => {
  const [{ runMiguPortal }, browser] = await Promise.all([portalModule(), chromium.launch({ channel: "chrome", headless: true, chromiumSandbox: true })]);
  t.after(() => browser.close());
  await mkdir(buildRoot, { recursive: true });
  const root = await mkdtemp(join(buildRoot, "migu-login-headless-"));
  const title = "模拟歌曲";
  const songs = [{ title, audioPath: join(root, title + ".wav"), lyricsPath: null, coverPath: join(root, title + ".png") }];
  const paths = [songs[0].audioPath, songs[0].coverPath];
  t.after(async () => {
    for (const path of paths) await unlink(path);
    await rmdir(root);
  });
  await Promise.all(paths.map(path => writeFile(path, "synthetic upload")));
  async function run(t, mode, customize = () => {}) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    t.after(() => context.close());
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET" || !request.isNavigationRequest()) return route.abort();
      if (url.origin === creatorOrigin && url.pathname === "/") {
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: creatorPage(mode) });
      }
      if (url.pathname === "/login" && [passportOrigin, fakeOrigin].includes(url.origin)) {
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: passportPage(mode) });
      }
      return route.abort();
    });
    const page = await context.newPage();
    const controller = new AbortController();
    const steps = [];
    const credentialCalls = { read: 0, check: 0 };
    const failures = [];
    const input = {
      accountName: "模拟账号",
      template: { name: "模拟模版", language: "中文", genres: ["流行"], copyrightScope: "全球", creatorDeclaration: "AI工具原创生成", copyrightProofPath: null },
      songs,
      signal: controller.signal,
      onFailure: (_page, error) => failures.push(error.message),
      onStep: step => { steps.push(step); },
      passwordLogin: async () => {
        credentialCalls.read++;
        return { username, password, check: async () => { credentialCalls.check++; } };
      },
    };
    customize(input, page, steps, controller, credentialCalls);
    const publication = runMiguPortal(page, input);
    const browserLog = () => page.evaluate(() => ({
      events: window.loginFixture,
      uploads: window.miguFixtureLog.uploads,
      submissions: window.miguFixtureLog.submitted,
    }));
    return { publication, credentialCalls, steps, browserLog, failures };
  }

  await Promise.all([
    ...["sign-in", "rendered-checkbox"].map(mode => t.test(mode + " submits once and continues the same page", async t => {
      const { publication, credentialCalls, steps, browserLog } = await run(t, mode, (input, page) => {
        input.verifyLogin = async (marker, recheck, maskedAccount) => {
          assert.equal(maskedAccount, "模**");
          assert.equal(marker, "creator:9999990001");
          assert.equal(await page.locator(".migu-auth-dialog__iframe").count(), 0);
          assert.deepEqual(await page.evaluate(() => window.miguFixtureLog.uploads), []);
          await recheck();
        };
      });
      assert.deepEqual((await publication).publishedTitles, [title]);
      assert.equal(credentialCalls.read, 1);
      assert.ok(credentialCalls.check >= 2);
      assert.deepEqual(steps.slice(0, 4), ["checking-login", "logging-in", "waiting-login", "opening-audio-upload"]);
      const log = await browserLog();
      assert.deepEqual(log.events, ["login-open", "J_AccountPsd", "J_PasswordPsd", "terms-checked", "login-submit"]);
      assert.equal(log.uploads.length, 2);
      assert.equal(log.submissions.length, 1);
    })),
    ...["already", "late-identity"].map(mode => t.test(mode + " never reads saved credentials", async t => {
      const { publication, credentialCalls, browserLog } = await run(t, mode);
      assert.deepEqual((await publication).publishedTitles, [title]);
      assert.equal(credentialCalls.read, 0);
      assert.deepEqual((await browserLog()).events, []);
    })),
    t.test("a cached account without its creator ID reloads once and resumes the original batch", async t => {
      const { publication, credentialCalls, steps, browserLog } = await run(t, "identity-after-refresh", input => {
        input.verifyLogin = async (marker, recheck) => {
          assert.equal(marker, "creator:9999990001");
          await recheck();
        };
      });
      assert.deepEqual((await publication).publishedTitles, [title]);
      assert.equal(credentialCalls.read, 0);
      assert.deepEqual(steps.slice(0, 3), ["checking-login", "checking-login", "opening-audio-upload"]);
      const log = await browserLog();
      assert.deepEqual(log.events, ["homepage:2"]);
      assert.equal(log.submissions.length, 1);
    }),
    t.test("a cached account still missing its ID after one reload never uploads", async t => {
      const { publication, credentialCalls, browserLog } = await run(t, "identity-after-refresh-missing");
      await assert.rejects(publication, { message: "MIGU_IDENTITY_UNVERIFIED" });
      assert.equal(credentialCalls.read, 0);
      assert.deepEqual(await browserLog(), { events: ["homepage:2"], uploads: [], submissions: [] });
    }),
    t.test("a verified creator may briefly lose its ID during a page transition", async t => {
      const { publication, credentialCalls, browserLog } = await run(t, "already", (input, page) => {
        input.verifyLogin = async (marker, recheck) => {
          assert.equal(marker, "creator:9999990001");
          await recheck();
          await page.locator(".head-number2").evaluate(element => {
            element.hidden = true;
            setTimeout(() => { element.hidden = false; }, 600);
          });
        };
      });
      assert.deepEqual((await publication).publishedTitles, [title]);
      assert.equal(credentialCalls.read, 0);
      assert.equal((await browserLog()).submissions.length, 1);
    }),
    ...[
      ["foreign-frame", "MIGU_LOGIN_FORM_UNVERIFIED", 0, false],
      ["foreign-terms", "MIGU_LOGIN_TERMS_REQUIRED", 0, false],
      ["extra-terms", "MIGU_LOGIN_TERMS_REQUIRED", 0, false],
      ["rendered-checkbox-extra-terms", "MIGU_LOGIN_TERMS_REQUIRED", 0, false],
      ["overlay", "MIGU_LOGIN_FORM_UNVERIFIED", 1, false],
      ["pre-challenge", "MIGU_LOGIN_CHALLENGE_REQUIRED", 0, false],
      ["rejected", "MIGU_LOGIN_REJECTED", 1, true],
      ["challenge", "MIGU_LOGIN_CHALLENGE_REQUIRED", 1, true],
      ["pending", "MIGU_LOGIN_OUTCOME_UNKNOWN", 1, true],
      ["unknown", "MIGU_LOGIN_UNVERIFIED", 0, false],
    ].map(([mode, message, reads, sent]) => t.test(mode + " stops before drafts, upload and publication", async t => {
      const result = await run(t, mode);
      await assert.rejects(result.publication, { message });
      assert.equal(result.credentialCalls.read, reads);
      const log = await result.browserLog();
      assert.equal(log.events.filter(event => event === "login-submit").length, sent ? 1 : 0);
      if (!reads) assert.equal(log.events.includes("J_PasswordPsd"), false);
      assert.deepEqual(log.uploads, []);
      assert.deepEqual(log.submissions, []);
      assert.equal(result.steps.includes("opening-audio-upload"), false);
    })),
    t.test("revocation immediately before submit cancels the batch", async t => {
      const { publication, browserLog } = await run(t, "sign-in", (input, page) => {
        input.passwordLogin = async () => ({
          username, password,
          check: async () => {
            if (await page.evaluate(() => window.loginFixture.includes("terms-checked"))) throw Error("MIGU_LOGIN_CONFIG_CHANGED");
          },
        });
      });
      await assert.rejects(publication, { message: "MIGU_LOGIN_CONFIG_CHANGED" });
      const log = await browserLog();
      assert.ok(log.events.includes("terms-checked"));
      assert.equal(log.events.includes("login-submit"), false);
      assert.deepEqual(log.uploads, []);
    }),
    t.test("clearing credentials before the first file handoff leaves the remote batch empty", async t => {
      let authorized = true;
      const { publication, browserLog } = await run(t, "sign-in", input => {
        input.passwordLogin = async () => ({
          username, password,
          check: async () => { if (!authorized) throw Error("MIGU_LOGIN_CONFIG_CHANGED"); },
        });
        input.beforeFileUpload = () => { authorized = false; };
      });
      await assert.rejects(publication, { message: "MIGU_LOGIN_CONFIG_CHANGED" });
      const log = await browserLog();
      assert.deepEqual(log.uploads, []);
      assert.deepEqual(log.submissions, []);
    }),
    t.test("clearing credentials after first file handoff lets the confirmed batch finish", async t => {
      let authorized = true;
      const { publication, browserLog } = await run(t, "sign-in", input => {
        input.passwordLogin = async () => ({
          username, password,
          check: async () => { if (!authorized) throw Error("MIGU_LOGIN_CONFIG_CHANGED"); },
        });
        input.onStep = step => { if (step === "uploading-cover") authorized = false; };
      });
      assert.deepEqual((await publication).publishedTitles, [title]);
      const log = await browserLog();
      assert.equal(log.uploads.length, 2);
      assert.equal(log.submissions.length, 1);
    }),
    t.test("a frame navigated or replaced before fill receives no password", async t => {
      const { publication, browserLog } = await run(t, "sign-in", (input, page) => {
        input.passwordLogin = async () => ({
          username, password,
          check: async () => {
            await Promise.all([
              page.waitForEvent("framenavigated", { predicate: frame => frame.url().startsWith(fakeOrigin), timeout: 2_000 }),
              page.locator(".migu-auth-dialog__iframe").evaluate((frame, href) => { frame.src = href; }, fakeOrigin + "/login"),
            ]);
          },
        });
      });
      await assert.rejects(publication, { message: "MIGU_LOGIN_FORM_UNVERIFIED" });
      const log = await browserLog();
      assert.equal(log.events.includes("J_PasswordPsd"), false);
      assert.deepEqual(log.uploads, []);
    }),
    t.test("stopping while credential storage is pending aborts before any fill", async t => {
      const { publication, browserLog } = await run(t, "sign-in", (input, _page, _steps, controller) => {
        input.passwordLogin = () => new Promise(() => { controller.abort(); });
      });
      await assert.rejects(publication, { name: "AbortError" });
      const log = await browserLog();
      assert.deepEqual(log.events, ["login-open"]);
      assert.deepEqual(log.uploads, []);
    }),
    t.test("stopping after login submit leaves this batch at zero drafts and uploads", async t => {
      const { publication, browserLog } = await run(t, "sign-in", (input, _page, _steps, controller) => {
        input.onStep = step => { if (step === "waiting-login") controller.abort(); };
      });
      await assert.rejects(publication, { name: "AbortError" });
      const log = await browserLog();
      assert.equal(log.events.filter(event => event === "login-submit").length, 1);
      assert.deepEqual(log.uploads, []);
      assert.deepEqual(log.submissions, []);
    }),
    t.test("credential provider errors are reduced to a fixed code", async t => {
      const { publication, failures, browserLog } = await run(t, "sign-in", input => {
        input.passwordLogin = () => { throw Error(username + " " + password + " " + passportOrigin + "/login?example=sensitive"); };
      });
      await assert.rejects(publication, { message: "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE" });
      assert.deepEqual(failures, ["MIGU_LOGIN_CREDENTIALS_UNAVAILABLE"]);
      assert.deepEqual((await browserLog()).events, ["login-open"]);
    }),
    t.test("identity is checked again after the confirmation callback", async t => {
      const { publication, browserLog } = await run(t, "sign-in", (input, page) => {
        input.verifyLogin = async (_marker, recheck) => {
          await recheck();
          await page.locator(".head-number2").evaluate(element => { element.textContent = "达人ID : 5"; });
        };
      });
      await assert.rejects(publication, { message: "MIGU_IDENTITY_UNVERIFIED" });
      assert.deepEqual((await browserLog()).uploads, []);
    }),
  ]);
});
