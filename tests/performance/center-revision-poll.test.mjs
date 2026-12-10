import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { launchHeadlessChromium } from '../../scripts/lib/headless-chromium.mjs';

test('unchanged center polls skip page reads and renders, while changes and manual refresh read again', async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React, { useCallback } from 'react';
    import { createRoot } from 'react-dom/client';
    import { useCenterQuery } from './src/renderer/use-center-query';
    window.fixture = { revision: '1', title: '初始', failProbe: false,
      probes: [0, 0, 0, 0], reads: [0, 0, 0, 0], renders: [0, 0, 0, 0] };
    function Panel({ id }) {
      window.fixture.renders[id]++;
      const probe = useCallback(async () => {
        window.fixture.probes[id]++;
        if (window.fixture.failProbe) throw Error('probe unavailable');
        return window.fixture.revision;
      }, [id]);
      const load = useCallback(async () => {
        window.fixture.reads[id]++;
        return { title: window.fixture.title };
      }, [id]);
      const query = useCenterQuery(load, { key: 'page-' + id, interval: 4000, revisionProbe: probe });
      if (id === 0) window.refreshPage = query.refresh;
      return <p data-testid={'page-' + id}>{query.value?.title ?? '读取中'}</p>;
    }
    createRoot(document.body).render(<>{[0, 1, 2, 3].map(id => <Panel key={id} id={id} />)}</>);
  ` }, bundle: true, write: false, platform: 'browser' });
  const browser = await launchHeadlessChromium(chromium);
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><body></body>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForFunction(() => window.fixture.reads.every(count => count === 1) &&
      [...document.querySelectorAll('[data-testid]')].every(node => node.textContent === '初始'));
    const initial = await page.evaluate(() => structuredClone(window.fixture));
    await page.clock.runFor(12_000);
    await page.waitForFunction(() => window.fixture.probes.every(count => count >= 4));
    const unchanged = await page.evaluate(() => structuredClone(window.fixture));
    assert.deepEqual(unchanged.reads, initial.reads);
    assert.deepEqual(unchanged.renders, initial.renders, JSON.stringify({ initial, unchanged }));

    await page.evaluate(() => { window.fixture.revision = '2'; window.fixture.title = '已更新'; });
    await page.clock.runFor(4_000);
    await page.waitForFunction(() => window.fixture.reads.every(count => count === 2) &&
      [...document.querySelectorAll('[data-testid]')].every(node => node.textContent === '已更新'));
    await page.evaluate(() => window.refreshPage());
    await page.waitForFunction(() => window.fixture.reads[0] === 3);

    await page.evaluate(() => { window.fixture.failProbe = true; window.fixture.title = '探针失败后完整读取'; });
    await page.clock.runFor(4_000);
    await page.waitForFunction(() => window.fixture.reads[0] >= 4 &&
      document.querySelector('[data-testid="page-0"]')?.textContent === '探针失败后完整读取');
  } finally {
    await browser.close();
  }
});
