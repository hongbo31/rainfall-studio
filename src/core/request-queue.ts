/** Keeps Core work serialized while giving interactive IPC requests priority over queued timer work. */
export type CoreQueueTiming = {
  kind: 'request' | 'tick';
  label: string;
  queueWaitMs: number;
  durationMs: number;
  queueDepth?: number;
  traceId?: string;
};

type QueueJob = {
  kind: CoreQueueTiming['kind'];
  label: string;
  interactive?: boolean;
  traceId?: string;
  queueDepth?: number;
  enqueuedAt: number;
  task: () => unknown | Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  promise?: Promise<unknown>;
};

const maxRequestsBeforeTick = 8;
const tickPriorityWaitMs = 1_000;
const maxConcurrentReads = 4;
const maxPendingReads = 64;
export const coreTickIntervalMs = 1_000;

export function createCoreRequestQueue(onTiming?: (timing: CoreQueueTiming) => void) {
  const requests: QueueJob[] = [];
  const reads: QueueJob[] = [];
  let pendingTick: QueueJob | undefined;
  let running = false;
  let runningReads = 0;
  let requestsSinceTick = 0;
  const traceColdTick = process.env.RAINFALL_PERF_TRACE_COLD_TICK === '1';
  let tracedTickEnqueue = false;
  let tracedTickStart = false;

  function schedule<T>(kind: CoreQueueTiming['kind'], label: string, task: () => T | Promise<T>, interactive = false, traceId?: string) {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    const job: QueueJob = {
      kind,
      label: label.slice(0, 120),
      interactive,
      traceId,
      enqueuedAt: performance.now(),
      task,
      resolve: value => resolve(value as T),
      reject,
    };
    if (kind === 'request') requests.push(job);
    else pendingTick = job;
    void drain();
    return promise;
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (requests.length || pendingTick) {
        const interactiveIndex = requests.findIndex(job => job.interactive);
        const firstRequest = requests[0];
        const tickWasQueuedFirst = !!pendingTick && !!firstRequest && pendingTick.enqueuedAt <= firstRequest.enqueuedAt;
        const tickWaitedLongEnough = !!pendingTick && performance.now() - pendingTick.enqueuedAt >= tickPriorityWaitMs;
        const takeTick = !!pendingTick && (tickWaitedLongEnough || requestsSinceTick >= maxRequestsBeforeTick ||
          interactiveIndex < 0 && (!firstRequest || tickWasQueuedFirst));
        const job = takeTick ? pendingTick! : requests.splice(interactiveIndex >= 0 ? interactiveIndex : 0, 1)[0];
        if (takeTick) {
          pendingTick = undefined;
          requestsSinceTick = 0;
        } else requestsSinceTick++;
        job.queueDepth = requests.length + (pendingTick ? 1 : 0);
        const startedAt = performance.now();
        if (takeTick && traceColdTick && !tracedTickStart && job.label === 'studio.tick') {
          tracedTickStart = true;
          try { onTiming?.({kind:'tick',label:'studio.tick.started',queueWaitMs:Math.max(0,startedAt-job.enqueuedAt),durationMs:0,queueDepth:job.queueDepth}); }
          catch { /* Diagnostics must never interrupt queued work. */ }
        }
        try {
          const value = await job.task();
          job.resolve(value);
        } catch (error) {
          job.reject(error);
        } finally {
          try {
            onTiming?.({
              kind: job.kind,
              label: job.label,
              queueWaitMs: Math.max(0, startedAt - job.enqueuedAt),
              durationMs: Math.max(0, performance.now() - startedAt),
              queueDepth: job.queueDepth,
              ...(job.traceId ? { traceId: job.traceId } : {}),
            });
          } catch { /* Diagnostics must never interrupt queued work. */ }
        }
      }
    } finally {
      running = false;
      // An enqueue can arrive after the loop observed an empty queue but before this
      // finally block. Restart the drain without creating overlapping Core work.
      if (requests.length || pendingTick) void drain();
    }
  }

  function enqueue<T>(task: () => T | Promise<T>, label = 'core.request', traceId?: string): Promise<T> {
    // RPC method labels come from the IPC envelope. Keep the unlabeled helper and
    // startup inbox scan FIFO so timer coalescing semantics remain compatible.
    return schedule('request', label, task, label !== 'core.request' && !label.startsWith('startup.'), traceId);
  }

  function tick(task: () => void | Promise<void>, label = 'core.tick'): Promise<void> {
    if (pendingTick) return pendingTick.promise as Promise<void>;
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => { resolve = () => yes(); reject = no; });
    pendingTick = {
      kind: 'tick', label: label.slice(0, 120), enqueuedAt: performance.now(), task,
      resolve: () => resolve(), reject, promise,
    };
    if (traceColdTick && !tracedTickEnqueue && pendingTick.label === 'studio.tick') {
      tracedTickEnqueue = true;
      try { onTiming?.({kind:'tick',label:'studio.tick.enqueued',queueWaitMs:0,durationMs:0,queueDepth:requests.length+1}); }
      catch { /* Diagnostics must never interrupt queued work. */ }
    }
    void drain();
    return promise;
  }

  function drainReads() {
    while (runningReads < maxConcurrentReads && reads.length) {
      const job = reads.shift()!;
      runningReads++;
      job.queueDepth = reads.length;
      const startedAt = performance.now();
      void Promise.resolve().then(job.task).then(job.resolve, job.reject).finally(() => {
        runningReads--;
        try {
          onTiming?.({
            kind: 'request', label: job.label,
            queueWaitMs: Math.max(0, startedAt - job.enqueuedAt),
            durationMs: Math.max(0, performance.now() - startedAt),
            queueDepth: job.queueDepth,
            ...(job.traceId ? { traceId: job.traceId } : {}),
          });
        } catch { /* Diagnostics must never interrupt queued work. */ }
        drainReads();
      });
    }
  }

  /** Runs explicitly allowlisted read-only requests outside the serialized writer/tick lane. */
  function enqueueRead<T>(task: () => T | Promise<T>, label = 'core.read', traceId?: string): Promise<T> {
    if (reads.length >= maxPendingReads && runningReads >= maxConcurrentReads)
      return Promise.reject(Error('CORE_READ_QUEUE_FULL'));
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    reads.push({
      kind: 'request', label: label.slice(0, 120), traceId, enqueuedAt: performance.now(), task,
      resolve: value => resolve(value as T), reject,
    });
    drainReads();
    return promise;
  }

  return { enqueue, enqueueRead, tick };
}
