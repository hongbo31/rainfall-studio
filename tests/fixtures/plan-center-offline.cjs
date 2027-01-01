const path = require('node:path');
const browserTests = [
  'plan-center-history-ui.test.mjs',
  'plan-center-list-ui.test.mjs',
].map(file => path.resolve(__dirname, '..', file));

if (!browserTests.includes(process.argv[1])) {
  require('./offline-only.cjs');
} else {
  // These two fixtures bundle React locally and abort all page requests before loading it.
  const cp = require('node:child_process');
  const spawn = cp.spawn;
  require('./offline-with-esbuild.cjs');
  const spawnCompiler = cp.spawn;
  const { headlessChromiumOptions } = require('../../scripts/lib/headless-chromium.mjs');
  const { chromium } = require('@playwright/test');
  const { executablePath } = headlessChromiumOptions(chromium);
  cp.spawn = function (command, args, options) {
    if (executablePath && command === executablePath && !options?.shell && Array.isArray(args)
        && args.includes('--headless') && args.includes('--remote-debugging-pipe')
        && args.includes('--disable-background-networking')
        && args.some(arg => /^--user-data-dir=.*[\\/]playwright_chromiumdev_profile-[\w-]+$/.test(arg))) {
      return spawn.call(this, command, args, options);
    }
    return spawnCompiler.call(this, command, args, options);
  };
}
