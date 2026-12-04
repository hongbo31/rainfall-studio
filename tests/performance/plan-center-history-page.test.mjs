import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: { contents: `export { Repository } from './src/core/database';
    export { executePlanCenter } from './src/core/plan-center-integration';
    export { PlanCenterPlanSchema, PlanCenterMigrationSchema } from './src/shared/plan-center';
    export { validate } from './src/shared/schemas';`, resolveDir: process.cwd() },
  bundle: true, platform: 'node', packages: 'external', format: 'cjs', write: false,
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ['module', 'exports', 'require', '__dirname'])(
  compiled, compiled.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, executePlanCenter, PlanCenterPlanSchema, PlanCenterMigrationSchema, validate } = compiled.exports;

const at = '2026-12-03T00:00:00.000Z';
const planId = 'legacy:plans:sample-plan';
const otherPlanId = 'legacy:dailyPlans:other-plan';
const accountId = '3935e824-5b41-49e3-aeb0-6036ad5e086d';
const dateIndex = 'settings_plan_center_history_order_idx';
const runPrefix = 'plan-center:run:';
const basePlan = {
  id: planId, title: '分页性能夹具', count: 3,
  schedule: { kind: 'daily', localTime: '09:00' }, text: {}, music: { route: 'manual' },
};
const snapshot = PlanCenterPlanSchema.parse({ ...basePlan, artistId: 'test-artist', material: { source: 'manual' } });
const localSnapshot = PlanCenterPlanSchema.parse({
  ...basePlan, count: 2, artistId: '', material: { source: 'workflow' }, outputs: { lyrics: false, cover: false, music: false },
  workflow: { mode: 'musician', inspiration: '', maxRewrites: 0, accountId, platform: 'fanqie',
    graph: { nodes: ['publish:fanqie'], edges: [] }, publications: [{ platform: 'fanqie', accountId }] },
});

function fixture(t, filename = ':memory:') {
  const samples = [];
  const repo = new Repository(filename, sample => samples.push(sample));
  t.after(() => repo.close());
  const service = { list: () => { throw Error('WHOLE_PLAN_CENTER_HISTORY_READ'); } };
  const studio = { repo, mode: 'simulation', planCenterService: () => service };
  const insert = repo.db.prepare('INSERT INTO settings(id, data) VALUES (?, ?)');
  const save = (kind, value) => {
    const id = `plan-center:${kind}:${value.id}`;
    insert.run(id, JSON.stringify({ id, value }));
  };
  const run = (id, createdAt, fields = {}) => save('run', {
    id, planId, planRevision: 1, snapshot, summaryHash: 'hash', requestId: id,
    source: 'manual', state: 'completed', stopRequested: false, createdAt, updatedAt: at, ...fields,
  });
  const item = (runId, ordinal, state = 'completed') => save('item', {
    id: `${runId}:${ordinal}`, runId, planId, ordinal, state, expectedExternalItemId: 'external', versions: [],
    material: { note: 'synthetic material'.repeat(24) }, createdAt: at, updatedAt: at,
  });
  const entry = (id, history) => ({
    kind: 'plans', sourceId: id, planId: id, original: { payload: 'legacy configuration'.repeat(50) },
    ownedHash: '0'.repeat(64), planHash: '0'.repeat(64), ownerHash: '0'.repeat(64), history,
  });
  const migration = (id, entries, state = 'applied') => save('migration', PlanCenterMigrationSchema.parse({ id, entries, state, createdAt: at }));
  const call = (method, input) => executePlanCenter(studio, `planCenter.${method}`, input);
  const page = (number, id = planId) => call('historyPage', { id, page: number });
  return { repo, samples, run, item, entry, migration, call, page };
}

