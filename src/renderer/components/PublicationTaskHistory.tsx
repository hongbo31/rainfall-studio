import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { publicationRunActive, type PublicationRunState, type PublicationTaskHistoryEntry,
  type PublicationTaskHistoryPage, type PublicationTaskTimelinePage } from "../../shared/publication-tasks";
import { useStudio, useStudioRequest } from "../context";
import { rendererQueryRpcKey } from "../query-scheduler";
import { useCenterQuery } from "../use-center-query";
import LoadingIndicator from "./LoadingIndicator";

const historyPageSize = 20;
const timelinePageSize = 100;
const activeRefreshMs = 4000;
const logKinds = { task: "任务", plan: "计划", item: "歌曲", step: "步骤", publication: "发布" };
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", hour12: false, year: "numeric", month: "numeric", day: "numeric",
  hour: "numeric", minute: "numeric", second: "numeric",
});

export function publicationTaskTimeLabel(at: string) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : timeFormat.format(date);
}

type FormatDetail = (detail: string) => string;
type FormatError = (error: unknown, fallback: string) => string;
type PageInfo = { page: number; pageSize: number; total: number };

function Pagination({ label, result, changePage, goToLatest, canFollowLatest = false }: {
  label: string;
  result?: PageInfo;
  changePage: (page: number) => void;
  goToLatest?: (page: number) => void;
  canFollowLatest?: boolean;
}) {
  const page = result?.page ?? 1;
  const pageCount = result ? Math.ceil(result.total / result.pageSize) : 1;
  if (result && pageCount <= 1) return null;
  const hasPrevious = !!result && page > 1;
  const hasNext = !!result && page < pageCount;
  const canGoToLatest = !!result && (hasNext || canFollowLatest);
  return <nav className="button-row publication-task-history-pagination" aria-label={label}>
    {result && <span>第 {page}/{pageCount} 页 · 共 {result.total} 条</span>}
    <button type="button" aria-disabled={!hasPrevious} disabled={!!result && !hasPrevious}
      onClick={() => { if (hasPrevious) changePage(page - 1); }}>上一页</button>
    <button type="button" aria-disabled={!hasNext} disabled={!!result && !hasNext}
      onClick={() => { if (hasNext) changePage(page + 1); }}>下一页</button>
    {goToLatest && <button type="button" aria-disabled={!canGoToLatest} disabled={!!result && !canGoToLatest}
      onClick={() => { if (canGoToLatest) goToLatest(pageCount); }}>最新一页</button>}
  </nav>;
}

function TaskTimeline({ run, active, formatDetail, formatError, openPlan }: {
  run: PublicationTaskHistoryEntry;
  active: boolean;
  formatDetail: FormatDetail;
  formatError: FormatError;
  openPlan?: (id: string) => void;
}) {
  const { data } = useStudio();
  const call = useStudioRequest();
  const [position, setPosition] = useState<{ page: number; mode: "initial" | "page" | "latest" }>({ page: 1, mode: "initial" });
  const { page, mode } = position;
  const read = useCallback((): Promise<PublicationTaskTimelinePage> =>
    call("publicationTasks.timelinePage", { id: run.taskId, runId: run.id, page, pageSize: timelinePageSize }),
  [call, run.taskId, run.id, page]);
  const revisionProbe = useCallback((): Promise<string> =>
    call("snapshot.revision", {}, "automatic"), [call]);
  const query = useCenterQuery(read, {
    key: rendererQueryRpcKey(data.mode, "publicationTasks.timelinePage",
      { id: run.taskId, runId: run.id, page, pageSize: timelinePageSize }),
    interval: active && mode !== "page" ? activeRefreshMs : 0, revisionProbe,
  });
  const result = query.value;
  const latestPage = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : undefined;
  useEffect(() => {
    if (mode === "latest" && latestPage !== undefined && latestPage !== page) {
      setPosition({ page: latestPage, mode: "latest" });
    }
  }, [mode, page, latestPage]);

  return <div aria-busy={query.loading}>
    {run.prepareContract !== undefined && (!run.plans.length || run.plans.some(plan => !plan.miguDirectory)) &&
      <p>历史签约配置 · {run.prepareContract ? "是" : "否"}</p>}
    {!!query.error && <p className="plan-error" role="alert">{formatError(query.error, "执行日志读取失败")}{" "}
      <button type="button" onClick={() => void query.refresh()}>重试</button></p>}
    {query.loading && <p role="status"><LoadingIndicator label="正在读取日志…" /></p>}
    {result?.total === 0 && <p role="status">暂无执行日志</p>}
    {!!result?.logs.length && <ol className="publication-task-log" start={(result.page - 1) * result.pageSize + 1}>
      {result.logs.map((log, index) => <li key={(log.id ?? "") + ":" + index}>
        <time dateTime={log.at}>{publicationTaskTimeLabel(log.at)}</time>
        <small className="publication-task-log-kind">{logKinds[log.kind ?? "task"]}</small>
        <span>{formatDetail(log.detail)}</span>
      </li>)}
    </ol>}
    <Pagination label="执行日志分页" result={result}
      changePage={page => setPosition({ page, mode: "page" })}
      goToLatest={page => setPosition({ page, mode: "latest" })}
      canFollowLatest={active && mode !== "latest"} />
    {openPlan && run.linked.length > 0 && <div className="button-row publication-task-actions">
      {run.linked.map(link => <button type="button" key={link.id} onClick={() => openPlan(link.id)}>
        {run.plans.find(plan => plan.id === link.planId)?.title ?? "查看关联计划"}
      </button>)}
    </div>}
  </div>;
}

