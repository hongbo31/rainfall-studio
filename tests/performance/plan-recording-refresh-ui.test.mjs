import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../../scripts/lib/headless-chromium.mjs";

const origin = "http://127.0.0.1:9081";
const sessionKey = "1".repeat(64);
const mediaKey = "2".repeat(64);

const { outputFiles: [bundle] } = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { connectBrowserStudio } from './src/renderer/browser-studio';
    import { Context } from './src/renderer/context';
    import PlanRunAssets from './src/renderer/components/PlanRunAssets';

    if (location.hash && !connectBrowserStudio()) throw Error('Invalid browser fixture session');
    const calls = window.fixtureCalls = [];
    const old = { version: 'A', assetId: 'audio-a-old', sha256: 'hash-a-old' };
    const current = { version: 'A', assetId: 'audio-a-new', sha256: 'hash-a-new' };
    const other = { version: 'B', assetId: 'audio-b', sha256: 'hash-b' };
    const item = { id: 'plan-item', workId: 'work', ordinal: 1, selectedVersion: 'A', versions: [old, other] };
    const run = { state: 'running', snapshot: { artistId: 'artist', material: { source: 'manual' },
      music: { route: 'manual', versionPolicy: 'choose' }, outputs: { music: true }, authorization: { publish: true } } };
    const workPicker = { items: [], loading: false, hasMore: false, loadingMore: false };
    const materials = { itemId: item.id, title: '回归测试', selectedVersion: 'A', workRevision: 4,
      audio: old, cover: { assetId: 'cover', sha256: 'hash-cover' },
      lyrics: { plainHash: 'hash-lyrics', plainText: '本版歌词', alignmentConfirmed: true } };
    const changed = { ...materials, workRevision: 5, reason: 'PLAN_RECORDING_CHANGED', availableVersions: [current, other] };

    function Fixture() {
      const [result, setResult] = useState({ item, materials });
      window.replaceRecording = () => setResult({ item, materials: changed });
      const call = async (method, input, options) => {
        calls.push({ method, input, options });
        if (method === 'planCenter.selectVersion') {
          setResult({ item: { ...item, versions: [current, other] },
            materials: { ...materials, workRevision: 5, audio: current } });
        } else if (method !== 'planCenter.confirmMaterials') {
          throw Error(method);
        }
      };
      return <Context.Provider value={{ call }}>
        <PlanRunAssets item={result.item} run={run} workPicker={workPicker}
          status={{ materials: [result.materials] }} busy={false} act={async action => { await action(); }} />
      </Context.Provider>;
    }

    createRoot(document.getElementById('root')).render(<Fixture />);
  ` },
  bundle: true, write: false,
});

for (const surface of ["browser", "desktop"]) {
  test(`${surface} renderer uses the replacement recording and requires renewed confirmation`, async t => {
    const browser = await launchHeadlessChromium(chromium);
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("**/*", route => route.request().url() === origin + "/"
      ? route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div>' })
      : route.abort());
    const browserFragment = surface === "browser" ? `#${sessionKey}.${mediaKey}` : "";
    await page.goto(origin + "/" + browserFragment);
    await page.addScriptTag({ content: bundle.text });

    const player = page.getByLabel("试听版本 A");
    const selected = page.getByText("版本 A · 已选", { exact: true });
    const confirm = page.getByRole("button", { name: "确认材料并继续" });
    const consent = page.getByRole("checkbox", { name: "确认本版材料 1" });
    const rights = "词曲、录音与封面均为本人创作并持有授权";
    const prefix = surface === "browser" ? `/studio-media/${mediaKey}/media/asset/` : "media://asset/";
    await expect(player).toHaveAttribute("src", prefix + "audio-a-old");
    await expect(selected).toBeVisible();
    await page.getByRole("textbox", { name: "材料授权依据 1" }).fill(rights);
    await consent.check();
    await expect(confirm).toBeEnabled();

    await page.evaluate(() => window.replaceRecording());
    await expect(page.getByRole("status")).toHaveText("录音已变更，请试听并重新选择版本。");
    await expect(player).toHaveAttribute("src", prefix + "audio-a-new");
    await expect(page.getByLabel("试听版本 B")).toHaveAttribute("src", prefix + "audio-b");
    await expect(selected).toHaveCount(0);
    await expect(confirm).toHaveCount(0);

    await page.getByRole("button", { name: "选择 A" }).click();
    const calls = () => page.evaluate(() => window.fixtureCalls);
    const requestOptions = { refreshSnapshot: false, queryPriority: "interactive" };
    const select = { method: "planCenter.selectVersion", options: requestOptions,
      input: { itemId: "plan-item", version: "A", expectedAssetId: "audio-a-new", expectedAudioHash: "hash-a-new" } };
    await expect.poll(calls).toEqual([select]);
    await expect(page.getByRole("status")).toHaveCount(0);
    await expect(selected).toBeVisible();
    await expect(consent).not.toBeChecked();
    await expect(confirm).toBeDisabled();

    await consent.check();
    await confirm.click();
    await expect.poll(calls).toEqual([select, {
      method: "planCenter.confirmMaterials", options: requestOptions,
      input: { itemId: "plan-item", expectedWorkRevision: 5, audioHash: "hash-a-new", coverHash: "hash-cover",
        lyricsHash: "hash-lyrics", rightsStatement: rights, confirmed: true },
    }]);
  });
}
