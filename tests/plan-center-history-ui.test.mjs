import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("Plan Center pages execution history, opens old runs, and loads migration history on demand", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanCenter from './src/renderer/pages/PlanCenter';
      const createdAt = '2026-11-20T08:12:00Z';
      const plan = { id: 'plan-history', title: '计划执行记录测试', revision: 1, createdAt, count: 1,
        publishTargets: [], needsConfiguration: [], material: { source: 'manual' },
        authorization: { text: false, music: false, publish: false }, music: { route: 'manual' },
        outputs: { cover: false, lyrics: true, music: false } };
      const runs = Array.from({ length: 43 }, (_, index) => {
        const executionNumber = 43 - index;
        return { id: 'run-' + executionNumber, planId: plan.id, planRevision: 1, state: 'completed', source: 'manual',
          createdAt: new Date(Date.parse(createdAt) + executionNumber * 60_000).toISOString(),
          snapshot: plan, count: 1, completed: 1, executionNumber };
      });
      const legacyHistory = { runs: [{ title: '迁移前的离线执行' }] };
      window.historyReads = [];
      async function call(method, input) {
        if (method === 'planCenter.dashboard') return { rows: [{ plan }], page: 1, pageSize: 50, total: 1 };
        if (method === 'planCenter.read') {
          if (input.id !== plan.id) throw Error('NOT_FOUND');
          return plan;
        }
        if (method === 'planCenter.history') {
          window.historyReads.push({ method, input });
          return { runs, legacyHistory };
        }
        if (method === 'planCenter.historyPage') {
          window.historyReads.push({ method, input });
          return { runs: runs.slice((input.page - 1) * 20, input.page * 20), page: input.page, pageSize: 20,
            total: runs.length, hasLegacyHistory: true };
        }
        if (method === 'planCenter.legacyHistory') {
          window.historyReads.push({ method, input });
          return legacyHistory;
        }
        if (method === 'planCenter.runDetail') {
          const run = runs.find(entry => entry.id === input.runId);
          if (run.executionNumber === 2) {
            const reason = 'SUNO_CN_WAV_PROVIDER_TIMEOUT_A';
            const item = { id: 'item-2', ordinal: 1, state: 'failed', reason, versions: [],
              material: { title: '原曲甲', alternateTitle: '原曲乙' } };
            const attempt = { id: 'download-2', itemId: item.id, ordinal: 1, stage: 'music_assets', state: 'failed',
              reason, createdAt, updatedAt: createdAt, result: { sunoWavs: { sha256: [null, 'a'.repeat(64)] } } };
            return { run: { ...run, state: 'blocked', snapshot: { ...plan, workflow: { browserMusic: { provider: 'suno_cn' } } } },
              executionNumber: 2, items: [item], stageAttempts: [attempt], publishAttempts: [], execution: {} };
          }
          return { run, executionNumber: run.executionNumber, items: [], stageAttempts: [], publishAttempts: [], execution: {} };
        }
        if (method === 'automation.screenshot.list') return [];
        if (method === 'planCenter.retry') {
          window.historyReads.push({ method, input });
          return {};
        }
        throw Error('UNEXPECTED_METHOD:' + method);
      }
      const context = { data: { mode: 'simulation', artists: [] }, runtime: {}, call };
      function Fixture() {
        const [selected, select] = useState('');
        window.openOldRun = () => select('run-2');
        return <Context.Provider value={context}><PlanCenter initialRunId={selected} /></Context.Provider>;
      }
      createRoot(document.body).render(<Fixture />);
    ` },
    bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.abort());
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.getByRole("button", { name: "详情", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "计划详情", exact: true });
  const visibleRuns = dialog.locator(".plan-run-list > li");
  const pager = dialog.getByRole("navigation", { name: "执行记录分页", exact: true });
  const reads = () => page.evaluate(() => window.historyReads);
  await expect(dialog.getByRole("heading", { name: "执行记录（共 43 次）" })).toBeVisible();
  await expect(visibleRuns).toHaveCount(20, { timeout: 1500 });
  await expect(visibleRuns.first()).toContainText("第 43 次执行");
  assert.deepEqual(await reads(), [{ method: "planCenter.historyPage", input: { id: "plan-history", page: 1 } }]);
  await pager.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(visibleRuns.first()).toContainText("第 23 次执行");
  await expect(visibleRuns).toHaveCount(20);
  assert.deepEqual((await reads()).at(-1), { method: "planCenter.historyPage", input: { id: "plan-history", page: 2 } });
  await dialog.getByText("迁移前的记录", { exact: true }).click();
  await dialog.getByText("计划执行（1）", { exact: true }).click();
  await expect(dialog.getByText(/迁移前的离线执行/)).toBeVisible();
  assert.deepEqual((await reads()).filter(read => read.method === "planCenter.legacyHistory"),
    [{ method: "planCenter.legacyHistory", input: { id: "plan-history" } }]);
  await visibleRuns.first().getByRole("button").click();
  await expect(dialog.getByRole("heading", { name: "第 23 次执行", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "返回执行记录", exact: true }).click();
  await expect(visibleRuns.first()).toContainText("第 23 次执行");
  await pager.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(visibleRuns).toHaveCount(3);
  await expect(visibleRuns.first()).toContainText("第 3 次执行");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun());
  await expect(dialog.getByRole("heading", { name: "第 2 次执行", exact: true })).toBeVisible();
  await expect(dialog.getByText(/A 版《原曲甲》.*官网获取原 WAV 超时.*B 版原 WAV 已校验/u)).toBeVisible();
  await dialog.getByRole("button", { name: "重试下载原曲", exact: true }).click();
  assert.deepEqual((await reads()).filter(read => read.method === "planCenter.retry"),
    [{ method: "planCenter.retry", input: { attemptId: "download-2" } }]);
  assert.ok((await reads()).every(read => read.method !== "planCenter.history"));
});
