import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";
import { createQaArtifactDirectory } from "../scripts/lib/qa-artifact-directory.mjs";

const result = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { NeteaseLogin } from "./src/main/netease/password-login";
    export { NeteaseLoginCredentials } from "./src/main/netease/login-credentials";
    export { neteaseTerms, neteaseLoginUrl, neteaseLoginMessages } from "./src/shared/netease-login";
    export { PlatformBrowserSessions } from "./src/main/browser-accounts";
  ` }, bundle: true, packages: "external", platform: "node", format: "cjs", write: false,
});
const mod = { exports: {} };
compileFunction(result.outputFiles[0].text, ["module","exports","require","__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), import.meta.dirname);
const { NeteaseLogin, NeteaseLoginCredentials, neteaseTerms, neteaseLoginUrl, PlatformBrowserSessions } = mod.exports;
const account = { id: randomUUID(), provider: "netease", name: "fixture", dailyLimit: 1 };
const input = { accountId: account.id, phone: "13000000001", password: "test-only-private", consent: true };
const guard = () => {};

test("网易云区分账号目录占用、启动失败和打开后关页，重试复用同一账号会话", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const ctx = await browser.newContext();
  await ctx.route("**/*", route => route.fulfill({ body: "<p>fixture</p>" }));
  const profiles = [];
  const sessions = new PlatformBrowserSessions(createQaArtifactDirectory("netease-window-"), async profile => {
    profiles.push(profile);
    if (profiles.length === 1) throw Error("Opening in existing browser session. Target page, context or browser has been closed");
    if (profiles.length === 2) throw Error("Target closed\n<process did exit: exitCode=21, signal=null>");
    if (profiles.length === 3) throw Error("launchPersistentContext: Target page, context or browser has been closed");
    return ctx;
  });
  const open = () => sessions.open(account, neteaseLoginUrl, guard);
  for (const code of ["NETEASE_PROFILE_IN_USE", "NETEASE_PROFILE_IN_USE", "NETEASE_BROWSER_START_FAILED"]) {
    await assert.rejects(open(), { message: code });
    assert.match(mod.exports.neteaseLoginMessages[code], /^网易云音乐/);
    assert.equal(sessions.status(account.id).opened, false);
  }
  await open();
  const first = ctx.pages()[0];
  const other = await sessions.openNeteaseAlbum(account.id, guard);
  assert.notEqual(other, first);
  await open();
  assert.equal(ctx.pages().length, 2);
  assert.equal(new Set(profiles).size, 1);
  assert.equal(profiles.length, 4);
  first.bringToFront = async () => { throw Error("page.bringToFront: Target closed"); };
  await assert.rejects(open(), { message: "NETEASE_WINDOW_CLOSED" });
  assert.equal(other.isClosed(), false);
  await sessions.close();
});

const html = `<a class="link" onclick="this.hidden=true; modes.hidden=false">登录</a>
  <a id="modes" hidden onclick="this.hidden=true; variants.hidden=false">选择其他登录模式</a>
  <div id="variants" hidden>
    <div><input type="checkbox" id="j-official-terms">${Object.values(neteaseTerms).map(url => '<a href="'+url+'">条款</a>').join("")}</div>
    <a onclick="if(document.querySelector('input').checked){variants.hidden=true; passmode.hidden=false}">手机号登录/注册</a>
  </div>
  <button id="passmode" hidden onclick="this.hidden=true; credentials.hidden=false">密码登录</button>
  <form id="credentials" hidden onsubmit="event.preventDefault();window.attempts++;window.outcome()">
    <input type="tel"><input type="password"><button>登录</button>
  </form><div id="notice"></div>
  <script>window.attempts=0; window.outcome=()=>{credentials.hidden=true;document.cookie='MUSIC_U=fixture; path=/'};</script>`;

test("网易账号授权、密文、更新和清除按账号及平台隔离", () => {
  const root = createQaArtifactDirectory("netease-login-");
  const credentials = new NeteaseLoginCredentials(root, {
    isEncryptionAvailable: () => true,
    encryptString: text => Buffer.from(text).reverse(),
    decryptString: bytes => Buffer.from(bytes).reverse().toString(),
  });
  assert.throws(() => credentials.save(account, { ...input, consent: false }));
  assert.equal(credentials.has(account.id), false);
  assert.throws(() => credentials.save({ ...account, provider:"migu" }, input));
  const status = credentials.save(account, input);
  assert.deepEqual(status, { configured:true, available:true, maskedPhone:"130****0001" });
  const bytes = fs.readFileSync(path.join(root,"credentials","netease-login",account.id+".bin"));
  assert.ok(!bytes.includes(input.password) && !bytes.includes(input.phone));
  assert.throws(() => credentials.read({ ...account, provider:"netease_tianyin" }));
  assert.equal(credentials.status({ ...account,id:randomUUID() }).configured,false);
  credentials.save(account, { ...input, password: "changed" });
  assert.equal(credentials.read(account).password,"changed");
  credentials.clear(account.id);
  assert.equal(credentials.has(account.id),false);
});

test("有效登录跳过密码读取，官网协议变化、非官网跳转和提前验证均停在填密前", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  for (const [variant, expected] of [
    ["valid", undefined],
    ["foreign", "TIANYIN_LOGIN_UNKNOWN"],
    ["terms", "TIANYIN_LOGIN_TERMS"],
    ["device", "TIANYIN_LOGIN_DEVICE"],
  ]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    let reads = 0;
    const login = new NeteaseLogin({ has: () => true, read: () => { reads++; throw Error("unexpected read"); } });
    if (variant === "foreign") {
      const navigate = page.goto.bind(page);
      page.goto = (_url, options) => navigate("https://untrusted.invalid/", options);
    }
    await context.route("**/*", route => {
      const body = variant === "valid" ? "<p>已登录</p>" :
        variant === "terms" ? html.replace(neteaseTerms.neteasePrivacy,"https://untrusted.invalid/") :
        variant === "device" ? "<p>请在原设备上扫码验证</p>" : html;
      return route.fulfill({contentType:"text/html; charset=utf-8",body});
    });
    if (variant === "valid") await context.addCookies([{url:"https://music.163.com", name:"MUSIC_U",value:"fixture"}]);
    if (expected) await assert.rejects(login.ensure(page,account,guard),{message:expected});
    else await login.ensure(page,account,guard);
    assert.equal(reads,0);
    assert.equal(await page.locator("input:checked").count(),0);
    assert.equal(await page.locator('input[type=password]').evaluateAll(items=>items.some(input=>!!input.value)),false);
    await context.close();
  }
});

test("网易云和天音共用官网手机密码流程，验证中暂停，避免重复提交", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const login = new NeteaseLogin({ has: () => true, read: () => ({...input,revision:"saved"}) });
  for (const [notice, expected] of [
    ["", undefined], ["拖动滑块完成拼图","TIANYIN_LOGIN_SLIDER"],
    ["请使用原登录设备扫码验证","TIANYIN_LOGIN_DEVICE"], ["账号或密码有误","TIANYIN_LOGIN_REJECTED"],
  ]) {
    const ctx = await browser.newContext();
    await ctx.route("**/*", route => route.fulfill({contentType:"text/html; charset=utf-8",body:html}));
    await ctx.addInitScript(text => {
      if (text) window.addEventListener("load",()=>{window.outcome=()=>{document.querySelector("#notice").textContent=text}});
    },notice);
    const sessions = new PlatformBrowserSessions(".",async()=>ctx,undefined,undefined,undefined,login);
    let continued = 0;
    const open = () => sessions.withTianyinPage({ ...account,provider:"netease_tianyin" },guard,async()=> ++continued);
    if (expected) {
      await assert.rejects(open(),{message:expected});
      await assert.rejects(open(),{message:expected});
      assert.equal(continued,0);
      const paused = login.pending(ctx);
      assert.equal(paused.code,expected);
      assert.equal((await sessions.neteaseStatus(account.id)).loginIssue,expected);
      await paused.page.evaluate(()=>{document.body.innerHTML="<b>已登录</b>";document.cookie="MUSIC_U=manual; path=/"});
      assert.equal((await sessions.neteaseStatus(account.id)).loginIssue,undefined);
      await open();
      assert.equal(continued,1);
    } else {
      await sessions.open(account,"https://music.163.com/st/musician",guard);
      assert.equal((await sessions.neteaseStatus(account.id)).loggedIn,true);
      await open();
      assert.equal(continued,1);
    }
    const page=ctx.pages().find(tab=>tab.url()===neteaseLoginUrl);
    assert.ok(page);
    assert.equal(await page.evaluate(()=>window.attempts),expected ? 1 : 0);
    await sessions.close();
  }
});
