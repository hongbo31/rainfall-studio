import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { publicationHistoryStatuses, publicationHistoryStatusLabels as statuses, publicationHistoryWorkbookMime,
  type PublicationHistoryExport, type PublicationHistoryPage, type PublicationHistoryPlatform, type PublicationHistoryQuery,
  type PublicationHistoryRow, type PublicationHistoryStatus } from "../../shared/publication-history";
import { accountSupportsTarget, type PlatformAccount } from "../../shared/platform-accounts";
import { Badge, names, useStudio, useStudioRequest } from "../context";
import { isRendererQueryCancelled } from "../query-scheduler";
import { usePublicationPlatforms } from "../use-publication-platforms";
import FanqieWorkIdLookup from "./FanqieWorkIdLookup";
import "../publication-history.css";

type LoadedPage = { query: PublicationHistoryQuery; value: PublicationHistoryPage };
type ExportScope = "all" | "filtered";
type SearchField = "title" | "singer" | "promptEngine";
const defaultQuery: PublicationHistoryQuery = { platform: "fanqie", page: 1 };

const searchFields: { field: SearchField; label: string }[] = [
  { field: "title", label: "歌名" },
  { field: "singer", label: "歌手" },
  { field: "promptEngine", label: "提示词引擎" },
];

export default function PublicationHistory() {
  const headingId = useId();
  const request = useStudioRequest();
  const platforms = usePublicationPlatforms();
  const { data: studio } = useStudio();
  const [query, setQuery] = useState<PublicationHistoryQuery>(defaultQuery);
  const [loaded, setLoaded] = useState<LoadedPage | null>(null);
  const [error, setError] = useState<PublicationHistoryQuery | null>(null);
  const [revision, setRevision] = useState(0);
  const [workIdLookupOpen, setWorkIdLookupOpen] = useState(false);
  const [exporting, setExporting] = useState<ExportScope | null>(null);
  const [exportMessage, setExportMessage] = useState("");
  const exportInFlight = useRef(false);
  const refreshHistory = useCallback(() => setRevision(value => value + 1), []);
  const previousRevision = useRef(revision);
  const data = loaded?.query === query ? loaded.value : null;
  const groups = useMemo(() => {
    const days = new Map<string | null, PublicationHistoryRow[]>();
    for (const row of data?.rows ?? []) {
      const group = days.get(row.day) ?? [];
      group.push(row);
      days.set(row.day, group);
    }
    return [...days];
  }, [data]);
  const page = query.page ?? 1;
  const totalPages = Math.max(1, data ? Math.ceil(data.total / data.pageSize) : 1);
  const invalidRange = !!query.fromDay && !!query.toDay && query.fromDay > query.toDay;
  const migu = query.platform === "migu";
  const fanqie = query.platform === "fanqie";
  const accountChoices = ((studio.accounts ?? []) as PlatformAccount[]).filter(({ provider }) => {
    const platform = query.platform;
    if (platform === "tme") return provider === "tme";
    if (platform) return accountSupportsTarget(provider, platform);
    return platforms.some(platform => accountSupportsTarget(provider, platform.id));
  });
  const change = (filter: Partial<PublicationHistoryQuery>) => {
    setExportMessage("");
    setQuery(previous => ({ ...previous, ...filter, page: 1 }));
  };
  const changePlatform = (platform?: PublicationHistoryPlatform) => {
    setExportMessage("");
    setQuery(previous => ({
      ...previous, platform, page: 1, accountId: undefined, officialWorkId: undefined,
      ...(platform === "migu" && { singer: undefined, promptEngine: undefined, status: undefined }),
    }));
  };

  async function exportResults(scope: ExportScope) {
    if (exportInFlight.current || (scope === "filtered" && (!data?.total || invalidRange))) return;
    exportInFlight.current = true;
    setExporting(scope);
    setExportMessage("");
    try {
      const { page: _page, fresh: _fresh, ...criteria } = query;
      const result: PublicationHistoryExport = await request("publish.history.export", scope === "all"
        ? { scope } : { ...criteria, scope });
      if (!result.rowCount) {
        setExportMessage(scope === "all" ? "暂无上传记录可导出。" : "当前筛选暂无上传记录可导出。");
        return;
      }
      const bytes = Uint8Array.from(atob(result.contentsBase64), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: publicationHistoryWorkbookMime }));
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = result.fileName;
        link.click();
        setExportMessage(`已生成 ${result.rowCount.toLocaleString("zh-CN")} 条记录的 XLSX 下载`);
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1_000); }
    } catch {
      setExportMessage("导出失败，请重试。");
    } finally {
      exportInFlight.current = false;
      setExporting(null);
    }
  }

  useEffect(() => {
    setQuery(previous => previous.platform && !platforms.some(({ id }) => id === previous.platform)
      ? { ...previous, platform: undefined, accountId: undefined, officialWorkId: undefined, page: 1 } : previous);
  }, [platforms]);

  useEffect(() => {
    let active = true, reading = false;
    const forceFresh = previousRevision.current !== revision;
    previousRevision.current = revision;
    const load = async (automatic = false, fresh = false) => {
      if (!active || reading || document.hidden) return;
      reading = true;
      try {
        const value: PublicationHistoryPage = await request("publish.history", { ...query, fresh }, automatic ? "automatic" : "interactive");
        if (active) {
          setLoaded({ query, value });
          setError(null);
        }
      } catch (cause) {
        if (active && !isRendererQueryCancelled(cause)) setError(query);
      } finally {
        reading = false;
      }
    };
    const debounce = window.setTimeout(() => void load(false, forceFresh), 200);
    const timer = window.setInterval(() => void load(true), 8_000);
    const visibilityChanged = () => { if (document.visibilityState === "visible") void load(true); };
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      active = false;
      window.clearTimeout(debounce);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [request, query, revision]);

  return (
    <section className="panel publication-history" aria-labelledby={headingId}>
      <div className="publication-history-heading">
        <h2 id={headingId}>歌曲上传记录</h2>
        <div className="button-row">
          <button type="button" disabled={!!exporting} onClick={() => void exportResults("all")}>
            {exporting === "all" ? "正在导出…" : "导出全部数据"}
          </button>
          <button type="button" disabled={!!exporting || !data?.total || invalidRange} onClick={() => void exportResults("filtered")}>
            {exporting === "filtered" ? "正在导出…" : "导出筛选结果"}
          </button>
          {fanqie && <button type="button" onClick={() => setWorkIdLookupOpen(true)}>作品ID获取</button>}
          <button type="button" onClick={refreshHistory}>刷新记录</button>
        </div>
      </div>
      {fanqie && workIdLookupOpen && <FanqieWorkIdLookup accounts={accountChoices} onUpdated={refreshHistory}
        onClose={() => setWorkIdLookupOpen(false)} />}
      <div className="publication-history-filters">
        <label>
          上传时间开始日期（北京时间）
          <input type="date" value={query.fromDay ?? ""} onChange={event => change({ fromDay: event.target.value || undefined })} />
        </label>
        <label>
          上传时间截至日期（北京时间）
          <input type="date" value={query.toDay ?? ""} onChange={event => change({ toDay: event.target.value || undefined })} />
        </label>
        <label>
          <span id={headingId + "-platform"}>发布平台</span>
          <select aria-labelledby={headingId + "-platform"} value={query.platform ?? ""}
            onChange={event => changePlatform((event.target.value || undefined) as PublicationHistoryPlatform | undefined)}>
            <option value="">全部平台</option>
            {platforms.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
          </select>
        </label>
        <label>
          <span id={headingId + "-account"}>账号</span>
          <select aria-labelledby={headingId + "-account"} value={query.accountId ?? ""}
            onChange={event => change({ accountId: event.target.value || undefined })}>
            <option value="">全部账号</option>
            {accountChoices.map(account => <option key={account.id} value={account.id}>
              {query.platform ? account.name : `${account.name} · ${names[account.provider]}`}
            </option>)}
          </select>
        </label>
        {fanqie && <label>
          作品ID
          <input type="search" inputMode="numeric" maxLength={25} value={query.officialWorkId ?? ""}
            onChange={event => change({ officialWorkId: event.target.value || undefined })} />
        </label>}
        {searchFields.filter(({ field }) => !migu || field === "title").map(({ label, field }) => (
          <label key={field}>
            {label}
            <input type="search" maxLength={500} value={query[field] ?? ""} onChange={event => change({ [field]: event.target.value })} />
          </label>
        ))}
        {!migu && <label>
          <span id={headingId + "-status"}>发布状态</span>
          <select aria-labelledby={headingId + "-status"} value={query.status ?? ""}
            onChange={event => change({ status: (event.target.value || undefined) as PublicationHistoryStatus | undefined })}>
            <option value="">全部状态</option>
            {publicationHistoryStatuses.map(status => <option key={status} value={status}>{statuses[status]}</option>)}
          </select>
        </label>}
      </div>
      <div className="publication-history-heading publication-history-summary">
        <p role="status">{data ? `共 ${data.total.toLocaleString("zh-CN")} 条上传记录` :
          error !== query ? "正在读取发布记录…" : ""}</p>
        <div className="button-row">
          <button type="button" disabled={!loaded?.value.today || query.fromDay === loaded?.value.today && query.toDay === loaded?.value.today}
            onClick={() => change({ day: undefined, fromDay: loaded?.value.today, toDay: loaded?.value.today })}>今天</button>
          <button type="button" onClick={() => { setExportMessage(""); setQuery(defaultQuery); }}>重置筛选</button>
        </div>
      </div>
      {invalidRange && <p role="alert">开始日期不能晚于截至日期。</p>}
      {exportMessage && <p className="publication-history-export-message" role="status">{exportMessage}</p>}
      {error === query && <p role="alert">读取发布记录失败，请刷新重试。</p>}
      {data && (data.total > 0 && groups.length ? (
        <div className="table-wrap">
          <table className={migu ? "publication-history-migu" : undefined}>
            <thead>
              <tr>
                <th scope="col">歌曲</th>
                <th scope="col">发布平台</th>
                {fanqie && <th scope="col">作品ID</th>}
                {!migu && <>
                  <th scope="col">歌手</th>
                  <th scope="col">提示词引擎</th>
                  <th scope="col">状态</th>
                </>}
                <th scope="col">上传时间（北京时间）</th>
              </tr>
            </thead>
            {groups.map(([day, songs]) => (
              <tbody key={day ?? "unknown"}>
                <tr className="publication-history-day">
                  <th colSpan={migu ? 3 : fanqie ? 7 : 6} scope="rowgroup">{day ?? "日期待核对"}</th>
                </tr>
                {songs.map(song => (
                  <tr key={song.id}>
                    <td>{song.title}</td>
                    <td>
                      {names[song.platform]}
                      {!migu && !!song.destinations?.length && <small>{song.destinations.map(target => names[target]).join("、")}</small>}
                      {!migu && song.accountName && <small>{song.accountName}</small>}
                    </td>
                    {fanqie && <td>{song.officialWorkId ?? "—"}</td>}
                    {!migu && <>
                      <td>{song.singer ?? "—"}</td>
                      <td>{song.promptEngine ?? "—"}</td>
                      <td><Badge>{statuses[song.status]}</Badge>{song.source === "user" && <small>用户记录</small>}</td>
                    </>}
                    <td>
                      {song.day ? `${song.day}${song.time ? ` ${song.time}` : " · 时间未记录"}` : "日期待核对"}
                      {!migu && song.timeSource === "recorded" && <small>记录时间</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      ) : <div className="empty">{data.total ? "当前页暂无记录" : "当前筛选暂无上传记录"}</div>)}
      {(page > 1 || totalPages > 1) && <nav aria-label="上传记录分页" className="publication-history-pages button-row">
        <button type="button" disabled={page === 1} onClick={() => setQuery({ ...query, page: page - 1 })}>上一页</button>
        {page > totalPages ?
          <button type="button" onClick={() => setQuery({ ...query, page: 1 })}>回到第一页</button> :
          <span>第 {page} / {totalPages} 页</span>}
        <button type="button" disabled={page >= totalPages} onClick={() => setQuery({ ...query, page: page + 1 })}>下一页</button>
      </nav>}
    </section>
  );
}
