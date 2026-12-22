import { useCallback, useEffect, useRef, useState } from 'react';
import { recordRendererQuery } from './performance-observer';
import { isRendererQueryCancelled, rendererQueryError, scheduleRendererQuery } from './query-scheduler';

const queryTimeoutMs = 20_000;
const maxConcurrentReads = 2;

type QueryDemand = {
  order: number;
  automatic: boolean;
  promise: Promise<void>;
  resolve: () => void;
  settled: boolean;
  cancelRead?: () => void;
  readStarted?: () => boolean;
  timeout?: ReturnType<typeof setTimeout>;
};

export function useCenterQuery<T>(load: (() => Promise<T>) | null, options?: {
  key?: string;
  interval?: number;
  keepErrorUntilSuccess?: boolean;
  revisionProbe?: () => Promise<string>;
  revisionOf?: (value: T) => string | undefined;
}) {
  const key = options?.key ?? load;
  const interval = options?.interval ?? 4000;
  const keepErrorUntilSuccess = options?.keepErrorUntilSuccess ?? false;
  const revisionProbe = options?.revisionProbe;
  const revisionOf = options?.revisionOf;
  const [result, setResult] = useState<{ key: typeof key; value?: T; error?: unknown }>();
  const trigger = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => {
    if (!load) return;
    let mounted = true;
    let latestRefresh = 0;
    let activeReads = 0;
    const demands = new Set<QueryDemand>();
    let pending: QueryDemand | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let cachedRevision: string | undefined;
    let cachedValue: T | undefined;
    let hasCachedValue = false;
    let hasError = result?.key === key && !!result.error;
    const visible = () => document.visibilityState !== 'hidden';
    const current = (order: number) => mounted && order === latestRefresh;
    const finish = (demand: QueryDemand) => {
      if (demand.settled) return;
      demand.settled = true;
      demand.resolve();
    };
    const createDemand = (order: number, automatic: boolean): QueryDemand => {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      return { order, automatic, promise, resolve, settled: false };
    };
    const showTimeout = (demand: QueryDemand) => {
      if (current(demand.order)) {
        hasError = true;
        setResult(previous => ({ key, value: previous?.key === key ? previous.value : undefined,
          error: new Error('读取超时，请重试') }));
      }
      finish(demand);
    };
    const setReadError = (order: number, error: unknown) => {
      if (current(order)) {
        hasError = true;
        setResult(previous => ({ key,
          value: previous?.key === key ? previous.value : undefined, error }));
      }
    };
    const clearReadError = () => {
      if (!hasError) return;
      hasError = false;
      setResult(previous => previous?.key === key && previous.error ? { ...previous, error: undefined } : previous);
    };
    let read: (automatic?: boolean) => Promise<void>;
    const scheduleNext = (order: number) => {
      if (current(order) && interval > 0 && visible()) {
        clearTimeout(timer);
        timer = setTimeout(() => void read(true), interval);
      }
    };
    const armTimeout = (demand: QueryDemand) => {
      clearTimeout(demand.timeout);
      demand.timeout = setTimeout(() => {
        demand.timeout = undefined;
        if (pending === demand) pending = undefined;
        demand.cancelRead?.();
        showTimeout(demand);
      }, queryTimeoutMs);
    };
    const start = (demand: QueryDemand) => {
      clearTimeout(demand.timeout);
      demand.timeout = undefined;
      if (demand.settled || !mounted || (demand.automatic && !visible())) {
        finish(demand);
        return;
      }
      activeReads++;
      demands.add(demand);
      if (!keepErrorUntilSuccess) clearReadError();
      armTimeout(demand);
      const startedAt = performance.now();
      const readValue = async () => {
        let revision: string | undefined;
        // A list that includes its own revision can load directly and probe only on background refresh.
        if (revisionProbe && (!revisionOf || demand.automatic)) {
          try { revision = await revisionProbe(); }
          catch { /* A failed probe must not hide a current list. */ }
          if (demand.settled || !mounted || (demand.automatic && !visible()))
            throw rendererQueryError('RENDERER_QUERY_CANCELLED', '页面读取已取消');
          if (demand.automatic && revision !== undefined && hasCachedValue && revision === cachedRevision)
            return { value: cachedValue as T, unchanged: true };
        }
        const scheduled = scheduleRendererQuery(key, load, demand.automatic);
        demand.cancelRead = scheduled.cancel;
        demand.readStarted = scheduled.isRunning;
        const value = await scheduled.promise;
        if (current(demand.order)) {
          cachedRevision = revisionOf ? revisionOf(value) : revision;
          cachedValue = value;
          hasCachedValue = true;
        }
        return { value, unchanged: false };
      };
      void readValue().then(({ value, unchanged }) => {
        if (current(demand.order)) {
          const hadError = hasError;
          hasError = false;
          if (!unchanged || hadError) setResult(previous => previous?.key === key && previous.value === value && !previous.error
            ? previous : { key, value });
        }
      }).catch(error => {
        if (!isRendererQueryCancelled(error)) setReadError(demand.order, error);
      }).finally(() => {
        recordRendererQuery('center-query', performance.now() - startedAt);
        clearTimeout(demand.timeout);
        demand.timeout = undefined;
        demand.cancelRead = undefined;
        demand.readStarted = undefined;
        demands.delete(demand);
        finish(demand);
        activeReads--;
        const queued = pending;
        let startedQueued = false;
        if (queued && activeReads < maxConcurrentReads) {
          pending = undefined;
          start(queued);
          startedQueued = true;
        }
        if (!startedQueued) scheduleNext(demand.order);
      });
    };
    read = (automatic = false) => {
      clearTimeout(timer);
      if (automatic && !visible()) return Promise.resolve();
      if (automatic && pending?.automatic) return pending.promise;

      const order = automatic ? latestRefresh : ++latestRefresh;
      if (activeReads < maxConcurrentReads) {
        const demand = createDemand(order, automatic);
        start(demand);
        return demand.promise;
      }

      if (pending) {
        if (!automatic) {
          pending.order = order;
          pending.automatic = false;
          armTimeout(pending);
        }
        return pending.promise;
      }

      pending = createDemand(order, automatic);
      armTimeout(pending);
      return pending.promise;
    };
    const visibilityChanged = () => {
      clearTimeout(timer);
      if (!visible()) {
        for (const demand of demands) {
          if (demand.automatic && demand.readStarted && !demand.readStarted()) demand.cancelRead?.();
        }
        if (pending?.automatic) {
          clearTimeout(pending.timeout);
          pending.cancelRead?.();
          finish(pending);
          pending = undefined;
        }
        return;
      }
      // A resumed page must reconcile volatile or externally changed details as well.
      void read();
    };
    if (interval > 0) document.addEventListener('visibilitychange', visibilityChanged);
    trigger.current = read;
    void read();
    return () => {
      mounted = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibilityChanged);
      trigger.current = undefined;
      for (const demand of demands) {
        clearTimeout(demand.timeout);
        demand.cancelRead?.();
        finish(demand);
      }
      demands.clear();
      if (pending) {
        clearTimeout(pending.timeout);
        pending.cancelRead?.();
        finish(pending);
        pending = undefined;
      }
    };
  }, [key, load, interval, keepErrorUntilSuccess, revisionProbe, revisionOf]);
  const refresh = useCallback(() => trigger.current?.() ?? Promise.resolve(), []);
  const current = load && result?.key === key ? result : undefined;
  return { value: current?.value, error: current?.error, loading: !!load && current?.value === undefined && !current?.error, refresh };
}
