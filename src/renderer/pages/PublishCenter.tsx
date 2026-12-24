import React, { useCallback, useEffect, useRef, useState } from "react";
import { PageHead, useStudio, useStudioRequest } from "../context";
import LoadingIndicator from "../components/LoadingIndicator";
import { useCenterQuery } from "../use-center-query";
import PublicationTaskEditor, { publicationExecutionLabel } from "../components/PublicationTaskEditor";
import PublicationTaskHistory, { publicationTaskTimeLabel } from "../components/PublicationTaskHistory";
import PublicationTaskProgress from "../components/PublicationTaskProgress";
import { planExecutionMessage } from "../plan-execution-labels";
import { enabledPublicationTaskPlanIds, publicationRunActive, publicationTaskNeedsPlanConfirmation, type PublicationTask, type PublicationTaskInput,
  type PublicationPlanProgress, type PublicationTaskPage } from "../../shared/publication-tasks";
import "../publication-tasks.css";

const dashboardRevision = (value: PublicationTaskPage) => value.revisionToken;

const states = {
  pending: "待执行", disabled: "已停用", running: "执行中", waiting: "等待计划",
  action_required: "待处理", completed: "已完成", partial: "部分失败", failed: "失败", stopped: "已停止",
};
const reasons: Record<string, string> = {
  PUBLICATION_TASK_ACTIVE: "任务正在执行，请先停止。",
  PUBLICATION_TASK_NOT_ACTIVE: "任务当前没有活动计划，请刷新后重试。",
  PUBLICATION_TASK_DISABLED: "请先启用任务。",
  PUBLICATION_TASK_NO_ENABLED_PLANS: "请至少开启一个关联计划。",
  PUBLICATION_TASK_PLAN_DISABLED: "本次执行已跳过关闭的计划。",
  PUBLICATION_PLAN_UNAVAILABLE: "有关联计划不可用，请编辑任务。",
  PUBLICATION_PLAN_RUN_MISSING: "找不到关联计划的执行记录。",
  PUBLICATION_PLAN_CHANGED: "计划配置已修改，请在计划中心核对。",
  PUBLICATION_PLAN_BUSY: "关联计划正在停止，或正在按其他配置执行。",
  PUBLICATION_PLAN_SCHEDULE_SKIPPED: "计划已有未结束的执行，本次定时已跳过。",
  PUBLICATION_PLAN_CONFIRMATION_REQUIRED: "请编辑任务并确认关联计划的发布步骤。",
  PUBLICATION_PLAN_WORK_MISSING: "关联计划执行完成，但缺少可发布的作品。",
  PUBLICATION_ACCOUNT_REQUIRED: "缺少所选平台的发布账号。",
  PUBLICATION_QUEUE_RECORD_MISSING: "找不到已登记的上传记录。",
  PUBLICATION_TASK_STEP_FAILED: "当前工作流步骤执行失败。",
  REVISION_CONFLICT: "任务已更新，请刷新后重试。",
  PRODUCTION_REQUIRED: "请在真实本地库中维护发布任务。",
  RESTORED_REQUIRES_REVIEW: "从备份恢复后暂停执行，请核对任务。",
  FANQIE_CONFIGURATION_CHANGED: "番茄配置有变，请重新核对账号。",
  FANQIE_RECONCILIATION_REQUIRED: "请核对番茄官网的原投稿记录。",
};
const details = (value: string) => value.split(" · ").map(part => reasons[part] ?? planExecutionMessage(part)).join(" · ");
const errorMessage = (error: unknown, fallback: string) => {
  if (!(error instanceof Error)) return fallback;
  const code = (error as Error & { code?: string }).code;
  return code && reasons[code] ? reasons[code] : details(error.message);
};

