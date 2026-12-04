import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const { outputFiles: [bundle] } = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { Context } from './src/renderer/context';
    import { LyricsPublicationPanel } from './src/renderer/components/LyricsPublicationPanel';
    import { isRendererQueryDispatch, rendererQueryRpcKey, scheduleRendererQuery } from './src/renderer/query-scheduler';

    let work = { id: 'work', selectedAudioVariant: 'A', lyricsVersionId: 'version',
      assets: { audio_A: 'audio-a', audio_B: 'audio-b' } };
    const requests = window.requests = [];
    const confirmCalls = window.confirmCalls = [];
    let setWork;
    window.changeWork = change => setWork(work = { ...work, ...change });
    window.reply = async (index, raw, audioHash = 'same-audio-hash', alignmentConfirmed = false) => {
      requests[index].resolve({ raw, cleaned: raw, audioHash, plainHash: 'lyrics-hash',
        versionId: 'version', alignmentConfirmed, warnings: [], removed: [], versions: [], source: { kind: 'manual' } });
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    };
    const call = (method, input, options) => {
      if (method === 'work.read') return Promise.resolve(work);
      if (method === 'lyrics.confirm') {
        confirmCalls.push(input);
        return Promise.resolve({});
      }
      if (method !== 'lyrics.preview') throw Error(method);
      const load = () => new Promise(resolve => {
        requests.push({ slot: work.selectedAudioVariant, refreshSnapshot: options?.refreshSnapshot, resolve });
      });
      return isRendererQueryDispatch() ? load() : scheduleRendererQuery(
        rendererQueryRpcKey('production', method, input), load).promise;
    };
    const done = async () => {};
    function Fixture() {
      const [current, updateWork] = useState(work);
      setWork = updateWork;
      const context = { data: { mode: 'production', works: [current], revisionToken: JSON.stringify(current) },
        call, importAsset: done, notify: () => {} };
      return <Context.Provider value={context}>
        <LyricsPublicationPanel workId={current.id} beforeAction={done} onChanged={done} />
      </Context.Provider>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` },
  bundle: true, write: false,
});

async function fixture(t) {
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.abort());
  await page.clock.install();
  await page.setContent('<meta charset="utf-8"><div id="root"></div>');
  await page.addScriptTag({ content: bundle.text });
  const slots = () => page.evaluate(() => window.requests.map(request => request.slot));
  return { page, slots, raw: page.getByRole("textbox", { name: "发布歌词原稿" }),
    checked: page.getByRole("checkbox", { name: /已试听选定音频/ }),
    confirm: page.getByRole("button", { name: "保存本次匹配确认" }) };
}

test("switching to B gets its own preview while the refreshed A response is still pending", async t => {
  const { page, slots, raw, checked, confirm } = await fixture(t);
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A"]);
  await page.evaluate(() => window.reply(0, "A 初次预览", "hash-a", true));
  await expect(raw).toHaveValue("A 初次预览");
  await expect(page.getByRole("textbox", { name: "发布纯文本歌词" })).toHaveValue("A 初次预览");
  await expect(checked).not.toBeChecked();
  await checked.check();
  await page.getByRole("button", { name: "导入歌词 TXT" }).click();
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A"]);

  await page.evaluate(() => window.changeWork({ selectedAudioVariant: "B" }));
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A", "B"]);
  await expect(raw).toHaveCount(0);
  await page.evaluate(() => window.reply(2, "B 当前预览", "hash-b"));
  await expect(raw).toHaveValue("B 当前预览");
  await expect(checked).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await page.evaluate(() => window.reply(1, "A 延迟回包", "hash-a", true));
  await expect(raw).toHaveValue("B 当前预览");
  await expect(page.getByText("用户已确认匹配", { exact: true })).toHaveCount(0);

  await page.evaluate(() => window.changeWork({ assets: { audio_A: "replaced-a", audio_B: "audio-b" } }));
  await page.clock.fastForward(6100);
  assert.deepEqual(await slots(), ["A", "A", "B"]);
  await page.evaluate(() => window.changeWork({ assets: { audio_A: "replaced-a", audio_B: "replaced-b" } }));
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A", "B", "B"]);
  await page.evaluate(() => window.reply(3, "B 替换后预览", "replacement-hash"));
  await expect(raw).toHaveValue("B 替换后预览");
  assert.deepEqual(await page.evaluate(() => window.requests.map(request => request.refreshSnapshot)), [false, false, false, false]);
});

test("switching recordings drops the in-flight confirmation even if the hashes match", async t => {
  const { page, slots, raw, checked, confirm } = await fixture(t);
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A"]);
  await page.evaluate(() => window.reply(0, "同一版歌词"));
  await checked.check();
  await confirm.click();
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A"]);

  await page.evaluate(() => window.changeWork({ selectedAudioVariant: "B" }));
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A", "B"]);
  await page.evaluate(() => window.reply(2, "同一版歌词"));
  await expect(raw).toHaveValue("同一版歌词");
  await expect(checked).not.toBeChecked();
  await page.evaluate(() => window.reply(1, "同一版歌词"));
  assert.deepEqual(await page.evaluate(() => window.confirmCalls), []);
  await expect(confirm).toBeDisabled();

  await checked.check();
  await confirm.click();
  await expect.poll(slots, { timeout: 3000 }).toEqual(["A", "A", "B", "B"]);
  await page.evaluate(() => window.reply(3, "同一版歌词"));
  await expect.poll(() => page.evaluate(() => window.confirmCalls)).toEqual([
    { workId: "work", versionId: "version", plainHash: "lyrics-hash", audioHash: "same-audio-hash", confirmed: true },
  ]);
});
