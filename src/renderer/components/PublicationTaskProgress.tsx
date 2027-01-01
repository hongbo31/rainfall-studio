import React, { useCallback, useState } from "react";
import type { PublicationPlanProgress, PublicationPlanStage } from "../../shared/publication-tasks";
import { qishuiAiArchiveSourceFailed, qishuiAiExportReview } from "../../shared/qishui";
import { names, useStudio } from "../context";
import { musicAssetProgressLabel, needsOutcomeCheck, noStageReason, planExecutionMessage, planStageLabels, planStageStatus, qishuiReceiptPending, qishuiStudioProgressLabel, qishuiOriginalPairStatus, resumeOriginalPairLabel,
  showsStageDiagnostics, textProviderCreditsRequired } from "../plan-execution-labels";
import { AutomationStageScreenshot, automationStageFailure, failedAutomationStage, useAutomationRunFailures } from "./AutomationScreenshotButton";
import { useCenterQuery } from "../use-center-query";
import LoadingIndicator from "./LoadingIndicator";

const planStates: Record<PublicationPlanProgress["state"], string> = {
  pending: "未执行", queued: "排队中", running: "执行中", waiting: "等待中", blocked: "待处理",
  stopping: "停止中", stopped: "已停止", completed: "已完成", failed: "失败", skipped: "未执行",
};
const stageLabel = (stage: PublicationPlanStage) => qishuiReceiptPending(stage.reason) ? "汽水音乐发布" : stage.stage === "publication"
  ? (names[stage.platform] ?? stage.platform) + "发布" : planStageLabels[stage.stage] ?? stage.stage;
const shortTime = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const stageTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const runSources: Record<NonNullable<PublicationPlanProgress["source"]>, string> = {
  manual: "手动执行", debug: "调试执行", scheduled: "定时执行", directory: "目录执行", publication_task: "任务中心执行",
};
const exportStateLabels = {
  missing: "待导出", requested: "导出回执待核对", downloaded: "已下载", archiving: "归档回执待核对", archived: "已归档",
};

type ProgressProps = {
  plans: PublicationPlanProgress[];
  formatIssue: (code: string) => string;
  openPlan?: (runId: string) => void;
  planAction?: (plan: PublicationPlanProgress) => React.ReactNode;
  readPlanStages?: (planId: string, runId: string) => Promise<PublicationPlanProgress>;
  revisionToken?: string;
};

export default function PublicationTaskProgress({ plans, formatIssue, openPlan, planAction, readPlanStages, revisionToken }: ProgressProps) {
  return <ol className="publication-task-plan-list">
    {plans.map(plan => <PublicationTaskPlanCard key={plan.planId} plan={plan} formatIssue={formatIssue} openPlan={openPlan}
      action={planAction?.(plan)} readPlanStages={readPlanStages} revisionToken={revisionToken} />)}
  </ol>;
}

