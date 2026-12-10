import { useCallback, useEffect, useRef, useState } from "react";
import { useStudio } from "./context";
import { useCenterQuery } from "./use-center-query";

export function useSeries() {
  const { call, data } = useStudio();
  const load = useCallback(() => call("series.list", {}, { refreshSnapshot: false }), [call]);
  return useCenterQuery(load, {
    key: `series.list:${data.mode}:${data.revisionToken ?? ""}`,
    interval: 0,
  });
}

export type SeriesItem = { id: string; title: string; story?: string; workIds: string[] };
type SeriesPage = { items: SeriesItem[]; nextCursor: number | null };

export function useSeriesPage(limit = 50) {
  const { call, data } = useStudio();
  const key = `series.page:${data.mode}:${data.revisionToken ?? ""}:${limit}`;
  const currentKey = useRef(key);
  currentKey.current = key;
  const load = useCallback(() => call("series.page", { limit }, { refreshSnapshot: false }) as Promise<SeriesPage>, [call, limit]);
  const firstPage = useCenterQuery(load, { key, interval: 0 });
  const [state, setState] = useState<{ key: string; items: SeriesItem[]; cursor: number | null; error?: unknown }>({
    key, items: [], cursor: null,
  });
  const pending = useRef<string | null>(null);
  useEffect(() => {
    pending.current = null;
    setState({ key, items: firstPage.value?.items ?? [], cursor: firstPage.value?.nextCursor ?? null });
  }, [key, firstPage.value]);
  const current = state.key === key ? state : { key, items: [] as SeriesItem[], cursor: null };
  const loadMore = useCallback(async () => {
    const cursor = current.cursor;
    if (cursor === null || pending.current === key) return;
    pending.current = key;
    setState(previous => previous.key === key ? { ...previous, error: undefined } : previous);
    try {
      const next = await call("series.page", { limit, cursor }, { refreshSnapshot: false }) as SeriesPage;
      if (currentKey.current !== key) return;
      setState(previous => {
        if (previous.key !== key) return previous;
        const known = new Set(previous.items.map(item => item.id));
        return { key, items: [...previous.items, ...next.items.filter(item => !known.has(item.id))], cursor: next.nextCursor };
      });
    } catch (error) {
      if (currentKey.current === key) setState(previous => previous.key === key ? { ...previous, error } : previous);
    } finally {
      if (pending.current === key) pending.current = null;
    }
  }, [call, current.cursor, key, limit]);
  return { items: current.items, hasMore: current.cursor !== null, loading: firstPage.loading,
    loadingMore: pending.current === key, error: firstPage.error, loadMoreError: current.error,
    loadMore, refresh: firstPage.refresh };
}
