import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { headlessChromiumOptions, launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const bundle = path.join(process.env.RAINFALL_TEST_OUTPUT_DIR
  ? path.resolve(process.env.RAINFALL_TEST_OUTPUT_DIR) : path.resolve("output"), "suno-cn-browser-test.cjs");
await fs.mkdir(path.dirname(bundle), { recursive: true });
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { runSunoCnBrowser } from './src/main/suno-cn-browser-page';
  export { puleStartSchema } from './src/shared/pule-browser';
  export { createPuleBrowserJobs } from './src/main/pule-browser';
  export { PlatformBrowserSessions } from './src/main/browser-accounts';
  export { captureAutomationFailure, listAutomationFailures } from './src/main/automation-diagnostics';
  export { platformPageUrls, sunoCnOrigin } from './src/shared/platform-directory';
  export { cleanPuleGeneratedText } from './src/shared/pule-browser';
` }, bundle: true, platform: "node", format: "cjs", packages: "external", outfile: bundle });
const { runSunoCnBrowser, puleStartSchema, createPuleBrowserJobs, PlatformBrowserSessions,
  captureAutomationFailure, listAutomationFailures, platformPageUrls, sunoCnOrigin, cleanPuleGeneratedText } = createRequire(import.meta.url)(bundle);
const html = await fs.readFile(new URL("./fixtures/suno-cn-browser.html", import.meta.url), "utf8");

test("苏诺连续关闭不同文案的提示 X，保留业务弹框并在退出时停止监听", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const body = html.replace("SCENARIO", "default").replace("</script>", `
    window.closes = [];
    window.notice = (id, title, icon) => {
      const box = document.createElement("section");
      box.setAttribute("role", "dialog");
      box.style.cssText = "position:fixed;inset:0;z-index:3000;background:#0008";
      box.innerHTML = '<header><span>' + title + '</span>' + icon + '</header><p>' + id +
        '</p><button>前往续费</button><button>关闭</button>';
      box.onclick = event => {
        const button = event.target.closest("button");
        window.closes.push(button?.parentNode.tagName === "HEADER" ? id : "wrong");
        box.remove();
      };
      document.body.append(box);
    };
    document.body.insertAdjacentHTML("beforeend",
      '<div class="custom-popup"><div class="popup-header"><span>提示</span><button>×</button></div></div>');
    const plain = document.querySelector(".custom-popup");
    plain.querySelector("button").onclick = () => { window.closes.push("无角色标题"); plain.remove(); };
    notice("会员权益即将到期", "提示", '<button aria-label="关闭此对话框"><svg></svg></button>');
    notice("不同的活动内容", "提示", '<button>×</button>');
    byId("custom").addEventListener("click", () => setTimeout(() =>
      notice("异步出现", "提示", '<button class="dialog-close"><svg></svg></button>'), 15));
    document.body.insertAdjacentHTML("beforeend", '<aside role="dialog"><h2>下载 WAV</h2><button>×</button></aside>');
  </script>`);
  await page.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
  await assert.rejects(runSunoCnBrowser(page, {
    requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    title: "隔离表单", instrumental: true, style: "安静", lyrics: "",
  }, {
    guard: () => {}, step: () => {}, beforeGeneration: () => { throw Error("FORM_REACHED"); },
    beforeCharge: () => assert.fail("unexpected submission"),
  }, { prepareOnly: true, control: 2000, poll: 25 }), /FORM_REACHED/u);
  assert.deepEqual(await page.evaluate(() => window.closes), ["不同的活动内容", "会员权益即将到期", "无角色标题", "异步出现"]);
  assert.equal(await page.locator("aside button").count(), 1);
  await page.evaluate(() => window.notice("手动页面", "提示", "<button>×</button>"));
  assert.equal(await page.locator("section[role=dialog]").count(), 1);
});

test("苏诺等我的歌曲加载完成并排除重绘的历史歌曲，只下载本轮列表前两首", { timeout: 12_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const body = html.replace("SCENARIO", "text-sequential").replace("</script>", `
    const oldRows = () => [song('history-A', '旧歌一'), song('history-B', '旧歌二')];
    list.setAttribute('aria-busy', 'true');
    setTimeout(() => {
      list.replaceChildren(...oldRows());
      list.removeAttribute('aria-busy');
      log('history-ready');
    }, 850);
    document.querySelector('.create-btn').onclick = () => {
      log('submitted');
      list.setAttribute('aria-busy', 'true');
      list.replaceChildren(...oldRows());
      setTimeout(() => list.removeAttribute('aria-busy'), 160);
      setTimeout(() => {
        list.prepend(song('A', '本轮第一首'), song('B', '本轮第二首'));
        log('pair-ready');
      }, 440);
    };
  </script>`);
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
  const page = await context.newPage(), traces = [], saved = [];
  page.on("console", message => {
    if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
  });
  const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠", lyrics: "", instrumental: true };
  await runSunoCnBrowser(page, input, { guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: () => {},
    identify: () => {}, approveCover: () => {}, generateCover: () => {}, saveWave: async (version, _id, file) => {
      saved.push([version, (await fs.readFile(await file.path())).readInt16LE(44)]);
    } }, { control: 3000, generation: 2000, lyricPreflight: 50, prepare: 1600, downloadStart: 750, poll: 25 });
  assert.deepEqual(traces.filter(line => /ready|submitted|^download:/u.test(line)),
    ["history-ready", "submitted", "pair-ready", "download:A", "download:B"]);
  assert.deepEqual(saved, [["A", 100], ["B", 200]]);
});

test("苏诺续取双首等列表结束加载，再按保存的歌曲身份打开更多", { timeout: 12_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const body = html.replace("SCENARIO", "default").replace("</script>", `
    const songA = song('A', '窗边的灯'), songB = song('B', '灯外的雨');
    const pendingA = song('unready-A', '窗边的灯'), pendingB = song('unready-B', '灯外的雨');
    pendingA.dataset.id = 'A';
    pendingB.dataset.id = 'B';
    list.setAttribute('aria-busy', 'true');
    list.replaceChildren(pendingA, pendingB);
    setTimeout(() => {
      list.replaceChildren(songA, songB);
      list.removeAttribute('aria-busy');
    }, 900);
  </script>`);
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
  const page = await context.newPage(), saved = [];
  const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", lyrics: "", instrumental: true };
  await runSunoCnBrowser(page, input, { guard: () => {}, step: () => {}, validateAudio: () => {},
    beforeCharge: () => assert.fail("Recovery must not generate songs"), identify: () => {}, approveCover: () => {},
    generateCover: () => {}, saveWave: async (version, _id, file) => {
      saved.push([version, (await fs.readFile(await file.path())).readInt16LE(44)]);
    } }, { control: 3000, prepare: 1600, downloadStart: 750, poll: 25,
    resumeRows: [{ providerId: "A", title: input.title }, { providerId: "B", title: input.alternateTitle }] });
  assert.deepEqual(saved, [["A", 100], ["B", 200]]);
});

for (const expiredDuring of ["opening", "matching saved songs"]) {
  test(`苏诺续取 WAV 在 ${expiredDuring} 遇到微信／短信登录框时提示重新登录`, { timeout: 10_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext();
    const loginModal = '<div class="login-modal"><span>微信登录</span><span>短信登录</span><strong>登录解锁更多玩法</strong></div>';
    const body = html.replace("SCENARIO", "default").replace("</script>", `
      list.replaceChildren(Object.assign(document.createElement('div'), { textContent: '暂无作品' }));
      document.body.insertAdjacentHTML('beforeend', '<div class="account-entry">登录</div>');
      if (${expiredDuring === "opening"}) document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(loginModal)});
    </script>`);
    await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
    const page = await context.newPage();
    const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
      title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠", lyrics: "", instrumental: true };
    await assert.rejects(runSunoCnBrowser(page, input, {
      guard: () => {}, step: async phase => {
        if (phase === "download" && expiredDuring === "matching saved songs")
          await page.evaluate(markup => document.body.insertAdjacentHTML('beforeend', markup), loginModal);
      }, validateAudio: () => {}, beforeCharge: () => assert.fail("下载续取不能生成歌曲"),
      identify: () => assert.fail("未登录时不能替换已保存的歌曲身份"),
      approveCover: () => {}, generateCover: () => {}, saveWave: () => assert.fail("未登录时不应下载"),
    }, { control: 550, poll: 25,
      resumeRows: [{ providerId: "A", title: input.title }, { providerId: "B", title: input.alternateTitle }] }),
    { message: "SUNO_CN_LOGIN_REQUIRED" });
  });
}

for (const scenario of ["rename", "download", "still limited", "missing identity", "identity changed"]) {
  test(`苏诺操作频繁恢复 ${scenario}`, { timeout: 15_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    let loads = 0;
    await context.route("**/*", route => {
      if (route.request().url() !== sunoCnOrigin + "/home/") return route.abort();
      loads++;
      const body = html.replace("SCENARIO", "text-rename-partial").replace("</script>", `
        const scenarioKind = ${JSON.stringify(scenario)};
        function limited() {
          const modal = document.createElement('div');
          modal.setAttribute('role', 'dialog');
          modal.textContent = '请勿频繁操作';
          document.body.append(modal);
        }
        function pairFromStorage() {
          const titles = JSON.parse(sessionStorage.getItem(pairKey));
          const pair = ['A', 'B'].map((id, index) => {
            const row = song(id, titles[index], createdAt);
            if (scenarioKind !== 'missing identity') {
              const img = document.createElement('img');
              const coverId = scenarioKind === 'identity changed' && ${loads} > 1 && id === 'A' ? 'other' : id;
              img.src = '/covers/' + coverId + '.jpg?refresh=${loads}';
              row.append(img);
            }
            return row;
          });
          list.replaceChildren(...(${loads} > 1 ? pair.reverse() : pair));
        }
        if (sessionStorage.getItem(pairKey)) pairFromStorage();
        document.querySelector('.create-btn').onclick = () => {
          log('generated');
          sessionStorage.setItem(pairKey, JSON.stringify([originalTitle, originalTitle]));
          pairFromStorage();
        };
        byId('edit').onmouseenter = () => {
          if ((scenarioKind === 'rename' || scenarioKind === 'identity changed') && ${loads} === 1) { limited(); return; }
          byId('rename-menu').hidden = false;
        };
        const confirmRename = byId('confirm').onclick;
        byId('confirm').onclick = () => {
          if (scenarioKind === 'missing identity' && ${loads} === 1 || scenarioKind === 'still limited') {
            byId('rename-dialog').hidden = true;
            limited();
            return;
          }
          const id = rowKeys.get(activeSong);
          const titles = JSON.parse(sessionStorage.getItem(pairKey));
          titles[id === 'B' ? 1 : 0] = byId('new-title').value;
          sessionStorage.setItem(pairKey, JSON.stringify(titles));
          confirmRename();
        };
        const requestWave = byId('wave-request').onclick;
        byId('wave-request').onclick = () => {
          if (scenarioKind === 'download' && rowKeys.get(activeSong) === 'B' && ${loads} === 1) {
            byId('wave-menu').hidden = popup.hidden = true;
            limited();
            return;
          }
          requestWave();
        };
      </script>`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    const page = await context.newPage();
    const traces = [], saved = [], checkpoints = [], charges = [];
    page.on("console", message => {
      if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
    });
    const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
      title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠", lyrics: "", instrumental: true };
    const run = runSunoCnBrowser(page, input, { guard: () => {}, step: () => {}, validateAudio: () => {},
      beforeCharge: kind => charges.push(kind), identify: (_ids, rows) => checkpoints.push(rows),
      approveCover: () => {}, generateCover: () => {}, saveWave: async (version, _id, file) => {
        saved.push([version, (await fs.readFile(await file.path())).readInt16LE(44)]);
      } }, { control: 900, generation: 2000, lyricPreflight: 60, prepare: 950, downloadStart: 350, poll: 20,
      frequencyCooldown: 100, prepareOnly: scenario !== "download" });
    if (scenario === "identity changed") {
      await assert.rejects(run, { message: "SUNO_CN_WAV_RECOVERY_MATCH_COUNT_A_0" });
      assert.ok(!traces.some(line => typeof line === "string" && line.startsWith("rename:")));
    } else if (["still limited", "missing identity"].includes(scenario)) await assert.rejects(run, { message: "SUNO_CN_FREQUENT_OPERATION" });
    else await run;
    assert.deepEqual(charges, ["generation"]);
    assert.equal(traces.filter(line => line === "generated").length, 1);
    assert.equal(loads, scenario === "missing identity" ? 1 : 2);
    assert.deepEqual(saved, scenario === "download" ? [["A", 100], ["B", 200]] : []);
    if (scenario === "rename" || scenario === "download") {
      assert.deepEqual(checkpoints.at(-1).map(row => row.title), [input.title, input.alternateTitle]);
      assert.ok(checkpoints[0].every(row => row.coverKey && !row.providerId));
    }
  });
}

for (const scenario of ["menu hydration", "network evidence", "retry", "reload recovers", "fresh tab recovers B", "A blocked", "both blocked", "exhausted", "stalled", "still stalled", "late download", "cross-version", "progress", "stop", "transfer"]) {
  test(`苏诺原 WAV 准备恢复 ${scenario}`, { timeout: 16_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    let documents = 0;
    await context.route("**/*", route => {
      if (route.request().url() === sunoCnOrigin + "/fixture-wav-failed") return route.abort("timedout");
      if (route.request().url() === sunoCnOrigin + "/fixture-wav-response")
        return route.fulfill({ status: 503, body: "unavailable" });
      if (route.request().url() !== sunoCnOrigin + "/home/") return route.abort();
      documents++;
      const body = html.replace("SCENARIO", "default").replace("</script>", `
        list.replaceChildren(song("A", firstTitle), song("B", originalTitle, createdAt));
        const fixtureCase = ${JSON.stringify(scenario)};
        if (fixtureCase === "menu hydration") {
          const openExport = byId("export").onmouseenter;
          byId("export").onmouseenter = () => {
            if (!byId("wave-menu").hidden) return;
            openExport();
            if (rowKeys.get(activeSong) !== "B") return;
            const submenu = byId("wave-menu");
            submenu.setAttribute("aria-busy", "true");
            setTimeout(() => {
              submenu.removeAttribute("aria-busy");
              log("menu-ready:B");
            }, 330);
          };
        }
        const menuClick = byId("wave-request").onclick;
        byId("wave-request").onclick = () => {
          const version = rowKeys.get(activeSong);
          if (byId("wave-menu").getAttribute("aria-busy") === "true") {
            log("clicked-too-early:" + version);
            return;
          }
          const attempt = recordAttempt("wav-recovery", version);
          log("request:" + version + ":" + attempt);
          const scenario = fixtureCase;
          if (scenario === "menu hydration") return menuClick();
          if (scenario === "network evidence" && version === "B") {
            popup.hidden = byId("wave-menu").hidden = true;
            void Promise.allSettled([fetch("/fixture-wav-failed"), fetch("/fixture-wav-response")]).then(() => {
              const notice = document.createElement("p");
              notice.textContent = "获取wav文件超时，请稍后重试";
              document.body.append(notice);
            });
            return;
          }
          if (scenario === "cross-version") {
            popup.hidden = byId("wave-menu").hidden = true;
            waveReady.hidden = true;
            waveDialog.hidden = false;
            const row = activeSong;
            const emit = () => {
              const previous = activeSong;
              activeSong = row;
              byId("wave").click();
              activeSong = previous;
            };
            if (version === "A" && attempt === 1) setTimeout(() => {
              waveDialog.hidden = true;
              const notice = document.createElement("p");
              notice.textContent = "获取wav文件超时，请稍后重试";
              document.body.append(notice);
            }, 50);
            if (version === "A" && attempt === 2) {
              setTimeout(emit, 80);
              setTimeout(emit, 550);
            }
            if (version === "B") setTimeout(() => { waveReady.hidden = false; }, 610);
            return;
          }
          const failedVersion = scenario === "both blocked" || version === (scenario === "A blocked" ? "A" : "B");
          if (scenario === "fresh tab recovers B" && version === "B") {
            const freshTab = !window.name;
            window.name = "wav-request-used";
            if (attempt >= 3 && freshTab) return menuClick();
          }
          if (!failedVersion || (scenario === "retry" && attempt > 1) || (scenario === "reload recovers" && ${documents} > 1) ||
              (scenario === "stalled" && ${documents} > 1) || scenario === "transfer") return menuClick();
          popup.hidden = byId("wave-menu").hidden = true;
          waveReady.hidden = true;
          waveDialog.hidden = false;
          if (["stalled", "still stalled"].includes(scenario)) return;
          if (scenario === "progress") {
            const progress = document.createElement("progress");
            progress.max = 100;
            waveDialog.append(progress);
            for (let step = 1; step <= 6; step++) setTimeout(() => { progress.value = step * 10; }, step * 150);
            setTimeout(() => { progress.remove(); waveReady.hidden = false; }, 1000);
            return;
          }
          setTimeout(() => {
            waveDialog.hidden = true;
            const notice = document.createElement("p");
            notice.setAttribute("role", "alert");
            notice.textContent = "获取wav文件超时，请稍后重试";
            document.body.append(notice);
            log("timeout:" + version);
            if (scenario === "late download") setTimeout(() => byId("wave").click(), 90);
          }, 80);
        };
      </script>`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    const trace = [], saved = [];
    context.on("console", message => {
      if (message.text().startsWith("fixture:")) trace.push(JSON.parse(message.text().slice(8)));
    });
    const input = {
      requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "窗边的灯", alternateTitle: "灯外的雨", lyrics: "", style: "五音助眠", instrumental: true,
    };
    const run = runSunoCnBrowser(page, input, {
      guard: () => {
        if (scenario === "stop" && trace.includes("timeout:B")) throw Error("PULE_STOPPED");
      },
      step: () => {}, validateAudio: () => {},
      beforeGeneration: () => assert.fail("Recovery submitted generation"),
      beforeCharge: () => assert.fail("Recovery charged for generation"),
      identify: () => assert.fail("Recovery replaced receipt"),
      approveCover: () => assert.fail("Recovery requested cover credits"),
      generateCover: () => {},
      saveWave: async (version, id, file, title) => {
        if (scenario === "transfer" && version === "B") throw Error("PULE_DOWNLOAD_TIMEOUT");
        const bytes = await fs.readFile(await file.path());
        saved.push({ version, id, title, sample: bytes.readInt16LE(44) });
      },
    }, {
      control: scenario === "still stalled" ? 2_000 : 850, prepare: 700, downloadStart: 350,
      prepareRetryDelays: scenario === "network evidence" ? [] : [140, 170, 210], poll: 20,
      resumeRows: [{ providerId: "A", title: input.title }, { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" }],
    });
    const first = { version: "A", id: input.requestId + ":A", title: input.title, sample: 100 };
    const second = { version: "B", id: input.requestId + ":B", title: input.alternateTitle, sample: 200 };
    if (scenario === "network evidence") {
      await assert.rejects(run, error => {
        assert.equal(error.message, "SUNO_CN_WAV_PROVIDER_TIMEOUT_B");
        assert.equal(error.wav.network.requests, 2);
        assert.equal(error.wav.network.lastHttpErrorStatus, 503);
        assert.equal(error.wav.network.lastBrowserError, "ERR_TIMED_OUT");
        assert.equal(error.wav.network.failedRequests, 1);
        return true;
      });
      assert.deepEqual(saved, [first]);
      return;
    }
    if (scenario === "A blocked" || scenario === "both blocked") {
      await assert.rejects(run, { message: scenario === "A blocked" ? "SUNO_CN_WAV_PROVIDER_TIMEOUT_A" : "SUNO_CN_WAV_PROVIDER_TIMEOUT_AB" });
      assert.deepEqual(saved, scenario === "A blocked" ? [second] : []);
      assert.equal(trace.filter(event => event.startsWith("request:A:")).length, 4);
      assert.equal(trace.filter(event => event.startsWith("request:B:")).length, scenario === "A blocked" ? 1 : 4);
      return;
    }
    if (scenario === "exhausted") {
      let failure;
      await assert.rejects(run, error => {
        assert.equal(error.message, "SUNO_CN_WAV_PROVIDER_TIMEOUT_B");
        assert.equal(error.wav.version, "B");
        assert.equal(error.wav.prepareRequests, 4);
        failure = error;
        return true;
      });
      const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "suno-diagnostics-"));
      t.after(() => fs.rm(root, { recursive: true, force: true }));
      const capture = await captureAutomationFailure(root, "suno_cn", "download", page, failure.message, input.requestId, failure);
      const [entry] = await listAutomationFailures(root);
      assert.equal(entry.id, capture.screenshotId);
      assert.equal(entry.hasScreenshot, true);
      assert.equal(entry.hasHtml, true);
      assert.equal(entry.sunoWav.providerNotice, "timeout");
      assert.equal(entry.sunoWav.providerRetries, 3);
      assert.equal(entry.sunoWav.providerRefreshes, 3);
      assert.equal(entry.sunoWav.menuStage, "action-clicked");
      assert.deepEqual(saved, [first]);
    } else if (scenario === "still stalled" || scenario === "transfer") {
      const code = scenario === "transfer" ? "SUNO_CN_WAV_TRANSFER_INCOMPLETE_B" : "SUNO_CN_WAV_PREPARATION_STALLED_B";
      await assert.rejects(run, { message: code });
      assert.deepEqual(saved, [first]);
    } else if (scenario === "stop") {
      await assert.rejects(run, { message: "PULE_STOPPED" });
      assert.deepEqual(saved, [first]);
    } else {
      await run;
      assert.deepEqual(saved, [first, second]);
      assert.deepEqual(context.pages(), [page]);
      if (scenario === "menu hydration") {
        assert.equal(trace.includes("clicked-too-early:B"), false);
        assert.ok(trace.indexOf("menu-ready:B") < trace.indexOf("request:B:1"));
      }
    }
    assert.equal(documents, ["still stalled", "exhausted"].includes(scenario) ? 4
      : ["stalled", "reload recovers", "retry"].includes(scenario) ? 2
      : ["cross-version", "fresh tab recovers B"].includes(scenario) ? 3 : 1);
    assert.equal(trace.filter(event => event.startsWith("request:A:")).length, scenario === "cross-version" ? 2 : 1);
    const expectedB = ["exhausted", "still stalled"].includes(scenario) ? 4
      : ["retry", "stalled", "reload recovers"].includes(scenario) ? 2
      : scenario === "fresh tab recovers B" ? 3 : 1;
    assert.equal(trace.filter(event => event.startsWith("request:B:")).length, expectedB);
  });
}

test("苏诺之音文生音乐已生成但更多按钮缺失时仍保存作品身份", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "text-result-no-more") })
    : route.abort());
  const page = await context.newPage();
  const requestId = randomUUID();
  const saved = [];
  await assert.rejects(() => runSunoCnBrowser(page, {
    requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠",
    lyrics: "", instrumental: true,
  }, {
    guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: () => {},
    identify: (ids, rows) => saved.push({ ids, rows }),
    approveCover: () => assert.fail("No cover requested"),
    generateCover: () => {}, saveWave: () => assert.fail("No WAV requested"),
  }, { prepareOnly: true, control: 650, generation: 1400, lyricPreflight: 80, poll: 25 }),
  { message: "SUNO_CN_RENAME_MENU_UNAVAILABLE" });
  const checkpoint = saved.at(-1);
  assert.deepEqual(checkpoint.ids, [requestId + ":A", requestId + ":B"]);
  assert.deepEqual(checkpoint.rows.map(({ title, createdAt }) => ({ title, createdAt })), [
    { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
    { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
  ]);
  assert.match(checkpoint.rows[0].coverKey, /^[a-f0-9]{64}$/u);
  assert.match(checkpoint.rows[1].coverKey, /^[a-f0-9]{64}$/u);
  assert.notEqual(checkpoint.rows[0].coverKey, checkpoint.rows[1].coverKey);
});

test("苏诺之音按 A 改名下载再 B 改名下载", { timeout: 12_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "text-sequential") })
    : route.abort());
  const page = await context.newPage(), traces = [], saved = [];
  page.on("console", message => {
    if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
  });
  const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    creationMode: "text", title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠",
    inspiration: "五音助眠", lyrics: "", instrumental: true };
  await runSunoCnBrowser(page, input, {
    guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: () => {}, identify: () => {},
    approveCover: () => assert.fail("Unexpected cover credits"), generateCover: () => {},
    saveWave: async (version, _id, file) => {
      const bytes = await fs.readFile(await file.path());
      saved.push([version, bytes.readInt16LE(44)]);
    },
  }, { control: 1200, generation: 2000, lyricPreflight: 80, prepare: 1600, downloadStart: 750, menuOpen: 0, poll: 25 });
  assert.deepEqual(traces, ["text-mode", "text-create", "rename:A:窗边的灯", "download:A", "rename:B:灯外的雨", "download:B"]);
  assert.deepEqual(saved, [["A", 100], ["B", 200]]);
});

test("苏诺之音文生音乐在 B 版改名失败前保存原曲检查点，重开后只下载原 WAV", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  let scenario = "text-rename-partial";
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", scenario) })
    : route.abort());
  const traces = [], rowCheckpoints = [];
  let checkpointBeforeSecondRename;
  const observe = page => page.on("console", message => {
    if (!message.text().startsWith("fixture:")) return;
    const trace = JSON.parse(message.text().slice(8));
    traces.push(trace);
    if (trace === "rename-menu-unavailable:B") checkpointBeforeSecondRename = rowCheckpoints.at(-1);
  });
  const page = await context.newPage();
  observe(page);
  const requestId = randomUUID();
  const input = {
    requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom", creationMode: "text",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", inspiration: "五音助眠",
    lyrics: "", instrumental: true,
  };
  const time = { control: 1200, generation: 2000, lyricPreflight: 80, prepare: 1600, downloadStart: 750, poll: 25 };
  const charges = [];
  const hooks = {
    guard: () => {}, step: () => {}, validateAudio: () => {},
    beforeCharge: kind => charges.push(kind),
    identify: (ids, rows) => {
      assert.deepEqual(ids, [requestId + ":A", requestId + ":B"]);
      rowCheckpoints.push(rows);
    },
    approveCover: () => assert.fail("This test does not request cover credits"),
    generateCover: () => {},
    saveWave: () => assert.fail("Generation phase cannot download WAVs"),
  };
  await assert.rejects(() => runSunoCnBrowser(page, input, hooks, { ...time, prepareOnly: true }),
    { message: "SUNO_CN_RENAME_MENU_UNAVAILABLE" });
  assert.deepEqual(charges, ["generation"]);
  assert.deepEqual(traces, ["text-mode", "text-create", "rename:A:窗边的灯", "rename-menu-unavailable:B"]);
  assert.equal(rowCheckpoints[0], undefined);
  const resumeRows = rowCheckpoints.at(-1);
  assert.deepEqual(resumeRows, [
    { title: input.title, createdAt: "2026-01-02 03:04:05" },
    { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
  ]);
  assert.deepEqual(checkpointBeforeSecondRename, resumeRows);

  await page.close();
  scenario = "text-rename-resume";
  const resumed = await context.newPage();
  observe(resumed);
  const saved = [];
  await runSunoCnBrowser(resumed, input, {
    ...hooks,
    beforeGeneration: () => assert.fail("Recovery must not start another generation"),
    beforeCharge: () => assert.fail("Recovery must not charge generation credits"),
    identify: () => assert.fail("Recovery must use the saved original pair"),
    saveWave: async (version, id, file, title) => {
      const bytes = await fs.readFile(await file.path());
      saved.push({ version, id, title, sample: bytes.readInt16LE(44) });
    },
  }, { ...time, resumeRows });
  assert.deepEqual(traces.slice(4), ["download:A", "download:B"]);
  assert.deepEqual(saved, [
    { version: "A", id: requestId + ":A", title: input.title, sample: 100 },
    { version: "B", id: requestId + ":B", title: input.alternateTitle, sample: 200 },
  ]);
});


test("Suno downloads from the live pair when the title and timestamp cannot identify either row after reopening", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  let documents = 0;
  await context.route("**/*", route => {
    if (route.request().url() !== sunoCnOrigin + "/home/") return route.abort();
    documents++;
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "text-rename-partial") });
  });
  const page = await context.newPage();
  const title = "Spring Water Meditation", requestId = randomUUID();
  const saved = [], charged = [];
  await runSunoCnBrowser(page, { requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    creationMode: "text", title, alternateTitle: title, inspiration: "五音助眠", style: "五音助眠", lyrics: "", instrumental: true }, {
    guard: () => {}, step: () => {}, validateAudio: () => {}, beforeCharge: kind => charged.push(kind),
    identify: (_ids, rows) => assert.equal(rows, undefined),
    saveWave: async (version, id, file) => saved.push([version, id, (await fs.readFile(await file.path())).readInt16LE(44)]),
    approveCover: () => assert.fail("Unexpected cover request"), generateCover: () => assert.fail("Unexpected cover work"),
  }, { prepareOnly: true, downloadPinnedRowsIfNeeded: true, control: 1200, generation: 2000, lyricPreflight: 80,
    prepare: 1600, downloadStart: 750, poll: 25 });
  assert.equal(documents, 1);
  assert.deepEqual(charged, ["generation"]);
  assert.deepEqual(saved, [["A", requestId + ":A", 100], ["B", requestId + ":B", 200]]);
});

for (const scenario of ["recovers", "exhausts", "identity changes"]) {
  test(`苏诺之音原 WAV 菜单重试 ${scenario}`, { timeout: 15_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    let documents = 0;
    await context.route("**/*", route => {
      if (route.request().url() !== sunoCnOrigin + "/home/") return route.abort();
      documents++;
      const missing = scenario === "recovers"
        ? (documents < 4 ? "B" : null)
        : scenario === "exhausts" ? (documents < 3 ? "A" : "B")
        : (documents === 1 ? "B" : null);
      const body = html.replace("SCENARIO", "default").replace("</script>", `
        const first = song("A", firstTitle);
        const second = song("B", originalTitle, createdAt);
        list.replaceChildren(${documents === 1
          ? "first, second"
          : 'song("other", originalTitle, "2026-01-02 01:00:00"), second, first'});
        const openExport = byId("export").onmouseenter;
        byId("export").onmouseenter = event => {
          openExport(event);
          const id = rowKeys.get(activeSong);
          log("menu:" + id);
          byId("wave-request").textContent = id === ${JSON.stringify(missing)}
            ? "下载原始音频" : "下载WAV音频";
        };
      </script>`);
      return route.fulfill({ contentType: "text/html; charset=utf-8", body });
    });
    const page = await context.newPage();
    const trace = [], steps = [], saved = [], covers = [];
    page.on("console", message => {
      if (message.text().startsWith("fixture:")) trace.push(JSON.parse(message.text().slice(8)));
    });
    const requestId = randomUUID();
    const input = {
      requestId, accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "窗边的灯", alternateTitle: "灯外的雨", lyrics: "", style: "五音助眠", instrumental: true,
    };
    const run = runSunoCnBrowser(page, input, {
      guard: () => {}, step: step => steps.push(step), validateAudio: () => {},
      beforeGeneration: () => assert.fail("Recovery started another generation"),
      beforeCharge: () => assert.fail("Recovery consumed generation credits"),
      identify: () => assert.fail("Recovery lost the original receipt"),
      audioProgress: async (phase, version) => {
        if (scenario === "identity changes" && documents === 2 && phase === "preparing" && version === "B") {
          await page.locator(".song-meta").filter({ hasText: "2026-01-02 03:04:05" }).evaluate(meta => {
            meta.textContent = "2026-01-02 05:00:00";
          });
        }
      },
      approveCover: () => assert.fail("Recovery requested cover credits"),
      generateCover: async (version, id, title) => covers.push({ version, id, title }),
      saveWave: async (version, id, file, title) => {
        const bytes = await fs.readFile(await file.path());
        saved.push({ version, id, title, sample: bytes.readInt16LE(44) });
      },
    }, {
      control: 750, prepare: 1600, downloadStart: 700, poll: 25,
      resumeRows: [
        { providerId: "A", title: input.title },
        { title: "Spring Water Meditation", createdAt: "2026-01-02 03:04:05" },
      ],
    });
    const first = { version: "A", id: requestId + ":A", title: input.title };
    const second = { version: "B", id: requestId + ":B", title: input.alternateTitle };
    if (scenario === "recovers") {
      await run;
      assert.deepEqual(trace, ["menu:A", "download:A", "menu:B", "menu:B", "menu:B", "menu:B", "download:B"]);
      assert.deepEqual(saved, [{ ...first, sample: 100 }, { ...second, sample: 200 }]);
      assert.deepEqual(covers, [first, second]);
    } else if (scenario === "identity changes") {
      await assert.rejects(run, { message: "SUNO_CN_RESULT_UNCLEAR" });
      assert.deepEqual(saved, [{ ...first, sample: 100 }]);
      assert.deepEqual(trace, ["menu:A", "download:A", "menu:B"]);
      assert.deepEqual(covers, []);
    } else {
      await assert.rejects(run, { message: "SUNO_CN_WAV_MENU_UNAVAILABLE" });
      assert.deepEqual(saved, [{ ...first, sample: 100 }]);
      assert.deepEqual(trace, ["menu:A", "menu:A", "menu:A", "download:A", "menu:B", "menu:B"]);
      assert.deepEqual(covers, []);
    }
    const expectedLoads = scenario === "identity changes" ? 2 : 4;
    assert.equal(documents, expectedLoads);
    assert.equal(steps.filter(step => step === "opening").length, expectedLoads);
  });
}

for (const scenario of ["显示时长", "新版时间节点", "同名同秒"]) {
  test(`苏诺之音按创作时间续取原 WAV ${scenario}`, { timeout: 12_000 }, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    const createdAt = "2026-12-05 16:02:29";
    const body = html.replace("SCENARIO", "default").replace("</script>", `
      const variant = ${JSON.stringify(scenario)};
      const originals = [['B','戏中醉不归','03:57'],['A','油彩印成章','04:12']].map(([id,title,duration]) => {
        const row = song(id,title,${JSON.stringify(createdAt)} + ' · ' + duration);
        if (variant === '新版时间节点') {
          const content = row.querySelector('.song-meta');
          content.className = 'song-content';
          const time = document.createElement('time');
          time.textContent = content.textContent;
          content.replaceChildren(time);
        }
        return row;
      });
      const other = song('B','油彩印成章', variant === '同名同秒' ? ${JSON.stringify(createdAt)} + ' · 04:45' : '2026-12-05 15:58:49 · 04:12');
      if (variant === '同名同秒') other.querySelector('.icon-more').remove();
      list.replaceChildren(other,...originals);
    </script>`);
    await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
    const page = await context.newPage();
    const saved = [];
    const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "油彩印成章", alternateTitle: "戏中醉不归", style: "国风戏腔", lyrics: "", instrumental: true };
    const run = runSunoCnBrowser(page, input, {
      guard: () => {}, step: () => {}, validateAudio: () => {},
      beforeGeneration: () => assert.fail("Recovery must not start another generation"),
      beforeCharge: () => assert.fail("Recovery must not charge generation credits"),
      identify: () => assert.fail("Recovery must use the saved original pair"),
      approveCover: () => assert.fail("Recovery does not request cover credits"), generateCover: () => {},
      saveWave: async (version, _id, file) => saved.push([version, (await fs.readFile(await file.path())).readInt16LE(44)]),
    }, { control: 1200, prepare: 1800, downloadStart: 700, poll: 25,
      resumeRows: [{ title: input.title, createdAt }, { title: input.alternateTitle, createdAt: `${createdAt} · 03:57` }] });
    if (scenario === "同名同秒") {
      await assert.rejects(run, { message: "SUNO_CN_WAV_RECOVERY_MATCH_COUNT_A_2" });
      assert.deepEqual(saved, []);
    } else {
      await run;
      assert.deepEqual(saved, [["A", 100], ["B", 200]]);
    }
  });
}

test("苏诺之音续取拒绝将同一条官网作品用于 A、B 两版", { timeout: 10_000 }, async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const createdAt = "2026-01-02 03:04:05";
  const body = html.replace("SCENARIO", "default").replace("</script>", `
    const original = song("A", "窗边的灯", ${JSON.stringify(createdAt)});
    original.dataset.id = "fixture-a";
    list.replaceChildren(original);
  </script>`);
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body })
    : route.abort());
  const page = await context.newPage();
  const downloads = [];
  const input = {
    requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    title: "窗边的灯", alternateTitle: "灯外的雨", style: "五音助眠", lyrics: "", instrumental: true,
  };
  await assert.rejects(() => runSunoCnBrowser(page, input, {
    guard: () => {}, step: () => {}, validateAudio: () => {},
    beforeGeneration: () => assert.fail("Recovery must not start another generation"),
    beforeCharge: () => assert.fail("Recovery must not charge generation credits"),
    identify: () => assert.fail("Recovery must use the saved original pair"),
    approveCover: () => assert.fail("Recovery does not request cover credits"),
    generateCover: () => {},
    saveWave: version => { downloads.push(version); },
  }, {
    control: 1800, prepare: 1700, downloadStart: 800, poll: 25,
    resumeRows: [{ providerId: "fixture-a", title: "原 A 版", createdAt }, { title: input.title, createdAt }],
  }), { message: "SUNO_CN_WAV_RECOVERY_PAIR_CONFLICT" });
  assert.deepEqual(downloads, []);
});

test("苏诺之音收到歌词原稿后沿用平台校验稿确认", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html.replace("SCENARIO", "structured-lyrics") })
    : route.abort());
  const page = await context.newPage();
  const traces = [], charges = [], receipts = [];
  page.on("console", message => {
    if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
  });
  const lyrics = " \r\n[Verse 1 | 慢板 | 中阮]\r\n慢一点~‿∧\r\n\r\n[Interlude · 过门]\r\n（收声）\r\n";
  const input = puleStartSchema.parse({
    requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(),
    mode: "custom", title: "窗边的灯", instrumental: false, style: "国风慢板", lyrics,
  });
  await runSunoCnBrowser(page, input, {
    guard: () => {}, step: () => {}, beforeCharge: kind => charges.push(kind),
    identify: (_ids, rows) => receipts.push(rows.map(row => row.providerId)),
    approveCover: () => assert.fail("The submission phase does not request a cover"),
    saveWave: () => assert.fail("The submission phase does not download a WAV"),
  }, { prepareOnly: true, control: 2200, existingGeneration: 700, generation: 2600, lyricPreflight: 550, poll: 25 });
  assert.equal(traces[0].lyrics, lyrics.replaceAll("\r\n", "\n"));
  assert.ok(traces.includes("lyrics-confirm:checked"));
  assert.ok(!traces.includes("lyrics-confirm:original"));
  assert.deepEqual(charges, ["generation"]);
  assert.ok(receipts.length);
  for (const pair of receipts) assert.deepEqual(pair, ["A", "B"]);
});

test("苏诺原 WAV 关闭挡住下载菜单的限时免费大礼包并继续下载原作品", async t => {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  const body = html.replace("SCENARIO", "default").replace("</script>", `
    let offered = false;
    byId('create').onclick = () => {
      log('generated');
      const title = byId('title').value;
      list.prepend(song('A', title, createdAt), song('B', title, createdAt));
    };
    document.addEventListener('click', event => {
      if (offered || !event.target.closest('.icon-more')) return;
      offered = true;
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2200;background:#0008;display:grid;place-items:center';
      overlay.innerHTML = '<section><h2>🎁 限时免费大礼包</h2><button aria-label="关闭此对话框">×</button><button>0 元领取大礼包</button></section>';
      overlay.querySelector('[aria-label]').onclick = () => { log('gift-closed'); popup.hidden = true; overlay.remove(); };
      overlay.querySelector('button:last-child').onclick = () => log('gift-claimed');
      document.body.append(overlay);
    });
  </script>`);
  await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
    ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
  const page = await context.newPage();
  const traces = [], saved = [];
  page.on("console", message => {
    if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
  });
  await runSunoCnBrowser(page, {
    requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
    title: "窗边的灯", instrumental: true, style: "安静", lyrics: "",
  }, {
    guard: () => {}, step: () => {}, beforeCharge: () => {}, identify: (_ids, rows) => assert.equal(rows, undefined),
    approveCover: () => assert.fail("Unexpected cover approval"), generateCover: () => {},
    saveWave: async (version, _id, file) => saved.push([version, (await fs.readFile(await file.path())).readInt16LE(44)]),
  }, { prepareOnly: true, downloadPinnedRowsIfNeeded: true, control: 1100, generation: 2000, lyricPreflight: 80, prepare: 1800, poll: 20 });
  assert.deepEqual(saved, [["A", 100], ["B", 200]]);
  assert.equal(traces.filter(event => event === "gift-closed").length, 1);
  assert.equal(traces.includes("gift-claimed"), false);
  assert.equal(traces.filter(event => event === "generated").length, 1);
});

for (const scenario of ["open", "late-redraw", "late-login", "consent", "duplicate"]) {
  test(`苏诺新客注册礼仅点唯一关闭并回到原表单 ${scenario}`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext();
    const body = html.replace("SCENARIO", "default").replace("</script>", `
      const offer = document.createElement("div");
      offer.setAttribute("role", "dialog");
      offer.setAttribute("aria-modal", "true");
      offer.setAttribute("aria-label", "新客注册礼");
      offer.style.cssText = "position:fixed;inset:0;z-index:2250;background:#0008;display:grid;place-items:center";
      offer.innerHTML = '<span role="heading">新客注册礼</span><button aria-label="关闭此对话框"></button><button>登录领取</button>';
      if ("${scenario}" === "consent") offer.insertAdjacentHTML("beforeend", '<label><input type="checkbox">阅读并同意用户协议</label>');
      if ("${scenario}" === "duplicate") offer.insertAdjacentHTML("beforeend", '<button aria-label="关闭此对话框"></button>');
      offer.addEventListener("click", event => {
        if (event.target.getAttribute("aria-label") === "关闭此对话框") { log("promo-closed"); offer.remove(); }
        else log("wrong-target");
      });
      if ("${scenario}" === "late-redraw") {
        byId("custom").addEventListener("click", () => {
          setTimeout(() => document.body.append(offer), 20);
          setTimeout(() => { offer.innerHTML = offer.innerHTML; log("redrawn"); }, 45);
        });
      } else if ("${scenario}" === "late-login") {
        document.body.insertAdjacentHTML("beforeend", '<button>登录</button>');
        setTimeout(() => document.body.append(offer), 100);
      } else document.body.append(offer);
    </script>`);
    await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort());
    const page = await context.newPage();
    const traces = [], charges = [];
    page.on("console", message => {
      if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
    });
    const run = runSunoCnBrowser(page, {
      requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "隔离表单", instrumental: true, style: "安静", lyrics: "",
    }, {
      guard: () => {}, step: () => {}, beforeGeneration: () => { throw Error("FORM_REACHED"); },
      beforeCharge: kind => charges.push(kind),
    }, { prepareOnly: true, control: 1800, poll: 25 });
    const allowed = scenario === "open" || scenario === "late-redraw";
    const requiresLogin = scenario === "late-login";
    const expected = requiresLogin ? /SUNO_CN_LOGIN_REQUIRED/u : allowed ? /FORM_REACHED/u : /SUNO_CN_CONTROL_/u;
    await assert.rejects(run, expected);
    assert.equal(traces.filter(e => e === "promo-closed").length, allowed || requiresLogin ? 1 : 0);
    if (scenario === "late-redraw") assert.ok(traces.includes("redrawn"));
    assert.equal(traces.includes("wrong-target"), false);
    assert.deepEqual(charges, []);
  });
}

for (const when of ["open", "generating"]) {
  test(`苏诺之音关闭活动优惠券 ${when}`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext();
    const body = html.replace("SCENARIO", "default").replace("</script>", `
      function offerVoucher() {
        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;inset:0;z-index:2156;background:#0008;display:grid;place-items:center";
        overlay.innerHTML = '<div role="dialog" aria-modal="true" aria-label="限时权益优惠券"><header><span role="heading" aria-level="2">限时权益优惠券</span><button aria-label="关闭此对话框">×</button></header><button>立即免费领取</button></div>';
        overlay.querySelector("header button").onclick = () => { log("voucher-closed"); overlay.remove(); };
        overlay.querySelector("div > button").onclick = () => log("voucher-claimed");
        document.body.append(overlay);
      }
      if (${JSON.stringify(when)} === "open") offerVoucher();
      else byId("create").addEventListener("click", () => setTimeout(offerVoucher, 50));
    </script>`);
    await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body })
      : route.abort());
    const page = await context.newPage();
    const traces = [], charges = [], receipts = [];
    page.on("console", message => {
      if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8)));
    });
    await runSunoCnBrowser(page, {
      requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "窗边的灯", instrumental: true, style: "安静", lyrics: "",
    }, {
      guard: () => {}, step: () => {}, beforeCharge: kind => charges.push(kind),
      identify: (_ids, rows) => receipts.push(rows.map(row => row.providerId)),
      approveCover: () => assert.fail("preparing the receipt must not request a cover"),
      saveWave: () => assert.fail("preparing the receipt must not download a WAV"),
    }, { prepareOnly: true, control: 1500, generation: 2000, lyricPreflight: 100, poll: 25 });
    assert.equal(traces.filter(event => event === "voucher-closed").length, 1);
    assert.equal(traces.includes("voucher-claimed"), false);
    assert.deepEqual(charges, ["generation"]);
    assert.deepEqual(receipts.at(-1), ["A", "B"]);
  });
}

for (const scenario of ["clears", "times out", "stops", "ignores a song title"]) {
  test(`苏诺之音 existing generation ${scenario}`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const nestedTitle = scenario === "ignores a song title";
    const body = nestedTitle
      ? html.replace('list.append(song("old", "旧歌"));', `{
          const row = song("old", "");
          row.querySelector(".song-title").innerHTML = "<span>正在生成</span>";
          list.append(row);
        }`)
      : html;
    await context.route("**/*", route => route.request().url() === sunoCnOrigin + "/home/"
      ? route.fulfill({ contentType: "text/html", body: body.replace("SCENARIO", nestedTitle ? "default" : "already-pending") })
      : route.abort());
    const steps = [], charges = [], receipts = [];
    const stop = new AbortController();
    const run = runSunoCnBrowser(page, {
      requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom",
      title: "窗边的灯", instrumental: true, style: "安静", lyrics: "",
    }, {
      guard: () => stop.signal.throwIfAborted(),
      step: async step => {
        steps.push(step);
        if (step !== "waiting_existing_generation") return;
        if (scenario === "stops") stop.abort(Error("STOP_REQUESTED"));
        if (scenario === "clears") await page.evaluate(() => {
          const list = document.querySelector(".create-list-scroll");
          setTimeout(() => {
            const prior = list.querySelector(".song-item").cloneNode(true);
            prior.dataset.id = "previous-generation";
            list.firstElementChild.replaceWith(prior);
          }, 120);
        });
      },
      beforeCharge: kind => charges.push(kind),
      identify: (_ids, rows) => receipts.push(rows.map(row => row.providerId)),
      approveCover: () => assert.fail("preparing the receipt must not request a cover"),
      saveWave: () => assert.fail("preparing the receipt must not download a WAV"),
    }, { prepareOnly: true, control: 2000, existingGeneration: 700, generation: 2000, lyricPreflight: 100, poll: 25 });

    if (scenario === "times out" || scenario === "stops") {
      await assert.rejects(run, { message: scenario === "stops" ? "STOP_REQUESTED" : "SUNO_CN_EXISTING_GENERATION" });
      assert.deepEqual(charges, []);
      assert.deepEqual(receipts, []);
    } else {
      await run;
      assert.deepEqual(charges, ["generation"]);
      assert.deepEqual(receipts.at(-1), ["A", "B"]);
    }
    assert.equal(steps.filter(step => step === "waiting_existing_generation").length, nestedTitle ? 0 : 1);
  });
}

for (const scenario of ["vocal", "instrumental", "current-ui", "latest-ui", "latest-ui-menu-scroll", "latest-ui-site-menu-preopened", "latest-ui-site-menu-second-preopened", "latest-ui-site-menu-rerender", "latest-ui-site-menu-accessible-label", "latest-ui-site-menu-nested-mega", "latest-ui-site-menu-aria-lag", "latest-ui-site-menu-with-legacy-list", "latest-ui-wav-timeout", "latest-ui-wav-timeout-b", "latest-ui-wav-exhausted", "create-label-vocal", "create-label-instrumental",
  "create-label-native-download", "create-label-three", "long-cover-prompt", "cover-rejection", "wav-label-variant", "wav-menu-missing", "wav-menu-retry-b",
  "wav-menu-independent-budget", "wav-menu-replaced-b", "wav-menu-stop-b", "wav-prepare-timeout",
  "wav-prepare-rejected", "wav-download-not-started", "unchanged", "signed-out", "account-origin", "login-hydration", "layout-overflow", "generation-repaint", "already-pending",
  "submit-blocked", "vocal-conflict", "insufficient-credits"]) {
  test(`苏诺之音 ${scenario} uses scoped controls and archives only the confirmed pair`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const context = await browser.newContext({ acceptDownloads: true });
    const temp = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-cn-"));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(root)), temp);
      await fs.rm(root, { recursive: true, force: true });
    });
    const archiveRoot = path.join(root, "归档");
    await fs.mkdir(archiveRoot);
    const page = await context.newPage();
    const navigations = [], traces = [];
    const invite = new URL(platformPageUrls.suno_cn);
    const creation = sunoCnOrigin + "/home/#/create?from=invite&invite_id=11619989&model=suno";
    await context.route("**/*", async route => {
      const url = route.request().url();
      if (scenario === "vocal" && url === invite.origin + "/home/") {
        await route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(creation)})</script>` });
      } else if (route.request().resourceType() === "document" && [invite.origin, sunoCnOrigin].some(origin => url === origin + "/home/")) {
        const state = scenario === "account-origin" && url.startsWith(invite.origin + "/") ? "signed-out" : scenario;
        await route.fulfill({ contentType: "text/html", body: html.replace("SCENARIO", state) });
      } else await route.abort();
    });
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
    context.on("console", message => { if (message.text().startsWith("fixture:")) traces.push(JSON.parse(message.text().slice(8))); });
    page.on("pageerror", error => { traces.push(error.message); });

    const cover = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#222244" } }).png().toBuffer();
    const coverPrompts = [];
    const coverProfiles = [];
    const selectedCover = scenario === "cover-rejection" ? {
      profileId: randomUUID(), expectedRevision: 1, providerId: "zhipu_image", modelId: "glm-image",
    } : undefined;
    const miguArchive = scenario === "cover-rejection" ? {
      A: ["咪咕音乐", "账号", "民谣", "甲名称"], B: ["咪咕音乐", "账号", "民谣", "乙名称"],
    } : undefined;
    const instrumental = scenario === "instrumental" || scenario === "create-label-instrumental" || scenario === "latest-ui-site-menu-preopened";
    let pageRuns = 0, stopRequested = false;
    const jobs = createPuleBrowserJobs({
      root, provider: "suno_cn", captureWorkspace: () => () => {}, chooseAudio: async () => null,
      scope: async (_accountId, _artistId, _publication, coverImage) => ({ accountName: "账号", gender: "female", timbre: "小川",
        timbreWeight: 0, styleWeight: 63.4, songType: instrumental ? "instrumental" : "vocal",
        archiveRoot, archiveFolderNames: { A: "账号_甲_引擎", B: "账号_乙_引擎" }, singers: { A: "甲", B: "乙" },
        archiveFolderParts: miguArchive,
        coverProfile: coverImage ? { profileId: coverImage.profileId, expectedRevision: coverImage.expectedRevision, modelId: coverImage.modelId }
          : { profileId: randomUUID(), expectedRevision: 1 } }),
      coverScope: async (folders, choice) => {
        assert.equal(folders, undefined);
        const { expectedRevision, ...image } = selectedCover;
        assert.deepEqual(choice, image);
        return { archiveRoot, coverProfile: { profileId: image.profileId, expectedRevision: expectedRevision + 1, modelId: image.modelId } };
      },
      credentials: { apiCredentialStatus: async () => ({ configured: true }),
        generatePlanCover: async (profile, prompt, before) => {
          await before();
          coverProfiles.push(profile);
          coverPrompts.push(prompt);
          if (scenario === "cover-rejection" && coverPrompts.length === 1) throw Error("IMAGE_HTTP_400", { cause: "1301" });
          if (Array.from(prompt).length > 256 || Buffer.byteLength(prompt) > 900) throw Error("IMAGE_HTTP_400");
          return cover;
        } },
      withPage: async (_id, _signal, run) => { pageRuns++; await run(page); },
      run: (page, input, hooks) => runSunoCnBrowser(page, input, {
        ...hooks,
        guard: () => {
          if (scenario === "wav-menu-stop-b" && traces.includes("menu:B:1") && !stopRequested) {
            stopRequested = true;
            jobs.stop({ id: jobs.status()[0].id });
          }
          return hooks.guard();
        },
        beforeCharge: async (...args) => {
          await hooks.beforeCharge(...args);
          if (scenario === "submit-blocked") await page.locator(".suno-custom-create-action").evaluate(button => { button.disabled = true; });
        },
      }, { control: scenario === "latest-ui-site-menu-with-legacy-list" ? 900
        : scenario.startsWith("wav-menu-") || scenario === "latest-ui-site-menu-rerender" ? 1200 : 2000, existingGeneration: 600, generation: 2200, lyricPreflight: 150,
        prepare: scenario.startsWith("latest-ui-wav-") ? 650 : 15 * 60_000,
        download: 3600, downloadStart: 550, menuOpen: 20, prepareRetryDelays: [140, 170, 210], poll: 30 }),
    });
    const title = scenario === "unchanged" ? "旧歌" : "窗边的灯";
    const lyrics = scenario === "long-cover-prompt" ? "[Verse]\n我在窗边等你\n" + "雨滴落在窗台上\n".repeat(93) : "我在窗边等你";
    const style = scenario === "long-cover-prompt" ? "怀旧慢板，老电影的褪色光影".repeat(40) : "怀旧慢板";
    const input = { requestId: randomUUID(), accountId: randomUUID(), artistId: randomUUID(), mode: "custom", title,
      alternateTitle: "灯外的雨", lyrics: instrumental ? "" : lyrics, style, instrumental,
      ...(selectedCover && { coverImage: selectedCover }),
      ...(miguArchive && { publication: { platform: "migu", accountId: randomUUID(), templateId: randomUUID() } }) };
    await jobs.start(input);
    const wavRecovery = /^(?:latest-ui-wav-|wav-(?:menu|prepare)-)/u.test(scenario);
    const statusPolls = wavRecovery ? 450 : 160;
    for (let attempt = 0; attempt < statusPolls && jobs.status()[0]?.status === "running"; attempt++) await delay(40);
    const job = jobs.status()[0];
    if (scenario === "account-origin" || scenario === "login-hydration") assert.equal(job.status, "completed", job.code);
    assert.equal(navigations[0], creation);
    if (scenario.startsWith("wav-menu-")) {
      const expectedLoads = ["wav-menu-missing", "wav-menu-retry-b"].includes(scenario) ? 4
        : scenario === "wav-menu-independent-budget" ? 2 : 1;
      assert.deepEqual(navigations, Array(expectedLoads).fill(creation), `${job.code ?? ""} ${JSON.stringify(traces)}`);
    }
    if (["latest-ui-wav-timeout", "latest-ui-wav-timeout-b"].includes(scenario))
      assert.deepEqual(navigations, [creation, creation]);
    if (scenario === "latest-ui-wav-exhausted") assert.deepEqual(navigations, Array(4).fill(creation));
    if (scenario === "signed-out" || scenario === "already-pending") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, scenario === "signed-out" ? "SUNO_CN_LOGIN_REQUIRED" : "SUNO_CN_EXISTING_GENERATION");
      assert.equal(job.chargeAttempts, undefined);
      assert.deepEqual(traces, []);
      return;
    }
    if (scenario === "submit-blocked") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_SUBMIT_UNCONFIRMED");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(traces, []);
      assert.deepEqual(job.files, []);
      return;
    }
    if (scenario === "create-label-three") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, "SUNO_CN_SUBMIT_UNAVAILABLE");
      assert.equal(job.chargeAttempts, undefined);
      assert.deepEqual(traces, []);
      return;
    }
    if (scenario === "vocal-conflict" || scenario === "insufficient-credits") {
      assert.equal(job.status, "failed");
      assert.equal(job.code, scenario === "vocal-conflict" ? "SUNO_CN_VOCAL_STYLE_CONFLICT" : "SUNO_CN_INSUFFICIENT_CREDITS");
      assert.deepEqual(traces, ["preflight"]);
      assert.deepEqual(job.files, []);
      return;
    }
    if (scenario === "layout-overflow")
      assert.equal(await page.locator(".main-shell").getAttribute("data-scroll-after-mode"), "0,0");
    if (scenario.startsWith("create-label-")) assert.equal(job.status, "completed", job.code);
    assert.deepEqual(traces[0], { title, lyrics: input.lyrics, style: cleanPuleGeneratedText(input.style), instrumental,
      voice: instrumental ? "随机" : "女声", timbre: instrumental ? "" : "小川", weights: instrumental ? [25, 50] : [0, 63] });
    if (scenario === "unchanged") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_FIRST_TITLE_UNCHANGED");
      assert.equal(job.files.length, 0);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "wav-menu-missing") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_WAV_MENU_UNAVAILABLE");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(job.songIds, [input.requestId + ":A", input.requestId + ":B"]);
      assert.deepEqual(traces.slice(1), ["menu:A:1", "menu:A:2", "menu:A:3", "menu:A:4"]);
      assert.equal(job.files.length, 0);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "latest-ui-wav-exhausted") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_WAV_PREPARATION_STALLED_A");
      assert.deepEqual(job.files, []);
      assert.deepEqual(traces.slice(1), ["prepare:A:1", "prepare:A:2", "prepare:A:3", "prepare:A:4"]);
      return;
    }
    if (scenario === "wav-menu-replaced-b" || scenario === "wav-menu-stop-b") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, scenario === "wav-menu-replaced-b" ? "SUNO_CN_RESULT_UNCLEAR" : "PULE_STOPPED");
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.deepEqual(job.songIds, [input.requestId + ":A", input.requestId + ":B"]);
      assert.deepEqual(job.files.map(file => file.version), ["A"]);
      assert.deepEqual(traces.slice(1), ["menu:A:1", "download:A", "rename:B:灯外的雨", "menu:B:1"]);
      assert.equal(coverPrompts.length, 0);
      return;
    }
    if (scenario === "wav-prepare-rejected") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "SUNO_CN_WAV_CONVERSION_RETRIES_EXHAUSTED_A");
      assert.deepEqual(traces.slice(1), ["prepare:A:1", "prepare:A:2", "prepare:A:3", "prepare:A:4"]);
      assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
      assert.equal(job.files.length, 0);
      return;
    }
    if (scenario === "cover-rejection") {
      assert.equal(job.status, "needs_review");
      assert.equal(job.code, "PULE_COVER_HTTP_400");
      assert.equal(job.coverErrorCode, "1301");
      assert.deepEqual(job.files.map(file => file.version), ["A", "B"]);
      assert.deepEqual(job.files.map(file => path.dirname(file.path)), [
        path.join(archiveRoot, ...miguArchive.A), path.join(archiveRoot, ...miguArchive.B),
      ]);
      assert.deepEqual(job.coverAttempts, ["A"]);
      assert.deepEqual(job.coverImage, { providerId: "zhipu_image", modelId: "glm-image" });
      await jobs.retryCovers({ id: job.id });
      for (let attempt = 0; attempt < 100 && jobs.status()[0].status === "running"; attempt++) await delay(20);
      const retried = jobs.history()[0];
      assert.equal(retried.status, "completed", retried.code);
      assert.equal(pageRuns, 1);
      assert.deepEqual(coverPrompts, [coverPrompts[0], coverPrompts[0]]);
      assert.deepEqual(coverProfiles.map(profile => [profile.profileId, profile.expectedRevision, profile.modelId]),
        [1, 2].map(revision => [selectedCover.profileId, revision, selectedCover.modelId]));
      assert.ok(retried.files.every(file => file.cover?.path === file.path.replace(/\.wav$/u, ".png")));
      assert.deepEqual(await fs.readFile(retried.files[1].cover.path), await fs.readFile(retried.files[0].cover.path));
      return;
    }
    assert.equal(job.status, "completed", `${job.code ?? ""} ${JSON.stringify(traces)}`);
    if (scenario === "latest-ui-site-menu-with-legacy-list") assert.deepEqual(navigations, [creation]);
    assert.deepEqual(job.chargeAttempts, [{ kind: "generation" }]);
    const downloadTrace = scenario === "wav-menu-retry-b"
      ? ["menu:A:1", "download:A", "menu:B:1", "menu:B:2", "menu:B:3", "menu:B:4", "download:B"]
      : scenario === "wav-menu-independent-budget"
      ? ["menu:A:1", "menu:A:2", "prepare:A:1", "menu:A:3", "prepare:A:2", "download:A", "menu:A:4", "menu:A:5", "prepare:A:3", "download:A", "menu:B:1", "prepare:B:1", "download:B"]
      : scenario === "wav-prepare-timeout"
      ? ["prepare:A:1", "prepare:A:2", "download:A", "prepare:B:1", "download:B"]
      : scenario === "latest-ui-wav-timeout"
      ? ["prepare:A:1", "prepare:A:2", "download:A", "download:B"]
      : scenario === "latest-ui-wav-timeout-b"
      ? ["download:A", "prepare:B:1", "prepare:B:2", "download:B"]
      : scenario === "wav-download-not-started" ? ["download:A", "download:A", "download:B"] : ["download:A", "download:B"];
    if (scenario === "latest-ui-menu-scroll") assert.equal(traces.filter(trace => trace === "scroll:menu").length, 1);
    const firstB = downloadTrace.findIndex(trace => /^(?:menu|prepare|download):B/u.test(trace));
    assert.deepEqual(traces.slice(1).filter(trace => trace !== "scroll:menu"), [
      ...downloadTrace.slice(0, firstB), "rename:B:灯外的雨", ...downloadTrace.slice(firstB),
    ]);
    assert.deepEqual(job.files.map(file => file.name), [title + ".wav", input.alternateTitle + ".wav"]);
    for (const [index, file] of job.files.entries()) {
      const folder = ["账号_甲_引擎", "账号_乙_引擎"][index];
      const recording = path.parse(file.path);
      assert.equal(recording.dir, path.join(archiveRoot, folder));
      assert.equal(await fs.readFile(file.lyrics.path, "utf8"), instrumental ? input.style : input.lyrics);
      assert.equal(file.cover.path, path.join(recording.dir, recording.name + ".png"));
    }
    assert.equal(coverPrompts.length, 1);
    assert.deepEqual(await fs.readFile(job.files[0].cover.path), await fs.readFile(job.files[1].cover.path));
    if (scenario === "long-cover-prompt") {
      for (const prompt of coverPrompts) assert.match(prompt, /我在窗边等你/u);
    }
  });
}

