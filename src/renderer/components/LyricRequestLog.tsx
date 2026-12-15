import React, { useState } from "react";
import type { LyricProviderRequestLog } from "../../shared/lyric-writing";
import { planExecutionMessage } from "../plan-execution-labels";

const phaseLabels: Readonly<Record<string, string>> = {
  generate: "生成初稿", score: "优化与评分", title: "生成歌名", rewrite: "改写", prompt: "提示词优化",
};
export const lyricPhaseLabel = (phase: string) => phaseLabels[phase] ?? "作词";
const statusLabels: Record<LyricProviderRequestLog["status"], string> = {
  prepared: "待派发", sent: "已确认发送", not_sent: "确认未发送", unknown: "发送状态待核对",
};

function RequestEntry({ entry, index }: { entry: LyricProviderRequestLog; index: number }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>第 {index + 1} 次 · {lyricPhaseLabel(entry.phase)} · {entry.modelId} · {statusLabels[entry.status]}
      {entry.httpStatus !== undefined && entry.httpStatus !== null ? ` · HTTP ${entry.httpStatus}` : ""}
      {entry.createdAt ? ` · ${new Date(entry.createdAt).toLocaleString()}` : ""}
    </summary>
    {open && <>
      <p>本地操作号 · {entry.operationId}</p>
      {entry.providerRequestId && <p>DeepSeek 请求编号 · {entry.providerRequestId}</p>}
      {entry.reason && <p>请求结果 · {planExecutionMessage(entry.reason)}</p>}
      <p className="muted">max tokens · {entry.maxOutputTokens} · JSON 响应 · thinking {entry.requestOptions.thinking}
        {entry.transportStage ? ` · 网络阶段 ${entry.transportStage}` : ""}</p>
      {entry.messages.map((message, messageIndex) => <label key={`${entry.operationId}:${message.role}:${messageIndex}`}>
        {message.role === "system" ? "System 指令" : "User 内容"} · {message.content.length} 字符
        <textarea readOnly rows={Math.min(18, Math.max(5, message.content.split("\n").length))}
          value={message.content} aria-label={`第 ${index + 1} 次请求的${message.role === "system" ? "System 指令" : "User 内容"}`}
          style={{ width: "100%", maxHeight: 420, boxSizing: "border-box", resize: "vertical" }} />
      </label>)}
    </>}
  </details>;
}

export default function LyricRequestLog({ entries }: { entries?: LyricProviderRequestLog[] }) {
  const requests = entries?.filter(entry => entry.providerId === "deepseek") ?? [];
  if (!requests.length) return null;
  return <details className="lyric-request-log">
    <summary>DeepSeek 请求内容 · {requests.length} 次</summary>
    <p className="muted">记录发给 DeepSeek 的 system 指令和 user 内容，保存在本机作词记录中；不包含 API Key。旧任务没有这项记录。</p>
    {requests.map((entry, index) => <RequestEntry key={entry.operationId} entry={entry} index={index} />)}
  </details>;
}
