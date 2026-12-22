import fs from 'node:fs/promises';
import path from 'node:path';
import { constants as fsConstants } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { diagnosticRetentionMs } from '../shared/diagnostic-retention';

export type PerformanceSource = 'renderer' | 'main' | 'core';

export type PerformanceEvent = {
  kind: string;
  name: string;
  durationMs?: number;
  queueWaitMs?: number;
  sqlMs?: number;
  jsonMs?: number;
  rows?: number;
  bytes?: number;
  count?: number;
  running?: number;
  queued?: number;
  automaticQueued?: number;
  automaticCompleted?: number;
  automaticSkipped?: number;
  at?: string;
  traceId?: string;
  operationId?: string;
  lyricJobId?: string;
};

type PerformanceRow = {
  at: string;
  source: PerformanceSource;
  kind: string;
  name: string;
  durationMs?: number;
  queueWaitMs?: number;
  sqlMs?: number;
  jsonMs?: number;
  rows?: number;
  bytes?: number;
  count?: number;
  running?: number;
  queued?: number;
  automaticQueued?: number;
  automaticCompleted?: number;
  automaticSkipped?: number;
  traceId?: string;
  operationId?: string;
  lyricJobId?: string;
};

const rendererEvents = new Map([
  ['navigation', new Set(['response-start', 'dom-interactive', 'dom-content-loaded', 'load'])],
  ['render', new Set(['page-commit'])],
  ['long-task', new Set(['long-task'])],
  ['query', new Set(['snapshot', 'snapshot-revision', 'center-query', 'bridge-call', 'scheduler-state'])],
]);
const coreKinds = new Set(['core-request', 'core-tick', 'core-tick-phase', 'core-tick-error', 'core-query-phase', 'core-database', 'core-database-query']);
const corePlanWorkNames = new Set(['task.plan-linked', 'task.plan-terminal-observed', 'lyric.local-start', 'lyric.job-linked', 'lyric.doubao-local-start', 'lyric.tianyin-local-start']);
const coreStartupNames = new Set(['repository-open', 'recovery', 'studio-init', 'runtime-setup']);
const coreHealthNames = new Set(['event-loop-delay-max', 'memory-rss', 'memory-heap-used', 'database-file-bytes', 'database-wal-bytes']);
const mainKinds = new Set(['main-rpc', 'main-rpc-timeout', 'main-rpc-error', 'credential-lock']);
const startupNames = new Set(['workspace-lease', 'core-process-spawn', 'core-module-loaded', 'core-ready', 'desktop-window-load', 'desktop-ready', 'browser-ready']);
const credentialLockNames = new Set([
  'shared-operation', 'exclusive-operation', 'api-credential-status', 'api-credential-write',
  'api-credential-clear', 'api-connection-check', 'music-model-evidence', 'music-provider-operation',
  'text-provider-operation', 'image-provider-operation', 'deepseek-provider-operation',
]);
const mainHealthNames = new Set(['event-loop-delay-max', 'memory-rss', 'memory-heap-used']);
const lyricProviderPhaseName = /^(?:generate|score|title|rewrite)\.(?:queue|claim|connected|dispatch_allowed|dispatch|write_finished|response_headers|response_complete|response|unconfirmed|unsent)$/u;
const safeName = /^[A-Za-z][A-Za-z0-9_.:-]{0,119}$/u;
const safeTraceId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const maxMetric = 3_600_000;
const maxCount = 10_000_000;
const maxBytes = 8 * 1024 * 1024 * 1024;
const maxQueueRows = 4_096;
const maxBatch = 20;
const maxFlushRows = 256;
const maxDailyBytes = 32 * 1024 * 1024;
const dailyFileName = /^performance-\d{4}-\d{2}-\d{2}\.jsonl$/u;

function metric(value: unknown, max = maxMetric): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return undefined;
  return Math.round(value * 100) / 100;
}

function timestamp(value: unknown, now: number): string {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  // Keep renderer/worker clocks from moving a diagnostic outside its actual retention day.
  if (!Number.isFinite(parsed) || Math.abs(parsed - now) > 5 * 60_000) return new Date(now).toISOString();
  return new Date(parsed).toISOString();
}

export class PerformanceTelemetry {
  private readonly queue: Array<{ file: string; line: string }> = [];
  private currentFlush?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private healthTimer?: NodeJS.Timeout;
  private readonly eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  private dropped = 0;
  private failures = 0;