test("苏诺任务使用同一账号的持久登录会话，并各自拥有浏览器窗口", { timeout: 12_000 }, async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-task-windows-"));
  const official = sunoCnOrigin + "/home/";
  const route = context => context.route("**/*", request => request.request().url() === official
    ? request.fulfill({ contentType: "text/html", body: "<h1>本地账号网页替身</h1>" }) : request.abort());
  let accountContext;
  const sessions = new PlatformBrowserSessions(root, async profile => {
    accountContext = await chromium.launchPersistentContext(profile, headlessChromiumOptions(chromium));
    await route(accountContext);
    return accountContext;
  }, async (_provider, storageState) => {
    const browser = await launchHeadlessChromium(chromium);
    const context = await browser.newContext({ storageState });
    await route(context);
    return { context, close: () => browser.close() };
  });
  t.after(async () => {
    await sessions.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const account = { id: randomUUID(), name: "测试账号", provider: "suno_cn", dailyLimit: 1 };
  await sessions.open(account, official, () => {});
  const accountPage = accountContext.pages()[0];
  await accountPage.evaluate(() => localStorage.setItem("fixture-login", "current"));

  const scopes = [randomUUID(), randomUUID()].map(runId => ({ runId, accountId: account.id, provider: account.provider }));
  const signal = new AbortController().signal;
  const firstReady = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const first = sessions.withTaskMusicPage(scopes[0], signal, async page => {
    await page.goto(official);
    assert.equal(await page.evaluate(() => localStorage.getItem("fixture-login")), "current");
    await page.evaluate(() => {
      localStorage.setItem("fixture-login", "renewed");
      sessionStorage.setItem("fixture-page", "A");
    });
    firstReady.resolve(page);
    await finish.promise;
  });
  const windowId = async page => {
    const client = await page.context().newCDPSession(page);
    try { return (await client.send("Browser.getWindowForTarget")).windowId; }
    finally { await client.detach(); }
  };
  try {
    const pageA = await Promise.race([firstReady.promise, first.then(() => assert.fail("missing task window"))]);
    await sessions.withTaskMusicPage(scopes[1], signal, async pageB => {
      await pageB.goto(official);
      assert.equal(await pageB.evaluate(() => localStorage.getItem("fixture-login")), "renewed");
      assert.equal(await pageB.evaluate(() => sessionStorage.getItem("fixture-page")), null);
      assert.notEqual(await windowId(pageA), await windowId(pageB));
      assert.notEqual(await windowId(accountPage), await windowId(pageB));
      await sessions.closeTaskWindow(scopes[0].runId);
      assert.equal(pageA.isClosed(), true);
      assert.equal(pageB.isClosed(), false);
      assert.equal(accountPage.isClosed(), false);
    });
    await sessions.closeTaskWindow(scopes[1].runId);
  } finally {
    finish.resolve();
    await first;
  }
  await sessions.closeAccount(account.id);
  const reopened = { ...scopes[0], runId: randomUUID() };
  await sessions.withTaskMusicPage(reopened, signal, async page => {
    await page.goto(official);
    assert.equal(await page.evaluate(() => localStorage.getItem("fixture-login")), "renewed");
    await sessions.open(account, official, () => {});
    const accountTab = accountContext.pages().find(tab => tab !== page);
    assert.equal(accountTab.url(), official);
    assert.notEqual(await windowId(page), await windowId(accountTab));
  });
});

test("苏诺之音历史封面失败可复用已保存的 WAV 和歌词，补齐缺失的封面", async t => {
  for (const priorCover of [false, true]) await t.test(priorCover ? "保留已生成的 B 版封面" : "恢复两版旧记录", async t => {
    const temp = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(temp, "rainfall-suno-cover-"));
    t.after(async () => {
      assert.equal(path.dirname(await fs.realpath(root)), temp);
      await fs.rm(root, { recursive: true, force: true });
    });
    const archiveRoot = path.join(root, "归档");
    const journalRoot = path.join(root, "runtime", "suno-cn-browser-jobs");
    await fs.mkdir(journalRoot, { recursive: true });
    const wav = Buffer.alloc(48);
    wav.write("RIFF", 0);
    wav.write("WAVE", 8);
    const image = await sharp({ create: { width: 768, height: 768, channels: 3, background: "#222244" } }).png().toBuffer();
    const folders = { A: "账号_甲_引擎", B: "账号_乙_引擎" };
    const songIds = ["saved-a", "saved-b"];
    const files = await Promise.all(["窗边的灯", "灯外的雨"].map(async (title, index) => {
      const version = index ? "B" : "A";
      const parent = path.join(archiveRoot, folders[version]);
      const directory = index ? path.join(parent, title + " (2)") : parent;
      await fs.mkdir(directory, { recursive: true });
      const saved = extension => ({ path: path.join(directory, title + extension), name: title + extension });
      const file = { ...saved(".wav"), version, songId: songIds[index], lyrics: saved(".txt") };
      await Promise.all([fs.writeFile(file.path, wav), fs.writeFile(file.lyrics.path, "我在窗边等你")]);
      if (priorCover && index) {
        file.cover = saved(".png");
        await fs.writeFile(file.cover.path, image);
      }
      return file;
    }));
    const id = randomUUID();
    const chargeAttempts = [{ kind: "generation" }];
    const job = { id, accountId: randomUUID(), title: "窗边的灯", status: priorCover ? "running" : "needs_review", step: "cover",
      code: "PULE_COVER_HTTP_400", updatedAt: new Date().toISOString(), files, songIds,
      possibleCharge: "generation", chargeAttempts, coverAttempts: ["A"] };
    const journal = path.join(journalRoot, id + ".json");
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job }));
    const prompts = [];
    const jobs = createPuleBrowserJobs({ root, provider: "suno_cn", captureWorkspace: () => () => {},
      coverScope: async requestedFolders => {
        assert.deepEqual(requestedFolders, folders);
        return { archiveRoot, coverProfile: { profileId: randomUUID(), expectedRevision: 1 },
          coverResolution: 1440, singers: { A: "甲", B: "乙" } };
      },
      scope: async () => assert.fail("cover recovery must not start song generation"),
      withPage: async () => assert.fail("cover recovery must not open a Suno page"),
      credentials: { apiCredentialStatus: async () => ({ configured: true }),
        generatePlanCover: async (_profile, prompt, before) => { await before(); prompts.push(prompt); return image; } },
    });
    const outside = path.join(root, "unrelated.txt");
    await fs.writeFile(outside, "unrelated text");
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job: { ...job, files: [
      { ...files[0], lyrics: { ...files[0].lyrics, path: outside } }, files[1],
    ] } }));
    await assert.rejects(jobs.retryCovers({ id }), /PULE_COVER_SOURCE_UNAVAILABLE/u);
    assert.deepEqual(prompts, []);
    await fs.writeFile(journal, JSON.stringify({ requestHash: "legacy", job }));
    await jobs.retryCovers({ id });
    for (let attempt = 0; attempt < 100 && jobs.status()[0].status === "running"; attempt++) await delay(20);
    const result = jobs.history()[0];
    assert.equal(result.status, "completed", result.code);
    assert.equal(result.id, id);
    assert.deepEqual(result.chargeAttempts, chargeAttempts);
    assert.deepEqual(result.songIds, songIds);
    assert.equal(prompts.length, priorCover ? 0 : 1);
    if (!priorCover) assert.match(prompts[0], /窗边的灯.*我在窗边等你/u);
    for (const [index, file] of result.files.entries()) {
      assert.deepEqual(await fs.readFile(file.path), wav);
      assert.equal(await fs.readFile(file.lyrics.path, "utf8"), "我在窗边等你");
      assert.equal(file.cover.path, file.path.replace(/\.wav$/u, ".png"));
      const bytes = await fs.readFile(file.cover.path);
      if (priorCover && index) assert.deepEqual(bytes, image);
      else assert.equal((await sharp(bytes).metadata()).width, 1440);
    }
  });
});