export default function PublicationTaskHistory({ taskId, initialRunId, activeRun, states, formatDetail, formatError, openPlan, onClose }: {
  taskId: string;
  initialRunId?: string;
  activeRun?: Pick<PublicationTaskHistoryEntry, "id" | "state">;
  states: Record<PublicationRunState, string>;
  formatDetail: FormatDetail;
  formatError: FormatError;
  openPlan?: (id: string) => void;
  onClose: () => void;
}) {
  const { data } = useStudio();
  const call = useStudioRequest();
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<number>();
  const [expandedId, setExpandedId] = useState<string | null | undefined>(initialRunId);
  const anchorRunId = page === undefined ? initialRunId : undefined;
  const request = useMemo(() => ({
    id: taskId, page: page ?? 1, pageSize: historyPageSize, ...(anchorRunId ? { anchorRunId } : {}),
  }), [taskId, page, anchorRunId]);
  const read = useCallback((): Promise<PublicationTaskHistoryPage> =>
    call("publicationTasks.historyPage", request), [call, request]);
  const revisionProbe = useCallback((): Promise<string> =>
    call("snapshot.revision", {}, "automatic"), [call]);
  const query = useCenterQuery(read, {
    key: rendererQueryRpcKey(data.mode, "publicationTasks.historyPage", request),
    interval: activeRun && request.page === 1 ? activeRefreshMs : 0, revisionProbe,
  });
  const result = query.value;
  const expanded = expandedId === null ? undefined :
    result?.runs.find(run => run.id === expandedId) ?? result?.runs[0];

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const changePage = (nextPage: number) => {
    setExpandedId(undefined);
    setPage(nextPage);
  };
  return <dialog className="plan-editor scroll-panel publication-task-history" aria-label="执行记录" ref={dialog}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="section-title"><h2>执行记录</h2><button type="button" onClick={close}>关闭</button></div>
    <div className="scroll-panel-body" aria-busy={query.loading}>
      <Pagination label="执行记录分页" result={result} changePage={changePage} />
      {!!query.error && <p className="plan-error" role="alert">{formatError(query.error, "执行记录读取失败")}{" "}
        <button type="button" onClick={() => void query.refresh()}>重试</button></p>}
      {query.loading && <p role="status"><LoadingIndicator label="正在读取记录…" /></p>}
      {result?.total === 0 && <p role="status">暂无执行记录</p>}
      {result?.runs.map(run => {
        const open = expanded?.id === run.id;
        const state = activeRun?.id === run.id ? activeRun.state : run.state;
        return <details key={run.id} className="publication-task-history-run" open={open}>
          <summary onClick={event => {
            event.preventDefault();
            setExpandedId(open ? null : run.id);
          }}>
            <time dateTime={run.startedAt}>{publicationTaskTimeLabel(run.startedAt)}</time>
            {" · "}{run.source === "manual" ? "手动" : "定时"}{" · "}{states[state]}
          </summary>
          {open && <TaskTimeline key={run.id} run={run} active={!!activeRun && publicationRunActive(state)} formatDetail={formatDetail}
            formatError={formatError} openPlan={openPlan && (id => { close(); openPlan(id); })} />}
        </details>;
      })}
    </div>
  </dialog>;
}