test('Plan Center history pages exact legacy order, totals, scope, and completion counts', t => {
  const { repo, samples, run, item, entry, migration, call, page } = fixture(t);
  const total = 10_000;
  const legacy = { runs: Array.from({ length: 800 }, (_, index) => ({ index, text: 'migrated history'.repeat(50) })), steps: [] };
  repo.transaction(() => {
    for (let index = 0; index < total; index++) {
      const id = `run-${index}`;
      run(id, new Date(Date.parse(at) + index).toISOString());
      item(id, 1, index % 3 ? 'completed' : 'waiting');
      item(id, 2);
    }
    run('out-of-scope', '2099-12-03T00:00:00.000Z', { planId: otherPlanId });
    migration('previous', [entry(otherPlanId, { occurrences: ['old record'] })]);
    migration('current', [entry(otherPlanId, legacy), entry(planId, legacy)], 'rolled_back');
  });

  const wholeSamples = [];
  let full, fullDecoded;
  for (let repeat = 0; repeat < 3; repeat++) {
    samples.length = 0;
    const start = performance.now();
    full = call('history', { id: planId });
    wholeSamples.push(performance.now() - start);
    fullDecoded = samples.reduce((rows, sample) => rows + sample.rows, 0);
  }
  assert.equal(full.runs.length, total);
  assert.deepEqual(full.legacyHistory, legacy);
  assert.equal(fullDecoded, 30_002);

  t.mock.method(repo, 'settingsByPrefix', () => assert.fail('history page or lazy legacy route used an unbounded prefix read'));
  t.mock.method(repo, 'planCenterRowsByRunIds', () => assert.fail('history page loaded item JSON'));
  const actualPrepare = repo.prepare.bind(repo);
  const statements = [];
  t.mock.method(repo, 'prepare', sql => { statements.push(sql); return actualPrepare(sql); });
  const pageSamples = [];
  let result;
  for (let repeat = 0; repeat < 9; repeat++) {
    samples.length = 0;
    const start = performance.now();
    result = page(1);
    pageSamples.push(performance.now() - start);
    assert.equal(samples.filter(sample => sample.jsonMs > 0).reduce((rows, sample) => rows + sample.rows, 0), 20);
  }
  assert.deepEqual(result, { runs: full.runs.slice(0, 20), page: 1, pageSize: 20, total, hasLegacyHistory: true });
  assert.deepEqual(page(137).runs, full.runs.slice(2_720, 2_740));
  assert.deepEqual(page(1_000_000), { runs: full.runs.slice(-20), page: 500, pageSize: 20, total, hasLegacyHistory: true });
  assert.deepEqual(page(1_000_000, 'deleted-or-missing'), { runs: [], page: 1, pageSize: 20, total: 0, hasLegacyHistory: false });
  assert.deepEqual(call('legacyHistory', { id: planId }), legacy);

  const readSql = statements.find(sql => sql.includes(`INDEXED BY ${dateIndex}`) && /ORDER BY/u.test(sql));
  assert.ok(readSql, 'history pages must use the per-plan timestamp index');
  const query = repo.db.prepare(`EXPLAIN QUERY PLAN ${readSql}`).all(planId, 20, 0).map(row => row.detail).join(' ');
  assert.match(query, new RegExp(dateIndex));
  assert.doesNotMatch(query, /TEMP B-TREE FOR ORDER BY/u);

  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2);
  t.diagnostic(`${total} runs: ${fullDecoded}→20 decoded rows, ${bytes(full)}→${bytes(result)} bytes, medians ${median(wholeSamples)}→${median(pageSamples)} ms (Core)`);
  assert.ok(bytes(result) < bytes(full) / 100);
});

