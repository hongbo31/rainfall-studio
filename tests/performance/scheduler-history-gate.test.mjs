import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import {
  assertSchedulerHistoryCounts, captureIndexMigrationWarnings, measureSchedulerHistory, schedulerHistoryCounts,
  schedulerWarmSamples, seedSchedulerHistoryRows,
} from '../../scripts/performance/scheduler-history-gate.mjs';

const expectedCounts = Object.freeze({ productionPlans: 10_000, completedRuns: 10_000,
  dotRequests: 10_000, dotAssociations: 10_000 });

function telemetry({ coldMs = 500, coldRows = 10_000, tickMs = () => 12, rows = () => 12, error = false } = {}) {
  const startedAt = new Date().toISOString();
  const events = [{ at: startedAt, source: 'core', kind: 'core-startup', name: 'runtime-setup' },
    ...Array.from({ length: schedulerWarmSamples + 1 }, (_, index) => {
    const at = new Date(Date.parse(startedAt) + index * 1000).toISOString();
    return [
      { at, source: 'core', kind: 'core-database', name: 'tick', rows: index ? rows(index) : coldRows },
      { at, source: 'core', kind: 'core-tick', name: 'studio.tick', durationMs: index ? tickMs(index) : coldMs },
    ];
    }).flat()];
  if (error) events.push({ at: startedAt, source: 'core', kind: 'core-tick-error', name: 'TEST_ERROR' });
  return { startedAt, events };
}

const measure = ({ startedAt, events }, sampleTimeoutMs = 1000) => measureSchedulerHistory({
  dataRoot: 'unused', startedAt, expectedRows: 10_000, sampleTimeoutMs, readTelemetry: () => events,
});

test('scheduler history fixture has four distinct 10k categories and rejects a wrong SQLite count', () => {
  const rows = [];
  seedSchedulerHistoryRows(rows, 10_000);
  assert.equal(rows.length, 40_000);
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.ok(rows.filter(row => row.id.startsWith('production-flow:plan:'))
    .every(row => row.value.enabled === false && row.value.managedByPlanCenter === true));
  const countByPrefix = rows.reduce((counts, row) => {
    const prefix = row.id.slice(0, row.id.lastIndexOf(':') + 1);
    counts[prefix] = (counts[prefix] ?? 0) + 1;
    return counts;
  }, {});
  assert.equal(Object.keys(countByPrefix).length, 4);
  assert.ok(Object.values(countByPrefix).every(count => count === 10_000));
  const repo = { db: { prepare: () => ({ get: pattern => ({ total: countByPrefix[pattern.slice(0, -1)] ?? 0 }) }) } };
  const actual = schedulerHistoryCounts(repo);
  assert.deepEqual(actual, expectedCounts);
  assertSchedulerHistoryCounts(actual, 10_000);
  assert.throws(() => assertSchedulerHistoryCounts({ ...actual, dotAssociations: 9_999 }, 10_000),
    /SCHEDULER_HISTORY_SEED_COUNT_dotAssociations/);
});

test('scheduler history excludes cold reconciliation from warm budgets', async () => {
  const result = await measure(telemetry());
  assert.equal(result.passed, true);
  assert.equal(result.cold.tickMs, 500);
  assert.equal(result.cold.decodedRows, 10_000);
  assert.equal(result.warm.samples, 30);
  assert.equal(result.warm.tickP95Ms, 12);
  assert.equal(result.warm.decodedRowsMax, 12);
});

test('scheduler history reports a slow cold reconciliation as a separate failure', async () => {
  const result = await measure(telemetry({ coldMs: 5_001 }));
  assert.equal(result.passed, false);
  assert.equal(result.warm.tickP95Ms, 12);
  assert.ok(result.failures.some(failure => failure.name === 'schedulerHistory.coldTickMs'));
});

