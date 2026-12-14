import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const source = fileURLToPath(new URL('..', import.meta.url));
const bundle = buildSync({
  stdin: { contents: `
    export { Studio } from './src/core/studio';
    export { validate } from './src/shared/schemas';
    export { offlineAcceptanceInvocationAllowed } from './src/shared/offline-acceptance';
    export { isRendererReadMethod } from './src/renderer/query-scheduler';
  `, resolveDir: source },
  bundle: true, write: false, platform: 'node', packages: 'external', format: 'cjs',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', '__dirname', bundle.outputFiles[0].text)(
  mod, mod.exports, createRequire(import.meta.url), source,
);
const { Studio, validate, offlineAcceptanceInvocationAllowed, isRendererReadMethod } = mod.exports;
const readMethod = 'planCenter.listPreferences';
const saveMethod = 'planCenter.saveListPreferences';
const defaults = { platform: null, pageSize: 50 };

test('Plan Center merges preference changes and restores them after reopening the library', async t => {
  const buildRoot = path.resolve(source, '..', `${path.basename(source)}-build`);
  mkdirSync(buildRoot, { recursive: true });
  const buildDirectory = realpathSync(buildRoot);
  const workspace = mkdtempDisposableSync(path.join(buildDirectory, 'plan-center-list-preferences-'));
  let studio;
  t.after(() => {
    studio?.close();
    assert.equal(path.dirname(realpathSync(workspace.path)), buildDirectory);
    workspace.remove();
  });

  studio = new Studio(workspace.path, 'production');
  const call = (method, input = {}) => studio.call(method, validate(method, input));
  assert.deepEqual(await call(readMethod), defaults);
  assert.deepEqual(await call(saveMethod, { platform: 'migu' }), { platform: 'migu', pageSize: 50 });
  assert.deepEqual(await call(saveMethod, { pageSize: 500 }), { platform: 'migu', pageSize: 500 });
  assert.deepEqual(studio.repo.get('settings', 'plan-center:list-preferences').value, { platform: 'migu', pageSize: 500 });

  studio.close();
  studio = new Studio(workspace.path, 'production');
  assert.deepEqual(await call(readMethod), { platform: 'migu', pageSize: 500 });
  assert.deepEqual(await call(saveMethod, { platform: null }), { platform: null, pageSize: 500 });
  assert.deepEqual(await call(saveMethod, { platform: 'fanqie', pageSize: 100 }), { platform: 'fanqie', pageSize: 100 });
});

test('Plan Center accepts the four page sizes and rejects unknown patch fields, values and empty patches', () => {
  for (const pageSize of [10, 50, 100, 500]) {
    assert.deepEqual(validate(saveMethod, { pageSize }), { pageSize });
  }
  for (const patch of [{}, { pageSize: 20 }, { pageSize: '50' }, { platform: 'deepseek' }, { pageSize: 10, page: 1 }]) {
    assert.throws(() => validate(saveMethod, patch));
  }
  assert.throws(() => validate(readMethod, { page: 2 }));
});

test('Plan Center preference reads use the renderer read scheduler and both routes work in offline acceptance', () => {
  assert.equal(isRendererReadMethod(readMethod), true);
  assert.equal(isRendererReadMethod(saveMethod), false);
  assert.equal(offlineAcceptanceInvocationAllowed('rainfall:call', [readMethod, {}]), true);
  assert.equal(offlineAcceptanceInvocationAllowed('rainfall:call', [saveMethod, { pageSize: 10 }]), true);
});
