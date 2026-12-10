import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';
import { createPerformanceFixture, removePerformanceFixture } from '../scripts/performance/fixture-location.mjs';

const compiled = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Repository } from './src/core/database';
    export { Studio } from './src/core/studio';
    export { tickPlanCenter } from './src/core/plan-center-integration';
    export { listApiProfiles } from './src/core/api-profiles';
    export { recordTmeObservation } from './src/core/tme-observations';
    export { createCoreRequestQueue } from './src/core/request-queue';
    export { CoverHandoff } from './src/core/cover-handoff';
    export { CenterStore } from './src/core/plan-center/storage';
    export { DotDeliveryBridge } from './src/core/inbox/dot-delivery-bridge';
    export { DotDeliveryReceiver } from './src/core/inbox/dot-delivery-receiver';
    export { setDownloadAccount, setDownloadDirectory } from './src/core/download-archive';
    export { planCoverImage, scanCoverInbox } from './src/core/cover-inbox';
    export { observeDispatch } from './src/core/publication-queue';
    export { planFanqieAction } from './src/core/plan-fanqie';
  ` },
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
});
const mod = { exports: {} };
compileFunction(compiled.outputFiles[0].text, ['module', 'exports', 'require', '__dirname'])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { Repository, Studio, tickPlanCenter, listApiProfiles, recordTmeObservation, createCoreRequestQueue, CoverHandoff, CenterStore, DotDeliveryBridge, DotDeliveryReceiver } = mod.exports;
const Database = createRequire(import.meta.url)('better-sqlite3');

test('Studio lyric history IPC route preserves legacy full-list calls and accepts paged calls', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-lyric-list-route-'));
  const studio = new Studio(root, 'production');
  t.after(() => { studio.repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  for (const [index, title] of ['第一首', '第二首'].entries()) studio.repo.save('lyricJobs', {
    id: 'lyric-' + index, state: 'complete', phase: 'generate', reason: null, createdAt: '2026-12-01T00:00:0' + index + '.000Z',
    inspiration: title, musicianName: '测试艺人', versions: [],
  });
  const legacy = await studio.call('lyricWriting.list');
  assert.ok(Array.isArray(legacy));
  assert.equal(legacy.length, 2);
  const first = await studio.call('lyricWriting.list', { limit: 1 });
  assert.deepEqual(first.items.map(item => item.id), ['lyric-1']);
  assert.equal(first.hasMore, true);
  const second = await studio.call('lyricWriting.list', { limit: 1, cursor: first.nextCursor });
  assert.deepEqual(second.items.map(item => item.id), ['lyric-0']);
  assert.equal(second.hasMore, false);
});

test('slow timer checks coalesce while queued and schedule one follow-up while running', async () => {
  const queue = createCoreRequestQueue(), blocked = Promise.withResolvers(), checking = Promise.withResolvers();
  const events = [];
  const first = queue.enqueue(() => blocked.promise);
  const tick = () => { events.push('tick'); return checking.promise; };
  const scheduled = queue.tick(tick);
  for (let i = 0; i < 30; i++) assert.equal(queue.tick(tick), scheduled);
  const userRequest = queue.enqueue(() => events.push('user'));
  blocked.resolve();
  await first;
  await Promise.resolve();
  assert.deepEqual(events, ['tick']);
  const followUp = queue.tick(tick);
  assert.notEqual(followUp, scheduled, 'a tick requested during an active tick must run once after it finishes');
  for (let i = 0; i < 30; i++) assert.equal(queue.tick(tick), followUp);
  checking.resolve();
  await userRequest;
  assert.deepEqual(events, ['tick', 'user', 'tick']);
  await followUp;
  await queue.tick(() => events.push('next tick'));
  assert.deepEqual(events, ['tick', 'user', 'tick', 'next tick']);
});

test('inbox candidate pages keep version filters, title search, and draft joins bounded', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-inbox-page-'));
  const repo = new Repository(path.join(root, 'library.sqlite'));
  t.after(() => { repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  repo.save('drafts', { id: 'draft-current', source: 'local-inbox', draft: { title: 'Needle under rain' } });
  repo.save('drafts', { id: 'draft-old', source: 'local-inbox', draft: { title: 'Needle from before' } });
  repo.save('textCandidates', { id: 'candidate-current-1', itemKey: 'page-current-1', draftId: 'draft-current', externalItemId: 'current-1', isCurrent: true });
  repo.save('textCandidates', { id: 'candidate-old', itemKey: 'page-old', draftId: 'draft-old', externalItemId: 'old-1', isCurrent: false });
  repo.save('textCandidates', { id: 'candidate-current-2', itemKey: 'page-current-2', draftId: 'draft-current', externalItemId: 'current-2', isCurrent: true });

  const current = repo.textCandidatesPage({ currentOnly: true, limit: 1 });
  assert.deepEqual(current.items.map(item => item.id), ['candidate-current-2']);
  assert.ok(Number.isInteger(current.nextCursor));
  const next = repo.textCandidatesPage({ currentOnly: true, before: current.nextCursor, limit: 1 });
  assert.deepEqual(next.items.map(item => item.id), ['candidate-current-1']);
  assert.equal(next.nextCursor, null);

  const searched = repo.textCandidatesPage({ currentOnly: false, query: 'needle from', limit: 10 });
  assert.deepEqual(searched.items.map(item => item.id), ['candidate-old']);
  assert.equal(searched.items[0].draft.title, 'Needle from before');
});

test('inbox status polling can omit delivery history without querying history rows', () => {
  const repo = { settingsByPrefix() { throw Error('polling must not read delivery history'); } };
  const store = { repo, channel: { id: 'poll-channel' } };
  const bridge = new DotDeliveryBridge({ store, projectRoot: path.join(os.tmpdir(), 'poll-project'), inboxRoot: path.join(os.tmpdir(), 'poll-inbox') });
  const receiver = new DotDeliveryReceiver({ store, deliveriesRoot: path.join(os.tmpdir(), 'poll-deliveries'), receiptsRoot: path.join(os.tmpdir(), 'poll-receipts'), mediaRoot: path.join(os.tmpdir(), 'poll-media') });
  assert.deepEqual(bridge.status(false).states, []);
  assert.equal(bridge.status(false).historyOmitted, true);
  assert.deepEqual(receiver.status(false).states, []);
  assert.equal(receiver.status(false).historyOmitted, true);
});

test('failed requests and timer checks do not block subsequent work', async () => {
  const queue = createCoreRequestQueue();
  await assert.rejects(queue.enqueue(() => { throw Error('FAILED_REQUEST'); }), /FAILED_REQUEST/);
  await assert.rejects(queue.tick(() => { throw Error('FAILED_CHECK'); }), /FAILED_CHECK/);
  assert.equal(await queue.enqueue(() => 'ready'), 'ready');
  let checked = false;
  await queue.tick(() => { checked = true; });
  assert.equal(checked, true);
});

test('allowlisted read lane remains responsive while serialized Core work awaits external I/O', async () => {
  const queue = createCoreRequestQueue(), external = Promise.withResolvers();
  const started = Promise.withResolvers();
  const events = [];
  const slowMutation = queue.enqueue(async () => {
    events.push('mutation-started');
    started.resolve();
    await external.promise;
    events.push('mutation-finished');
  }, 'workflow.external-wait');
  await started.promise;
  const dashboard = queue.enqueueRead(() => {
    events.push('dashboard-read');
    return 'visible';
  }, 'planCenter.dashboard');
  assert.equal(await dashboard, 'visible');
  assert.deepEqual(events, ['mutation-started', 'dashboard-read']);
  external.resolve();
  await slowMutation;
  assert.deepEqual(events, ['mutation-started', 'dashboard-read', 'mutation-finished']);
});

test('Core read lane bounds concurrent work and rejects excess queued reads', async () => {
  const queue = createCoreRequestQueue(), gates = Array.from({ length: 68 }, () => Promise.withResolvers());
  let active = 0, maxActive = 0;
  const reads = gates.map((gate, index) => queue.enqueueRead(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await gate.promise;
    active--;
    return index;
  }, 'planCenter.dashboard'));
  const rejected = queue.enqueueRead(() => 'overflow', 'planCenter.dashboard');
  await assert.rejects(rejected, /CORE_READ_QUEUE_FULL/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(maxActive, 4);
  gates[0].resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(maxActive, 4);
  gates.slice(1).forEach(gate => gate.resolve());
  assert.deepEqual(await Promise.all(reads), gates.map((_, index) => index));
});

test('repository SQL and JSON timings aggregate under the request trace without row content', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-db-trace-'));
  const events = [];
  const studio = new Studio(root, 'production', { onCorePerformance: event => events.push(event) });
  t.after(() => { studio.repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const traceId = randomUUID();
  await studio.withPerformanceTrace(traceId, 'request', async () => {
    studio.repo.all('artists');
    studio.repo.settingsByPrefix('budget');
  });

  const [databaseEvent] = events.filter(event => event.kind === 'core-database');
  assert.ok(databaseEvent, JSON.stringify({ events, snapshot: studio.corePerformanceSnapshot() }));
  assert.equal(databaseEvent.name, 'request');
  assert.equal(databaseEvent.traceId, traceId);
  assert.equal(databaseEvent.count, 2);
  assert.ok(databaseEvent.rows >= 1);
  assert.ok(databaseEvent.durationMs > 0);
  assert.ok(databaseEvent.sqlMs >= 0);
  assert.ok(databaseEvent.jsonMs >= 0);
  assert.doesNotMatch(JSON.stringify(databaseEvent), /我的艺人|budget/u);

  const asyncTraceId = randomUUID();
  let finishLateQuery;
  const lateQuery = new Promise(resolve => { finishLateQuery = resolve; });
  await studio.withPerformanceTrace(asyncTraceId, 'request', () => {
    setTimeout(() => { studio.repo.all('works'); finishLateQuery(); }, 0);
  });
  await lateQuery;
  const lateEvent = events.find(event => event.kind === 'core-database-query' && event.traceId === asyncTraceId);
  assert.ok(lateEvent);
  assert.equal(lateEvent.name, 'db.read.all.works');
  assert.equal(lateEvent.count, 1);
});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-performance-'));
  const studio = new Studio(root, 'production');
  t.after(() => studio.repo.close());
  return studio;
}

test('opening a large legacy database defers non-unique indexes and keeps indexed queries available', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-large-index-migration-'));
  const filename = path.join(root, 'legacy.sqlite');
  let repo = new Repository(filename);
  repo.close();

  const probe = new Database(filename);
  const operationIndexes = probe.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='operations' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
  assert.ok(operationIndexes.length > 10, 'fixture must include the operation query indexes');
  for (const name of operationIndexes) probe.exec(`DROP INDEX IF EXISTS "${name}"`);
  probe.exec('DROP INDEX IF EXISTS runs_legacy_active_plan_idx');
  probe.exec('DROP INDEX IF EXISTS settings_publication_task_definition_active_idx');
  probe.exec('DROP INDEX IF EXISTS settings_plan_publication_run_idx');
  const insert = probe.prepare('INSERT INTO operations(id,data,operationKey) VALUES(?,?,?)');
  const insertRun = probe.prepare('INSERT INTO runs(id,data,planId,date,slot) VALUES(?,?,?,?,?)');
  const insertSetting = probe.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
  const transaction = probe.transaction(() => {
    for (let index = 0; index < 30_000; index++) {
      const id = `legacy-operation-${index}`;
      insert.run(id, JSON.stringify({ id, operationKey: id, kind: 'synthetic', result: { evidenceId: `evidence-${index}` } }), id);
    }
    for (let index = 0; index < 3_000; index++) {
      const id = `legacy-run-${index}`;
      const planId = index === 0 ? 'legacy-active-plan' : `legacy-plan-${index}`;
      const state = index === 0 ? 'waiting_external' : 'succeeded';
      insertRun.run(id, JSON.stringify({ id, planId, date: '2025-01-01', slot: '0', state }), planId, '2025-01-01', '0');
    }
    for (let index = 0; index < 3_000; index++) {
      const taskId = `legacy-task-${String(index).padStart(5, '0')}`;
      insertSetting.run(`publication-task:definition:${taskId}`, JSON.stringify({
        id: `publication-task:definition:${taskId}`,
        value: { id: taskId, title: `Legacy task ${index}`, enabled: true, deleted: false, steps: [{ kind: 'plans', planIds: [] }] },
      }));
      insertSetting.run(`plan-publication:v1:legacy-link-${index}`, JSON.stringify({
        id: `plan-publication:v1:legacy-link-${index}`,
        value: { id: `legacy-link-${index}`, runId: index === 2_999 ? 'legacy-target-run' : `legacy-run-${index}` },
      }));
    }
  });
  transaction();
  probe.close();

  const startedAt = performance.now();
  repo = new Repository(filename);
  const openMs = performance.now() - startedAt;
  t.after(async () => {
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      const count = repo.db.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='index' AND tbl_name='operations' AND name NOT LIKE 'sqlite_%'").get().total;
      if (count >= operationIndexes.length) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await repo.waitForDeferredIndexMigration();
    repo.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.ok(openMs < 500, `legacy database open took ${openMs.toFixed(1)}ms`);
  assert.equal(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='operations_evidence_idx'").get(), undefined,
    'large-table indexes should not be created on the main thread');
  assert.equal(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='runs_legacy_active_plan_idx'").get(), undefined,
    'large legacy run indexes should be deferred off the main thread');
  assert.equal(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='settings_publication_task_definition_active_idx'").get(), undefined,
    'large task definition indexes should be deferred off the main thread');
  assert.equal(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='settings_plan_publication_run_idx'").get(), undefined,
    'large publication-link indexes should be deferred off the main thread');
  const taskPageDuringMigration = repo.publicationTaskDefinitionPage('', 0, 25);
  assert.equal(taskPageDuringMigration.total, 3_000);
  assert.equal(taskPageDuringMigration.rows.length, 25,
    'task center paging must remain correct while the new definition index is building');
  assert.deepEqual(repo.legacyScheduleRunStatus('legacy-active-plan', '2025-01-02'), { scheduled: false, active: true },
    'legacy scheduling status remains correct while the partial index is being built');
  assert.equal(repo.planPublicationLinksByRunId('legacy-target-run').length, 1,
    'run-scoped publication reads must remain correct while their index is being built');
  assert.equal(repo.operationByEvidenceId('evidence-0')?.id, 'legacy-operation-0',
    'queries must fall back safely while the index worker is building indexes');
  await new Promise(resolve => setTimeout(resolve, 300));
  const indexesRemainingDuringWrite = repo.db.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='index' AND tbl_name='operations' AND name NOT LIKE 'sqlite_%'").get().total;
  assert.ok(indexesRemainingDuringWrite < operationIndexes.length, 'fixture must still be migrating indexes when the write runs');
  const concurrentWriteStartedAt = performance.now();
  const concurrentWrite = repo.save('operations', { id: 'write-during-index-migration', operationKey: 'write-during-index-migration', kind: 'synthetic' });
  const concurrentWriteMs = performance.now() - concurrentWriteStartedAt;
  assert.equal(concurrentWrite.id, 'write-during-index-migration');
  assert.ok(concurrentWriteMs < 1_000, `a concurrent write waited ${concurrentWriteMs.toFixed(1)}ms for index migration`);

  const deadline = performance.now() + 20_000;
  let remaining = operationIndexes.length;
  while (performance.now() < deadline) {
    remaining = repo.db.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='index' AND tbl_name='operations' AND name NOT LIKE 'sqlite_%'").get().total;
    if (remaining >= operationIndexes.length) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(remaining >= operationIndexes.length, `index worker completed ${remaining}/${operationIndexes.length} operation indexes`);
  await repo.waitForDeferredIndexMigration();
  assert.ok(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='runs_legacy_active_plan_idx'").get(),
    'the deferred legacy schedule index should eventually be available');
  assert.ok(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='settings_publication_task_definition_active_idx'").get(),
    'the task definition page index should eventually be available');
  assert.ok(repo.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='settings_plan_publication_run_idx'").get(),
    'the Plan Center publication-link index should eventually be available');
  repo.save('settings', { id: 'publication-task:definition:added-after-index', value: {
    id: 'added-after-index', title: 'Added after index', enabled: true, deleted: false, steps: [{ kind: 'plans', planIds: [] }],
  } });
  assert.equal(repo.publicationTaskDefinitionPage('', 0, 25).total, 3_001,
    'writes after index migration must update the active task count/page index');
});

test('text configuration reads only its settings namespace with large unrelated history', async t => {
  const studio = setup(t);
  studio.repo.transaction(() => {
    for (let index = 0; index < 4000; index++)
      studio.save('settings', { id: `unrelated-history:${index}`, value: { payload: 'x'.repeat(96) } });
    studio.save('settings', { id: 'text-config:first', config: { id: 'first', value: 'one' } });
    studio.save('settings', { id: 'text-config:second', config: { id: 'second', value: 'two' } });
  });
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'settings', 'settings UI reads must not decode unrelated settings history');
    return all(table);
  });
  assert.deepEqual(await studio.call('textConfig.list', {}), [
    { id: 'first', value: 'one' }, { id: 'second', value: 'two' },
  ]);
});

test('configuration guide returns counts without loading plan records or history', async t => {
  const prefix = 'rainfall-core-perf-fixture-', root = createPerformanceFixture(prefix);
  const studio = new Studio(path.join(root, 'library'), 'production');
  t.after(() => {
    studio.repo.close();
    removePerformanceFixture(root, prefix);
  });
  const center = studio.planCenterService();
  const byProfile = randomUUID(), byTextConfig = randomUUID();
  const putProfile = (id, providerId, modelId) => studio.repo.save('settings', {
    id: `api-profile:${id}`, providerId, kind: 'text', modelId, label: 'Synthetic', executionEnabled: false, revision: 1,
  });
  putProfile(byProfile, 'deepseek', 'deepseek-flash');
  putProfile(byTextConfig, 'codex_cli', null);
  studio.repo.save('settings', { id: `text-config:${byTextConfig}`, config: { profileId: byTextConfig, modelId: 'fixture' } });
  putProfile(randomUUID(), 'deepseek', null);
  const before = center.list().plans.length;
  const insert = studio.repo.db.prepare('INSERT INTO settings(id, data) VALUES(?, ?)');
  studio.repo.transaction(() => {
    for (let index = 0; index < 4000; index++) {
      const id = `plan-center:run:noise-${index}`;
      insert.run(id, JSON.stringify({ id, value: { unrelated: true } }));
    }
    for (const origin of ['plan', 'manual']) {
      const id = `plan-center:plan:fixture-${origin}`;
      insert.run(id, JSON.stringify({ id, value: { origin } }));
    }
  });
  const prefixes = studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo, 'settingsByPrefix', (prefix, filter) => {
    assert.ok(!prefix.startsWith('plan-center:'), `summary should not decode ${prefix}`);
    return prefixes(prefix, filter);
  });
  assert.deepEqual(await studio.call('configuration.setupStatus', {}), { profiles: 2, plans: before + 2 });
  await assert.rejects(studio.call('configuration.setupStatus', { unexpected: true }));
});

test('cover workflows resolve requests and plan ownership without scanning all settings or plans', t => {
  const studio = setup(t), workId = randomUUID(), otherWorkId = randomUUID();
  const now = new Date().toISOString();
  const owner = { id: randomUUID(), runId: randomUUID(), planId: randomUUID(), ordinal: 1,
    expectedExternalItemId: randomUUID(), state: 'queued', workId, versions: [], createdAt: now, updatedAt: now };
  studio.repo.transaction(() => {
    for (let index = 0; index < 2000; index++)
      studio.save('settings', { id: `unrelated-cover-history:${index}`, value: { payload: 'x'.repeat(120) } });
    for (let index = 0; index < 1000; index++) {
      const id = randomUUID();
      studio.save('settings', {
        id: `plan-center:item:${id}`,
        value: { id, runId: randomUUID(), planId: randomUUID(), ordinal: 1,
          expectedExternalItemId: randomUUID(), state: 'queued', workId: otherWorkId,
          versions: [], createdAt: now, updatedAt: now },
      });
    }
    studio.save('settings', { id: `plan-center:item:${owner.id}`, value: owner });
    studio.save('settings', { id: 'cover-request:target', kind: 'cover-request', request: { id: 'target', workId } });
    studio.save('settings', { id: 'cover-request:other', kind: 'cover-request', request: { id: 'other', workId: otherWorkId } });
    studio.save('settings', { id: 'cover-receipt:target', kind: 'cover-receipt', receipt: { id: 'target', workId } });
  });
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'settings', 'cover lookup must not decode the full settings table');
    return all(table);
  });

  const handoff = new CoverHandoff(studio);
  assert.deepEqual(handoff.rows('cover-request', workId).map(row => row.request.id), ['target']);
  assert.deepEqual(handoff.rows('cover-receipt', workId).map(row => row.receipt.id), ['target']);
  assert.equal(new CenterStore(studio.repo).itemForWork(workId).id, owner.id);
  assert.equal(new CenterStore(studio.repo).itemForWork(randomUUID()), undefined);
  const plan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_plan_center_item_work_idx
    WHERE id GLOB 'plan-center:item:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.workId') END = ? LIMIT 1`).all(workId);
  assert.match(plan.map(row => row.detail).join(' '), /settings_plan_center_item_work_idx/u);
});

