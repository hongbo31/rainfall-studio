import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("计划步骤与平台点击等待日志可展开、筛选并显示耗时错误", async t => {
  const project = path.resolve(import.meta.dirname, "..");
  const { outputFiles } = await build({
    stdin: { resolveDir: project, loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import ExecutionStepLogs from './src/renderer/components/ExecutionStepLogs';
      import AutomationStepLogHistory, { BrowserExecutionStepLogs } from './src/renderer/components/AutomationStepLogHistory';
      window.calls = [];
      const call = async (method, input) => {
        window.calls.push({ method, input });
        return [{ at: '2026-12-12T02:00:00.000Z', platform: input.platform || 'qishui',
          requestId: '11111111-1111-4111-8111-111111111111', step: '生成歌曲', phase: 'error',
          operation: 'click', target: '生成歌曲按钮', elapsedMs: 1200,
          reason: '目标元素不可点击', code: 'BUTTON_UNAVAILABLE' }];
      };
      createRoot(document.body).render(<Context.Provider value={{ call }}>
        <ExecutionStepLogs logs={[{ at: '2026-12-12T02:00:00.000Z', action: '等待生成结果',
          target: '歌曲卡片', durationMs: 7000, outcome: 'failed', reason: '歌曲生成失败' }]} />
        <AutomationStepLogHistory />
        <BrowserExecutionStepLogs requestIds={["suno-cn:external-task", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]} />
      </Context.Provider>);
    ` }, bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.getByText("执行步骤 · 1 条").click();
  await expect(page.getByText(/等待生成结果 · 歌曲卡片 · 7000 毫秒 · 失败 · 歌曲生成失败/)).toBeVisible();
  await expect(page.getByText(/生成歌曲 · 点击 生成歌曲按钮 · 实际 1200 毫秒 · 失败 · 目标元素不可点击 · BUTTON_UNAVAILABLE/)).toBeVisible();
  await page.getByLabel("日志平台").selectOption("suno_cn");
  await expect.poll(() => page.evaluate(() => window.calls.at(-1).input.platform)).toBe("suno_cn");
  await expect(page.getByText(/苏诺之音 · 11111111/)).toHaveCount(1);
  await page.getByText("平台操作明细").click();
  await expect.poll(() => page.evaluate(() => window.calls.filter(call => call.input.requestId).length)).toBe(2);
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.input.requestId).map(call => call.input.requestId)),
    ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]);
});