export default function PublishCenter({ browser = false }: { browser?: boolean } = {}) {
  const { data, go } = useStudio();
  const call = useStudioRequest();
  const [query, setQuery] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [status, setStatus] = useState("");
  const [listPage, setListPage] = useState(1);
  const [editor, setEditor] = useState<{ task?: PublicationTask }>();
  const [deleting, setDeleting] = useState<PublicationTask>();
  const [record, setRecord] = useState<{ taskId: string; runId?: string }>();
  const [expandedTaskId, setExpandedTaskId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const acting = useRef(false);
  const production = data.mode === "production";
  const pageSize = 50;
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(query.trim()), query.trim() ? 120 : 0);
    return () => clearTimeout(timer);
  }, [query]);
  const readDashboard = useCallback((): Promise<PublicationTaskPage> =>
    call("publicationTasks.page", { query: searchQuery, status, page: listPage, pageSize, includePlanProgress: true }),
  [call, listPage, pageSize, searchQuery, status]);
  const revisionProbe = useCallback((): Promise<string> =>
    call("snapshot.revision", {scope:"task"}, "automatic"), [call]);
  const dashboardQuery = useCenterQuery(readDashboard,
    { key: `publicationTasks.page:${data.mode}:${searchQuery}:${status}:${listPage}`, interval: 1000, revisionProbe, revisionOf: dashboardRevision });
  const dashboard = dashboardQuery.value;
  const expandedRow = dashboard?.tasks.find(row => row.task.id === expandedTaskId);
  const recordRun = dashboard?.tasks.find(row => row.task.id === record?.taskId)?.run;
  const activeRecordRun = recordRun && publicationRunActive(recordRun.state) ? recordRun : undefined;
  const readExpandedProgress = useCallback((): Promise<PublicationPlanProgress[]> =>
    call("publicationTasks.progress", { id: expandedTaskId }), [call, expandedTaskId]);
  const expandedProgressQuery = useCenterQuery(expandedRow && !expandedRow.planProgress ? readExpandedProgress : null,
    { key: `publicationTasks.progress:${data.mode}:${expandedTaskId}:${expandedRow?.run?.id ?? ""}`,
      interval: expandedRow?.run && publicationRunActive(expandedRow.run.state) ? 1000 : 4000 });
  const readPlanStages = useCallback(async (planId: string, runId: string) => {
    const plans: PublicationPlanProgress[] = await call("publicationTasks.progress", { id: expandedTaskId, planId });
    const selected = plans.find(plan => plan.planId === planId && plan.runId === runId);
    if (!selected) throw Error("计划执行已更新，请重试");
    return selected;
  }, [call, expandedTaskId]);
  useEffect(() => {
    if (dashboard && dashboard.page !== listPage) setListPage(dashboard.page);
  }, [dashboard, listPage]);

  const act = async (operation: () => Promise<unknown>) => {
    if (acting.current) return;
    acting.current = true; setBusy(true); setError("");
    try {
      await operation();
      await Promise.all([dashboardQuery.refresh(), expandedTaskId ? expandedProgressQuery.refresh() : Promise.resolve()]);
    }
    catch (e) { setError(errorMessage(e, "任务操作失败")); }
    finally { acting.current = false; setBusy(false); }
  };
  const save = (task: PublicationTaskInput) => void act(async () => {
    await call("publicationTasks.save", { task, expectedRevision: editor?.task?.revision ?? null });
    setEditor(undefined);
  });
  const togglePlans = (taskId: string) => setExpandedTaskId(current => current === taskId ? "" : taskId);
  const execute = (task: PublicationTask, active: boolean) => void act(() => active
    ? call("publicationTasks.stop", { id: task.id })
    : call("publicationTasks.start", { id: task.id, requestId: crypto.randomUUID(), expectedRevision: task.revision }));
  const availablePlans = dashboard?.plans ?? [];
  const linkablePlans = new Map(availablePlans.map(plan => [plan.id, plan.title]));
  const rows = (dashboard?.tasks ?? []).map(row => ({
    ...row, result: row.run && publicationRunActive(row.run.state) ? row.run.state :
      !row.task.enabled ? "disabled" as const : row.run?.state ?? ("pending" as const),
    planNames: row.task.steps[0].planIds.map(id => linkablePlans.get(id) ?? "不可用计划"),
    plansUnavailable: enabledPublicationTaskPlanIds(row.task).some(id => !linkablePlans.has(id)),
    needsPlanConfirmation: publicationTaskNeedsPlanConfirmation(row.task, availablePlans),
  }));
  const pageCount = Math.max(1, Math.ceil((dashboard?.total ?? 0) / pageSize));
  const currentPage = dashboard?.page ?? listPage;
  const pageRows = rows;

  return <div className="publication-tasks">
    <PageHead title="任务中心" action={
      <button className="primary" type="button" disabled={!production || !dashboard || busy}
        onClick={() => { setError(""); setEditor({}); }}>＋ 新建任务</button>} />
    <section className="publication-task-panel" aria-label="任务列表" aria-busy={dashboardQuery.loading}>
      <div className="publication-task-toolbar">
        <div className="publication-task-filters">
          <label>查询任务<input type="search" placeholder="任务名称或关联计划" value={query} onChange={e => { setQuery(e.target.value); setListPage(1); }} /></label>
          <label>执行结果<select value={status} onChange={e => { setStatus(e.target.value); setListPage(1); }}>
            <option value="">全部状态</option>
            {Object.entries(states).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
        {dashboard && <span className="publication-task-count">{dashboard.total} 项任务</span>}
      </div>
      {error && !editor && !deleting && <p role="alert" className="plan-error">{error}</p>}
      <div className="publication-task-table">
        <table><thead><tr>
          <th scope="col">任务名称</th><th scope="col">执行结果</th><th scope="col">执行方式</th><th scope="col">关联计划</th><th scope="col">操作</th>
        </tr></thead><tbody>
          {pageRows.map(({ task, run, result, planNames, planProgress, plansUnavailable, needsPlanConfirmation }) => {
            const taskIsActive = publicationRunActive(run?.state);
            const open = expandedTaskId === task.id;
            const currentPlanProgress = open ? planProgress ?? expandedProgressQuery.value : planProgress;
            const enabledPlans = new Set(enabledPublicationTaskPlanIds(task));
            const linkedIds = task.steps[0].planIds;
            const progressIds = new Set(currentPlanProgress?.map(plan => plan.planId));
            const displayedPlans: PublicationPlanProgress[] = [
              ...(currentPlanProgress ?? []),
              ...linkedIds.filter(id => !progressIds.has(id)).map(planId => ({
                planId, title: linkablePlans.get(planId) ?? "不可用计划", state: "pending" as const, items: [],
              })),
            ];
            const panelId = `task-plans-${task.id}`;
            const locked = !production || busy;
            return <React.Fragment key={task.id}>
              <tr className="publication-task-row" data-expanded={open}>
                <th scope="row"><button type="button" className="publication-task-name" aria-expanded={open}
                  aria-controls={open ? panelId : undefined} onClick={() => togglePlans(task.id)}>{task.title}</button></th>
                <td data-label="执行结果"><span className="publication-task-state" data-state={result}>{states[result]}</span>
                  {run && <small>{details(run.detail)}</small>}
                </td>
                <td data-label="执行方式"><span className="publication-task-execution">{publicationExecutionLabel(task.execution)}</span></td>
                <td data-label="关联计划"><strong>{planNames.length} 个计划</strong>
                  <small className="publication-task-plan-names" title={planNames.join(" → ")}>{planNames.join(" → ")}</small>
                  {needsPlanConfirmation && !taskIsActive ? <small>{reasons.PUBLICATION_PLAN_CONFIRMATION_REQUIRED}</small> :
                    !enabledPlans.size ? <small>{reasons.PUBLICATION_TASK_NO_ENABLED_PLANS}</small> :
                    plansUnavailable && <small>可编辑任务并重新关联不可用计划。</small>}
                </td>
                <td className="publication-task-row-actions"><div className="publication-task-actions">
                  <button type="button" className="publication-task-command" data-stop={taskIsActive}
                    disabled={locked || (!taskIsActive && (!task.enabled || !enabledPlans.size || needsPlanConfirmation))}
                    onClick={() => execute(task, taskIsActive)}>{taskIsActive ? "停止" : "立即执行"}</button>
                  <button type="button" disabled={locked || taskIsActive} onClick={() => { setEditor({ task }); setError(""); }}>编辑</button>
                  <button type="button" disabled={locked || taskIsActive} onClick={() => void act(() =>
                    call("publicationTasks.toggle", { id: task.id, expectedRevision: task.revision, enabled: !task.enabled }))}>
                    {task.enabled ? "停用" : "启用"}
                  </button>
                  <button type="button" onClick={() => setRecord({ taskId: task.id, runId: run?.id })}>记录</button>
                  <button type="button" disabled={locked || taskIsActive} onClick={() => { setError(""); setDeleting(task); }}>删除</button>
                </div></td>
              </tr>
              {open && <tr className="publication-task-expanded"><td colSpan={5}>
                <section id={panelId} className="publication-task-plans" aria-label={`${task.title}的关联计划`}>
                  <div className="publication-task-plans-head">
                    <h3>{run ? taskIsActive ? "本次执行" : "最近一次执行" : "关联计划"}</h3>
                    {run && <time dateTime={run.startedAt}>{publicationTaskTimeLabel(run.startedAt)}</time>}
                  </div>
                  {!currentPlanProgress && (expandedProgressQuery.error ? <p role="alert" className="plan-error">
                      {errorMessage(expandedProgressQuery.error, "读取计划状态失败")} <button type="button"
                        onClick={() => void expandedProgressQuery.refresh()}>重试</button>
                    </p> : <p role="status" className="publication-task-reading">
                      <LoadingIndicator label="正在读取计划状态…" />
                    </p>)}
                  <PublicationTaskProgress plans={displayedPlans} formatIssue={details}
                    openPlan={browser ? undefined : id => go("plans", id)}
                    readPlanStages={planProgress ? readPlanStages : undefined}
                    revisionToken={dashboard?.revisionToken}
                    planAction={plan => linkedIds.includes(plan.planId) && <button type="button" role="switch"
                      className="publication-plan-switch" aria-checked={enabledPlans.has(plan.planId)}
                      aria-label={`在本任务中运行 ${plan.title}`} disabled={locked}
                      onClick={() => void act(() => call("publicationTasks.togglePlan", {
                        id: task.id, planId: plan.planId, expectedRevision: task.revision, enabled: !enabledPlans.has(plan.planId),
                      }))}>
                      <span aria-hidden="true" />{enabledPlans.has(plan.planId) ? "开启" : "关闭"}
                    </button>} />
                </section>
              </td></tr>}
            </React.Fragment>;
          })}
        </tbody></table>
      </div>
      {(dashboard?.total ?? 0) > pageSize && <nav aria-label="任务列表分页" className="button-row publication-task-pagination">
        <span>第 {currentPage}/{pageCount} 页 · 共 {dashboard?.total ?? 0} 条</span>
        <button type="button" disabled={currentPage <= 1} onClick={() => setListPage(currentPage - 1)}>上一页</button>
        <button type="button" disabled={currentPage >= pageCount} onClick={() => setListPage(currentPage + 1)}>下一页</button>
      </nav>}
      {!!dashboardQuery.error && <p role="alert" className="plan-error">
        {errorMessage(dashboardQuery.error, "读取任务失败")} <button type="button" onClick={() => void dashboardQuery.refresh()}>重试</button>
      </p>}
      {dashboardQuery.loading && <p role="status" className="publication-task-empty"><LoadingIndicator label="正在读取任务…" /></p>}
      {dashboard && !dashboard.total && <p role="status" className="publication-task-empty">{searchQuery || status ? "没有符合条件的任务" : "暂无任务"}</p>}
    </section>
    {editor && <PublicationTaskEditor key={editor.task?.id ?? "new"} initial={editor.task}
      busy={busy} error={error} onSave={save} onClose={() => { setEditor(undefined); setError(""); }} />}
    {deleting && <div className="plan-modal-backdrop"><section role="dialog" aria-modal="true" aria-label="删除任务" className="plan-confirm">
      <h2>删除任务</h2><p>确认删除「{deleting.title}」？</p>
      {error && <p role="alert" className="plan-error">{error}</p>}
      <div className="plan-editor-footer"><button type="button" onClick={() => { setDeleting(undefined); setError(""); }}>取消</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void act(async () => {
          await call("publicationTasks.delete", { id: deleting.id, expectedRevision: deleting.revision });
          setDeleting(undefined);
        })}>确认删除</button>
      </div></section></div>}
    {record && <PublicationTaskHistory key={`${data.mode}:${record.taskId}`} taskId={record.taskId}
      initialRunId={record.runId} activeRun={activeRecordRun}
      states={states} formatDetail={details} formatError={errorMessage}
      openPlan={browser ? undefined : id => go("plans", id)} onClose={() => setRecord(undefined)} />}
  </div>;
}