function PublicationTaskPlanCard({ plan: summary, formatIssue, openPlan, action, readPlanStages, revisionToken }: Omit<ProgressProps, "plans" | "planAction"> & {
  plan: PublicationPlanProgress; action?: React.ReactNode;
}) {
  const { go, call } = useStudio();
  const { planId, runId } = summary;
  const [stagesOpen, setStagesOpen] = useState(false);
  const [resuming, setResuming] = useState<string>();
  const [resumeError, setResumeError] = useState("");
  const load = useCallback(async () => readPlanStages && runId ? readPlanStages(planId, runId) : undefined, [readPlanStages, planId, runId]);
  const stageQuery = useCenterQuery(stagesOpen && readPlanStages && runId ? load : null, {
    key: `task-stage-details:${runId ?? ""}:${revisionToken ?? ""}`, interval: 0,
  });
  const resumeExport = async (attemptId: string, issue: string) => {
    if (resuming) return;
    setResuming(attemptId);
    setResumeError("");
    try {
      await call("planCenter.retry", { attemptId });
      await stageQuery.refresh();
    } catch (error) {
      setResumeError(formatIssue(error instanceof Error ? error.message : issue));
    } finally { setResuming(undefined); }
  };
  const plan = stageQuery.value ?? summary;
  const steps = plan.items.flatMap(item => item.stages);
  const failures = useAutomationRunFailures(stagesOpen && steps.some(failedAutomationStage) ? plan.runId : undefined, plan.updatedAt);
  const creditsStage = steps.find(step => step.reason === textProviderCreditsRequired);
  const creditsRequired = !!creditsStage || plan.reason === textProviderCreditsRequired ||
    plan.items.some(item => item.reason === textProviderCreditsRequired);
  const active = ["running", "waiting", "blocked"].includes(plan.state);
  const checkStage = steps.find(step => needsOutcomeCheck(step.state, step.reason) || step.reason === "TEXT_USAGE_UNKNOWN");
  const checkPlan = !creditsRequired && (!!checkStage || needsOutcomeCheck(plan.state, plan.reason) || plan.reason === "TEXT_USAGE_UNKNOWN");
  const stage = creditsRequired ? creditsStage : checkStage ?? (plan.reason ? steps.find(step => step.reason === plan.reason) :
    active ? steps.find(step => ["dispatching", "waiting", "submitted", "reviewing"].includes(step.state)) : undefined);
  const assetProgress = stage && stage.stage === "music_assets" && musicAssetProgressLabel(stage.reason);
  const statusState = stage?.state ?? plan.state;
  const statusReason = creditsRequired ? textProviderCreditsRequired : stage ? stage.reason : plan.reason;
  const stageStatus = planStageStatus(statusState, statusReason, stage?.stage);
  const showStageStatus = stageStatus !== planExecutionMessage(statusState);
  const issue = plan.reason && formatIssue(plan.reason);
  const missingPlanReason = !creditsRequired && !checkPlan && !plan.reason && ["blocked", "failed"].includes(plan.state);
  const detail = [
    stage && stageLabel(stage),
    (checkPlan ? stageStatus : assetProgress) || (showStageStatus && stageStatus) || issue || (missingPlanReason && noStageReason),
  ].filter(Boolean).join(" · ");
  const hasStages = plan.items.length > 0 || !!(readPlanStages && runId);
  const sourceLabel = plan.source && runSources[plan.source];
  return <li>
    <article className="publication-plan-card" aria-label={plan.title} data-state={plan.state}>
      <div className="publication-plan-card-head">
        <h4>{plan.title}</h4>
        <span className="publication-task-state" data-state={plan.state}>{planStates[plan.state]}</span>
        {plan.owned === true && <span className="publication-plan-following">本任务创建</span>}
        {plan.owned === false && <span className="publication-plan-following">沿用已有执行</span>}
        {runId && <span className="publication-plan-following">{sourceLabel ? `来源：${sourceLabel}` : "来源未记录"}</span>}
        {plan.items.length > 0 && <span className="publication-plan-following">已记录 {plan.items.length} 项</span>}
        {plan.updatedAt && Number.isFinite(Date.parse(plan.updatedAt)) &&
          <time dateTime={plan.updatedAt} title="本地记录更新时间">{shortTime.format(new Date(plan.updatedAt))}</time>}
      </div>
      {detail && <p className="publication-plan-reason" data-kind={checkPlan ? "check" : creditsRequired ? "credits" : undefined}>
        {detail}
      </p>}
      {creditsRequired && <button type="button" className="publication-plan-config"
        onClick={() => go("accounts", "models")}>
        核对文本 API 余额与配置
      </button>}
      {(hasStages || runId && openPlan || action) && <div className="publication-plan-card-actions">
        {hasStages && <details className="publication-plan-stages" onToggle={event => setStagesOpen(event.currentTarget.open)}>
          <summary>阶段明细</summary>
          {stagesOpen && stageQuery.loading && <LoadingIndicator label="正在读取阶段明细…" />}
          {stagesOpen && !!stageQuery.error && <p role="alert">
            读取阶段明细失败 <button type="button" onClick={() => void stageQuery.refresh()}>重试</button>
          </p>}
          {stagesOpen && stageQuery.value && !plan.items.length && <p>暂无阶段记录</p>}
          {resumeError && <p role="alert">{resumeError}</p>}
          {stagesOpen && plan.items.map(item => <div className="publication-plan-item" key={item.id}>
            <div className="publication-plan-item-head">
              <strong>{item.title || `第 ${item.ordinal} 轮`}</strong>
              <span>{item.reason === qishuiAiExportReview || qishuiReceiptPending(item.reason) || qishuiOriginalPairStatus(item.reason)
                ? planStageStatus(item.state, item.reason) : (item.state === "waiting" && qishuiStudioProgressLabel(item.reason)) ||
                (item.reason === textProviderCreditsRequired ? planStageStatus(item.state, item.reason) : planExecutionMessage(item.state))}</span>
            </div>
            {item.reason && item.reason !== plan.reason && !item.stages.some(step => step.reason === item.reason) &&
              <p>{formatIssue(item.reason)}</p>}
            {item.stages.length > 0 && <ul className="publication-plan-stage-list">
              {item.stages.map(step => {
                const progress = step.stage === "music_assets" && step.state === "waiting" && musicAssetProgressLabel(step.reason);
                const failure = automationStageFailure(failures, step);
                const retryArchive = step.reason === qishuiAiExportReview && qishuiAiArchiveSourceFailed(step.exportIssue, step.exportProgress);
                const exportLabel = (state: keyof typeof exportStateLabels) => retryArchive && state === "archiving"
                  ? "归档失败，可继续" : exportStateLabels[state];
                return <li key={step.id} data-state={step.state}>
                  <span>{stageLabel(step)}</span><span>{progress || planStageStatus(step.state, step.reason, step.stage)}</span>
                  {step.exportProgress && <small>A 版 {exportLabel(step.exportProgress[0])} · B 版 {exportLabel(step.exportProgress[1])}</small>}
                  {step.reason === qishuiAiExportReview && step.exportIssue && <small>
                    {retryArchive ? "本次归档未写入，已下载的音频可继续使用。" : formatIssue(step.exportIssue)}
                  </small>}
                  {step.reason === "QISHUI_EXPORT_RENAME_UNVERIFIED" && step.exportCanResume === true &&
                    step.state === "unknown" && step.stage === "music_submit" && plan.state === "failed" &&
                    <button type="button" disabled={!!resuming} onClick={() => void resumeExport(step.id, "QISHUI_EXPORT_RENAME_UNVERIFIED")}>
                      {resuming === step.id ? <LoadingIndicator label="正在接续原任务…" /> : resumeOriginalPairLabel}</button>}
                  {step.reason === qishuiAiExportReview && (step.exportCanResume || retryArchive) && plan.state === "blocked" &&
                    <button type="button" disabled={!!resuming} onClick={() => void resumeExport(step.id, qishuiAiExportReview)}>
                      {retryArchive ? "继续归档" : "从原任务补导"}</button>}
                  {step.conversationUrl && <label>妙响原对话地址
                    <input readOnly value={step.conversationUrl} onFocus={event => event.currentTarget.select()} />
                  </label>}
                  {!progress && step.reason && !(step.state === "waiting" && qishuiStudioProgressLabel(step.reason)) &&
                    !qishuiOriginalPairStatus(step.reason) &&
                    (step.reason !== plan.reason || checkPlan || showStageStatus && !creditsRequired) &&
                    <small>{formatIssue(step.reason)}</small>}
                  {!step.reason && showsStageDiagnostics(step.state) && <small>{noStageReason}</small>}
                  <small>本地记录更新 {step.updatedAt && Number.isFinite(Date.parse(step.updatedAt))
                    ? <time dateTime={step.updatedAt} title="北京时间">{stageTime.format(new Date(step.updatedAt))}</time> : "未记录"}</small>
                  <small>{step.stage === "publication" ? "投稿 ID" : "外部任务 ID"} {step.externalIdHint ?? "未记录"}</small>
                  <AutomationStageScreenshot stage={step} result={step} failure={failure} />
                </li>;
              })}
            </ul>}
          </div>)}
        </details>}
        {(action || runId && openPlan) && <div className="publication-plan-card-controls">
          {action}
          {runId && openPlan && <button type="button" className="publication-plan-open" onClick={() => openPlan(runId)}>
            {checkPlan ? "查看核对详情" : "查看执行"}
          </button>}
        </div>}
      </div>}
    </article>
  </li>;
}