test('model selection reads only profiles even with large unrelated history', t => {
  const studio = setup(t);
  studio.repo.transaction(() => {
    for (let i = 0; i < 500; i++) studio.save('settings', { id: 'unrelated-history:' + i, value: 'x'.repeat(4096) });
  });
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'settings', 'model checks must not decode unrelated history');
    return all(table);
  });
  assert.deepEqual(listApiProfiles(studio.repo), []);
});

test('TME observations use a bounded account/work index in a large settings table', async t => {
  const studio = setup(t);
  studio.repo.transaction(() => {
    for (let i = 0; i < 500; i++) studio.save('settings', { id: 'unrelated-history:' + i, value: 'x'.repeat(128) });
    studio.save('settings', { id: 'tme-observation:fixture', kind: 'tme-official-observation', observation: {
      id: 'fixture', workId: randomUUID(), accountId: randomUUID(), visibleAccount: 'Fixture account', remoteId: null,
      status: 'prepared', officialUrl: 'https://y.tencentmusic.com/fixture', observedAt: new Date().toISOString(),
      evidence: { summary: 'Synthetic observation fixture with sufficient detail.', reference: 'fixture.png', sha256: 'a'.repeat(64) },
      workRevision: 1, title: 'Fixture', sourceRecordingSha256: null, source: 'official_page_observation',
      verification: 'user_report', identityBasis: 'visible_account_user_report', recordingMatch: 'not_verified',
      submissionByClient: false, recordedAt: new Date().toISOString(),
    } });
  });
  const accountId = studio.repo.settingsByPrefix('tme-observation:')[0].observation.accountId;
  const observations = await studio.call('tme.observations.list', { accountId, limit: 20 });
  assert.equal(observations.length, 1);
  assert.equal(observations[0].id, 'fixture');
  const plan = studio.db.prepare(`EXPLAIN QUERY PLAN SELECT settings.data FROM settings INDEXED BY settings_tme_observation_account_idx
    WHERE settings.id GLOB 'tme-observation:*' AND json_extract(settings.data, '$.observation.accountId')=?
    ORDER BY json_extract(settings.data, '$.observation.observedAt') DESC LIMIT ?`).all(accountId, 20);
  assert.ok(plan.some(row => /settings_tme_observation_account_idx/u.test(row.detail)));
});

