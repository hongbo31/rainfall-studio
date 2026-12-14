import React, { useEffect, useState } from "react";
import { names, useStudioRequest } from "../context";

type BrowserStepLog = {
  at: string;
  platform: "qishui" | "yourmusic" | "suno_cn" | "migu" | "fanqie" | "doubao_web" | "text_api" | "image_api";
  requestId: string;
  step: string;
  phase: "begin" | "ok" | "error";
  operation: "click" | "wait" | "stage";
  target?: string;
  timeoutMs?: number;
  elapsedMs?: number;
  code?: string;
  reason?: string;
};

const platforms = ["qishui", "yourmusic", "suno_cn", "migu", "fanqie", "doubao_web", "text_api", "image_api"] as const;
const platformLabels: Record<BrowserStepLog["platform"], string> = {
  qishui: names.qishui, yourmusic: names.yourmusic, suno_cn: names.suno_cn,
  migu: names.migu, fanqie: names.fanqie, doubao_web: names.doubao_web,
  text_api: "文本模型 API", image_api: "图像模型 API",
};
const phases = { begin: "开始", ok: "完成", error: "失败" } as const;
const operations = { click: "点击", wait: "等待", stage: "阶段" } as const;
const detailActionReasons: Record<string, string> = {
  QISHUI_SONG_DETAIL_ACTION_NOT_FOUND: "本曲详情中未匹配到入口",
  QISHUI_SONG_DETAIL_ACTION_AMBIGUOUS: "本曲详情中有多个匹配入口",
  QISHUI_SONG_DETAIL_ACTION_NOT_READY: "入口尚未就绪或已禁用",
  QISHUI_SONG_DETAIL_ACTION_UNRECOGNIZED: "入口可见，但网页控件结构未识别",
  QISHUI_SONG_DETAIL_ACTION_MODAL_BLOCKED: "入口被弹窗遮挡",
  QISHUI_SONG_DETAIL_ACTION_COVERED_BLOCKED: "入口被浮层遮挡",
  QISHUI_SONG_DETAIL_ACTION_POINTER_BLOCKED: "入口可见，但点击未完成",
};

export default function AutomationStepLogHistory({ requestIds = [] }: { requestIds?: readonly string[] }) {
  const request = useStudioRequest();
  const [platform, setPlatform] = useState<"" | BrowserStepLog["platform"]>("");
  const [revision, refresh] = useState(0);
  const [logs, setLogs] = useState<BrowserStepLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestKey = [...new Set(requestIds.filter(Boolean))].join(",");

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    const ids = requestKey ? requestKey.split(",") : [undefined];
    void Promise.all(ids.map(requestId => request("automation.stepLogs", { ...(platform ? { platform } : {}),
      ...(requestId ? { requestId } : {}), limit: 200 })))
      .then(values => { if (current) setLogs(values.flatMap(value => Array.isArray(value) ? value as BrowserStepLog[] : [])
        .filter((log, index, all) => all.findIndex(other => other.at === log.at && other.requestId === log.requestId &&
          other.step === log.step && other.phase === log.phase && other.operation === log.operation) === index)
        .sort((left, right) => left.at.localeCompare(right.at))); })
      .catch(() => { if (current) setError("执行日志读取失败，请重试。"); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [platform, requestKey, revision, request]);

  return <section aria-label="平台执行步骤日志">
    <div className="row actions">
      {!requestKey && <label>平台<select aria-label="日志平台" value={platform}
        onChange={event => setPlatform(event.target.value as typeof platform)}>
        <option value="">全部</option>
        {platforms.map(id => <option key={id} value={id}>{platformLabels[id]}</option>)}
      </select></label>}
      <button type="button" disabled={loading} onClick={() => refresh(value => value + 1)}>刷新日志</button>
    </div>
    {loading && <p role="status">正在读取执行步骤…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && !logs.length && <p role="status">暂无执行步骤记录</p>}
    {!!logs.length && <ol className="automation-step-log-list">
      {logs.map((log, index) => <li key={`${log.at}:${log.requestId}:${index}`}>
        <time dateTime={log.at}>{Number.isFinite(Date.parse(log.at))
          ? new Date(log.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) : "时间未记录"}</time>
        {` · ${platformLabels[log.platform] ?? log.platform} · ${log.requestId.slice(0, 8)} · ${log.step === "song-detail-action-diagnostic" ? "歌曲详情入口" : log.step}`}
        {` · ${operations[log.operation] ?? log.operation}`}{log.target === "retry-export-button" ? "「重试导出」"
          : log.target ? ` ${log.target}` : ""}
        {log.timeoutMs !== undefined ? ` · 最多等待 ${Math.round(log.timeoutMs)} 毫秒` : ""}
        {log.elapsedMs !== undefined ? ` · 实际 ${Math.round(log.elapsedMs)} 毫秒` : ""}
        {` · ${phases[log.phase] ?? log.phase}`}
        {log.code && detailActionReasons[log.code] ? ` · ${detailActionReasons[log.code]}` : log.reason ? ` · ${log.reason}` : ""}
        {log.code ? ` · ${log.code}` : ""}
      </li>)}
    </ol>}
  </section>;
}

export function BrowserExecutionStepLogs({ requestIds = [] }: { requestIds?: readonly (string | undefined)[] }) {
  const [open, setOpen] = useState(false);
  const ids = [...new Set(requestIds.filter((id): id is string =>
    !!id && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)))];
  if (!ids.length) return null;
  return <details className="plan-stage-diagnostics" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>平台操作明细</summary>
    {open && <AutomationStepLogHistory requestIds={ids} />}
  </details>;
}
