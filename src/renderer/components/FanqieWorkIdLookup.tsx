import React, { useEffect, useId, useRef, useState } from "react";
import type { FanqieWorkIdIssue, FanqieWorkIdMethod, FanqieWorkIdStatus } from "../../shared/fanqie-work-id-backfill";
import type { PlatformAccount } from "../../shared/platform-accounts";
import { useStudioRequest } from "../context";
import { isRendererQueryCancelled } from "../query-scheduler";
import PlatformAutomationPanel from "./PlatformAutomationPanel";

const phaseLabels: Record<FanqieWorkIdStatus["phase"], string> = {
  loading: "正在读取待查询记录",
  running: "正在获取",
  login_required: "等待手动登录",
  completed: "本次检查完成",
  stopped: "已停止",
  failed: "获取中断",
};

const issueLabels: Record<FanqieWorkIdIssue["outcome"], string> = {
  not_found: "官网未找到",
  needs_review: "待核对",
  failed: "查询失败",
};

const reasonMessages: Record<string, string> = {
  FANQIE_ACCOUNT_ID_UNVERIFIED: "请先到账号管理核对该番茄账号的官网身份，再重新获取。",
  FANQIE_ACCOUNT_IDENTITY_MISMATCH: "浏览器中的官网账号与所选账号不符，请到账号管理核对。",
  FANQIE_ACCOUNT_ALREADY_BOUND: "当前官网身份已关联其他番茄账号，请到账号管理核对。",
  FANQIE_ACCOUNT_REQUIRED: "请选择账号管理中已配置的番茄账号。",
  FANQIE_BROWSER_BUSY: "该账号的浏览器正在处理其他任务，请稍后再试。",
  FANQIE_LOGIN_REQUIRED: "请使用所选账号的专属窗口登录。",
  FANQIE_WORK_ID_SEARCH_UNVERIFIED: "官网搜索结果读回不完整。",
  FANQIE_WORK_ID_SEARCH_TIMEOUT: "等待官网搜索结果超时。",
  FANQIE_WORK_ID_RATE_LIMITED: "官网暂时限制查询频率，请稍后再试。",
  FANQIE_WORK_ID_SEARCH_TOO_BROAD: "官网返回的候选过多，无法核对全部结果。",
  FANQIE_WORK_ID_LOCAL_TITLE_AMBIGUOUS: "本地有无法区分的同名记录。",
  FANQIE_WORK_ID_MATCH_UNVERIFIED: "无法唯一确认官网作品。",
  FANQIE_WORK_ID_RECORD_CHANGED: "本地上传记录已变化，请重新获取。",
  PRODUCTION_REQUIRED: "请切换到正式工作区后获取。",
  WORKSPACE_CHANGED: "当前工作区已变化，请重新打开数据看板。",
};

type Action = Exclude<FanqieWorkIdMethod, "fanqie.workIds.status">;
const isRunning = (status: FanqieWorkIdStatus | null) => status?.phase === "loading" || status?.phase === "running";
const errorCode = (error: unknown) => error instanceof Error ? (error as Error & { code?: string }).code : undefined;
const isWorkspaceInvalidated = (code?: string): code is "PRODUCTION_REQUIRED" | "WORKSPACE_CHANGED" =>
  code === "PRODUCTION_REQUIRED" || code === "WORKSPACE_CHANGED";

