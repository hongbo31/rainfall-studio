import React from "react";
import { planExecutionMessage } from "../plan-execution-labels";

export type ExecutionStepLog = {
  at: string;
  action: string;
  target?: string;
  durationMs?: number;
  outcome: "started" | "succeeded" | "failed" | "waiting" | "unknown" | "stopped";
  reason?: string;
};

const outcomes: Record<ExecutionStepLog["outcome"], string> = {
  started: "开始", succeeded: "完成", failed: "失败", waiting: "等待中", unknown: "待核对", stopped: "已停止",
};

export default function ExecutionStepLogs({ logs, title = "执行步骤" }: {
  logs?: readonly ExecutionStepLog[];
  title?: string;
}) {
  if (!logs?.length) return null;
  return <details className="plan-stage-diagnostics execution-step-logs">
    <summary>{title} · {logs.length} 条</summary>
    <ol aria-label={title}>
      {logs.map((log, index) => <li key={`${log.at}:${index}`}>
        <time dateTime={log.at}>{Number.isFinite(Date.parse(log.at))
          ? new Date(log.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "时间未记录"}</time>
        {" · "}{log.action}{log.target ? ` · ${log.target}` : ""}
        {log.durationMs !== undefined ? ` · ${Math.round(log.durationMs)} 毫秒` : ""}
        {` · ${outcomes[log.outcome] ?? log.outcome}`}
        {log.reason ? ` · ${/^[A-Z][A-Z0-9_]+$/u.test(log.reason) ? planExecutionMessage(log.reason) : log.reason}` : ""}
      </li>)}
    </ol>
  </details>;
}
