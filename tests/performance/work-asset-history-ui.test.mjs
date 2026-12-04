import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const origin = "http://127.0.0.1:9081";
const browserSession = `${"1".repeat(64)}.${"2".repeat(64)}`;
const selectionError = "音频文件已变化，请重新选择。";
const { outputFiles: [bundle] } = await build({
  stdin: { loader: "tsx", resolveDir: fileURLToPath(new URL("../../", import.meta.url)), contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { connectBrowserStudio } from './src/renderer/browser-studio';
    import { Context } from './src/renderer/context';
    import Track from './src/renderer/pages/Track';

    if (location.hash && !connectBrowserStudio()) throw Error('Invalid browser fixture session');
    const assets = [
      { id: 'recording-a', label: '当前录音', kind: 'audio', sha256: 'a'.repeat(64) },
      { id: 'recording-history', label: '历史录音', kind: 'audio', sha256: 'b'.repeat(64) },
    ];
    let work = { id: 'work', artistId: 'artist', revision: 2, title: '合成作品', story: '', prompt: '',
      lyrics: '合成歌词', lyricsVersionId: 'lyrics', rights: '', ai: 'none', assets: { audio_A: assets[0].id },
      assetHistory: assets.map(asset => asset.id), lyricsConfirmation: { confirmedAt: 'initial' } };
    const data = { mode: 'production', artists: [{ id: 'artist', name: '合成歌手' }], works: [] };
    const requests = window.fixtureRequests = [];
    let holdRead = false, holdPreview = false, resolveRead, resolvePreview, finishWrite;
    window.finishWrite = success => finishWrite(success);
    window.finishRead = () => {
      holdRead = false;
      resolveRead(work);
    };
    window.finishPreview = () => {
      holdPreview = false;
      resolvePreview();
    };
    const call = async (method, input, options) => {
      if (method !== 'run.forWork' && requests.length < 12) requests.push({ method, input, options });
      switch (method) {
        case 'work.read':
          return holdRead ? new Promise(resolve => { resolveRead = resolve; }) : work;
        case 'assets.readMany': return assets.filter(asset => input.ids.includes(asset.id));
        case 'revisions.forWork': return [];
        case 'run.forWork': return null;
        case 'lyrics.preview': {
          const audioHash = assets.find(asset => asset.id === work.assets.audio_A).sha256;
          const preview = { raw: work.lyrics, cleaned: work.lyrics, audioHash,
            plainHash: 'lyric-hash', versionId: work.lyricsVersionId, removed: [], warnings: [], versions: [],
            source: { kind: 'manual' }, alignmentConfirmed: !!work.lyricsConfirmation };
          if (holdPreview) await new Promise(resolve => { resolvePreview = resolve; });
          return preview;
        }
        case 'work.save': {
          const { id, expected, ...changes } = input;
          if (id !== work.id || expected !== work.revision) throw Error('Unexpected draft revision');
          work = { ...work, ...changes, revision: work.revision + 1 };
          return work;
        }
        case 'work.selectAsset': return new Promise((resolve, reject) => {
          finishWrite = success => {
            holdRead = true;
            if (!success) return reject(Error(${JSON.stringify(selectionError)}));
            holdPreview = true;
            work = { ...work, assets: { ...work.assets, audio_A: input.assetId }, lyricsConfirmation: null };
            resolve(work);
          };
        });
        default: throw Error('Unexpected RPC: ' + method);
      }
    };
    const importAsset = async (role, workId) => {
      requests.push({ method: 'importAsset', input: { role, workId } });
      work = { ...work, lyrics: '导入后的歌词', lyricsVersionId: 'imported-lyrics', revision: work.revision + 1 };
    };
    function Fixture() {
      const [message, notify] = useState('');
      return <Context.Provider value={{ data, call, notify, importAsset }}>
        <Track id="work" />
        {message && <div role="alert">{message}</div>}
      </Context.Provider>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` },
  bundle: true, write: false,
});

const scopedRead = { method: "work.read", input: { id: "work" }, options: { refreshSnapshot: false } };
const scopedPreview = { method: "lyrics.preview", input: { workId: "work" }, options: { refreshSnapshot: false } };
const selectRecording = assetId => ({ method: "work.selectAsset", input: { workId: "work", assetId, role: "audio_A" },
  options: { refreshSnapshot: false } });

for (const surface of ["browser", "desktop"]) {
  test(`${surface} Track re-reads only its work after selecting or failing to select a historical recording`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().url() === origin + "/"
      ? route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div>' })
      : route.abort());
    await page.goto(origin + "/" + (surface === "browser" ? `#${browserSession}` : ""));
    await page.addScriptTag({ content: bundle.text });

    const selector = page.getByRole("combobox", { name: "音频 A 版本", exact: true });
    const confirmed = page.getByText("用户已确认匹配", { exact: true });
    const checkbox = page.getByRole("checkbox", { name: /已试听选定音频/ });
    const requests = () => page.evaluate(() => window.fixtureRequests);
    await expect(selector).toHaveValue("recording-a");
    await expect(selector.getByRole("option", { name: "历史录音 · bbbbbbbb" })).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "发布歌词原稿" })).toHaveValue("合成歌词");
    await expect(confirmed).toBeVisible();
    assert.deepEqual((await requests()).filter(({ method }) => method === "work.read"), [scopedRead]);
    await checkbox.check();
    await expect(checkbox).toBeChecked();
    await page.evaluate(() => { window.fixtureRequests.length = 0; });

    const selectHistory = selectRecording("recording-history");
    await selector.selectOption("recording-history");
    await expect.poll(requests).toEqual([selectHistory]);
    await expect(selector).toBeDisabled();
    await expect(selector).toHaveValue("recording-a");
    await page.evaluate(() => window.finishWrite(true));
    await expect.poll(requests).toEqual([selectHistory, scopedRead]);
    await expect(selector).toBeDisabled();
    await page.evaluate(() => window.finishRead());
    await expect(selector).toHaveValue("recording-history");
    await expect(selector).toBeEnabled();
    await expect(confirmed).toHaveCount(0);
    await expect(checkbox).toHaveCount(0);
    const successfulSwitch = [selectHistory, scopedRead, scopedPreview];
    await expect.poll(requests).toEqual(successfulSwitch);
    await page.evaluate(() => window.finishPreview());
    await expect(checkbox).toBeVisible();
    await expect(checkbox).not.toBeChecked();
    await expect(page.getByRole("alert")).toHaveCount(0);

    const selectOriginal = selectRecording("recording-a");
    await selector.selectOption("recording-a");
    await expect.poll(requests).toEqual([...successfulSwitch, selectOriginal]);
    await expect(selector).toBeDisabled();
    await page.evaluate(() => window.finishWrite(false));
    await expect(page.getByRole("alert")).toHaveText(selectionError);
    await expect.poll(requests).toEqual([...successfulSwitch, selectOriginal, scopedRead]);
    await expect(selector).toBeDisabled();
    await page.evaluate(() => window.finishRead());
    await expect(selector).toBeEnabled();
    await expect(selector).toHaveValue("recording-history");
    assert.deepEqual(await requests(), [...successfulSwitch, selectOriginal, scopedRead]);

    await page.evaluate(() => { window.fixtureRequests.length = 0; });
    const title = page.getByRole("textbox", { name: "编辑歌名" });
    await title.fill("已编辑的作品");
    await page.getByRole("button", { name: "导入歌词 TXT" }).click();
    await expect(page.getByRole("textbox", { name: "编辑歌词" })).toHaveValue("导入后的歌词");
    await expect(page.getByRole("textbox", { name: "发布歌词原稿" })).toHaveValue("导入后的歌词");
    await expect(title).toHaveValue("已编辑的作品");
    const lyricRequests = await requests();
    assert.equal(lyricRequests[0].method, "work.save");
    assert.equal(lyricRequests[0].input.title, "已编辑的作品");
    assert.deepEqual(lyricRequests.slice(1), [
      { method: "importAsset", input: { role: "lyrics", workId: "work" } }, scopedRead, scopedRead, scopedPreview,
    ]);
    assert.deepEqual(errors, []);
  });
}
