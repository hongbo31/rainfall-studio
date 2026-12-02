import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "./context";
import { useCenterQuery } from "./use-center-query";

export type AssetKind = "audio" | "image" | "video" | "document";
export type AssetPage = { items: any[]; nextCursor: number | null };

export function useAssetsByIds(ids: string[]) {
  const { call, data } = useStudio();
  const normalizedIds = useMemo(() => [...new Set(ids.filter(Boolean))], [ids.join("\u0000")]);
  const load = useCallback(() => normalizedIds.length
    ? Promise.all(Array.from({ length: Math.ceil(normalizedIds.length / 200) }, (_, index) =>
      call("assets.readMany", { ids: normalizedIds.slice(index * 200, (index + 1) * 200) }, { refreshSnapshot: false })))
      .then(groups => groups.flat())
    : Promise.resolve([]), [call, normalizedIds]);
  return useCenterQuery(normalizedIds.length ? load : null, {
    key: `assets.readMany:${data.mode}:${data.revisionToken ?? ""}:${normalizedIds.join(",")}`,
    interval: 0,
  });
}

export function useAssetCatalog(kind: AssetKind, enabled = true) {
  const { call, data } = useStudio();
  const limit = 100;
  const load = useCallback(() => enabled
    ? call("assets.page", { kind, limit }, { refreshSnapshot: false })
    : Promise.resolve({ items: [], nextCursor: null }), [call, enabled, kind]);
  const firstPage = useCenterQuery(enabled ? load : null, {
    key: `assets.page:${data.mode}:${data.revisionToken ?? ""}:${kind}:${enabled}`,
    interval: 0,
  });
  const [items, setItems] = useState<any[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestMore = useRef(false);

  const page = firstPage.value as AssetPage | undefined;
  const pageKey = `${kind}:${data.mode}:${data.revisionToken ?? ""}:${enabled}`;
  const [appliedKey, setAppliedKey] = useState("");
  useEffect(() => {
    if (!page) return;
    setAppliedKey(pageKey);
    setItems(page.items);
    setCursor(page.nextCursor);
    requestMore.current = false;
  }, [pageKey, page]);

  const loadMore = useCallback(async () => {
    if (cursor === null || requestMore.current) return;
    requestMore.current = true;
    setLoadingMore(true);
    try {
      const next = await call("assets.page", { kind, limit, cursor }, { refreshSnapshot: false });
      setItems(current => {
        const seen = new Set(current.map(asset => asset.id));
        return [...current, ...next.items.filter((asset: any) => !seen.has(asset.id))];
      });
      setCursor(next.nextCursor);
    } finally {
      requestMore.current = false;
      setLoadingMore(false);
    }
  }, [call, cursor, kind]);

  return { items: appliedKey === pageKey ? items : page?.items ?? [], loading: firstPage.loading,
    error: firstPage.error, loadingMore, hasMore: (appliedKey === pageKey ? cursor : page?.nextCursor) != null,
    loadMore, refresh: firstPage.refresh };
}
