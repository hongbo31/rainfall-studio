import React, { useCallback, useEffect, useState } from "react";
import { lyricResultVersion, type LyricJob, type LyricReviewIssue } from "../../shared/lyric-writing";
import { useStudio, useStudioRequest } from "../context";
import { planExecutionMessage } from "../plan-execution-labels";
import { useCenterQuery } from "../use-center-query";
import LyricReviewNotes from "./LyricReviewNotes";
import LyricBlueprintResult from "./LyricBlueprintResult";
import LyricRequestLog, { lyricPhaseLabel } from "./LyricRequestLog";

const reviewIssueLabels: Record<LyricReviewIssue, string> = {
  json: "评分结果无法解析为 JSON。",
  fields: "评分返回的字段不符合要求。",
  score: "评分分值必须是 0 到 100 的整数。",
  rubric: "五项评分需各填 0 到 20 的整数。",
  languageMatches: "语种核对字段格式错误。",
  findings: "评审意见字段格式错误。",
  revision: "评分对应的稿件版本不匹配。",
};
const transportStages: Record<NonNullable<NonNullable<LyricJob["textIssue"]>["transport"]>["stage"], string> = {
  preflight: "连接前", connected: "连接完成", dispatch_allowed: "派发已核准", write_finished: "本地写入完成",
  response_headers: "收到响应头", response_complete: "响应接收完成",
};
export default function PlanLyricReview({ jobId, diagnosticsOnly = false, label }: { jobId: string; diagnosticsOnly?: boolean; label?: string }) {
  const call = useStudioRequest();
  const { data } = useStudio();
  const [open, setOpen] = useState(false);
  const [polling, setPolling] = useState(false);
  const read = useCallback((): Promise<LyricJob> => call("lyricWriting.read", { id: jobId }), [call, jobId]);
  const { value: job, loading, error } = useCenterQuery(open ? read : null, {
    key: `plan.lyricWriting:${data.mode}:${jobId}`, interval: polling ? 1800 : 0,
  });
  useEffect(() => setPolling(job?.state === "ready" || job?.state === "dispatching"), [job?.state]);
  const selected = job && lyricResultVersion(job);
  const review = job?.draft?.review;
  const textIssue = job?.textIssue;
  const similarityIssue = job?.similarityIssue;
  const recordName = diagnosticsOnly ? "作词记录" : "评分";

  return <details className="plan-lyric-review" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }}>
    <summary>{label ?? (diagnosticsOnly ? "查看作词诊断" : "查看作词评分")}</summary>
    {loading && <p role="status">正在读取{recordName}…</p>}
    {!!error && <p role="alert">暂时无法读取{recordName}。收起再展开可重试。</p>}
    {job && <>
      <LyricBlueprintResult titles={job.referenceTitles} selection={job.blueprint} />
      <LyricRequestLog entries={job.requestLogs} />
      {similarityIssue && <details>
        <summary>重复歌词记录{similarityIssue.referenceTitle && ` · 《${similarityIssue.referenceTitle}》`}</summary>
        <ul>{similarityIssue.matchedLines.map((line, index) => <li key={index}>{line}</li>)}</ul>
      </details>}
      {job.reviewIssue && <p>{reviewIssueLabels[job.reviewIssue]}</p>}
      {textIssue && <p>最近一次模型异常 · {lyricPhaseLabel(textIssue.phase)} · {planExecutionMessage(textIssue.reason)}
        {textIssue.httpStatus !== null && ` · HTTP ${textIssue.httpStatus}`}
        {textIssue.finishReason && ` · ${textIssue.finishReason}`}
        {textIssue.httpStatus === 200 && !textIssue.hasReceipt && textIssue.reason !== "TEXT_RESPONSE_RECEIPT_MISSING" && " · 缺少回执编号"}
        {textIssue.completionTokens !== null && ` · 输出 ${textIssue.completionTokens}${textIssue.maxOutputTokens ? `/${textIssue.maxOutputTokens}` : ""} token`}
        {textIssue.transport && ` · 最后网络阶段：${transportStages[textIssue.transport.stage]} · ${Math.round(textIssue.transport.elapsedMs)} 毫秒`}
        {textIssue.operationId && ` · 本地操作号 ${textIssue.operationId}`}
      </p>}
      {job.state !== "complete" && <p>阶段 · {lyricPhaseLabel(job.phase)}</p>}
      {review && job.draft?.lyrics && <details open>
        <summary>歌词评分 · {review.score} 分</summary>
        {review.analysis && <label>歌词分析<textarea readOnly rows={5} value={review.analysis} /></label>}
      </details>}
      {!diagnosticsOnly && !review && job.versions.map((version, index) => {
        if (!version.review) return version.reviewIssue
          ? <p key={version.id}>第 {index + 1} 稿 · {reviewIssueLabels[version.reviewIssue]}</p>
          : null;
        return <details key={version.id} open={version.id === selected?.id}>
          <summary>第 {index + 1} 稿 · {version.review.score} 分{version.review.languageMatches ? "" : " · 语种不符"}</summary>
          <LyricReviewNotes review={version.review} />
        </details>;
      })}
    </>}
  </details>;
}
