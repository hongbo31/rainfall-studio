import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("all account providers can edit existing records and reuse the same login scope", async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React, {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {Context} from "./src/renderer/context";
      import {accountProviders} from "./src/shared/platform-accounts";
      import PlatformAccounts from "./src/renderer/pages/PlatformAccounts";
      const initial = accountProviders.map(provider => ({id: crypto.randomUUID(), provider, name: provider + " 名称", dailyLimit: 3}));
      const calls = [];
      window.fixture = {initial, calls, providers: accountProviders};
      window.rainfall = { call: async (method, input) => {
        calls.push([method, input]);
        return {ok: true, value: {opened: true, savedProfile: true, loginState: "valid"}};
      } };
      function App() {
        const [accounts, setAccounts] = useState(initial);
        const call = async (method, input) => {
          calls.push([method, input]);
          if (method === "account.save") {
            const row = {...input, id: input.id ?? crypto.randomUUID()};
            setAccounts(prior => input.id ? prior.map(item => item.id === row.id ? {...item, ...row} : item) : [...prior, row]);
            return row;
          }
          if (method === "account.delete") setAccounts(prior => prior.filter(item => item.id !== input.accountId));
          return [];
        };
        return <Context.Provider value={{data: {mode: "production", accounts, accountLocalArtists: []}, runtime: {}, call}}>
          <PlatformAccounts initialProvider="miaoxiang" />
        </Context.Provider>;
      }
      createRoot(document.body).render(<App />);
    ` }, bundle: true, write: false, platform: "browser", loader: { ".css": "empty" },
  });
  const browser = await launchHeadlessChromium(chromium);
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    await page.route("http://127.0.0.1/", route => route.fulfill({
      contentType: "text/html", body: '<meta charset="utf-8"><body></body>',
    }));
    await page.goto("http://127.0.0.1/");
    await page.addScriptTag({ content: outputFiles[0].text });
    const platforms = page.getByRole("combobox", { name: "账号平台" });
    await platforms.waitFor();
    const providers = await page.evaluate(() => window.fixture.providers);
    for (const provider of providers) {
      await platforms.selectOption(provider);
      await page.getByRole("button", { name: "编辑账号", exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "＋ 添加账号", exact: true }).isEnabled(), true);
      assert.equal(await page.getByRole("button", { name: /删除账号/ }).isEnabled(), true);
    }
    await platforms.selectOption("miaoxiang");
    const session = page.getByRole("region", { name: "账号会话" });
    await session.getByText("登录有效", { exact: true }).waitFor();
    await session.getByRole("button", { name: "编辑账号", exact: true }).click();
    await session.getByLabel("账号备注").fill("妙响 · 工作账号");
    await session.getByLabel("每日限额").fill("8");
    await session.getByRole("button", { name: "保存修改" }).click();
    await session.getByRole("heading", { name: "妙响 · 工作账号" }).waitFor();
    await session.getByText("登录有效", { exact: true }).waitFor();
    const changes = await page.evaluate(() => ({
      id: window.fixture.initial.find(account => account.provider === "miaoxiang").id,
      saved: window.fixture.calls.filter(([method]) => method === "account.save"),
      windows: window.fixture.calls.filter(([method]) => method === "accountSession.open"),
    }));
    assert.deepEqual(changes.saved, [["account.save", { id: changes.id, provider: "miaoxiang", name: "妙响 · 工作账号", dailyLimit: 8 }]]);
    assert.deepEqual(changes.windows, []);
    await page.getByRole("button", { name: "＋ 添加账号", exact: true }).click();
    await page.getByLabel("新账号备注").fill("妙响 · 临时账号");
    await page.getByRole("button", { name: "保存账号", exact: true }).click();
    await page.getByRole("button", { name: "删除账号 妙响 · 临时账号", exact: true }).click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await page.getByRole("button", { name: "删除账号 妙响 · 临时账号", exact: true }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "妙响 · 工作账号", exact: true }).waitFor();
  } finally { await browser.close(); }
});