test('TME evidence dedupe uses its partial settings index', t => {
  const studio = setup(t), evidenceKey = 'c'.repeat(64), observation = { id: 'synthetic-observation' };
  studio.save('settings', { id: 'tme-observation:one', kind: 'tme-official-observation', evidenceKey, observation });
  const found = studio.repo.tmeObservationByEvidenceKey(evidenceKey);
  assert.equal(found?.observation.id, observation.id);
  const plan = studio.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings INDEXED BY settings_tme_observation_evidence_idx
    WHERE id GLOB 'tme-observation:*' AND json_extract(data, '$.evidenceKey')=? ORDER BY rowid LIMIT 1`).all(evidenceKey);
  assert.ok(plan.some(row => /settings_tme_observation_evidence_idx/u.test(row.detail)));
});

test('publication history selects only submitted user-receipt units through a partial index', t => {
  const studio = setup(t);
  const insert = studio.repo.db.prepare('INSERT INTO units(id,data) VALUES(?,?)');
  studio.repo.transaction(() => {
    for (let index = 0; index < 1000; index++) {
      const id = `unrelated-unit-${index}`;
      const submitted = index % 2 === 1;
      insert.run(id, JSON.stringify({ id, remoteOutcome: submitted ? 'submitted' : 'pending',
        receipt: { source: submitted ? 'platform' : 'user_report', remoteId: String(index) } }));
    }
    for (const id of ['matched-unit-a', 'matched-unit-b']) {
      insert.run(id, JSON.stringify({ id, remoteOutcome: 'submitted',
        receipt: { source: 'user_report', remoteId: id } }));
    }
  });

  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'units', 'publication history must not decode every unit');
    return all(table);
  });
  assert.deepEqual(studio.repo.submittedUserReportUnits().map(row => row.id), ['matched-unit-a', 'matched-unit-b']);
  const plan = studio.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM units INDEXED BY units_submitted_user_report_idx
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.remoteOutcome') END='submitted'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.receipt.source') END='user_report' ORDER BY rowid`).all();
  assert.ok(plan.some(row => /units_submitted_user_report_idx/u.test(row.detail)));
});

test('operation recovery and scoped TME reads use indexed slices of operation history', t => {
  const studio = setup(t), insert = studio.repo.db.prepare('INSERT INTO operations(id,data,operationKey) VALUES(?,?,?)');
  studio.repo.transaction(() => {
    for (let index = 0; index < 1500; index++) {
      const id = `unrelated-operation-${index}`;
      insert.run(id, JSON.stringify({ id, operationKey: `unrelated-key-${index}`, kind: 'text', provider: 'fixture', turnId: `turn-${index}`,
        state: index % 2 ? 'complete' : 'unknown' }), `unrelated-key-${index}`);
    }
    const rows = [
      { id: 'dispatch-one', operationKey: 'dispatch-one', kind: 'text', provider: 'fixture', turnId: 'target-turn', state: 'dispatching' },
      { id: 'tme-submit', operationKey: 'tme-submit', kind: 'tme_ai_submission', jobId: 'target-job', phase: 'submit', familyKey: 'family-target',
        state: 'complete', receiptScope: { sourceAudioSha: 'a'.repeat(64) }, result: { evidenceId: 'evidence-target' } },
      { id: 'tme-accept', operationKey: 'tme-accept', kind: 'tme_ai_submission', jobId: 'target-job', phase: 'accept', familyKey: 'family-target', state: 'complete' },
      { id: 'prepare', operationKey: 'prepare', kind: 'tme_ai_prepare', jobId: 'prepare-job', state: 'complete' },
      { id: 'provider-risk', operationKey: 'provider-risk', kind: 'text', provider: 'risky-provider', state: 'complete', costState: 'unknown' },
      { id: 'turn-risk', operationKey: 'turn-risk', kind: 'text', provider: 'fixture', turnId: 'target-turn', state: 'unknown' },
    ];
    for (const row of rows) insert.run(row.id, JSON.stringify(row), row.operationKey);
  });

  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'operations', 'active operation reads must not decode the full operation archive');
    return all(table);
  });
  assert.deepEqual(studio.repo.dispatchingOperations().map(row => row.id), ['dispatch-one']);
  assert.deepEqual(studio.repo.tmeAiOperationsByJob('tme_ai_submission', 'target-job', 'submit').map(row => row.id), ['tme-submit']);
  assert.deepEqual(studio.repo.tmeAiOperationsByJob('tme_ai_submission', 'target-job').map(row => row.id), ['tme-submit', 'tme-accept']);
  assert.deepEqual(studio.repo.tmeAiOperationsByJob('tme_ai_prepare', 'prepare-job').map(row => row.id), ['prepare']);
  assert.deepEqual(studio.repo.operationsByTurnId('target-turn', 'unknown').map(row => row.id), ['turn-risk']);
  assert.equal(studio.repo.operationByKey('tme-submit')?.id, 'tme-submit');
  assert.equal(studio.repo.operationByEvidenceId('evidence-target')?.id, 'tme-submit');
  assert.equal(studio.repo.hasProviderRiskOperation('risky-provider'), true);
  assert.equal(studio.repo.hasProviderRiskOperation('fixture'), true);
  assert.equal(studio.repo.hasProviderRiskOperation('safe-provider'), false);
  assert.equal(studio.repo.hasTmeSubmissionForFamily('family-target'), true);
  assert.equal(studio.repo.hasTmeSubmissionForAudioSha('a'.repeat(64)), true);

  const plans = [
    ['operations_dispatching_idx', `SELECT data FROM operations INDEXED BY operations_dispatching_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='dispatching' ORDER BY rowid`],
    ['operations_tme_submission_job_phase_idx', `SELECT data FROM operations INDEXED BY operations_tme_submission_job_phase_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_submission'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END='target-job'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.phase') END='submit' ORDER BY rowid`],
    ['operations_tme_prepare_job_idx', `SELECT data FROM operations INDEXED BY operations_tme_prepare_job_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END='tme_ai_prepare'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.jobId') END='prepare-job'`],
    ['operations_turn_unknown_idx', `SELECT data FROM operations INDEXED BY operations_turn_unknown_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.turnId') END='target-turn'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'`],
    ['operations_provider_risk_idx', `SELECT 1 FROM operations INDEXED BY operations_provider_risk_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.provider') END='risky-provider'
        AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='unknown'
          OR CASE WHEN json_valid(data) THEN json_extract(data, '$.costState') END='unknown') LIMIT 1`],
    ['operations_evidence_idx', `SELECT data FROM operations INDEXED BY operations_evidence_idx
      WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.result.evidenceId') END='evidence-target' ORDER BY rowid LIMIT 1`],
  ];
  for (const [index, sql] of plans) {
    const plan = studio.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
    assert.ok(plan.some(row => row.detail.includes(index)), `${index}: ${JSON.stringify(plan)}`);
  }
});

