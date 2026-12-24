import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const bundled = await build({ entryPoints: ["src/main/platform-login-recovery.ts"],
  write: false, bundle: true, platform: "node", format: "esm" });
const { readPlatformLogin, recoverPlatformLogin, registerPlatformLoginRecovery, restorePlatformLogin,
  waitForVerifiedPlatformLogin } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

test("an authenticated tab restores only the scoped login and resumes without submitting anything", async () => {
  let submits = 0;
  const site = createServer((req, res) => {
    if (req.method !== "GET") submits++;
    res.setHeader("Content-Type", "text/html");
    res.end('<main></main><script>document.querySelector("main").textContent = document.cookie.includes("token=renewed") && sessionStorage.getItem("session")==="confirmed" ? "signed in" : "login required"</script>');
  });
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + site.address().port;
  const browser = await launchHeadlessChromium(chromium);
  try {
    const account = await browser.newContext();
    const other = await browser.newContext();
    const task = await browser.newContext();
    const login = await account.newPage();
    const runner = await task.newPage();
    await Promise.all([login.goto(origin), runner.goto(origin)]);
    let checks = 0;
    const request = { code: "TEST_LOGIN_REQUIRED", guard: () => {},
      authenticated: async page => (await page.locator("main").textContent()) === "signed in" };
    await assert.rejects(recoverPlatformLogin(runner, request), /TEST_LOGIN_REQUIRED/);
    registerPlatformLoginRecovery(runner, async input => {
      await waitForVerifiedPlatformLogin(login, origin, input, 3_000, 20);
      const state = await readPlatformLogin(login, origin);
      assert.equal(state.cookies.some(cookie => cookie.name === "unrelated"), false);
      await restorePlatformLogin(runner, origin, state, input.guard, origin + "/task");
      await waitForVerifiedPlatformLogin(runner, origin, input, 3_000, 20);
    });
    await account.addCookies([{ name: "unrelated", value: "leave", url: "http://localhost/" }]);
    await task.addCookies([{ name: "untouched", value: "keep", url: "http://localhost/" }]);
    const pending = recoverPlatformLogin(runner, { ...request, authenticated: async page => {
      checks++;
      return request.authenticated(page);
    } });
    await login.evaluate(() => {
      document.cookie = "token=renewed; Path=/";
      sessionStorage.setItem("session", "confirmed");
      localStorage.setItem("session-ui", "remembered");
    });
    await login.reload();
    await pending;
    assert.ok(checks >= 4);
    assert.equal((await runner.locator("main").textContent()), "signed in");
    assert.equal(await runner.evaluate(() => localStorage.getItem("session-ui")), "remembered");
    assert.deepEqual((await other.cookies()).map(cookie => cookie.name), []);
    assert.deepEqual((await task.cookies("http://localhost")).map(cookie => cookie.name), ["untouched"]);
    assert.equal(submits, 0);
    const cancelled = AbortSignal.abort(Error("STOP_REQUESTED"));
    await assert.rejects(waitForVerifiedPlatformLogin(login, origin, { ...request, guard: () => cancelled.throwIfAborted() }),
      /STOP_REQUESTED/);
  } finally {
    await browser.close();
    await new Promise(resolve => site.close(resolve));
  }
});
