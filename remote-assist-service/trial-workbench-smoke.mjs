import assert from "node:assert/strict";
import { build } from "esbuild";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { _electron, chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const origin = process.env.RAINFALL_REMOTE_URL;
const controllerKey = process.env.RAINFALL_REMOTE_CONTROLLER_KEY;
let workbench = process.env.RAINFALL_REMOTE_TRIAL_BROWSER;
const browserBuild = process.env.RAINFALL_REMOTE_TRIAL_BROWSER_BUILD;
const nativeBuild = process.env.RAINFALL_REMOTE_TRIAL_NATIVE_BUILD || browserBuild;
const handheld = process.env.RAINFALL_REMOTE_TRIAL_HANDSET;
const smsTest = Boolean(handheld) || process.env.RAINFALL_REMOTE_TRIAL_SMS === "1";
const direct = process.env.RAINFALL_REMOTE_TRIAL_DIRECT === "1";
if (!origin || !controllerKey) throw Error("The isolated trial configuration is required");

async function remote(route, body, credential = controllerKey) {
  const response = await fetch(new URL(`/v1/remote/${route}`, origin), { method: "POST", redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(7_000) });
  const value = await response.json();
  if (!response.ok) throw Error(`${route} returned ${response.status} ${value.code ?? ""}`);
  return value;
}

const browser = await launchHeadlessChromium(chromium);
const phones = [];
let native;
try {
  let page;
  if (nativeBuild) {
    const candidate = await mkdtemp(path.join(path.dirname(nativeBuild), "native-qa-"));
    await writeFile(path.join(candidate, "package.json"), JSON.stringify({ name: "rainfall-remote-native-qa", version: "0.0.0", main: "main.cjs" }));
    await writeFile(path.join(candidate, "main.cjs"), `const { app, BrowserWindow, clipboard } = require("electron");
BrowserWindow.prototype.show = function () {};
app.on("browser-window-created", (_, window) => window.webContents.setBackgroundThrottling(false));
${smsTest ? `clipboard.writeText = async text => { globalThis.trialClipboard = text; };
app.on("browser-window-created", (_, window) => {
  window.webContents.session.on("will-download", (_, item) => {
    const file = ${JSON.stringify(path.join(candidate, "sms-verification.txt"))};
    item.setSavePath(file);
    item.once("done", (_, state) => { globalThis.trialSmsDownload = state === "completed" ? file : state; });
  });
});` : ""}
const stdout = console.log.bind(console);
console.log = (...values) => {
  const message = values[0];
  if (typeof message === "string" && message.startsWith("RAINFALL_BROWSER_URL=")) {
    globalThis.trialWorkbenchUrl = message.slice("RAINFALL_BROWSER_URL=".length);
  } else stdout(...values);
};
require(${JSON.stringify(path.join(nativeBuild, "main.cjs"))});\n`);
    const mode = browserBuild ? ["--rainfall-browser", "--rainfall-browser-no-open", "--rainfall-browser-fresh"] : [];
    const env = { ...process.env };
    if (process.env.RAINFALL_REMOTE_TRIAL_PROFILE === "1") {
      delete env.RAINFALL_REMOTE_URL;
      delete env.RAINFALL_REMOTE_CONTROLLER_KEY;
    }
    native = await _electron.launch({ executablePath: path.resolve("node_modules/electron/dist/electron.exe"),
      args: [candidate, ...mode, "--rainfall-data-root", path.join(candidate, "data")], env, timeout: 25_000 });
    if (browserBuild) {
      await expect.poll(() => native.evaluate(() => Boolean(globalThis.trialWorkbenchUrl)), { timeout: 15_000 }).toBe(true);
      workbench = await native.evaluate(() => globalThis.trialWorkbenchUrl);
      assert.equal(new URL(workbench).hostname, "127.0.0.1");
      page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    } else page = await native.firstWindow();
    assert.equal(await native.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible())), false);
  } else {
    page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  }
  const pageErrors = [];
  page.on("pageerror", error => { pageErrors.push(error.message); console.error(error.message); });
  if (workbench) {
    await page.goto(workbench);
  } else if (!native) {
    const renderer = await build({ entryPoints: ["src/renderer/main.tsx"], bundle: true, write: false, outdir: "build" });
    const client = await build({ entryPoints: ["src/main/internet-remote-assist.ts"], bundle: true, write: false, format: "esm", platform: "node" });
    const { createInternetRemoteAssist } = await import(`data:text/javascript;base64,${Buffer.from(client.outputFiles[0].contents).toString("base64")}`);
    const dispatch = createInternetRemoteAssist({ url: direct ? "https://remote.isolated.test" : origin,
      key: controllerKey, tokenForOrigin: () => undefined, available: () => true,
      fetcher: direct ? (target, init) => {
        const requested = new URL(target);
        return fetch(new URL(requested.pathname + requested.search, origin), init);
      } : undefined });
    const candidate = "http://127.0.0.1";
    const access = randomBytes(32).toString("hex");
    await page.route(`${candidate}/**`, async route => {
      if (route.request().url() === candidate + "/") return route.fulfill({ contentType: "text/html", body:
        '<html lang="zh-CN"><meta name="rainfall-browser-studio" content="1"><div id="root"></div></html>' });
      const request = route.request();
      if (request.url() !== candidate + "/rpc" || request.headers().authorization !== `Bearer ${access}`) return route.abort();
      const { channel, args: [action, input] } = request.postDataJSON();
      if (channel === "rainfall:internet-remote-assist") return route.fulfill({ json: await dispatch(action, input) });
      const value = action === "snapshot" || action === "snapshot.workspace" ? {
        mode: "production", works: [], accounts: [], artists: [], series: [], exceptions: [],
        resources: { finished: 0, cost: { available: 0, reserved: 0 }, candidate: { available: 0, spent: 0, reserved: 0 } },
      } : action === "runtime" ? {} : undefined;
      if (value === undefined) return route.fulfill({ json: { ok: false, error: { code: "NOT_IN_FIXTURE", message: channel } } });
      return route.fulfill({ json: { ok: true, value } });
    });
    await page.goto(`${candidate}/#${access}.${"c".repeat(64)}`);
    await page.addStyleTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: renderer.outputFiles.find(file => file.path.endsWith(".js")).text });
  }
  await page.getByRole("navigation").getByRole("button", { name: "远控", exact: true }).click({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "配对手机" })).toBeVisible({ timeout: 15_000 });
  const deviceCard = name => page.getByRole("listitem", { name: new RegExp(`· ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) });
  const deviceButton = name => deviceCard(name).locator("button.remote-assist-device-name");
  const installQr = page.getByAltText("安卓 App 下载二维码");
  await expect(page.getByAltText("安卓配对二维码")).toHaveCount(0);
  await expect(installQr).toBeVisible();
  await expect(page.getByRole("button", { name: "下载水母远控 App" })).toBeVisible();
  for (const label of ["本地远控", "启动连接", "连接测试设备"]) {
    await expect(page.getByRole("button", { name: label, exact: true })).toHaveCount(0);
  }
  for (const label of ["配对口令", "连接类型", "接收网卡"]) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }

  async function checkSmsCopyAndFile(bodies) {
    const inbox = page.getByRole("region", { name: "短信正文" });
    if (!native || browserBuild) await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.trialClipboard = text; } } });
    });
    for (const [index, body] of bodies.entries()) {
      await inbox.getByRole("button", { name: `复制第 ${index + 1} 条短信正文` }).click();
      const matches = async () => body === (native && !browserBuild ? await native.evaluate(() => globalThis.trialClipboard) :
        await page.evaluate(() => window.trialClipboard));
      await expect.poll(matches).toBe(true);
    }
    const exportButton = inbox.getByRole("button", { name: "批量导出 TXT" });
    let file;
    if (native && !browserBuild) {
      await exportButton.click();
      const getFile = () => native.evaluate(() => globalThis.trialSmsDownload);
      await expect.poll(getFile).toMatch(/sms-verification\.txt$/u);
      file = await getFile();
    } else {
      const event = page.waitForEvent("download", { timeout: 8_000 });
      await exportButton.click();
      const download = await event;
      assert.equal(download.suggestedFilename(), "已选短信.txt");
      file = await download.path();
    }
    const expected = bodies.map(text => text.replace(/\r\n|\r|\n/g, "\r\n")).join("\r\n\r\n");
    try { assert.ok((await readFile(file, "utf8")) === expected, "TXT bodies or order differed from the selected SMS list"); }
    finally { if (native && !browserBuild) await unlink(file); }
  }

  if (handheld) {
    const phone = deviceButton(handheld);
    if (!await phone.count()) {
      await page.getByRole("button", { name: "配对手机" }).click();
      const field = page.getByLabel("一次性配对链接");
      await expect(field).toHaveValue(/^rainfall-remote:\/\/pair/u);
      console.log(`HANDSET_INVITE=${await field.inputValue()}`);
    }
    const controls = deviceCard(handheld);
    const connect = controls.getByRole("button", { name: "连接", exact: true });
    await expect(connect).toBeEnabled({ timeout: 190_000 });
    await connect.click();
    console.log("HANDSET_WAITING_FOR_CONSENT");
    await expect(controls.getByText("已连接", { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect.poll(() => controls.locator("video").evaluate(video => video.videoWidth > 0), { timeout: 15_000 }).toBe(true);
    console.log("HANDSET_WAITING_FOR_TWO_ORDINARY_MESSAGES");
    await page.locator("summary").filter({ hasText: /^短信正文/u }).click();
    const inbox = page.getByRole("region", { name: "短信正文" });
    await expect.poll(() => inbox.locator("pre").count(), { timeout: 240_000 }).toBe(2);
    await checkSmsCopyAndFile(await inbox.locator("pre").allTextContents());
    await controls.getByRole("button", { name: "断开", exact: true }).click();
    await expect(inbox.locator("pre")).toHaveCount(0);
    await expect(inbox.getByRole("button", { name: "批量导出 TXT" })).toBeDisabled();
    console.log("HANDSET_SMS_VERIFIED");
  } else {

    let previousInvite = "";
    for (const [name, red] of [["回归模拟机甲", true], ["回归模拟机乙", false]]) {
      await page.getByRole("button", { name: "配对手机" }).click();
      const field = page.getByLabel("一次性配对链接");
      await expect(field).toHaveValue(/^rainfall-remote:\/\/pair/u);
      await expect(field).not.toHaveValue(previousInvite);
      previousInvite = await field.inputValue();
      await page.getByRole("button", { name: "刷新配对码" }).click();
      await expect(field).not.toHaveValue(previousInvite);
      await expect(field).toHaveValue(/^rainfall-remote:\/\/pair/u);
      previousInvite = await field.inputValue();
      const invitation = new URL(previousInvite);
      const phone = await remote("phone/pair", { name }, invitation.searchParams.get("code"));
      const device = await browser.newPage();
      const data = { ...phone, name, device, red, stopped: false, answer: null, failure: null };
      phones.push(data);
      data.loop = (async () => {
        while (!data.stopped) {
          try {
            const { session } = await remote("phone/poll", {}, data.key);
            if (session && !data.answer) {
              data.answer = session.id;
              const answer = await device.evaluate(async ({ session, red, direct }) => {
                const canvas = document.createElement("canvas");
                canvas.width = 240;
                canvas.height = 480;
                document.body.append(canvas);
                const paint = canvas.getContext("2d");
                paint.fillStyle = red ? "red" : "lime";
                paint.fillRect(0, 0, 240, 480);
                const rtc = new RTCPeerConnection({ iceServers: session.iceServers, iceTransportPolicy: direct ? "all" : "relay" });
                const errors = [];
                rtc.onicecandidateerror = event => errors.push(`${event.errorCode} ${event.errorText}`);
                window.received = [];
                window.rtc = rtc;
                rtc.ondatachannel = event => {
                  if (event.channel.label === "sms-v1") window.smsChannel = event.channel;
                  if (event.channel.label === "gesture") event.channel.onmessage = message => window.received.push(JSON.parse(message.data));
                };
                const track = canvas.captureStream(10).getVideoTracks()[0];
                rtc.addTrack(track);
                setInterval(() => paint.fillRect(0, 0, 240, 480), 100);
                await rtc.setRemoteDescription(session.offer);
                await rtc.setLocalDescription(await rtc.createAnswer());
                for (let i = 0; i < 160 && rtc.iceGatheringState !== "complete"; i++) await new Promise(resolve => setTimeout(resolve, 100));
                if (!direct && !rtc.localDescription.sdp.includes(" typ relay")) throw Error(`No relay candidate (${errors.join("; ")})`);
                return rtc.localDescription.sdp;
              }, { session, red: data.red, direct });
              await remote("phone/answer", { id: data.answer, sdp: answer }, data.key);
            }
          } catch (failure) { data.failure = failure; break; }
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      })();
      const row = deviceCard(name);
      await row.getByRole("button", { name: "连接", exact: true }).click({ timeout: 15_000 });
      await expect(row.getByText("已连接", { exact: true })).toBeVisible({ timeout: 40_000 });
    }

    await page.getByRole("navigation").getByRole("button", { name: "创作中心", exact: true }).click();
    await expect(page.locator("#content").getByRole("heading", { name: "创作中心", exact: true })).toBeVisible();
    await page.getByRole("navigation").getByRole("button", { name: "远控", exact: true }).click();
    await expect(deviceCard("回归模拟机乙").getByText("已连接", { exact: true })).toBeVisible();
    console.log("PASS: switching away from Remote Assist preserves the active sessions");

    let view;
    async function select(phone) {
      view = deviceCard(phone.name).locator("video");
      await deviceButton(phone.name).click();
      await expect.poll(() => view.evaluate(video => {
        if (!video.videoWidth) return null;
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext("2d");
        context.drawImage(video, 0, 0, 1, 1);
        const [red, green] = context.getImageData(0, 0, 1, 1).data;
        return red > green ? "red" : "green";
      }), { timeout: 10_000 }).toBe(phone.red ? "red" : "green");
    }

    async function gesture(phone, kind, count) {
      await expect(view).toHaveAttribute("data-control-ready", "true", { timeout: 8_000 });
      await view.scrollIntoViewIfNeeded();
      const events = [];
      await view.evaluate(video => {
        if (window.pointerTrace) return;
        window.pointerTrace = [];
        for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel", "dragstart", "lostpointercapture"]) {
          video.addEventListener(name, event => {
            window.pointerTrace.push([name, event.clientX, event.clientY]);
            if (window.pointerTrace.length > 20) window.pointerTrace.shift();
          });
        }
      });
      const box = await view.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      if (kind === "swipe") await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.65, { steps: 4 });
      await page.mouse.up();
      try {
        await expect.poll(() => phone.device.evaluate(() => window.received?.length), { timeout: 8_000 }).toBe(count);
      } catch (error) {
        events.push(...await view.evaluate(() => window.pointerTrace ?? []));
        console.error({ kind, pointerEvents: events, view: box });
        throw error;
      }
      assert.equal(await phone.device.evaluate(() => window.received.at(-1).kind), kind);
    }

    const [first, second] = phones;
    await select(first);
    await gesture(first, "tap", 1);
    await gesture(first, "swipe", 2);
    assert.equal(await second.device.evaluate(() => window.received.length), 0);
    await select(second);
    await gesture(second, "swipe", 1);
    assert.equal(await first.device.evaluate(() => window.received.length), 2);
    if (smsTest) {
      const firstBodies = ["周六图书馆开放提醒\n取书窗口是二楼。", "您好，预约的社区读书会将在明天下午举行。", "测试验证码 123456"];
      const secondBody = "第二台设备的测试通知。";
      async function deliver(phone, texts, alerts) {
        await expect.poll(() => phone.device.evaluate(() => window.smsChannel?.readyState)).toBe("open");
        await phone.device.evaluate(({ texts, alerts }) => {
          for (const text of texts) window.smsChannel.send(JSON.stringify({ type: "sms-body", text }));
          for (const alert of alerts) window.smsChannel.send(JSON.stringify({ type: "sms-alert", ...alert }));
        }, { texts, alerts });
      }
      await deliver(first, firstBodies, [{ category: "parcel" }]);
      await deliver(second, [secondBody], [{ category: "device" }, { category: "other", text: "此字段必须拒绝" }]);
      await page.locator("summary").filter({ hasText: /^短信正文/u }).click();
      await page.locator("summary").filter({ hasText: /^短信提醒/u }).click();
      const inbox = page.getByRole("region", { name: "短信正文" });
      const alerts = page.getByRole("region", { name: "短信提醒" });
      await expect(inbox.locator("pre")).toHaveText([secondBody]);
      await expect(alerts.locator("li")).toHaveText(["设备告警"]);
      await select(first);
      await expect(inbox.locator("pre")).toHaveText(firstBodies);
      await expect(alerts.locator("li")).toHaveText(["快递取件"]);
      await checkSmsCopyAndFile(firstBodies);
    }
    await deviceCard(first.name).getByRole("button", { name: "断开" }).click();
    await expect.poll(async () => (await remote("phone/poll", {}, first.key)).session, { timeout: 8_000 }).toBeNull();
    await select(second);
    await gesture(second, "tap", 2);
    if (smsTest) {
      const inbox = page.getByRole("region", { name: "短信正文" });
      await expect(inbox.locator("pre")).toHaveText(["第二台设备的测试通知。"]);
      await deviceCard(second.name).getByRole("button", { name: "断开" }).click();
      await expect(inbox.locator("pre")).toHaveCount(0);
      await expect(page.getByRole("region", { name: "短信提醒" }).locator("li")).toHaveCount(0);
      await expect(inbox.getByRole("button", { name: "批量导出 TXT" })).toBeDisabled();
      console.log("SMS: two copies in the isolated buffer, ordered UTF-8 TXT, device isolation and disconnect clearing verified.");
    }
    assert.deepEqual(pageErrors, []);
    console.log("Public TURN: two independent streams, selected-device tap and swipe, and surviving session verified.");
  }
} finally {
  for (const phone of phones) phone.stopped = true;
  for (const phone of phones) {
    await phone.loop;
    if (phone.failure) console.error(phone.name, phone.failure.message);
    await remote("phone/unpair", {}, phone.key).catch(() => undefined);
  }
  await native?.close();
  await browser.close();
}