test('music polling returns only the active draft operations and candidates', async t => {
  const studio = setup(t), draftId = randomUUID(), otherDraftId = randomUUID();
  studio.repo.transaction(() => {
    for (let index = 0; index < 400; index++) {
      const id = `music-history-${index}`, operationKey = `music-history-key-${index}`;
      studio.save('operations', { id, operationKey, kind: 'music', draftId: otherDraftId, state: 'complete', songIds: [] });
      studio.save('candidates', { id: `candidate-history-${index}`, outputIdentity: `candidate-output-${index}`, draftId: otherDraftId });
    }
    studio.save('operations', { id: 'active-music', operationKey: 'active-music-key', kind: 'music', draftId, state: 'accepted', songIds: ['a', 'b'] });
    studio.save('candidates', { id: 'active-candidate', outputIdentity: 'active-output', draftId });
  });
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'operations', 'music status polling must not parse all music and workflow history');
    assert.notEqual(table, 'candidates', 'music status polling must not parse unrelated candidates');
    return all(table);
  });
  const result = await studio.call('music.list', { draftId });
  assert.deepEqual(result.operations.map(row => row.id), ['active-music']);
  assert.deepEqual(result.candidates.map(row => row.id), ['active-candidate']);
  const plan = studio.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM candidates INDEXED BY candidates_draft_idx
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.draftId') END=? ORDER BY rowid`).all(draftId);
  assert.ok(plan.some(row => /candidates_draft_idx/u.test(row.detail)));
});

test('recording TME observations deduplicates inside the observation namespace', () => {
  const workId = randomUUID(), accountId = randomUUID(), evidenceSha = 'b'.repeat(64), lookups = [], saved = [];
  const now = new Date('2026-12-01T12:00:00.000Z');
  const studio = {
    mode: 'production', now: () => now,
    get(table) {
      if (table === 'works') return { id: workId, revision: 3, title: 'Synthetic work', assets: {} };
      if (table === 'accounts') return { id: accountId, provider: 'tme' };
      throw Error('UNEXPECTED_TABLE');
    },
    save(table, row) { saved.push({ table, row }); return row; },
    repo: {
      transaction(callback) { return callback(); },
      tmeObservationByEvidenceKey(key) { lookups.push(key); return null; },
      audit() {},
    },
  };
  const result = recordTmeObservation(studio, {
    workId, accountId, visibleAccount: 'Synthetic account', remoteId: null, status: 'prepared',
    officialUrl: 'https://y.tencentmusic.com/fixture', observedAt: now.toISOString(),
    evidence: { summary: 'Synthetic evidence summary for the scoped lookup.', reference: 'fixture.png', sha256: evidenceSha },
  });
  assert.deepEqual(lookups, [evidenceSha]);
  assert.equal(saved[0].table, 'settings');
  assert.equal(saved[0].row.kind, 'tme-official-observation');
  assert.equal(result.title, 'Synthetic work');
});

test('workspace snapshot omits growing publication, material and observation collections', t => {
  const studio = setup(t);
  const snapshot = studio.snapshot();
  for (const field of ['publicationRequests', 'publicationPendingTerms', 'materialWorkbench', 'tmeObservations', 'externalTmePublications'])
    assert.equal(Object.hasOwn(snapshot, field), false, `${field} must be loaded on demand`);
});

test('repository byIds keeps database row order and ignores duplicate/missing ids', t => {
  const studio = setup(t), artistId = studio.all('artists')[0].id;
  const first = studio.saveWork({ artistId, title: 'First', story: '', lyrics: '', prompt: '', parameters: {}, rights: 'fixture', ai: 'unknown' });
  const second = studio.saveWork({ artistId, title: 'Second', story: '', lyrics: '', prompt: '', parameters: {}, rights: 'fixture', ai: 'unknown' });
  const third = studio.saveWork({ artistId, title: 'Third', story: '', lyrics: '', prompt: '', parameters: {}, rights: 'fixture', ai: 'unknown' });
  assert.deepEqual(studio.repo.byIds('works', [third.id, first.id, third.id, 'missing']).map(row => row.id), [first.id, third.id]);
  assert.equal(second.title, 'Second');
});

test('asset catalogs and normalized title checks use bounded indexed lookups', async t => {
  const studio = setup(t), ids = [];
  for (let index = 0; index < 17; index++) {
    const id = randomUUID(); ids.push(id);
    studio.save('assets', { id, sha256: String(index).padStart(64, 'a'), kind: index % 2 ? 'image' : 'audio',
      ext: index % 2 ? 'png' : 'wav', mime: index % 2 ? 'image/png' : 'audio/wav', bytes: index + 1,
      metadata: {}, createdAt: new Date(index).toISOString(), source: 'fixture', label: `asset-${index}` });
  }
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'assets', 'metadata lookup and paging must not decode the complete asset table');
    return all(table);
  });
  const page = await studio.call('assets.page', { kind: 'audio', limit: 4 });
  assert.equal(page.items.length, 4);
  assert.ok(page.nextCursor);
  const selected = await studio.call('assets.readMany', { ids: [ids[0], ids[1]] });
  assert.deepEqual(selected.map(asset => asset.id), [ids[0], ids[1]]);
  const artistId = all('artists')[0].id;
  const work = studio.saveWork({ artistId, title: '  Café　at   Dawn ', story: '', lyrics: '', prompt: '', parameters: {}, rights: 'fixture', ai: 'unknown' });
  assert.equal(studio.repo.workTitleExistsNormalized('café at dawn'), true);
  await studio.repo.waitForWorkSearchIndex();
  assert.equal(studio.repo.workTitleExistsNormalized('Cafe at Dawn'), false, 'accent marks remain distinct under the existing normalization rule');
  assert.equal(studio.repo.workTitleExistsNormalized('CAFÉ AT DAWN'), true);
  assert.equal(studio.repo.workByExactTitle(work.title)?.id, work.id);
});

test('quick publishing validates only the selected work IDs, not the complete works or bindings tables', async t => {
  const studio = setup(t), original = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'works', 'quick publishing must resolve only selected works');
    assert.notEqual(table, 'bindings', 'quick publishing must resolve bindings for one artist');
    return original(table);
  });
  await assert.rejects(studio.call('publish.quick', {
    workIds: [randomUUID()], targets: ['netease'], recordings: [], accountOverrides: {},
  }), /所选音乐已不存在/u);
});