export default function FanqieWorkIdLookup({ accounts, onClose, onUpdated }: {
  accounts: PlatformAccount[];
  onClose: () => void;
  onUpdated: () => void;
}) {
  const request = useStudioRequest();
  const selectId = useId();
  const [accountId, setAccountId] = useState("");
  const [checkedAccountId, setCheckedAccountId] = useState("");
  const [result, setResult] = useState<FanqieWorkIdStatus | null>(null);
  const [operation, setOperation] = useState<Action | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const actionInFlight = useRef(false);
  const refreshed = useRef(new Map<string, { filled: number; completed: boolean }>());
  const selectedAccount = accounts.find(account => account.id === accountId);
  const selectedAccountId = selectedAccount?.id;
  const status = selectedAccount && result?.accountId === selectedAccount.id ? result : null;

  useEffect(() => {
    if (!selectedAccountId || operation) return;
    let mounted = true;
    let timer: number | undefined;
    const read = async () => {
      if (!mounted || actionInFlight.current) return;
      let continuePolling = true;
      try {
        if (!document.hidden) {
          const next: FanqieWorkIdStatus | null = await request("fanqie.workIds.status", { accountId: selectedAccountId }, "automatic");
          if (!mounted || actionInFlight.current) return;
          setResult(next?.accountId === selectedAccountId ? next : null);
          setCheckedAccountId(selectedAccountId);
          setReadError("");
          continuePolling = isRunning(next);
        }
      } catch (error) {
        if (mounted && !actionInFlight.current && !isRendererQueryCancelled(error)) {
          const code = errorCode(error);
          if (isWorkspaceInvalidated(code)) {
            continuePolling = false;
            setResult(null);
            setCheckedAccountId("");
            setActionError("");
            setReadError(reasonMessages[code]);
          } else {
            setCheckedAccountId(selectedAccountId);
            setReadError("暂时无法读取最新进度。");
          }
        }
      } finally {
        if (mounted && continuePolling) timer = window.setTimeout(() => void read(), 1_500);
      }
    };
    void read();
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [selectedAccountId, operation, request]);

  useEffect(() => {
    if (!status) return;
    const previous = refreshed.current.get(status.runId);
    const completed = status.phase === "completed";
    if (status.filled > (previous?.filled ?? 0) || completed && !previous?.completed) {
      refreshed.current.set(status.runId, { filled: status.filled, completed });
      onUpdated();
    }
  }, [status, onUpdated]);

  async function run(action: Action) {
    if (!selectedAccount || actionInFlight.current) return;
    actionInFlight.current = true;
    setOperation(action);
    setActionError("");
    try {
      const next = await request(action, { accountId: selectedAccount.id });
      if (action !== "fanqie.workIds.openLogin" && next?.accountId === selectedAccount.id) setResult(next);
    } catch (error) {
      const code = errorCode(error);
      if (isWorkspaceInvalidated(code)) {
        setResult(null);
        setCheckedAccountId("");
        setReadError(reasonMessages[code]);
      } else setActionError((code && reasonMessages[code]) || "操作未完成，请稍后再试。");
    } finally {
      actionInFlight.current = false;
      setOperation(null);
    }
  }

  const busy = operation !== null;
  const active = isRunning(status);
  return <PlatformAutomationPanel title="番茄音乐作品ID获取" className="fanqie-work-id-lookup" closeDisabled={busy} onClose={onClose}>
    <label htmlFor={selectId}>番茄账号</label>
    <select id={selectId} value={accountId} disabled={busy} onChange={event => {
      setAccountId(event.target.value);
      setCheckedAccountId("");
      setResult(null);
      setReadError("");
      setActionError("");
    }}>
      <option value="">选择番茄账号</option>
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select>
    {accounts.length === 0 && <p>请先在账号管理添加番茄音乐账号。</p>}

    {status && <div role="status">
      <p>{active && status.stopRequested ? "正在停止" : phaseLabels[status.phase]}</p>
      {status.phase === "completed" && status.total === 0 ? <p>该账号没有待获取作品ID的上传记录。</p> : status.total > 0 && <>
        <p>已检查 {status.checked} / {status.total} 首</p>
        <p>已回填 {status.filled} · 未找到 {status.notFound} · 待核对 {status.needsReview} · 失败 {status.failed}</p>
      </>}
      {status.currentTitle && status.phase === "running" && !status.stopRequested && <p>正在查询《{status.currentTitle}》</p>}
      {status.reason && <p>{reasonMessages[status.reason] ?? "请核对账号和官网页面后再试。"}</p>}
    </div>}
    {readError && <p role="alert">{readError}</p>}
    {actionError && <p role="alert">{actionError}</p>}
    <div className="button-row fanqie-work-id-actions">
      {status?.phase === "login_required" ? <>
        <button type="button" disabled={busy} onClick={() => void run("fanqie.workIds.openLogin")}>打开专属登录窗口</button>
        <button type="button" className="primary" disabled={busy} onClick={() => void run("fanqie.workIds.resume")}>登录后继续</button>
      </> : !active && <button type="button" className="primary" disabled={!selectedAccount || checkedAccountId !== accountId || busy}
        onClick={() => void run("fanqie.workIds.start")}>{status ? "重新获取" : "开始获取"}</button>}
      {(active || status?.phase === "login_required") && <button type="button" disabled={busy || status?.stopRequested}
        onClick={() => void run("fanqie.workIds.stop")}>停止获取</button>}
    </div>
    {!!status?.issues.length && <ul aria-label="作品查询明细" className="fanqie-work-id-issues">
      {status.issues.map(({ title, outcome, reason }, index) => <li key={index}>
        <strong>{title}</strong> · {issueLabels[outcome]}{reason && reasonMessages[reason] && ` · ${reasonMessages[reason]}`}
      </li>)}
    </ul>}
  </PlatformAutomationPanel>;
}
