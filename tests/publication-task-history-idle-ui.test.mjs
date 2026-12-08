import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

test("active task history and timeline skip unchanged polls and refresh after a revision", async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Context } from './src/renderer/context';
        import PublicationTaskHistory from './src/renderer/components/PublicationTaskHistory';
        const run = { id: 'run-1', taskId: 'task-1', state: 'running', source: 'manual',
          startedAt: '2026-12-08T00:00:00Z', plans: [], linked: [] };
        window.fixture = { revision: '1', reads: { history: 0, timeline: 0, probe: 0 }, detail: '初始日志' };
        async function call(method) {
          if (method === 'snapshot.revision') {
            window.fixture.reads.probe++;
            return window.fixture.revision;
          }
          if (method === 'publicationTasks.historyPage') {
            window.fixture.reads.history++;
            return { page: 1, pageSize: 20, total: 1, runs: [run] };
          }
          if (method === 'publicationTasks.timelinePage') {
            window.fixture.reads.timeline++;
            return { page: 1, pageSize: 100, total: 1,
              logs: [{ id: 'log-1', at: run.startedAt, kind: 'task', detail: window.fixture.detail }] };
          }
          throw Error('UNEXPECTED_METHOD:' + method);
        }
        const context = { data: { mode: 'simulation' }, call };
        createRoot(document.body).render(<Context.Provider value={context}>
          <PublicationTaskHistory taskId="task-1" initialRunId="run-1" activeRun={run}
            states={{ running: '执行中' }} formatDetail={value => value}
            formatError={error => String(error)} onClose={() => {}} />
        </Context.Provider>);
      `,
    },
    bundle: true,
    write: false,
    platform: "browser",
  });
  const browser = await launchHeadlessChromium(chromium);
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent("<!doctype html><body></body>");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForFunction(
      () =>
        window.fixture?.reads.history === 1 &&
        window.fixture.reads.timeline === 1,
    );
    await page.getByText("初始日志", { exact: true }).waitFor();
    await page.clock.runFor(4_100);
    const idle = await page.evaluate(() =>
      structuredClone(window.fixture.reads),
    );
    assert.deepEqual(
      { history: idle.history, timeline: idle.timeline },
      { history: 1, timeline: 1 },
    );
    assert.ok(idle.probe >= 4);

    await page.evaluate(() => {
      window.fixture.revision = "2";
      window.fixture.detail = "新增日志";
    });
    await page.clock.runFor(4_100);
    await page.waitForFunction(
      () =>
        window.fixture.reads.history === 2 &&
        window.fixture.reads.timeline === 2,
    );
    await page.getByText("新增日志", { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});