test('quick publishing scopes historical batches, units and claims and never restarts a repeated batch', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-quick-scope-'));
  const studio = new Studio(root, 'simulation');
  t.after(() => { studio.repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const artist = await studio.call('artist.save', { name: '发布查询测试', defaults: { genre: '流行', language: '中文', voice: 'female', lyricTone: '叙事', mood: '温柔', bpmMin: 70, bpmMax: 90, duration: 180, coverStyle: '雨夜' } });
  const work = await studio.call('work.save', { title: '索引测试歌曲', artistId: artist.id, story: '测试', lyrics: '示例歌词', prompt: '本地', parameters: {}, rights: '隔离原创测试素材', ai: 'none' });
  const wav = Buffer.alloc(44 + 16000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  const installAsset = (buffer, kind, ext, mime) => {
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const id = randomUUID();
    const file = path.join(root, 'media', 'sha256', sha256.slice(0, 2), `${sha256}.${ext}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buffer);
    studio.save('assets', { id, sha256, kind, ext, mime, bytes: buffer.length, metadata: {}, createdAt: new Date().toISOString(), source: 'import' });
    return id;
  };
  const audioId = installAsset(wav, 'audio', 'wav', 'audio/wav');
  const sharp = createRequire(import.meta.url)('sharp');
  const coverBuffer = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#805a9e' } }).png().toBuffer();
  const coverId = installAsset(coverBuffer, 'image', 'png', 'image/png');
  studio.save('works', { ...studio.get('works', work.id), assets: { audio_A: audioId, cover: coverId } });
  const account = await studio.call('account.save', { provider: 'netease', name: '唯一账号', dailyLimit: 10 });
  await studio.call('binding.save', { artistId: artist.id, accountId: account.id, targets: ['netease'] });
  const input = { workIds: [work.id], targets: ['netease'], recordings: [{ workId: work.id, slot: 'audio_A' }], accountOverrides: {} };
  studio.repo.db.exec('BEGIN');
  try {
    const insert = studio.repo.db.prepare('INSERT INTO batches(id,data) VALUES (?,?)');
    for (let index = 0; index < 10000; index++) insert.run(`old-${index}`, JSON.stringify({ id: `old-${index}`, snapshotHash: `old-hash-${index}` }));
    studio.repo.db.exec('COMMIT');
  } catch (error) { studio.repo.db.exec('ROLLBACK'); throw error; }
  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.ok(!['batches', 'units', 'claims'].includes(table), `${table} should use a scoped query`);
    return all(table);
  });
  const first = await studio.call('publish.quick', input);
  assert.equal(first.started, true);
  assert.equal((await studio.call('publish.quick', input)).started, false);
  for (let index = 0; index < 7; index++) await studio.tick();
  assert.equal(studio.repo.db.prepare('SELECT count(*) AS total FROM claims').get().total, 1);
  assert.equal(studio.get('batches', first.batch.id).state, 'SUBMITTED');
  assert.equal(studio.repo.runningBatches().length, 0, 'completed batches must leave the per-tick active scope');
  assert.equal(studio.repo.batchBySnapshotHash(first.batch.snapshotHash)?.id, first.batch.id);
  const fullMs = [], scopedMs = [], runningMs = [];
  for (let sample = 0; sample < 30; sample++) {
    let startedAt = performance.now();
    all('batches');
    fullMs.push(performance.now() - startedAt);
    startedAt = performance.now();
    studio.repo.batchBySnapshotHash(first.batch.snapshotHash);
    scopedMs.push(performance.now() - startedAt);
    startedAt = performance.now();
    studio.repo.runningBatches();
    runningMs.push(performance.now() - startedAt);
  }
  const p95 = samples => samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
  const fullP95 = p95(fullMs), scopedP95 = p95(scopedMs), runningP95 = p95(runningMs);
  t.diagnostic(`10k batch lookup P95: full ${fullP95.toFixed(2)}ms, snapshot ${scopedP95.toFixed(2)}ms, running ${runningP95.toFixed(2)}ms`);
  assert.ok(scopedP95 * 5 < fullP95, 'snapshot lookup must remain bounded as publication history grows');
  assert.ok(runningP95 * 5 < fullP95, 'tick must not parse completed batch history');
  const queryPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM batches INDEXED BY batches_snapshot_hash_idx
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.snapshotHash') END=? ORDER BY rowid LIMIT 1`).all(first.batch.snapshotHash);
  assert.match(queryPlan.map(row => row.detail).join(' '), /batches_snapshot_hash_idx/);
  const runningPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM batches INDEXED BY batches_running_idx
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END='RUNNING'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.paused') END IS NOT 1 ORDER BY rowid`).all();
  assert.match(runningPlan.map(row => row.detail).join(' '), /batches_running_idx/);
});

test('batch snapshot lookup remains correct while a large legacy batch index is deferred', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-batch-index-migration-'));
  const filename = path.join(root, 'library.sqlite');
  const initial = new Repository(filename);
  initial.close();
  const legacy = new Database(filename);
  legacy.exec('DROP INDEX batches_snapshot_hash_idx; DROP INDEX batches_running_idx');
  const insert = legacy.prepare('INSERT INTO batches(id,data) VALUES (?,?)');
  legacy.transaction(() => {
    for (let index = 0; index < 2500; index++) insert.run(`batch-${index}`, JSON.stringify({
      id: `batch-${index}`, snapshotHash: `hash-${index}`,
      ...(index === 2499 ? { state: 'RUNNING', paused: false } : {}),
    }));
  })();
  legacy.close();
  const repo = new Repository(filename);
  t.after(async () => { await repo.waitForDeferredIndexMigration(); repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  assert.equal(repo.batchBySnapshotHash('hash-2499')?.id, 'batch-2499');
  assert.equal(repo.batchBySnapshotHash('missing'), undefined);
  assert.deepEqual(repo.runningBatches().map(batch => batch.id), ['batch-2499']);
  await repo.waitForDeferredIndexMigration();
  assert.equal(repo.batchBySnapshotHash('hash-0')?.id, 'batch-0');
  assert.deepEqual(repo.runningBatches().map(batch => batch.id), ['batch-2499']);
});

test('work catalog reads are bounded, cursor stable, filterable and summarized without full table reads', async t => {
  const studio = setup(t), artistId = studio.all('artists')[0].id;
  const works = [];
  for (let index = 0; index < 7; index++) {
    const work = studio.saveWork({ artistId, title: `Catalog ${index}`, story: '', lyrics: '', prompt: '', parameters: {}, rights: 'fixture', ai: 'unknown' });
    works.push(studio.save('works', { ...work, ...(index % 2 === 0 ? { alternateTitle: `Alt ${index}` } : {}),
      assets: index === 1 ? {} : { audio_A: `audio-${index}` } }));
  }

  const all = studio.repo.all.bind(studio.repo);
  t.mock.method(studio.repo, 'all', table => {
    assert.notEqual(table, 'works', 'bounded work reads must not decode the complete works table');
    return all(table);
  });

  const first = await studio.call('works.page', { limit: 3 });
  const second = await studio.call('works.page', { limit: 3, cursor: first.nextCursor });
  const third = await studio.call('works.page', { limit: 3, cursor: second.nextCursor });
  const ids = [...first.items, ...second.items, ...third.items].map(row => row.id);
  assert.deepEqual(ids, works.slice().reverse().map(row => row.id));
  assert.equal(new Set(ids).size, works.length, 'cursor pages must not repeat rows');
  assert.equal(first.items.length, 3);
  assert.ok(first.nextCursor);
  assert.equal(third.nextCursor, null);

  const filtered = await studio.call('works.page', { limit: 10, query: 'ALT 4', audioOnly: true });
  assert.deepEqual(filtered.items.map(row => row.title), ['Catalog 4']);
  const artistFiltered = await studio.call('works.page', { limit: 10, artistId });
  assert.equal(artistFiltered.items.length, works.length);
  const detail = await studio.call('work.read', { id: works[2].id });
  assert.equal(detail.title, works[2].title);

  const summary = await studio.call('works.summary', {});
  assert.equal(summary.total, works.length);
  assert.equal(summary.audioA, 6);
  assert.deepEqual(summary.recent.map(row => row.id), works.slice(-3).reverse().map(row => row.id));
});

test('workspace snapshot excludes growing and page-scoped catalog tables', t => {
  const studio = setup(t), original = studio.repo.all.bind(studio.repo);
  const forbidden = new Set(['works', 'revisions', 'bindings', 'assets', 'series', 'plans', 'batches', 'units', 'targets', 'exceptions', 'metrics', 'audit', 'completions']), reads = [];
  t.mock.method(studio.repo, 'all', table => {
    if (forbidden.has(table)) reads.push(table);
    return original(table);
  });
  const snapshot = studio.snapshot();
  assert.deepEqual(reads, [], 'workspace snapshot must not scan growing domain tables');
  for (const table of forbidden) assert.equal(Object.hasOwn(snapshot, table), false, `${table} is read from scoped APIs`);
});

test('legacy work search is indexed in background and remains complete while backfill advances', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-work-search-'));
  const filename = path.join(root, 'production', 'library.sqlite');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const legacy = new Database(filename);
  legacy.exec(`CREATE TABLE artists(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE accounts(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE works(id TEXT PRIMARY KEY, data TEXT NOT NULL, artistId TEXT);
    CREATE VIRTUAL TABLE works_search USING fts5(title, alternateTitle, tokenize='trigram');
    CREATE TABLE work_search_meta(id INTEGER PRIMARY KEY CHECK(id=1), complete INTEGER NOT NULL, lastRowId INTEGER NOT NULL);
    INSERT INTO work_search_meta(id,complete,lastRowId) VALUES(1,0,1);
    INSERT INTO works(id,data,artistId) VALUES('legacy-1','{"id":"legacy-1","title":"Legacy needle title"}',NULL);
    INSERT INTO works(id,data,artistId) VALUES('legacy-2','{"id":"legacy-2","title":"Pending needle title"}',NULL);
    INSERT INTO works_search(rowid,title,alternateTitle) SELECT rowid,json_extract(data,'$.title'),'' FROM works WHERE rowid=1;`);
  legacy.close();
  const studio = new Studio(root, 'production');
  t.after(() => studio.repo.close());

  const duringBackfill = studio.repo.workPage({ limit: 10, query: 'needle title' });
  assert.deepEqual(duringBackfill.items.map(work => work.id), ['legacy-2', 'legacy-1']);
  await studio.repo.waitForWorkSearchIndex();
  assert.equal(studio.repo.db.prepare('SELECT complete FROM work_search_meta WHERE id=1').get().complete, 1);
  assert.deepEqual(studio.repo.workPage({ limit: 10, query: 'needle title' }).items.map(work => work.id), ['legacy-2', 'legacy-1']);

  studio.save('works', { id: 'legacy-2', title: 'Updated catalog title' });
  assert.deepEqual(studio.repo.workPage({ limit: 10, query: 'pending needle' }).items, []);
  assert.deepEqual(studio.repo.workPage({ limit: 10, query: 'updated catalog' }).items.map(work => work.id), ['legacy-2']);
  assert.deepEqual(studio.repo.workPage({ limit: 10, query: 'up' }).items.map(work => work.id), ['legacy-2']);
  assert.deepEqual(studio.repo.workPage({ limit: 10, query: 'u' }).items.map(work => work.id), ['legacy-2']);
});

test('publication diagnostics read only recent unresolved exceptions and their referenced runs', async t => {
  const studio = setup(t), workId = randomUUID(), runId = randomUUID();
  studio.repo.save('runs', { id: runId, workId, state: 'waiting', step: 'lyrics' });
  studio.repo.save('runs', { id: randomUUID(), workId, state: 'succeeded', step: 'finished' });
  studio.repo.save('exceptions', { id: randomUUID(), kind: 'run', entityId: runId, state: 'open' });
  const snapshot = studio.snapshot();
  assert.equal(Object.hasOwn(snapshot, 'runs'), false);
  assert.equal(Object.hasOwn(snapshot, 'steps'), false);
  assert.equal(Object.hasOwn(snapshot, 'exceptionRuns'), false);
  assert.equal(Object.hasOwn(snapshot, 'exceptions'), false);
  const diagnostics = await studio.call('publicationDiagnostics.read', {});
  assert.deepEqual(diagnostics.exceptionRuns.map(row => row.id), [runId]);
  assert.deepEqual(diagnostics.exceptions.map(row => row.entityId), [runId]);
  assert.deepEqual((await studio.call('exceptions.summary', {})).recent.map(row => row.entityId), [runId]);
  assert.equal(studio.repo.runForWork(workId).state, 'waiting');
  assert.equal((await studio.call('run.forWork', { workId })).state, 'waiting');
});

test('publication pipeline status is read through selected work ids rather than the workspace snapshot', async t => {
  const studio = setup(t), workId = randomUUID(), otherWorkId = randomUUID();
  const first = { id: randomUUID(), workId, title: '目标作品', targets: [], state: 'queued' };
  studio.repo.save('settings', { id: `unified-publication:v1:${first.id}`, value: first });
  studio.repo.save('settings', { id: `unified-publication:v1:${randomUUID()}`, value: { ...first, id: randomUUID(), workId: otherWorkId } });
  for (let index = 0; index < 100; index++)
    studio.repo.save('settings', { id: `unrelated:${index}`, value: { index } });

  const snapshot = studio.snapshot();
  assert.equal(Object.hasOwn(snapshot, 'publicationPipelineJobs'), false);
  const jobs = await studio.call('publicationPipeline.byWorks', { workIds: [workId] });
  assert.deepEqual(jobs.map(job => job.id), [first.id]);
  const byId = await studio.call('publicationPipeline.byIds', { ids: [first.id] });
  assert.deepEqual(byId.map(job => job.id), [first.id]);

  const plan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN WITH requested(work_id) AS (SELECT value FROM json_each(?))
    SELECT settings.data FROM settings INDEXED BY settings_unified_publication_work_idx
    JOIN requested ON CASE WHEN json_valid(settings.data) THEN json_extract(settings.data, '$.value.workId') END=requested.work_id
    WHERE settings.id GLOB 'unified-publication:v1:*' ORDER BY settings.rowid`).all(JSON.stringify([workId]));
  assert.match(JSON.stringify(plan), /settings_unified_publication_work_idx/u);
});

test('publication metadata and enqueue avoid scanning 20,000 unrelated publication tasks', async t => {
  const studio = setup(t), accountId = randomUUID();
  const artistId = studio.all('artists')[0].id;
  studio.repo.save('accounts', { id: accountId, name: '合成账号', provider: 'netease', dailyLimit: 10 });
  const work = studio.saveWork({
    artistId, title: '合成待发布', story: '', lyrics: '合成歌词', prompt: '',
    parameters: {}, rights: '原创权益已核验', ai: 'generated',
  });
  const prefix = 'unified-publication:v1:';
  const interrupted = randomUUID();
  const insert = studio.repo.db.prepare('INSERT INTO settings(id, data) VALUES (?, ?)');
  studio.repo.transaction(() => {
    for (let index = 0; index < 20_000; index++) {
      const id = prefix + index;
      insert.run(id, JSON.stringify({ id, value: { id: String(index), workId: 'work-' + index,
        familyKey: 'family-' + index, title: 'unrelated', state: 'published', targets: [],
        materialSnapshot: { description: 'synthetic receipt '.repeat(30) } } }));
    }
    studio.repo.save('settings', { id: prefix + interrupted, value: {
      id: interrupted, workId: 'interrupted-work', familyKey: 'interrupted-family', state: 'preparing', targets: [], revision: 2,
    } });
  });
  const wideReads = [];
  const original = studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo, 'settingsByPrefix', (key, filter) => {
    if (key === prefix && !filter) wideReads.push(key);
    return original(key, filter);
  });
  const selection = { workIds: [work.id], targets: ['netease'], accountOverrides: { netease: accountId } };
  const begin = performance.now();
  const queued = (await studio.call('publish.simple', selection)).pipeline[0];
  assert.equal(studio.repo.get('settings', prefix + interrupted).value.state, 'reconcile_required');
  const metadata = { albumTitle: '合成专辑', albumDescription: '合成描述', artistName: '合成艺人',
    lyricist: '合成作词', composer: '合成作曲', ownLyrics: false, ownComposition: false, allowCover: false,
    aiTool: '离线合成', generatedOn: '2026-10-15', genre: '流行', language: '国语', version: '完整版', releaseMode: '审核通过即发布' };
  const saved = await studio.call('publish.metadata.save', { workId: work.id, expectedRevision: work.revision, metadata });
  const updated = (await studio.call('publicationPipeline.byWorks', { workIds: [work.id] }))[0];
  assert.equal(updated.id, queued.id);
  assert.equal(updated.materialSnapshot.metadata.lyricist, metadata.lyricist);
  assert.equal(saved.revision, work.revision + 1);
  t.diagnostic(`20,000 unrelated tasks: enqueue and metadata refresh ${(performance.now() - begin).toFixed(2)}ms; ${wideReads.length} full publication reads`);
  assert.deepEqual(wideReads, []);
  const queryPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings
    WHERE id GLOB 'unified-publication:v1:*' AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.familyKey') END=?
    ORDER BY rowid LIMIT 1`).all(updated.familyKey);
  assert.match(JSON.stringify(queryPlan), /settings_unified_publication_family_idx/u);
});

test('publication progress reads only linked jobs and their Fanqie batch members', t => {
  const studio = setup(t);
  const tmeId = randomUUID(), batchId = randomUUID(), fanqieId = batchId + ':first', siblingId = batchId + ':sibling';
  const stamp = '2026-12-01T00:00:00.000Z';
  const job = (id, contractId) => ({ id, runId: batchId, batchSize: 2, state: 'uploaded', createdAt: stamp,
    record: { stage: 'contract_pending', contract: { id: contractId, state: 'awaiting_signature' } } });
  studio.repo.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      studio.repo.save('settings', { id: 'plan-fanqie:unrelated:' + index, value: { id: 'unrelated:' + index, runId: 'other-' + index, state: 'uploaded' } });
      studio.repo.save('settings', { id: 'unified-publication:v1:unrelated:' + index, value: { id: 'unrelated:' + index, state: 'blocked' } });
    }
    studio.repo.save('settings', { id: 'unified-publication:v1:' + tmeId, value: { id: tmeId, state: 'reviewing' } });
    studio.repo.save('settings', { id: 'plan-fanqie:' + fanqieId, value: job(fanqieId, '10001') });
    studio.repo.save('settings', { id: 'plan-fanqie:' + siblingId, value: job(siblingId, '10001') });
  });
  const wide = [];
  const original = studio.repo.settingsByPrefix.bind(studio.repo);
  studio.repo.settingsByPrefix = (prefix, filter) => {
    if (!filter && ['plan-fanqie:', 'unified-publication:v1:'].includes(prefix)) wide.push(prefix);
    return original(prefix, filter);
  };
  const observed = { tmeIds: [tmeId], fanqieIds: [fanqieId] };
  let result;
  const startedAt = performance.now();
  for (let index = 0; index < 10; index++) result = mod.exports.observeDispatch(studio, observed, undefined, true);
  assert.equal(result.state, 'completed');
  assert.equal(result.unsignedUploads, 1);
  t.diagnostic(`Publication progress with 20,000 unrelated jobs: ${((performance.now() - startedAt) / 10).toFixed(2)}ms mean; ${wide.length} full history reads over 10 observations`);
  studio.repo.save('settings', { id: 'plan-fanqie:' + siblingId, value: { ...job(siblingId, '10001'), state: 'ready', record: undefined } });
  assert.equal(mod.exports.observeDispatch(studio, observed, undefined, true).state, 'action_required');
  const ownerId = randomUUID(), nextBatch = randomUUID(), readyId = nextBatch + ':ready', blockedId = nextBatch + ':blocked';
  const owner = { publicationRunId: ownerId, accountId: randomUUID(), accountKey: 'a'.repeat(64), configurationHash: 'b'.repeat(64) };
  const saveJob = (id, row) => studio.repo.save('settings', { id: 'plan-fanqie:' + id, value: { ...owner, ...row, id } });
  studio.repo.save('settings', { id: 'publication-task:run:' + ownerId, value: { state: 'running' } });
  saveJob(fanqieId, job(fanqieId, '10001'));
  saveJob(siblingId, job(siblingId, '10001'));
  saveJob(readyId, { runId: nextBatch, state: 'ready', batchSize: 2, previousBatchId: batchId, continueAfterContract: true });
  saveJob(blockedId, { runId: nextBatch, state: 'blocked', batchSize: 2 });
  const pollStartedAt = performance.now();
  for (let index = 0; index < 10; index++) {
    const pending = mod.exports.planFanqieAction(studio, 'list', { pendingOnly: true }, true);
    assert.deepEqual(pending.map(row => row.id).sort(), [fanqieId, siblingId, readyId, blockedId].sort());
  }
  t.diagnostic(`Fanqie scheduler poll with 10,000 completed jobs: ${((performance.now() - pollStartedAt) / 10).toFixed(2)}ms mean, 4 relevant records`);
  saveJob(siblingId, { ...job(siblingId, '10001'), state: 'dispatching', record: undefined });
  assert.ok(!mod.exports.planFanqieAction(studio, 'list', { pendingOnly: true }, true).some(row => row.id === readyId));
  assert.deepEqual(wide, []);
  for (const [name, field] of [['run', 'runId'], ['work', 'workId']]) {
    const plan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings
      WHERE id GLOB 'plan-fanqie:*'
        AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.${field}') END IN (SELECT value FROM json_each(?))
      ORDER BY rowid`).all(JSON.stringify([batchId]));
    assert.match(JSON.stringify(plan), new RegExp('SEARCH settings .*settings_plan_fanqie_' + name + '_idx', 'u'));
  }
});

test('Tencent publication verification reads indexed work, grant and task scopes', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const workId = randomUUID(), grantId = randomUUID(), familyKey = randomUUID(), taskId = randomUUID(), jobId = randomUUID(), linkId = randomUUID();
  repo.transaction(() => {
    const insert = repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for(let index=0;index<10_000;index++){
      for(const [prefix,value] of [
        ['tme-ai-prepare:grant:',{input:{workId:'work-'+index},familyKey:'family-'+index}],
        ['tme-ai-prepare:job:',{workId:'work-'+index,grantId:'grant-'+index,familyKey:'family-'+index}],
        ['plan-publication:v1:',{publicationTaskId:'task-'+index}],
      ]){
        const id=prefix+index;
        insert.run(id,JSON.stringify({id,value}));
      }
    }
    repo.save('settings',{id:'tme-ai-prepare:grant:'+grantId,value:{input:{workId},familyKey}});
    repo.save('settings',{id:'tme-ai-prepare:job:'+jobId,value:{workId,grantId,familyKey}});
    repo.save('settings',{id:'plan-publication:v1:'+linkId,value:{publicationTaskId:taskId}});
  });
  const queries = [
    { glob:'tme-ai-prepare:grant:*',field:'input.workId',id:workId,rowId:'tme-ai-prepare:grant:'+grantId,index:'settings_tme_prepare_grant_work_idx',read:()=>repo.tmePreparationRows('grantsForWork',workId) },
    { glob:'tme-ai-prepare:grant:*',field:'familyKey',id:familyKey,rowId:'tme-ai-prepare:grant:'+grantId,index:'settings_tme_prepare_grant_family_idx',read:()=>repo.tmePreparationRows('grantsForFamily',familyKey) },
    { glob:'tme-ai-prepare:job:*',field:'workId',id:workId,rowId:'tme-ai-prepare:job:'+jobId,index:'settings_tme_prepare_job_work_idx',read:()=>repo.tmePreparationRows('jobsForWork',workId) },
    { glob:'tme-ai-prepare:job:*',field:'grantId',id:grantId,rowId:'tme-ai-prepare:job:'+jobId,index:'settings_tme_prepare_job_grant_idx',read:()=>repo.tmePreparationRows('jobsForGrant',grantId) },
    { glob:'tme-ai-prepare:job:*',field:'familyKey',id:familyKey,rowId:'tme-ai-prepare:job:'+jobId,index:'settings_tme_prepare_job_family_idx',read:()=>repo.tmePreparationRows('jobsForFamily',familyKey) },
    { glob:'plan-publication:v1:*',field:'publicationTaskId',id:taskId,rowId:'plan-publication:v1:'+linkId,index:'settings_plan_publication_task_idx',read:()=>repo.planPublicationLinksByTaskIds([taskId]) },
  ];
  for(const query of queries){
    assert.deepEqual(query.read().map(row=>row.id),[query.rowId]);
    const plan=repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings
      WHERE id GLOB '${query.glob}'
        AND CASE WHEN json_valid(data) THEN json_extract(data,'$.value.${query.field}') END IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([query.id]));
    assert.match(JSON.stringify(plan),new RegExp('SEARCH settings .*'+query.index,'u'));
  }
  const mean=(read)=>{
    const start=performance.now();
    for(let repeat=0;repeat<10;repeat++)for(const query of queries)read(query);
    return (performance.now()-start)/10;
  };
  const indexed=mean(query=>query.read());
  const prefixFiltered=mean(query=>repo.settingsByPrefix(query.glob.slice(0,-1),{path:'$.value.'+query.field,values:[query.id]}));
  t.diagnostic(`Six verification lookups with 30,000 unrelated rows: prefix-filtered ${prefixFiltered.toFixed(2)}ms, indexed ${indexed.toFixed(2)}ms mean`);
});

test('Tencent final submission lists a work and locates the existing recording family through indexes', t => {
  const repo = new Repository(':memory:');
  t.after(() => repo.close());
  const workId = randomUUID(), familyKey = randomUUID(), id = 'tme-ai-submission:' + randomUUID();
  repo.transaction(() => {
    const insert = repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for (let index = 0; index < 20_000; index++) {
      const id = 'tme-ai-submission:history-' + index;
      insert.run(id, JSON.stringify({ id, value: { workId: 'work-' + index, familyKey: 'family-' + index, state: 'reviewing' } }));
    }
    repo.save('settings', { id, value: { workId, familyKey } });
  });
  const checks = [['workId', workId, 'settings_tme_submission_work_idx'], ['familyKey', familyKey, 'settings_tme_submission_family_idx']];
  for (const [field, key, index] of checks) {
    assert.deepEqual(repo.tmeSubmissionRows(field, key).map(row => row.id), [id]);
    const statement = repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM settings WHERE id GLOB 'tme-ai-submission:*'
      AND CASE WHEN json_valid(data) THEN json_extract(data, '$.value.${field}') END IN (SELECT value FROM json_each(?))`);
    assert.match(JSON.stringify(statement.all(JSON.stringify([key]))), new RegExp('SEARCH settings .*' + index, 'u'));
  }
  const mean = read => {
    const now = performance.now();
    for (let repeat = 0; repeat < 10; repeat++) for (const [field, key] of checks) read(field, key);
    return (performance.now() - now) / 10;
  };
  const scan = mean((field, key) => repo.settingsByPrefix('tme-ai-submission:').filter(row => row.value[field] === key));
  const indexed = mean((field, key) => repo.tmeSubmissionRows(field, key));
  t.diagnostic(`20,000 unrelated submission rows: work and family reads ${scan.toFixed(2)}→${indexed.toFixed(2)}ms mean`);
});

