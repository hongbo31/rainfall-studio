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
      window.historyRevision = '1';
      async function call(method, input) {
        if (method === 'snapshot.revision') return window.historyRevision;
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
          if (run.executionNumber === 5 || run.executionNumber === 6) {
            const reason = window.resumed ? 'QISHUI_CLASSIC_RENAME_RESUME' : 'QISHUI_EXPORT_RENAME_UNVERIFIED';
            const state = window.resumed ? 'waiting' : 'unknown';
            const snapshot = { ...plan, count: 2, workflow: { accountId: 'qishui-account', platform: 'qishui',
              graph: { nodes: ['music:qishui_studio'], edges: [] },
              qishuiStudio: { writingMode: 'classic', publication: {platform: 'fanqie'} } } };
            const items = [{ id:'original-item', ordinal:1, state, reason, versions:[] },
              { id:'stopped-item', ordinal:2, state:'stopped', versions:[] }];
            const first = { id:'rename-first', itemId:items[0].id, stage:'music_submit', state, reason,
              ordinal:1, externalTaskId:'original-classic', result:{ step:'exporting-first', exportCanResume:!window.resumed,
                classicRenameOnly:window.resumed },
              createdAt, updatedAt:createdAt };
            return { run:{ ...run, source:'publication_task', stopRequested:!!window.stopRequested, state:window.resumed?'running':'failed',
              snapshot, reason, lastFailureReason:'QISHUI_EXPORT_RENAME_UNVERIFIED' }, executionNumber:run.executionNumber,
              items, stageAttempts:run.executionNumber===5 ? [first] : [
                first, { ...first, id:'rename-second', ordinal:2, result:{step:'exporting-second',exportCanResume:true} },
              ], publishAttempts:[], execution:{} };
          }
          if (run.executionNumber === 1 || run.executionNumber === 4) {
            const preSubmitFailure = run.executionNumber === 4;
            const stageState = preSubmitFailure ? 'failed' : 'unknown';
            const reason = preSubmitFailure ? 'QISHUI_STUDIO_INSPIRATION_UNVERIFIED' : 'QISHUI_RELEASE_DATA_TIMEOUT';
            const snapshot = { ...plan, count: 2, workflow: { accountId: 'qishui-account', platform: 'qishui',
              graph: { nodes: ['music:qishui_studio'], edges: [] } } };
            const items = [{ id: 'qishui-song-1', ordinal: 1, state: stageState, reason, versions: [] },
              { id: 'qishui-song-2', ordinal: 2, state: 'stopped', versions: [] }];
            return { run: { ...run, state: 'failed', snapshot, reason, lastFailureReason: reason },
              executionNumber: run.executionNumber, items, stageAttempts: [{ id: 'qishui-submit', itemId: items[0].id,
                stage: 'music_submit', state: stageState, externalTaskId: 'qishui-request', reason,
                result: { screenshotId: preSubmitFailure ? '06313785-c0be-4de0-b9ef-f25581c8ab64' : '77beeeb3-6b33-4bd1-8c1f-3132c297ddd7' },
                createdAt, updatedAt: createdAt }], publishAttempts: [], execution: {} };
          }
          if (run.executionNumber === 2) {
            const reason = 'SUNO_CN_WAV_PROVIDER_TIMEOUT_A';
            const item = { id: 'item-2', ordinal: 1, state: 'failed', reason, versions: [],
              material: { title: '原曲甲', alternateTitle: '原曲乙' } };
            const attempt = { id: 'download-2', itemId: item.id, ordinal: 1, stage: 'music_assets', state: 'failed',
              reason, createdAt, updatedAt: createdAt, result: { sunoWavs: { sha256: [null, 'a'.repeat(64)] } } };
            return { run: { ...run, state: 'blocked', snapshot: { ...plan, workflow: { browserMusic: { provider: 'suno_cn' } } } },
              executionNumber: 2, items: [item], stageAttempts: [attempt], publishAttempts: [], execution: {} };
          }
          if (run.executionNumber === 3) {
            const reason = 'SUNO_CN_WAV_RECOVERY_IDENTITY_MISSING';
            const item = { id: 'item-3', ordinal: 1, state: 'failed', reason, versions: [] };
            return { run: { ...run, state: 'blocked' }, executionNumber: 3, items: [item], stageAttempts: [
              { id: 'submit-3', itemId: item.id, stage: 'music_submit', state: 'succeeded', createdAt, updatedAt: createdAt },
              { id: 'download-3', itemId: item.id, stage: 'music_assets', state: 'failed', reason, createdAt, updatedAt: createdAt },
            ], publishAttempts: [], execution: {} };
          }
          return { run, executionNumber: run.executionNumber, items: [], stageAttempts: [], publishAttempts: [], execution: {} };
        }
        if (method === 'qishui.studio.status' && input.requestId === 'original-classic')
          return { requestId: 'original-classic', state:'unknown', reason:'QISHUI_EXPORT_RECEIPT_UNKNOWN', step:'exporting-first' };
        if (method === 'qishui.studio.status') return { requestId: 'qishui-request', state: 'authorization',
          step: 'reviewing-authorization', title: '已生成的汽水歌曲', terms: '历史执行的授权条款' };
        if (method === 'automation.screenshot.list') return input.runId === 'run-2' ? [{
          id: '1bec5194-348e-49fc-b281-61ba7b57c4c6', runId: 'run-2', attemptId: 'download-2',
          platform: 'suno_cn', step: 'download', at: createdAt, hasScreenshot: true,
        }] : input.runId === 'run-3' ? [{
          id: '2361a22d-fe58-4335-a94c-06a033202748', runId: 'run-3', attemptId: 'submit-3',
          platform: 'suno_cn', step: 'download', code: 'SUNO_CN_WAV_MENU_UNAVAILABLE', at: createdAt, hasScreenshot: true,
        }] : [];
        if (method === 'automation.screenshot.open') { window.historyReads.push({ method, input }); return null; }
        if (method === 'planCenter.stop') {
          window.historyReads.push({ method, input });
          window.stopRequested=true;
          return {};
        }
        if (method === 'planCenter.retry') {
          window.historyReads.push({ method, input });
          if(input.attemptId==='rename-first')window.resumed=true;
          return {};
        }
        throw Error('UNEXPECTED_METHOD:' + method);
      }
      const context = { data: { mode: 'simulation', artists: [] }, runtime: {}, call, notify:()=>{} };
      function Fixture() {
        const [selected, select] = useState('');
        window.openOldRun = (id = 'run-2') => select(id);
        return <Context.Provider value={context}><PlanCenter initialRunId={selected} /></Context.Provider>;
      }
      createRoot(document.body).render(<Fixture />);
    ` },
    bundle: true, write: false,
  });
  const browser = await launchHeadlessChromium(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install();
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
  await page.clock.runFor(4_100);
  assert.equal((await reads()).filter(read => read.method === "planCenter.historyPage").length, 1);
  await page.evaluate(() => { window.historyRevision = '2'; });
  await page.clock.runFor(4_100);
  await page.waitForFunction(() => window.historyReads.filter(read => read.method === 'planCenter.historyPage').length === 2);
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
  await dialog.locator(".plan-stage-row").getByRole("button", { name: "查看失败截图", exact: true }).click();
  assert.deepEqual((await reads()).filter(read => read.method === "automation.screenshot.open"),
    [{ method: "automation.screenshot.open", input: { id: "1bec5194-348e-49fc-b281-61ba7b57c4c6" } }]);
  await dialog.getByRole("button", { name: "重试下载原曲", exact: true }).click();
  assert.deepEqual((await reads()).filter(read => read.method === "planCenter.retry"),
    [{ method: "planCenter.retry", input: { attemptId: "download-2" } }]);
  assert.ok((await reads()).every(read => read.method !== "planCenter.history"));
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun("run-3"));
  await expect(dialog.getByRole("heading", { name: "第 3 次执行", exact: true })).toBeVisible();
  const missingIdentity = dialog.locator(".plan-stage-row").filter({ hasText: "原执行缺少作品标识" });
  await expect(missingIdentity.getByRole("button", { name: "补录原 WAV" })).toBeVisible();
  await missingIdentity.getByRole("button", { name: "查看失败截图" }).click();
  assert.deepEqual((await reads()).at(-1),
    { method: "automation.screenshot.open", input: { id: "2361a22d-fe58-4335-a94c-06a033202748" } });
  await dialog.getByText("阶段诊断", { exact: true }).click();
  await expect(dialog.getByText("苏诺之音歌曲已生成，无法打开原 WAV 下载菜单", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun("run-1"));
  await expect(dialog.getByRole("heading", { name: "第 1 次执行", exact: true })).toBeVisible();
  await expect(dialog.getByText(/失败 · 配置快照/)).toBeVisible();
  await expect(dialog.locator(".plan-item-detail").filter({ hasText: "歌曲 2" })).toContainText("已停止本次");
  await expect(dialog.getByRole("button", { name: "停止后续步骤", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "核对生成回执", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "查看官网窗口", exact: true })).toBeVisible();
  await dialog.locator(".plan-stage-row").getByRole("button", { name: "查看失败截图" }).click();
  assert.deepEqual((await reads()).at(-1),
    { method: "automation.screenshot.open", input: { id: "77beeeb3-6b33-4bd1-8c1f-3132c297ddd7" } });
  await expect(dialog.getByRole("button", { name: "同意授权并发布", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("checkbox", { name: /我已核对本次授权协议/u })).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun("run-4"));
  await expect(dialog.getByRole("heading", { name: "第 4 次执行", exact: true })).toBeVisible();
  const inspirationFailure = dialog.locator(".plan-stage-row").filter({ hasText: "未能确认汽水官网已写入完整的灵感内容" });
  await inspirationFailure.getByRole("button", { name: "查看失败截图" }).click();
  assert.deepEqual((await reads()).at(-1),
    { method: "automation.screenshot.open", input: { id: "06313785-c0be-4de0-b9ef-f25581c8ab64" } });
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun("run-6"));
  await expect(dialog.getByText(/第二首尚未导出/u)).toBeVisible();
  const resume = dialog.getByRole("button", { name: "从原候选继续导出", exact: true });
  await expect(resume).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.evaluate(() => window.openOldRun("run-5"));
  await expect(dialog.getByText(/第一首尚未导出/u)).toBeVisible();
  await expect(dialog).not.toContainText(/QISHUI_EXPORT_RENAME_UNVERIFIED|请求可能已发送|结果未知，待对账/u);
  await expect(resume).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: /重试（按服务计费）|重新生成/u })).toHaveCount(0);
  await resume.focus();
  await resume.press("Enter");
  await expect(dialog.locator(".plan-stage-row")).toContainText("正在核对原候选并继续导出");
  await expect(resume).toHaveCount(0);
  assert.deepEqual((await reads()).filter(read => read.method === "planCenter.retry").at(-1),
    { method:"planCenter.retry", input:{ attemptId:"rename-first" } });
  const stop = dialog.getByRole("button", { name: "停止后续步骤", exact: true });
  await stop.click({timeout:5000});
  await expect(stop).toBeDisabled();
  assert.deepEqual((await reads()).filter(read => read.method === "planCenter.stop"),
    [{ method:"planCenter.stop", input:{ runId:"run-5" } }]);
});
