import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "./context";
import { useCenterQuery } from "./use-center-query";

export type WorkPage = { items: any[]; nextCursor: number | null };
export type WorkPageOptions = { limit?: number; cursor?: number; artistId?: string; query?: string; audioOnly?: boolean; enabled?: boolean };

export function useWork(id: string | undefined) {
  const { call, data } = useStudio();
  const load = useCallback(() => id
    ? call("work.read", { id }, { refreshSnapshot: false })
    : Promise.resolve(null), [call, id]);
  const query = useCenterQuery(id ? load : null, { key: `work.read:${data.mode}:${id ?? ""}:${data.revisionToken ?? ""}`, interval: 0 });
  const cached = id ? (data.works ?? []).find((work: any) => work.id === id) : undefined;
  return { work: query.value ?? cached ?? null, loading: !!id && query.loading, error: query.error, refresh: query.refresh };
}

export function useWorksByIds(ids: string[]) {
  const { call, data } = useStudio();
  const normalizedIds = useMemo(() => [...new Set(ids.filter(Boolean))], [ids.join("\u0000")]);
  const load = useCallback(() => normalizedIds.length
    ? Promise.all(Array.from({ length: Math.ceil(normalizedIds.length / 200) }, (_, index) =>
      call("works.readMany", { ids: normalizedIds.slice(index * 200, (index + 1) * 200) }, { refreshSnapshot: false })))
      .then(groups => groups.flat())
    : Promise.resolve([]), [call, normalizedIds]);
  return useCenterQuery(load, { key: `works.readMany:${data.mode}:${data.revisionToken ?? ""}:${normalizedIds.join(",")}`, interval: 0 });
}

export function useWorkCatalog(options: WorkPageOptions = {}) {
  const { call, data } = useStudio();
  const limit = options.limit ?? 100;
  const enabled = options.enabled ?? true;
  const [settledQuery, setSettledQuery] = useState(options.query?.trim() ?? "");
  useEffect(() => {
    const nextQuery = options.query?.trim() ?? "";
    if (nextQuery === settledQuery) return;
    const timer = setTimeout(() => setSettledQuery(nextQuery), 180);
    return () => clearTimeout(timer);
  }, [options.query, settledQuery]);
  const filters = useMemo(() => ({
    ...(options.artistId ? { artistId: options.artistId } : {}),
    ...(settledQuery ? { query: settledQuery } : {}),
    ...(options.audioOnly ? { audioOnly: true } : {}),
  }), [options.artistId, settledQuery, options.audioOnly]);
  const requestKey = JSON.stringify({ mode: data.mode, limit, filters, enabled });
  const load = useCallback(() => enabled
    ? call("works.page", { limit, ...filters }, { refreshSnapshot: false })
    : Promise.resolve({ items: [], nextCursor: null }), [call, enabled, limit, filters]);
  const firstPage = useCenterQuery(enabled ? load : null, { key: `works.page:${requestKey}`, interval: 0 });
  const [items, setItems] = useState<any[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestMore = useRef(false);

  useEffect(() => {
    setItems(firstPage.value?.items ?? []);
    setCursor(firstPage.value?.nextCursor ?? null);
    requestMore.current = false;
  }, [requestKey, firstPage.value]);

  const loadMore = useCallback(async () => {
    if (cursor === null || requestMore.current) return;
    requestMore.current = true;
    setLoadingMore(true);
    try {
      const next = await call("works.page", { limit, cursor, ...filters }, { refreshSnapshot: false });
      setItems(current => {
        const seen = new Set(current.map((work: any) => work.id));
        return [...current, ...next.items.filter((work: any) => !seen.has(work.id))];
      });
      setCursor(next.nextCursor);
    } finally {
      requestMore.current = false;
      setLoadingMore(false);
    }
  }, [call, cursor, filters, limit]);

  return {
    items,
    loading: firstPage.loading,
    error: firstPage.error,
    loadingMore,
    hasMore: cursor !== null,
    loadMore,
    refresh: firstPage.refresh,
  };
}