test('Plan Center history preserves millisecond ties and numbers direct run details globally', t => {
  const { run, item, call, page } = fixture(t);
  run('short-fraction', '2026-12-03T00:00:00.5Z');
  run('z-tie', '2026-12-02T19:00:00.500999-05:00', { snapshot: localSnapshot, source: 'publication_task' });
  run('a-tie', '2026-12-03T23:59:00.500111+23:59');
  run('one-ms-later', '2026-12-03T00:00:00.501Z');
  run('locally-later-but-older', '2026-12-03T19:00:00+20:00', { state: 'stopped' });
  item('z-tie', 1);
  item('z-tie', 2, 'stopped');
  run('unrelated', '2026-12-01T00:00:00Z', { planId: otherPlanId });

  const full = call('history', { id: planId });
  assert.deepEqual(full.runs.map(run => run.id), ['one-ms-later', 'a-tie', 'z-tie', 'short-fraction', 'locally-later-but-older']);
  assert.deepEqual(page(1).runs, full.runs);
  assert.equal(page(1).runs[2].local, true);
  assert.equal(page(1).runs[2].completed, 1);
  assert.equal(call('runDetail', { runId: 'a-tie' }).executionNumber, 4);
  assert.equal(call('runDetail', { runId: 'short-fraction' }).executionNumber, 2);
  assert.equal(call('runDetail', { runId: 'locally-later-but-older' }).executionNumber, 1);

  assert.equal(call('runDetail', { runId: 'one-ms-later' }).executionNumber, 5);
});

test('Plan Center history works before and after a large library builds the timestamp index in the background', async t => {
  const source = process.cwd();
  const buildRoot = path.resolve(source, '..', `${path.basename(source)}-build`);
  mkdirSync(buildRoot, { recursive: true });
  const directory = mkdtempSync(path.join(buildRoot, 'plan-history-index-'));
  const filename = path.join(directory, 'library.sqlite');
  const initial = fixture(t, filename);
  try {
    initial.run('older', '2026-12-03T01:00:00+02:00');
    initial.run('newer', '2026-12-02T20:00:00-05:00');
    initial.item('newer', 1);
    const insert = initial.repo.db.prepare('INSERT INTO settings(id, data) VALUES (?, ?)');
    insert.run(`${runPrefix}malformed`, '{');
    initial.repo.transaction(() => {
      for (let index = 0; index < 2_000; index++) insert.run(`irrelevant:${index}`, '{}');
    });
    initial.repo.db.exec(`DROP INDEX ${dateIndex}`);
  } finally {
    initial.repo.close();
  }

  const reopened = fixture(t, filename);
  const hasIndex = () => Boolean(reopened.repo.db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(dateIndex));
  try {
    assert.equal(hasIndex(), false);
    const before = reopened.page(1);
    assert.equal(before.total, 2);
    assert.deepEqual(before.runs.map(run => [run.id, run.completed]), [['newer', 1], ['older', 0]]);
    assert.equal(reopened.call('runDetail', { runId: 'newer' }).executionNumber, 2);
    await reopened.repo.waitForDeferredIndexMigration();
    assert.equal(hasIndex(), true);
    assert.deepEqual(reopened.page(1), before);
    assert.equal(reopened.call('runDetail', { runId: 'newer' }).executionNumber, 2);
  } finally {
    await reopened.repo.waitForDeferredIndexMigration();
    reopened.repo.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(filename + suffix, { force: true });
    rmdirSync(directory);
  }
});

test('Plan Center legacy history reads only the first matching entry of the latest migration', t => {
  const { entry, migration, call, page } = fixture(t);
  migration('z-newer-key-older-row', [entry(otherPlanId, { runs: ['stale'] }), entry(planId, { runs: ['stale'] })]);
  const legacy = { runs: [], notes: { retained: true } };
  migration('a-older-key-newer-row', [entry(planId, legacy), entry(planId, { runs: ['duplicate'] })], 'rolled_back');
  assert.deepEqual(call('legacyHistory', { id: planId }), legacy);
  assert.deepEqual(call('legacyHistory', { id: otherPlanId }), {});
  assert.deepEqual(page(1), { runs: [], page: 1, pageSize: 20, total: 0, hasLegacyHistory: false });
  assert.deepEqual(validate('planCenter.historyPage', { id: ` ${planId} `, page: 1 }), { id: planId, page: 1 });
  for (const input of [{ id: planId }, { id: planId, page: 0 }, { id: planId, page: 1.5 }, { id: planId, page: 1_000_001 }, { id: planId, page: 1, pageSize: 40 }]) {
    assert.throws(() => call('historyPage', input));
  }
});
