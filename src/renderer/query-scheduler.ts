import { recordRendererSchedulerState } from "./performance-observer";

export type RendererQueryPriority = "interactive" | "automatic";

export type RendererQuerySubscription<T> = {
  promise: Promise<T>;
  cancel: () => void;
  isRunning: () => boolean;
};

type Subscriber = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  settled: boolean;
};

type QueryJob = {
  key: unknown;
  load: () => Promise<unknown>;
  priority: RendererQueryPriority;
  order: number;
  state: "queued" | "running";
  subscribers: Set<Subscriber>;
};

export type RendererQuerySchedulerOptions = {
  maxConcurrentReads?: number;
  maxPendingReads?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  now?: () => number;
};

let rendererQueryDispatchDepth = 0;

export function isRendererQueryDispatch() {
  return rendererQueryDispatchDepth > 0;
}

export function rendererQueryRpcKey(mode: string, method: string, input?: unknown) {
  let payload = "undefined";
  try { payload = JSON.stringify(input) ?? "undefined"; }
  catch { payload = String(input); }
  return `rpc:${mode}:${method}:${payload}`;
}

const rendererReadMethods = new Set([
  "runtime", "snapshot", "snapshot.workspace", "snapshot.revision", "accountIdentity.list", "accountSession.status",
  "accountLocalArtist.list", "accountLocalArtist.read",
  "apiProfile.list", "generationConfig.read", "promptLibrary.list", "promptLibrary.get",
  "dailyPlan.list", "downloadArchive.read", "planCenter.list", "planCenter.dashboard", "planCenter.listPreferences",
  "planCenter.history", "planCenter.historyPage", "planCenter.legacyHistory", "planCenter.runDetail", "textConfig.list", "configuration.setupStatus", "lyricWriting.list",
  "lyricWriting.read", "creationTasks.taskStatus", "music.list", "planAlbums.capabilities",
  "planAlbums.catalog", "planAlbums.status", "cover.list", "cover.inboxStatus", "materials.list",
  "inbox.listCandidates", "inbox.status", "tme.list", "tme.batches", "publish.history",
  "fanqie.workIds.status",
  "publicationTasks.list", "publicationTasks.page", "publicationTasks.plans", "publicationTasks.plansByIds", "publicationTasks.plansPage",
  "publicationTasks.history", "publicationTasks.historyPage", "publicationTasks.timelinePage",
  "appUpdate.status", "automation.screenshot.history", "lyrics.preview", "run.forWork",
  "publish.preview", "planAlbums.preview", "tme.preview", "work.read", "works.readMany", "works.page", "works.summary",
  "assets.readMany", "assets.page", "bindings.forArtist", "revisions.forWork", "series.list", "series.page",
  "exceptions.summary", "publicationDiagnostics.read",
  "publicationPipeline.byWorks", "publicationPipeline.byIds",
]);

export function isRendererReadMethod(method: string) {
  return rendererReadMethods.has(method);
}

export function rendererQueryError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

export function isRendererQueryCancelled(error: unknown) {
  return error instanceof Error && (error as Error & { code?: string }).code === "RENDERER_QUERY_CANCELLED";
}

/**
 * Schedules renderer reads across the whole app. Same-key reads share one execution;
 * explicit reads are dispatched before background refreshes once a slot is free.
 */
