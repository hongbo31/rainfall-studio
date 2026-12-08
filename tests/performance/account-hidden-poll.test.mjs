import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { launchHeadlessChromium } from '../../scripts/lib/headless-chromium.mjs';

test('hidden account panels pause browser and identity polls, then refresh on return', async () => {
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { Context } from './src/renderer/context';
        import AccountBinding from './src/renderer/components/AccountBinding';
        import PublicationBrowserConnection from './src/renderer/components/PublicationBrowserConnection';
        window.calls = [];
        window.rainfall = { tmeAiPrepare: async action => {
          window.calls.push(action);
          return { ok: true, value: { connected: false } };
        } };
        const value = {
          data: { artists: [{ id: 'artist', name: 'Artist' }], accounts: [{ id: 'account', provider: 'tme', name: 'Account' }] },
          call: async name => { window.calls.push(name); return []; },
          refresh: async () => {}, notify: () => {}, go: () => {}, play: () => {},
          selected: [], setSelected: () => {}, importAsset: async () => {}, exportArtifact: async () => {},
        };
        createRoot(document.getElementById('root')).render(
          <Context.Provider value={value}>
            <AccountBinding artistId="artist" accountId="account" />
            <PublicationBrowserConnection />
          </Context.Provider>);`,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser',
  });
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/app.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/app.js' ? bundle.outputFiles[0].text : `<div id="root"></div><script>
      window.fixtureVisibility = 'visible';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.fixtureVisibility });
      const actualSetInterval = window.setInterval;
      window.fixtureIntervals = new Map();
      window.setInterval = (callback, delay) => {
        const id = actualSetInterval(() => {}, 60 * 60 * 1000);
        window.fixtureIntervals.set(id, { callback, delay });
        return id;
      };
      const actualClearInterval = window.clearInterval;
      window.clearInterval = id => { window.fixtureIntervals.delete(id); actualClearInterval(id); };
      window.tickFixtureIntervals = () => { for (const { callback, delay } of window.fixtureIntervals.values()) if (delay === 1500 || delay === 5000) callback(); };
    </script><script src="/app.js"></script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await launchHeadlessChromium(chromium);
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => {
      const delays = [...window.fixtureIntervals.values()].map(item => item.delay);
      return delays.includes(1500) && delays.includes(5000) &&
        window.calls.includes('browserStatus') && window.calls.includes('accountIdentity.list');
    });
    const mounted = await page.evaluate(() => ({ intervals: [...window.fixtureIntervals.values()].map(item => item.delay), calls: window.calls }));
    assert.deepEqual(pageErrors, []);
    assert.ok(mounted.intervals.includes(1500) && mounted.intervals.includes(5000), JSON.stringify(mounted));
    assert.ok(mounted.calls.includes('browserStatus') && mounted.calls.includes('accountIdentity.list'), JSON.stringify(mounted));
    const hiddenResult = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      const count = name => window.calls.filter(call => call === name).length;
      window.fixtureVisibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      const before = { browser: count('browserStatus'), identity: count('accountIdentity.list') };
      window.tickFixtureIntervals();
      window.tickFixtureIntervals();
      await new Promise(resolve => setTimeout(resolve, 30));
      const hidden = { browser: count('browserStatus'), identity: count('accountIdentity.list') };
      window.fixtureVisibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      return { before, hidden, intervals: [...window.fixtureIntervals.values()].map(item => item.delay).sort() };
    });
    assert.ok(hiddenResult.intervals.includes(1500) && hiddenResult.intervals.includes(5000));
    assert.deepEqual(hiddenResult.hidden, hiddenResult.before, 'background ticks should issue no RPC');
    await page.waitForFunction(({ browser, identity }) => {
      const count = name => window.calls.filter(call => call === name).length;
      return count('browserStatus') > browser && count('accountIdentity.list') > identity;
    }, hiddenResult.hidden);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
