import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const schedulerWarmSamples = 30;
export const schedulerHistoryBudgets = Object.freeze({ coldReadyToTickMs: 5_000, coldTickMs: 5_000,
  coldWaitMs: 90_000, warmTickGapMaxMs: 5_000,
  tickP95Ms: 50, tickP99Ms: 100, decodedRowsP95: 200, decodedRowsMax: 200 });

export function captureIndexMigrationWarnings(stream) {
  const warnings = [];
  if (!stream) return warnings;
  let pending = '';
  stream.on('data', chunk => {
    pending = (pending + String(chunk)).slice(-2048);
    const lines = pending.split(/\r?\n/u);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.includes('Deferred SQLite index') || warnings.length >= 12) continue;
      warnings.push(line.replace(/[A-Za-z]:\\[^\s]+/gu, '<path>').replace(/https?:\/\/[^\s]+/gu, '<url>').slice(0, 300));
    }
  });
  return warnings;
}

export function seedSchedulerHistoryRows(rows, count) {
  assert.ok(Number.isInteger(count) && count > 0);
  const expiresAt = '2099-01-01T00:00:00.000Z';
  const receivedAt = '2026-12-01T00:00:00.000Z';
  for (let index = 0; index < count; index++) {
    const ordinal = String(index).padStart(6, '0');
    const planId = `scheduler-history-${ordinal}`;
    const runId = `scheduler-history-${ordinal}`;
    const requestId = `scheduler-history-${ordinal}`;
    const request = {
      requestVersion: 2, requestId, requestHash: 'a'.repeat(64), planId, planRevision: 1,
      runId, itemId: `scheduler-item-${ordinal}`, ordinal: 1, profileIdentity: 'A',
      channelId: 'scheduler-history-channel', workspaceId: 'scheduler-history-workspace',
      workspaceRef: 'scheduler-history-workspace-ref', artistId: 'scheduler-history-artist', artistRef: 'A',
      expectedExternalItemId: `scheduler-external-${ordinal}`, revision: 1,
      outputs: { lyrics: true, cover: true, music: true },
      brief: { title: 'Synthetic history', theme: '', styleTemplate: '' },
      createdAt: receivedAt, expiresAt,
    };
    rows.push(
      { id: `production-flow:plan:${planId}`, value: { id: planId, enabled: false, managedByPlanCenter: true } },
      { id: `production-flow:run:${runId}`, value: { id: runId, state: 'completed' } },
      { id: `plan-dot:request:${requestId}`, request },
      { id: `plan-dot:association:${requestId}`, association: {
        requestId, requestHash: request.requestHash, planId, runId, itemId: request.itemId,
        candidateId: `missing-candidate-${ordinal}`, draftId: 'missing-draft',
        externalItemId: request.expectedExternalItemId, revision: 1,
        channelId: request.channelId, artistRef: 'A', protocolVersion: 2,
        status: 'late', late: true, receivedAt,
      } },
    );
  }
}

export function schedulerHistoryCounts(repo) {
  const count = repo.db.prepare('SELECT count(*) AS total FROM settings WHERE id GLOB ?');
  return Object.fromEntries([
    ['productionPlans', 'production-flow:plan:*'],
    ['completedRuns', 'production-flow:run:*'],
    ['dotRequests', 'plan-dot:request:*'],
    ['dotAssociations', 'plan-dot:association:*'],
  ].map(([name, pattern]) => [name, count.get(pattern).total]));
}

export function assertSchedulerHistoryCounts(actual, expectedRows) {
  for (const name of ['productionPlans', 'completedRuns', 'dotRequests', 'dotAssociations'])
    assert.equal(actual?.[name], expectedRows, `SCHEDULER_HISTORY_SEED_COUNT_${name}`);
}

const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2));
};
const telemetryName = name => typeof name === 'string' && /^[A-Za-z0-9_.-]{1,80}$/u.test(name)
  ? name : '<redacted>';