test('scheduler history rejects a late first completed tick after Core ready', async () => {
  const fixture = telemetry();
  const result = await measure({ ...fixture, events: fixture.events.map(row => row.kind === 'core-startup' ? row :
    { ...row, at: new Date(Date.parse(row.at) + 6_000).toISOString() }) });
  assert.equal(result.passed, false);
  assert.equal(result.cold.readyToTickMs, 6_000);
  assert.ok(result.failures.some(failure => failure.name === 'schedulerHistory.coldReadyToTickMs'));
});

test('scheduler history fails closed when warm timer or database samples are missing', async () => {
  const fixture = telemetry();
  const withoutDatabase = fixture.events.filter(row => row.kind !== 'core-database').slice(0, 10);
  const result = await measure({ ...fixture, events: withoutDatabase }, 0);
  assert.equal(result.passed, false);
  assert.ok(result.failures.some(failure => failure.name === 'schedulerHistory.samples'));
});

test('scheduler history retains bounded redacted startup evidence when no tick arrives', async () => {
  const startedAt = new Date().toISOString();
  const result = await measure({ startedAt, events: [
    { at: startedAt, source: 'core', kind: 'core-startup', name: 'C:\\Users\\Private\\db', durationMs: 4 },
    { at: startedAt, source: 'core', kind: 'core-request', name: 'snapshot', durationMs: 5 },
  ] }, 1);
  assert.equal(result.passed, false);
  assert.equal(result.observed.coreEvents, 2);
  assert.equal(result.observed.diagnostics.length, 2);
  assert.equal(result.observed.diagnostics[0].name, '<redacted>');
  assert.ok(result.failures.some(failure => failure.name === 'schedulerHistory.coldMissing'));
});

test('scheduler history prioritizes cold tick markers after startup events', async () => {
  const startedAt = new Date().toISOString();
  const events = [...Array.from({ length: 12 }, (_, index) => ({
    at: startedAt, source: 'core', kind: 'core-startup', name: `startup-${index}`,
  })), { at: startedAt, source: 'core', kind: 'core-tick-phase', name: 'cold-tick-enter' }];
  const result = await measure({ startedAt, events }, 0);
  assert.equal(result.observed.diagnostics.length, 12);
  assert.equal(result.observed.diagnostics[0].name, 'cold-tick-enter');
});

test('scheduler history rejects high P95, P99, decoded rows and tick errors', async () => {
  const fixture = telemetry({ tickMs: index => index < 30 ? 55 : 110,
    rows: index => index < 30 ? 210 : 220, error: true });
  const result = await measure(fixture);
  assert.equal(result.passed, false);
  for (const name of ['schedulerHistory.tickP95Ms', 'schedulerHistory.tickP99Ms',
    'schedulerHistory.decodedRowsP95', 'schedulerHistory.decodedRowsMax', 'schedulerHistory.tickErrors'])
    assert.ok(result.failures.some(failure => failure.name === name), name);
});

test('scheduler history rejects one long gap between warm timer ticks', async () => {
  const fixture = telemetry();
  const result = await measure({ ...fixture, events: fixture.events.map(row =>
    row.kind === 'core-startup' || Date.parse(row.at) < Date.parse(fixture.startedAt) + 30_000 ? row :
      { ...row, at: new Date(Date.parse(row.at) + 6_000).toISOString() }) });
  assert.equal(result.passed, false);
  assert.equal(result.warm.tickGapMaxMs, 7_000);
  assert.ok(result.failures.some(failure => failure.name === 'schedulerHistory.warmTickGapMaxMs'));
});

test('scheduler history keeps bounded path-redacted index warnings', async () => {
  const stream = Readable.from(Array.from({ length: 20 }, () =>
    'Deferred SQLite index migration failed: C:\\Users\\Private\\db.sqlite\n'));
  const warnings = captureIndexMigrationWarnings(stream);
  await once(stream, 'end');
  assert.equal(warnings.length, 12);
  assert.ok(warnings.every(line => line.includes('<path>') && !line.includes('Private')));
});