  constructor(
    private readonly dataRoot: string,
    private readonly now: () => number = Date.now,
    private readonly healthIntervalMs = 10_000,
  ) {
    this.timer = setInterval(() => { void this.flush(); }, 1_000);
    this.timer.unref();
    this.eventLoopDelay.enable();
    let healthSamples = 0;
    this.healthTimer = setInterval(() => {
      const maxDelayMs = this.eventLoopDelay.max / 1_000_000;
      this.record('main', {
        kind: 'main-health', name: 'event-loop-delay-max', durationMs: Number.isFinite(maxDelayMs) ? maxDelayMs : 0,
        count: this.eventLoopDelay.count,
      });
      this.eventLoopDelay.reset();

      // Memory is slower-moving and costs more to persist than the timer-lag sample.
      if (++healthSamples % 3 !== 0) return;
      const memory = process.memoryUsage();
      this.record('main', { kind: 'main-health', name: 'memory-rss', bytes: memory.rss });
      this.record('main', { kind: 'main-health', name: 'memory-heap-used', bytes: memory.heapUsed });
    }, this.healthIntervalMs);
    this.healthTimer.unref();
  }

  record(source: PerformanceSource, event: PerformanceEvent): boolean {
    const allowed = source === 'renderer'
      ? rendererEvents.get(event.kind)?.has(event.name) === true
      : source === 'core'
        ? (coreKinds.has(event.kind) && safeName.test(event.name)) ||
          (event.kind === 'core-plan-work' && corePlanWorkNames.has(event.name)) ||
          (event.kind === 'core-startup' && coreStartupNames.has(event.name)) ||
          (event.kind === 'core-health' && coreHealthNames.has(event.name))
        : (mainKinds.has(event.kind) && safeName.test(event.name) &&
          (event.kind !== 'credential-lock' || credentialLockNames.has(event.name))) ||
          (event.kind === 'main-startup' && startupNames.has(event.name)) ||
          (event.kind === 'main-health' && mainHealthNames.has(event.name)) ||
          (event.kind === 'lyric-provider-phase' && lyricProviderPhaseName.test(event.name));
    if (!allowed) {
      this.dropped++;
      return false;
    }
    const at = timestamp(event.at, this.now());
    const row: PerformanceRow = {
      at,
      source,
      kind: event.kind,
      name: event.name,
    };
    if (typeof event.traceId === 'string' && safeTraceId.test(event.traceId)) row.traceId = event.traceId;
    if ((event.kind === 'lyric-provider-phase' || event.kind === 'core-plan-work') &&
        typeof event.operationId === 'string' && safeTraceId.test(event.operationId))
      row.operationId = event.operationId;
    if (event.kind === 'lyric-provider-phase' && typeof event.lyricJobId === 'string' && safeTraceId.test(event.lyricJobId))
      row.lyricJobId = event.lyricJobId;
    const durationMs = metric(event.durationMs,
      event.kind === 'lyric-provider-phase' && event.name.endsWith('.queue') ? diagnosticRetentionMs : maxMetric);
    const queueWaitMs = metric(event.queueWaitMs);
    const sqlMs = metric(event.sqlMs);
    const jsonMs = metric(event.jsonMs);
    const rows = metric(event.rows, maxCount);
    const bytes = metric(event.bytes, maxBytes);
    const count = metric(event.count, maxCount);
    const running = metric(event.running, maxCount);
    const queued = metric(event.queued, maxCount);
    const automaticQueued = metric(event.automaticQueued, maxCount);
    const automaticCompleted = metric(event.automaticCompleted, maxCount);
    const automaticSkipped = metric(event.automaticSkipped, maxCount);
    if (durationMs !== undefined) row.durationMs = durationMs;
    if (queueWaitMs !== undefined) row.queueWaitMs = queueWaitMs;
    if (sqlMs !== undefined) row.sqlMs = sqlMs;
    if (jsonMs !== undefined) row.jsonMs = jsonMs;
    if (rows !== undefined) row.rows = rows;
    if (bytes !== undefined) row.bytes = bytes;
    if (count !== undefined) row.count = count;
    if (running !== undefined) row.running = running;
    if (queued !== undefined) row.queued = queued;
    if (automaticQueued !== undefined) row.automaticQueued = automaticQueued;
    if (automaticCompleted !== undefined) row.automaticCompleted = automaticCompleted;
    if (automaticSkipped !== undefined) row.automaticSkipped = automaticSkipped;