export async function measureSchedulerHistory({ dataRoot, startedAt, readTelemetry, expectedRows, sampleTimeoutMs }) {
  const coldDeadline = Date.now() + (sampleTimeoutMs ?? schedulerHistoryBudgets.coldWaitMs);
  let warmDeadline;
  let ticks = [], database = [], errors = [], events = [];
  while (true) {
    events = readTelemetry(dataRoot, startedAt, new Date().toISOString()).filter(row => row.at >= startedAt && row.source === 'core');
    ticks = events.filter(row => row.kind === 'core-tick' && row.name === 'studio.tick' && Number.isFinite(row.durationMs));
    database = events.filter(row => row.kind === 'core-database' && row.name === 'tick' && Number.isFinite(row.rows));
    errors = events.filter(row => row.kind === 'core-tick-error');
    if (!warmDeadline && ticks.length && database.length) warmDeadline = Date.now() + (sampleTimeoutMs ?? 45_000);
    if (ticks.length >= schedulerWarmSamples + 1 && database.length >= schedulerWarmSamples + 1) break;
    if (Date.now() >= (warmDeadline ?? coldDeadline)) break;
    await delay(500);
  }
  const warmTicks = ticks.slice(1, schedulerWarmSamples + 1);
  const warmDatabase = database.slice(1, schedulerWarmSamples + 1);
  const failures = [];
  const ready = events.find(row => row.kind === 'core-startup' && row.name === 'runtime-setup');
  const coldWaitMs = ticks.length ? Date.parse(ticks[0].at) - Date.parse(startedAt) : null;
  const coldReadyToTickMs = ready && ticks.length ? Date.parse(ticks[0].at) - Date.parse(ready.at) : null;
  if (!ready) failures.push({ name: 'schedulerHistory.coreReadyMissing' });
  if (!ticks.length || !database.length)
    failures.push({ name: 'schedulerHistory.coldMissing', timeoutMs: sampleTimeoutMs ?? schedulerHistoryBudgets.coldWaitMs });
  else {
    if (coldReadyToTickMs !== null && (coldReadyToTickMs < 0 || coldReadyToTickMs > schedulerHistoryBudgets.coldReadyToTickMs))
      failures.push({ name: 'schedulerHistory.coldReadyToTickMs', actual: coldReadyToTickMs,
        budget: schedulerHistoryBudgets.coldReadyToTickMs });
    if (ticks[0].durationMs > schedulerHistoryBudgets.coldTickMs)
      failures.push({ name: 'schedulerHistory.coldTickMs', actual: ticks[0].durationMs,
        budget: schedulerHistoryBudgets.coldTickMs });
  }
  if (warmTicks.length < schedulerWarmSamples || warmDatabase.length < schedulerWarmSamples)
    failures.push({ name: 'schedulerHistory.samples', ticks: ticks.length, database: database.length,
      required: schedulerWarmSamples + 1 });
  if (errors.length) failures.push({ name: 'schedulerHistory.tickErrors', count: errors.length });
  for (let index = 0; index < Math.min(ticks.length, database.length, schedulerWarmSamples + 1); index++) {
    if (Math.abs(Date.parse(ticks[index].at) - Date.parse(database[index].at)) > 500)
      failures.push({ name: 'schedulerHistory.tickDatabasePair', index });
  }
  const ticksMs = warmTicks.map(row => row.durationMs);
  const decodedRows = warmDatabase.map(row => row.rows);
  const tickGapsMs = ticks.slice(0, schedulerWarmSamples + 1).slice(1)
    .map((row, index) => Date.parse(row.at) - Date.parse(ticks[index].at));
  const warmTickGapMaxMs = tickGapsMs.length ? Math.max(...tickGapsMs) : null;
  if (warmTickGapMaxMs !== null && (warmTickGapMaxMs < 0 || warmTickGapMaxMs > schedulerHistoryBudgets.warmTickGapMaxMs))
    failures.push({ name: 'schedulerHistory.warmTickGapMaxMs', actual: warmTickGapMaxMs,
      budget: schedulerHistoryBudgets.warmTickGapMaxMs });
  const metrics = ticksMs.length && decodedRows.length ? {
    tickP95Ms: percentile(ticksMs, .95), tickP99Ms: percentile(ticksMs, .99),
    decodedRowsP95: percentile(decodedRows, .95), decodedRowsMax: Math.max(...decodedRows),
  } : {};
  for (const name of ['tickP95Ms', 'tickP99Ms', 'decodedRowsP95', 'decodedRowsMax']) {
    const budget = schedulerHistoryBudgets[name];
    if (!Number.isFinite(metrics[name]) || metrics[name] >= budget)
      failures.push({ name: `schedulerHistory.${name}`, actual: metrics[name] ?? null, budget });
  }
  if (warmDatabase.some(row => row.rows >= expectedRows))
    failures.push({ name: 'schedulerHistory.fullHistoryRead', expectedRows, decodedRowsMax: metrics.decodedRowsMax ?? null });
  const coldMarkers = events.filter(row => row.kind === 'core-tick-phase' ||
    typeof row.name === 'string' && /(?:cold|tick)/iu.test(row.name));
  const diagnostics = ticks.length ? [database[0], ticks[0], ...events.filter(row =>
    ['core-tick-phase', 'core-tick-error', 'core-database-query'].includes(row.kind))]
    : [...coldMarkers.slice(0, 6), ...events.slice(0, 12)];
  return {
    fixture: { productionPlans: expectedRows, completedRuns: expectedRows, dotRequests: expectedRows, dotAssociations: expectedRows },
    cold: ticks.length && database.length ? { at: ticks[0].at, waitMs: coldWaitMs,
      readyToTickMs: coldReadyToTickMs,
      tickMs: ticks[0].durationMs, decodedRows: database[0].rows } : null,
    warm: { samples: warmTicks.length, databaseSamples: warmDatabase.length,
      firstAt: warmTicks[0]?.at ?? null, lastAt: warmTicks.at(-1)?.at ?? null,
      tickGapMaxMs: warmTickGapMaxMs, ...metrics },
    budgets: schedulerHistoryBudgets, tickErrors: errors.length,
    observed: { startedAt, coreEvents: events.length, firstEventAt: events[0]?.at ?? null,
      lastEventAt: events.at(-1)?.at ?? null,
      kindCounts: Object.fromEntries([...new Set(events.map(row => row.kind))].map(kind =>
        [kind, events.filter(row => row.kind === kind).length])),
      diagnostics: [...new Set(diagnostics.filter(Boolean))].slice(0, 12).map(row => ({
          at: row.at, kind: row.kind, name: telemetryName(row.name), durationMs: row.durationMs,
          rows: row.rows, sqlMs: row.sqlMs, jsonMs: row.jsonMs, count: row.count })) },
    failures, passed: failures.length === 0,
  };
}