test('album creation lookup uses the plan, account and selection index with unrelated history', t => {
  const repo=new Repository(':memory:');
  t.after(()=>repo.close());
  const planId=randomUUID(),accountId=randomUUID(),selectionHash='a'.repeat(64);
  const ids=['earlier','later'];
  repo.transaction(()=>{
    const insert=repo.db.prepare('INSERT INTO settings(id,data) VALUES(?,?)');
    for(let index=0;index<20_000;index++){
      const id='plan-albums:v1:operation:other-'+index;
      insert.run(id,JSON.stringify({id,value:{kind:'create',planId:'plan-'+index,scope:{accountId},selectionHash}}));
    }
    for(const key of ids){
      const id='plan-albums:v1:operation:'+key;
      repo.save('settings',{id,value:{kind:'create',planId,scope:{accountId},selectionHash}});
    }
  });
  const read=()=>repo.firstPlanAlbumCreation(planId,accountId,selectionHash);
  const baseline=()=>repo.settingsByPrefix('plan-albums:v1:operation:').find(({value:v})=>
    v.kind==='create'&&v.planId===planId&&v.scope.accountId===accountId&&v.selectionHash===selectionHash);
  assert.equal(read().id,'plan-albums:v1:operation:'+ids[0]);
  assert.equal(read().id,baseline().id);
  assert.equal(repo.firstPlanAlbumCreation(planId,randomUUID(),selectionHash),undefined);
  const mean=operation=>{
    const started=performance.now();
    for(let i=0;i<10;i++)operation();
    return (performance.now()-started)/10;
  };
  t.diagnostic(`20,000 unrelated album operations: prefix scan ${mean(baseline).toFixed(2)}ms, indexed creation ${mean(read).toFixed(2)}ms mean`);
});