    const line = JSON.stringify(row) + '\n';
    if (Buffer.byteLength(line, 'utf8') > 512 || this.queue.length >= maxQueueRows) {
      this.dropped++;
      return false;
    }
    const day = at.slice(0, 10);
    const file = path.join(this.dataRoot, 'diagnostics', `performance-${day}.jsonl`);
    this.queue.push({ file, line });
    if (this.queue.length >= 64) void this.flush();
    return true;
  }

  recordBatch(source: PerformanceSource, value: unknown): number {
    const events = Array.isArray(value) ? value
      : value && typeof value === 'object' && Array.isArray((value as { events?: unknown }).events)
        ? (value as { events: unknown[] }).events : [];
    let accepted = 0;
    for (const candidate of events.slice(0, maxBatch)) {
      if (candidate && typeof candidate === 'object' && this.record(source, candidate as PerformanceEvent)) accepted++;
      else if (!candidate || typeof candidate !== 'object') this.dropped++;
    }
    this.dropped += Math.max(0, events.length - maxBatch);
    return accepted;
  }

  stats(): { queued: number; dropped: number; failures: number } {
    return { queued: this.queue.length, dropped: this.dropped, failures: this.failures };
  }

  async flush(): Promise<void> {
    if (this.currentFlush) {
      await this.currentFlush;
      return;
    }
    if (this.queue.length === 0) return;
    const flush = this.flushBatch();
    this.currentFlush = flush;
    try {
      await flush;
    } finally {
      this.currentFlush = undefined;
      if (this.queue.length >= 64) void this.flush();
    }
  }

  private async flushBatch(): Promise<void> {
    const batch = this.queue.splice(0, maxFlushRows);
    const groups = new Map<string, string[]>();
    for (const entry of batch) {
      const rows = groups.get(entry.file) ?? [];
      rows.push(entry.line);
      groups.set(entry.file, rows);
    }
    for (const [file, rows] of groups) {
      const body = rows.join('');
      try {
        const currentBytes = await this.ensureSafeTarget(file);
        if (currentBytes + Buffer.byteLength(body, 'utf8') > maxDailyBytes) {
          this.dropped += rows.length;
          continue;
        }
        await this.appendSafely(file, body);
      } catch {
        this.failures += rows.length;
      }
    }
  }

  private async ensureSafeTarget(file: string): Promise<number> {
    const root = path.resolve(this.dataRoot);
    const diagnostics = path.join(root, 'diagnostics');
    const resolvedFile = path.resolve(file);
    if (path.dirname(resolvedFile) !== diagnostics || !dailyFileName.test(path.basename(resolvedFile))) {
      throw Error('PERFORMANCE_PATH_REJECTED');
    }
    await this.assertSafeDiagnosticsDirectory(root, diagnostics);
    try {
      const fileStat = await fs.lstat(resolvedFile);
      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.nlink > 1) throw Error('PERFORMANCE_FILE_REJECTED');
      return fileStat.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  private async appendSafely(file: string, body: string): Promise<void> {
    const root = path.resolve(this.dataRoot);
    const diagnostics = path.join(root, 'diagnostics');
    const handle = await fs.open(file, fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_WRONLY, 0o600);
    try {
      await this.assertSafeDiagnosticsDirectory(root, diagnostics);
      const opened = await handle.stat();
      const currentPath = await fs.lstat(file);
      if (!currentPath.isFile() || currentPath.isSymbolicLink() || currentPath.nlink > 1 ||
        currentPath.dev !== opened.dev || currentPath.ino !== opened.ino) {
        throw Error('PERFORMANCE_FILE_CHANGED');
      }
      await handle.writeFile(body, { encoding: 'utf8' });
    } finally {
      await handle.close();
    }
  }

  private async assertSafeDiagnosticsDirectory(root: string, diagnostics: string): Promise<void> {
    const rootStat = await fs.lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Error('PERFORMANCE_ROOT_REJECTED');
    await fs.mkdir(diagnostics, { recursive: true });
    const directoryStat = await fs.lstat(diagnostics);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw Error('PERFORMANCE_DIRECTORY_REJECTED');
    const realRoot = await fs.realpath(root);
    const realDirectory = await fs.realpath(diagnostics);
    const relativeDirectory = path.relative(realRoot, realDirectory);
    if (relativeDirectory.toLowerCase() !== 'diagnostics') throw Error('PERFORMANCE_DIRECTORY_OUTSIDE_ROOT');
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = undefined;
    this.eventLoopDelay.disable();
    while (this.currentFlush || this.queue.length) await this.flush();
  }
}
