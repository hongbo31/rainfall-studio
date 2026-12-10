import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("Plan Center offers the correct retry for saved title drafts and older title failures", async t => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { Context } from './src/renderer/context';
      import PlanCenter from './src/renderer/pages/PlanCenter';
      const createdAt = '2026-12-04T08:12:00Z';
      const plan = { id: 'title-plan', title: '补歌名计划', revision: 1, createdAt, count: 3, songType: 'instrumental',
        publishTargets: [], needsConfiguration: [], material: { source: 'workflow' },
        authorization: { text: true, music: false, publish: false }, music: { route: 'pule' },
        outputs: { cover: false, lyrics: false, music: true } };
      const run = { id: 'title-run', planId: plan.id, planRevision: 1, state: 'blocked', source: 'manual',
        createdAt, snapshot: plan, count: 3, completed: 0 };
      const items = ['draft', 'old', 'active'].map((id, index) => ({
        id, ordinal: index + 1, state: index === 2 ? 'waiting' : 'failed', versions: [],
      }));
      const reasons = ['LYRIC_TITLE_DUPLICATE_EXHAUSTED', 'LYRIC_TITLE_REPAIR_REQUIRED', 'LYRIC_GENERATING_TITLES'];
      const stageAttempts = items.map((item, index) => ({
        id: 'attempt-' + item.id, stage: 'lyric_write', runId: run.id, itemId: item.id, ordinal: 1,
        externalTaskId: 'job-' + item.id, createdAt, updatedAt: createdAt, state: item.state, reason: reasons[index],
        ...(index !== 1 ? { result: { lyricPipelineVersion: 1, lyricPhase: 'title' } } : {}),
      }));
      window.titlePlanRetries = [];
      async function call(method, input) {
        if (method === 'planCenter.dashboard') return { rows: [{ plan }], page: 1, pageSize: 50, total: 1 };
        if (method === 'planCenter.read' && input.id === plan.id) return plan;
        if (method === 'planCenter.historyPage') return { runs: [run], page: 1, pageSize: 20, total: 1 };
        if (method === 'planCenter.runDetail' && input.runId === run.id)
          return { run, items, stageAttempts, publishAttempts: [], execution: {} };
        if (method === 'planCenter.retry') {
          window.titlePlanRetries.push(input);
          const previous = stageAttempts.find(attempt => attempt.id === input.attemptId);
          const next = { ...previous, id: previous.id + '-retry', ordinal: 2, state: 'dispatching', reason: undefined };
          stageAttempts.push(next);
          return next;
        }
        throw Error('UNEXPECTED_METHOD:' + method);
      }
      const context = { data: { mode: 'simulation', artists: [] }, runtime: {}, call };
      createRoot(document.body).render(<Context.Provider value={context}><PlanCenter initialRunId={run.id} /></Context.Provider>);
    ` },
    bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", route => route.abort());
  await page.addScriptTag({ content: outputFiles[0].text });

  const run = page.getByRole("region", { name: "执行结果", exact: true });
  await expect(run).toBeVisible();
  const retryDraft = run.getByRole("button", { name: "继续生成歌名", exact: true });
  const retryOld = run.getByRole("button", { name: "重试作词阶段", exact: true });
  await expect(retryDraft).toBeVisible({ timeout: 2000 });
  await expect(retryOld).toBeVisible();
  await expect(run.locator(".plan-stage-row").filter({ hasText: "正在生成两个歌名" })).toBeVisible();

  const confirmation = page.getByRole("dialog", { name: "继续本次执行？", exact: true });
  await retryDraft.click();
  await expect(confirmation.getByText("继续执行可能产生服务费用。", { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.titlePlanRetries), []);
  await confirmation.getByRole("button", { name: "继续生成歌名", exact: true }).click();
  await expect(confirmation).toHaveCount(0);

  await retryOld.click();
  await confirmation.getByRole("button", { name: "重试作词阶段", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.titlePlanRetries), [
    { attemptId: "attempt-draft" }, { attemptId: "attempt-old" },
  ]);
});