test('an existing database rebuilds the work-run index and returns the first unresolved run', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-work-run-index-'));
  let studio = new Studio(root, 'production');
  t.after(() => { studio.repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const workId = randomUUID();
  studio.repo.save('runs', { id: randomUUID(), workId, state: 'succeeded' });
  const waiting = { id: randomUUID(), workId, state: 'waiting', step: 'lyrics' };
  studio.repo.save('runs', waiting);
  studio.repo.save('runs', { id: randomUUID(), workId, state: 'failed' });
  studio.repo.db.exec('DROP INDEX runs_work_id_idx');
  studio.repo.close();
  studio = new Studio(root, 'production');

  const index = studio.repo.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='runs_work_id_idx'").get();
  const queryPlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT data FROM runs INDEXED BY runs_work_id_idx
    WHERE CASE WHEN json_valid(data) THEN json_extract(data, '$.workId') END = ?
      AND (CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END IS NULL
        OR CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END != 'succeeded')
    ORDER BY rowid LIMIT 1`).all(workId);
  assert.ok(index);
  assert.match(JSON.stringify(queryPlan), /runs_work_id_idx/u);
  assert.equal(studio.repo.runForWork(workId).id, waiting.id);
});

test('legacy completion refresh uses work/run scoped history and resolves only matching import exceptions', t => {
  const studio = setup(t), artist = studio.repo.all('artists')[0];
  const workId = randomUUID(), runId = randomUUID(), audioId = randomUUID();
  studio.repo.save('works', { id: workId, artistId: artist.id, title: 'Scoped workflow fixture', assets: { audio_A: audioId } });
  studio.repo.save('runs', { id: runId, workId, artistId: artist.id, state: 'waiting_external', step: 'generation', checkpoints: { candidate: 'manual' } });
  for (const [name, state] of [['lyrics', 'succeeded'], ['generation', 'waiting_external'], ['candidate', 'waiting_confirmation'], ['cover', 'waiting_external'], ['finished', 'waiting_confirmation']])
    studio.repo.save('steps', { id: `${runId}:${name}`, runId, name, state, outputRefs: [] });
  const exception = { id: randomUUID(), kind: 'run', entityId: runId, code: 'GENERATION_MANUAL_IMPORT', state: 'open' };
  studio.repo.save('exceptions', exception);
  studio.repo.save('exceptions', { id: randomUUID(), kind: 'run', entityId: randomUUID(), code: 'GENERATION_MANUAL_IMPORT', state: 'open' });
  const all = studio.repo.all.bind(studio.repo);
  studio.repo.all = table => {
    if (['runs', 'steps', 'exceptions', 'completions'].includes(table)) throw Error(`FULL_HISTORY_SCAN:${table}`);
    return all(table);
  };

  studio.refreshRunForWork(workId);
  assert.equal(studio.repo.get('runs', runId).step, 'candidate');
  assert.equal(studio.repo.get('exceptions', exception.id).state, 'resolved');
  const resumed = studio.confirmRun(runId, 'candidate');
  assert.equal(resumed.step, 'cover');
  assert.equal(resumed.state, 'waiting_external');
  const reopened = studio.exception('run', runId, 'GENERATION_MANUAL_IMPORT', 'not_applicable');
  assert.notEqual(reopened.id, exception.id);
  assert.equal(reopened.state, 'open');
});

test('legacy completion checks preserve first historical run order without scanning tables', t => {
  const studio = setup(t), artist = studio.repo.all('artists')[0];
  const workId = randomUUID(), firstRunId = randomUUID(), laterRunId = randomUUID();
  const audioId = randomUUID(), coverId = randomUUID(), completionId = randomUUID();
  studio.repo.save('works', { id: workId, artistId: artist.id, title: 'Completed fixture', lyrics: 'fixture lyrics',
    rights: 'Owned fixture rights', ai: 'assisted', config: { voice: 'vocal' }, assets: { audio_A: audioId, cover: coverId }, revision: 1 });
  studio.repo.save('runs', { id: firstRunId, workId, artistId: artist.id, state: 'succeeded', step: 'publish' });
  studio.repo.save('runs', { id: laterRunId, workId, artistId: artist.id, state: 'waiting_external', step: 'generation' });
  for (const [name, outputRefs] of [['lyrics', [workId]], ['generation', [audioId]], ['candidate', [audioId]], ['cover', [coverId]]])
    studio.repo.save('steps', { id: `${firstRunId}:${name}`, runId: firstRunId, name, state: 'succeeded', outputRefs });
  const completion = { id: completionId, workId, planKey: 'manual', active: true };
  studio.repo.save('completions', completion);
  const all = studio.repo.all.bind(studio.repo);
  studio.repo.all = table => {
    if (['runs', 'steps', 'exceptions', 'completions'].includes(table)) throw Error(`FULL_HISTORY_SCAN:${table}`);
    return all(table);
  };
  studio.locate = () => ({ file: 'synthetic-only' });

  const result = studio.complete(workId);
  assert.equal(result.id, completionId);
  assert.equal(studio.repo.firstRunForWork(workId).id, firstRunId);
});

test('stopped plan history does not cause a full dashboard read for every item', t => {
  const studio = setup(t), center = studio.planCenterService();
  const artistId = studio.all('artists')[0].id;
  for (let i = 0; i < 12; i++) {
    const plan = center.save({ expectedRevision: null, plan: {
      id: randomUUID(), title: '后台检查样本', artistId, enabled: false,
      schedule: { kind: 'daily', localTime: '09:00' }, count: 2, theme: '晚风',
      material: { source: 'dot', channel: 'fixture', identity: 'fixture' },
      text: { threshold: 75, maxRewrites: 2, maxScoreRetries: 2 },
      music: { route: 'manual', versionPolicy: 'first' }, publishTargets: [],
      catchUp: { mode: 'latest', limit: 1 },
    } });
    const preview = center.preview({ id: plan.id });
    const run = center.run({ id: plan.id, expectedRevision: plan.revision, summaryHash: preview.summaryHash,
      requestId: randomUUID(), source: 'manual' });
    center.stop({ runId: run.id });
  }
  const before = center.list();
  const list = center.list.bind(center);
  let dashboardReads = 0;
  t.mock.method(center, 'list', () => { dashboardReads++; return list(); });
  tickPlanCenter(studio);
  assert.ok(dashboardReads < 12, `one tick read the entire plan dashboard ${dashboardReads} times`);
  assert.deepEqual(list(), before, 'checking settled history must not change it');
});

test('active plan cover, archive, retry and stop avoid unrelated plan history on the Core path', async t => {
  const prefix = 'rainfall-core-perf-fixture-', root = createPerformanceFixture(prefix);
  const studio = new Studio(path.join(root, 'library'), 'production');
  t.after(() => {
    studio.repo.close();
    removePerformanceFixture(root, prefix);
  });
  const center = studio.planCenterService(), store = new CenterStore(studio.repo);
  const artistId = studio.all('artists')[0].id;
  const downloadRoot = path.join(root, 'downloads');
  fs.mkdirSync(downloadRoot);
  const { setDownloadAccount, setDownloadDirectory } = mod.exports;
  const accountId = randomUUID();
  studio.repo.save('accounts', { id: accountId, name: '合成账号', provider: 'fanqie' });
  setDownloadDirectory(studio.repo, { root: downloadRoot, expectedRevision: 0 });
  setDownloadAccount(studio.repo, { accountId, expectedRevision: 1 });
  const start = cover => {
    const id = randomUUID(), title = cover ? '等待封面' : '本地归档';
    const plan = center.save({ expectedRevision: null, plan: {
      id, artistId, title, songType: 'vocal', schedule: { kind: 'once', date: '2099-01-01', localTime: '10:00' },
      material: { source: 'creation' }, creationDraft: { title, lyrics: '离线测试歌词', style: '民谣' },
      outputs: { lyrics: true, cover, music: false }, music: { route: 'manual' }, text: {},
    } });
    const preview = center.preview({ id });
    const run = center.run({ id, expectedRevision: plan.revision, summaryHash: preview.summaryHash, requestId: randomUUID(), source: 'manual' });
    return { run, item: store.all('item', { field: 'runId', values: [run.id] })[0] };
  };
  const waiting = start(true), archived = start(false), retrying = start(false);
  const failed = center.claim({ runId: retrying.run.id, itemId: retrying.item.id, stage: 'materials' });
  assert.ok(failed.id);
  center.record({ attemptId: failed.id, status: 'failed', reason: 'OFFLINE_FIXTURE' });

  const insert = studio.repo.db.prepare('INSERT INTO settings(id, data) VALUES(?, ?)');
  studio.repo.transaction(() => {
    const put = (kind, value) => {
      const id = store.key(kind, value.id);
      insert.run(id, JSON.stringify({ id, value }));
    };
    for (let i = 0; i < 10_000; i++) {
      const runId = `unrelated-run-${i}`, itemId = `unrelated-item-${i}`;
      put('run', { ...retrying.run, id: runId, state: 'stopped', stopRequested: true });
      put('item', { ...retrying.item, id: itemId, runId, state: 'stopped' });
      put('stage', { ...failed, id: `unrelated-stage-${i}`, runId, itemId, state: 'failed' });
      const coverKey = `cover-inbox:unrelated-${i}`;
      insert.run(coverKey, JSON.stringify({ id: coverKey, value: { workId: itemId, state: 'received' } }));
    }
  });
  const fullReads = [];
  const prefixes = studio.repo.settingsByPrefix.bind(studio.repo);
  t.mock.method(studio.repo, 'settingsByPrefix', (prefix, filter) => {
    if (!filter && /^(plan-center:(plan|run|item|stage|publish|album|occurrence):|cover-inbox:)$/.test(prefix)) fullReads.push(prefix);
    return prefixes(prefix, filter);
  });

  const retried = await studio.call('planCenter.retry', { attemptId: failed.id });
  assert.equal(retried.ordinal, 2);
  const tickSamples = [];
  for (let i = 0; i < 30; i++) {
    const startedAt = performance.now();
    tickPlanCenter(studio);
    tickSamples.push(performance.now() - startedAt);
  }
  assert.equal(store.get('run', archived.run.id).state, 'completed');
  assert.equal(store.get('run', retrying.run.id).state, 'completed');
  assert.equal(store.get('stage', retried.id).state, 'succeeded');
  const attempts = store.stagesForRunItem(waiting.run.id, waiting.item.id);
  assert.deepEqual(attempts.map(attempt => [attempt.stage, attempt.state]), [['cover', 'waiting']]);
  const { planCoverImage, scanCoverInbox } = mod.exports;
  assert.deepEqual(planCoverImage(studio, 'list', {}), [], 'no configured image model authorizes external generation');
  await scanCoverInbox(studio);
  const waitingItem = store.get('item', waiting.item.id);
  assert.equal(waitingItem.state, 'waiting');
  const coverEntries = studio.repo.coverInboxRows({ state: 'waiting' });
  assert.equal(coverEntries.length, 1);
  assert.equal(coverEntries[0].value.workId, waitingItem.workId);
  assert.deepEqual(studio.repo.coverInboxRows({ workId: waitingItem.workId }), coverEntries);
  assert.equal((await studio.call('planCenter.stop', { runId: waiting.run.id })).state, 'stopped');
  assert.equal(store.get('run', 'unrelated-run-9999').state, 'stopped');
  for (const index of ['settings_cover_inbox_waiting_idx', 'settings_cover_inbox_work_idx']) {
    studio.repo.db.exec(`DROP INDEX ${index}`);
    studio.repo.deferredIndexes.add(index);
  }
  assert.deepEqual(studio.repo.coverInboxRows({ state: 'waiting' }), coverEntries);
  assert.deepEqual(studio.repo.coverInboxRows({ workId: waitingItem.workId }), coverEntries);
  tickSamples.sort((left, right) => left - right);
  const p95 = tickSamples[Math.ceil(tickSamples.length * .95) - 1];
  t.diagnostic(`10,000 stopped histories: active tick P95 ${p95.toFixed(2)}ms, full-history reads ${fullReads.length}`);
  assert.equal(fullReads.length, 0, `full history read from: ${[...new Set(fullReads)].join(', ')}`);
  assert.ok(p95 <= 50, `active tick exceeded 50ms budget: ${p95.toFixed(2)}ms`);
});

test('legacy scheduler never parses run history and only checks due plans by index', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rainfall-legacy-tick-'));
  const now = new Date('2026-12-01T12:01:00.000Z');
  const studio = new Studio(root, 'production', { now: () => new Date(now) });
  t.after(() => { studio.repo.close(); fs.rmSync(root, { recursive: true, force: true }); });
  studio.lastTick = new Date('2026-12-01T12:00:00.000Z');
  studio.inboxTickAt = Date.now();
  studio.dailyScheduler = () => ({ tick: async () => undefined });
  studio.productionFlowService = () => ({ tick: async () => undefined });
  const emptyPlanCenterRows = { plans: [], runs: [], items: [], stageAttempts: [], publishAttempts: [], albumBindings: [] };
  studio.planCenterService = () => ({ list: () => emptyPlanCenterRows,
    schedulerSnapshot: () => ({ runs: [], items: [], stageAttempts: [], publishAttempts: [], albumBindings: [] }),
    synchronizationSnapshot: () => ({ runs: [], items: [], stageAttempts: [] }) });
  const artistId = studio.all('artists')[0].id;
  const insertRun = studio.repo.db.prepare('INSERT INTO runs(id,data,planId,date,slot) VALUES(?,?,?,?,?)');
  studio.repo.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const id = `history-run-${i}`;
      insertRun.run(id, JSON.stringify({ id, planId: `history-plan-${i}`, date: '2025-01-01', slot: '0', state: 'succeeded' }),
        `history-plan-${i}`, '2025-01-01', '0');
    }
    for (const id of ['due-plan-new', 'due-plan-already', 'due-plan-active']) {
      studio.save('plans', {
        id, artistId, title: `合成计划 ${id}`, enabled: true,
        timezone: 'UTC', time: '12:01', story: 'synthetic', overrides: {}, revision: 1,
        checkpoints: { lyrics: 'manual', candidate: 'manual', cover: 'manual', finished: 'manual' },
      });
    }
    insertRun.run('already-scheduled', JSON.stringify({ id: 'already-scheduled', planId: 'due-plan-already', date: '2026-12-01', slot: 'daily', state: 'succeeded' }),
      'due-plan-already', '2026-12-01', 'daily');
    insertRun.run('still-active', JSON.stringify({ id: 'still-active', planId: 'due-plan-active', date: '2026-11-30', slot: 'daily', state: 'waiting_external' }),
      'due-plan-active', '2026-11-30', 'daily');
    insertRun.run('cancelled-history', JSON.stringify({ id: 'cancelled-history', planId: 'history-plan-cancelled', date: '2026-11-30', slot: 'daily', state: 'cancelled' }),
      'history-plan-cancelled', '2026-11-30', 'daily');
    insertRun.run('missing-state-history', JSON.stringify({ id: 'missing-state-history', planId: 'history-plan-missing-state', date: '2026-11-30', slot: 'daily' }),
      'history-plan-missing-state', '2026-11-30', 'daily');
  });
  const read = studio.repo.all.bind(studio.repo);
  let runTableReads = 0;
  t.mock.method(studio.repo, 'all', table => {
    if (table === 'runs') runTableReads++;
    return read(table);
  });

  await studio.tick();

  assert.equal(runTableReads, 0, 'a scheduler tick must not parse all run history');
  assert.equal(studio.repo.db.prepare("SELECT count(*) n FROM runs WHERE planId GLOB 'due-plan-*'").get().n, 3);
  assert.equal(studio.repo.db.prepare("SELECT count(*) n FROM runs WHERE planId='due-plan-new'").get().n, 1);
  assert.deepEqual(studio.repo.legacyScheduleRunStatus('due-plan-already', '2026-12-01'), { scheduled: true, active: false });
  assert.deepEqual(studio.repo.legacyScheduleRunStatus('due-plan-active', '2026-12-01'), { scheduled: false, active: true });
  assert.deepEqual(studio.repo.legacyScheduleRunStatus('history-plan-cancelled', '2026-12-01'), { scheduled: false, active: false });
  assert.deepEqual(studio.repo.legacyScheduleRunStatus('history-plan-missing-state', '2026-12-01'), { scheduled: false, active: true });
  const activePlan = studio.repo.db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM runs INDEXED BY runs_legacy_active_plan_idx
    WHERE planId=? AND COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.state') END, '') NOT IN ('succeeded','cancelled') LIMIT 1`).all('due-plan-active');
  assert.match(JSON.stringify(activePlan), /runs_legacy_active_plan_idx/u);
});