export function createRendererQueryScheduler(options: RendererQuerySchedulerOptions = {}) {
  const maxConcurrentReads = Math.max(1, Math.floor(options.maxConcurrentReads ?? 4));
  const maxPendingReads = Math.max(0, Math.floor(options.maxPendingReads ?? 128));
  const retryBaseMs = Math.max(1, Math.floor(options.retryBaseMs ?? 2_000));
  const retryMaxMs = Math.max(retryBaseMs, Math.floor(options.retryMaxMs ?? 60_000));
  const now = options.now ?? Date.now;
  const jobs = new Map<unknown, QueryJob[]>();
  const outcomes = new Map<unknown, { failures: number; retryAt: number; order: number }>();
  const queue: QueryJob[] = [];
  let running = 0;
  let order = 0;
  let automaticCompleted = 0;
  let automaticSkipped = 0;

  const addJob = (job: QueryJob) => jobs.set(job.key, [...(jobs.get(job.key) ?? []), job]);
  const removeJob = (job: QueryJob) => {
    const sameKeyJobs = jobs.get(job.key);
    if (!sameKeyJobs) return;
    const remaining = sameKeyJobs.filter(candidate => candidate !== job);
    if (remaining.length > 0) jobs.set(job.key, remaining);
    else jobs.delete(job.key);
  };

  const rememberOutcome = (job: QueryJob, succeeded: boolean) => {
    const previous = outcomes.get(job.key);
    if (previous && previous.order >= job.order) return;
    const failures = succeeded ? 0 : (previous?.failures ?? 0) + 1;
    const delay = succeeded ? 0 : Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(failures - 1, 30));
    if (!previous && outcomes.size >= 512) outcomes.delete(outcomes.keys().next().value);
    outcomes.delete(job.key);
    outcomes.set(job.key, { failures, retryAt: now() + delay, order: job.order });
  };

  const cancelQueuedAutomatic = () => {
    for (let index = queue.length - 1; index >= 0; index--) {
      const job = queue[index];
      if (job.priority !== "automatic") continue;
      queue.splice(index, 1);
      removeJob(job);
      for (const subscriber of job.subscribers) {
        settleSubscriber(subscriber, "reject", rendererQueryError("RENDERER_QUERY_CANCELLED", "页面隐藏，已跳过后台刷新"));
      }
      automaticSkipped++;
      job.subscribers.clear();
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") cancelQueuedAutomatic();
    });
  }

  const settleSubscriber = (subscriber: Subscriber, action: "resolve" | "reject", value?: unknown) => {
    if (subscriber.settled) return;
    subscriber.settled = true;
    if (action === "resolve") subscriber.resolve(value);
    else subscriber.reject(value);
  };

  const drain = () => {
    while (running < maxConcurrentReads && queue.length > 0) {
      queue.sort((a, b) => Number(a.priority === "automatic") - Number(b.priority === "automatic") || a.order - b.order);
      const job = queue.shift()!;
      if (job.subscribers.size === 0) {
        removeJob(job);
        continue;
      }
      job.state = "running";
      running++;
      void Promise.resolve().then(() => {
        rendererQueryDispatchDepth++;
        try { return job.load(); }
        finally { rendererQueryDispatchDepth--; }
      }).then(
        value => {
          rememberOutcome(job, true);
          removeJob(job);
          if (job.priority === "automatic") automaticCompleted++;
          for (const subscriber of job.subscribers) settleSubscriber(subscriber, "resolve", value);
        },
        error => {
          if (!isRendererQueryCancelled(error)) rememberOutcome(job, false);
          removeJob(job);
          for (const subscriber of job.subscribers) settleSubscriber(subscriber, "reject", error);
        },
      ).finally(() => {
        running--;
        drain();
      });
    }
  };

  const schedule = <T>(key: unknown, load: () => Promise<T>, priority: RendererQueryPriority = "interactive"):
    RendererQuerySubscription<T> => {
    if (priority === "automatic" && typeof document !== "undefined" && document.visibilityState === "hidden") {
      automaticSkipped++;
      return {
        promise: Promise.reject(rendererQueryError("RENDERER_QUERY_CANCELLED", "页面隐藏，已跳过后台刷新")),
        cancel: () => {}, isRunning: () => false,
      };
    }
    const outcome = outcomes.get(key);
    if (priority === "automatic" && outcome && outcome.failures > 0 && outcome.retryAt > now()) {
      automaticSkipped++;
      return {
        promise: Promise.reject(rendererQueryError("RENDERER_QUERY_CANCELLED", "后台读取处于退避期")),
        cancel: () => {}, isRunning: () => false,
      };
    }
    const sameKeyJobs = jobs.get(key) ?? [];
    let job = priority === "automatic"
      ? sameKeyJobs[0]
      : sameKeyJobs.find(candidate => candidate.state === "queued") ??
        sameKeyJobs.find(candidate => candidate.state === "running" && candidate.priority === "interactive");
    if (!job) {
      if (queue.length >= maxPendingReads && running >= maxConcurrentReads) {
        const backgroundIndex = priority === "interactive"
          ? queue.findIndex(candidate => candidate.priority === "automatic") : -1;
        if (backgroundIndex >= 0) {
          const [displaced] = queue.splice(backgroundIndex, 1);
          removeJob(displaced);
          automaticSkipped++;
          for (const subscriber of displaced.subscribers) {
            settleSubscriber(subscriber, "reject", rendererQueryError("RENDERER_QUERY_CANCELLED", "后台刷新让位给手动操作"));
          }
          displaced.subscribers.clear();
        } else {
          if (priority === "automatic") automaticSkipped++;
          const code = priority === "automatic" ? "RENDERER_QUERY_CANCELLED" : "RENDERER_QUERY_QUEUE_FULL";
          const message = priority === "automatic" ? "后台刷新已跳过" : "页面读取队列已满，请稍后重试";
          return { promise: Promise.reject(rendererQueryError(code, message)), cancel: () => {}, isRunning: () => false };
        }
      }
      job = { key, load, priority, order: order++, state: "queued", subscribers: new Set() };
      addJob(job);
      queue.push(job);
    } else if (priority === "interactive") {
      job.priority = "interactive";
    }

    let subscriber!: Subscriber;
    const promise = new Promise<T>((resolve, reject) => {
      subscriber = { resolve: value => resolve(value as T), reject, settled: false };
      job!.subscribers.add(subscriber);
    });
    const cancel = () => {
      if (subscriber.settled) return;
      job!.subscribers.delete(subscriber);
      settleSubscriber(subscriber, "reject", rendererQueryError("RENDERER_QUERY_CANCELLED", "页面读取已取消"));
      if (job!.state === "queued" && job!.subscribers.size === 0) {
        const index = queue.indexOf(job!);
        if (index >= 0) {
          queue.splice(index, 1);
          if (job!.priority === "automatic") automaticSkipped++;
        }
        removeJob(job!);
      }
    };
    drain();
    return { promise, cancel, isRunning: () => job!.state === "running" };
  };

  return {
    schedule,
    snapshot: () => ({ running, queued: queue.length, maxConcurrentReads }),
    telemetrySnapshot: () => {
      const sample = {
        running,
        queued: queue.length,
        automaticQueued: queue.filter(job => job.priority === "automatic").length,
        automaticCompleted,
        automaticSkipped,
      };
      automaticCompleted = 0;
      automaticSkipped = 0;
      return sample;
    },
  };
}

const rendererQueryScheduler = createRendererQueryScheduler();

if (typeof window !== "undefined") {
  const telemetryTimer = window.setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    recordRendererSchedulerState(rendererQueryScheduler.telemetrySnapshot());
  }, 15_000);
  window.addEventListener("pagehide", () => window.clearInterval(telemetryTimer), { once: true });
}

export function scheduleRendererQuery<T>(key: unknown, load: () => Promise<T>, automatic = false) {
  return rendererQueryScheduler.schedule(key, load, automatic ? "automatic" : "interactive");
}
