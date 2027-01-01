import React, { useCallback, useEffect, useRef, useState } from "react";
import { defaultDoubaoLyricOptions, DoubaoLyricOptionsSchema, doubaoReasonLabels, type DoubaoLyricOptions, type DoubaoLyricRun, type DoubaoLyricStart } from "../../shared/doubao-lyrics";
import type { PlatformAccount } from "../../shared/platform-accounts";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import LyricBlueprintResult from "./LyricBlueprintResult";
import { doubaoReviewOptions, DoubaoConfiguredReviewHistory, DoubaoReviewFields } from "./DoubaoOptionalReview";
import PlatformAutomationPanel from "./PlatformAutomationPanel";
import PlatformCardHeader, { usePlatformPage } from "./PlatformCardHeader";
import { LyricStylePicker } from "./LyricStyleLibrary";
import { lyricStyleGuidanceLimit } from "../../shared/lyric-styles";

export function DoubaoLyricFields({ value, accounts, change }: {
  value: DoubaoLyricOptions; accounts: PlatformAccount[]; change: (next: DoubaoLyricOptions) => void;
}) {
  return <div className="form-grid">
    <label>豆包账号<select aria-label="豆包账号" required value={value.accountId} onChange={event => change({ ...value, accountId: event.target.value })}>
      <option value="">选择账号</option>
      {!!value.accountId && !accounts.some(row => row.id === value.accountId) && <option disabled value={value.accountId}>原账号已不可用</option>}
      {accounts.map(account => <option value={account.id} key={account.id}>{account.name}</option>)}
    </select></label>
    <label>模式<select aria-label="模式" value={value.mode} onChange={event => change({ ...value, mode: event.target.value === "expert" ? "expert" : "fast" })}>
      <option value="fast">快速</option><option value="expert">专家</option>
    </select></label>
    <DoubaoReviewFields value={value} change={change} />
  </div>;
}

const active = (run?: DoubaoLyricRun | null) => run?.state === "queued" || run?.state === "running";
const singleReview = doubaoReviewOptions();

function reasonCode(error: unknown) {
  return (error as { code?: string } | null)?.code ?? (error instanceof Error ? error.message : "");
}
function reason(error: unknown) {
  const code = reasonCode(error);
  return doubaoReasonLabels[code] ?? (code || "豆包作词记录读取失败");
}

function RunResult({ run }: { run: DoubaoLyricRun }) {
  const { result } = run;
  const review = run.reviews?.at(-1);
  const phase = { generate: "正在生成初稿", review: "正在诊断歌词并评分", rewrite: "正在优化歌词", title: "正在生成歌名" }[run.phase];
  const status = { queued: "排队中", running: phase, stopped: "已停止", completed: "已完成",
    failed: doubaoReasonLabels[run.reason ?? ""] ?? run.reason ?? "豆包作词失败" }[run.state];
  return <>
    <p role={run.state === "failed" ? "alert" : "status"}>{status}</p>
    {run.reviewSettings && <DoubaoConfiguredReviewHistory run={run} />}
    {!run.reviewSettings && review && <details open>
      <summary>歌词评分 · {review.score} 分</summary>
      {review.analysis && <label>歌词分析<textarea readOnly rows={5} value={review.analysis} /></label>}
    </details>}
    {result && <div className="form-grid">
      <label>歌名一<input readOnly value={result.title} /></label><label>歌名二<input readOnly value={result.alternateTitle} /></label>
      <label>风格描述<textarea readOnly value={result.style} rows={4}/></label>
      {!!result.lyrics && <label>歌词<textarea readOnly value={result.lyrics} rows={8}/></label>}
    </div>}
    <LyricBlueprintResult titles={result?.blueprints} />
  </>;
}

export function DoubaoPlanRecord({ accountId, requestId }: { accountId: string; requestId: string }) {
  const call = useStudioRequest();
  const { data } = useStudio();
  const [opened, setOpened] = useState(false);
  const [polling, setPolling] = useState(false);
  const read = useCallback((): Promise<DoubaoLyricRun | null> =>
    call("doubaoLyrics.status", { accountId, requestId }), [accountId, requestId, call]);
  const query = useCenterQuery(opened ? read : null, { key: "doubao.plan:" + data.mode + ":" + accountId + ":" + requestId,
    interval: polling ? 1500 : 0 });
  useEffect(() => setPolling(active(query.value)), [query.value?.state]);
  return <details onToggle={event => setOpened(event.currentTarget.open)}><summary>查看豆包作词记录</summary>
    {opened && (query.error ? <p role="alert">{reason(query.error)} <button type="button" onClick={query.refresh}>重新读取</button></p>
      : query.loading ? <p role="status">正在读取作词记录…</p> : query.value ? <RunResult run={query.value} />
      : <p>暂无作词记录</p>)}</details>;
}

type UnassignedDraft = { options: DoubaoLyricOptions; engine: string; promptText: string };

function DoubaoRunForm({ accounts, accountId, selectAccount, draft }: {
  accounts: PlatformAccount[]; accountId: string; selectAccount: (id: string, draft?: UnassignedDraft) => void; draft?: UnassignedDraft;
}) {
  const { data, runtime, go } = useStudio();
  const call = useStudioRequest();
  const [options, setOptions] = useState<DoubaoLyricOptions>(draft ? { ...draft.options, accountId } : { accountId, mode: defaultDoubaoLyricOptions.mode, ...singleReview });
  const [engine, setEngine] = useState(draft?.engine ?? "");
  const [promptText, setPromptText] = useState(draft?.promptText ?? "");
  const [styleGuidance, setStyleGuidance] = useState("");
  const [styleApplied, setStyleApplied] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const edited = useRef(!!draft);
  const retryRequest = useRef<DoubaoLyricStart | undefined>(undefined);
  const [error, setError] = useState("");
  const [focus, setFocus] = useState<{ id?: string; seed?: DoubaoLyricRun; revision: number }>({ revision: 0 });
  const [polling, setPolling] = useState(false);
  const production = data.mode === "production" && !runtime.offlineAcceptance;
  const readEngines = useCallback((): Promise<PromptSummary[]> => call("promptLibrary.list"), [call]);
  const engines = useCenterQuery(readEngines, { key: "doubao.engines:" + data.mode, interval: 0 });
  const read = useCallback(async (): Promise<DoubaoLyricRun | null> => {
    try { return await call("doubaoLyrics.status", { accountId, requestId: focus.id }); }
    catch (cause) {
      if (focus.id && retryRequest.current?.requestId === focus.id && reasonCode(cause) === "DOUBAO_RUN_MISSING") return null;
      throw cause;
    }
  }, [accountId, call, focus.id]);
  const snapshot = useCenterQuery(production && accountId ? read : null, {
    key: ["doubao.manual", data.mode, accountId, focus.id ?? "latest", focus.revision].join(":"),
    interval: polling ? 1500 : 0 });
  const run = snapshot.value === undefined ? focus.seed : snapshot.value;
  const running = active(run);
  useEffect(() => {
    setPolling(running);
    if (!run) return;
    if (running && !focus.id) setFocus(old => ({ ...old, id: run.requestId, seed: run }));
    if (retryRequest.current?.requestId === run.requestId) {
      retryRequest.current = undefined; setError("");
    }
    if (!edited.current) {
      setOptions({ accountId, mode: run.mode, ...doubaoReviewOptions(run.reviewSettings ?? run) });
      setEngine(run.promptText ? "" : run.promptTemplateId);
      setPromptText(run.promptText ?? "");
      setStyleGuidance(run.styleGuidance ?? "");
    }
  }, [running, run?.requestId, accountId, focus.id]);
  function change(value: DoubaoLyricOptions) {
    if (value.accountId !== accountId) return selectAccount(value.accountId,
      !accountId && edited.current ? { options, engine, promptText } : undefined);
    edited.current = true; setOptions(value); setError("");
  }
  async function execute() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError("");
    let id = run?.requestId;
    try {
      let next: DoubaoLyricRun;
      if (running && run) next = await call("doubaoLyrics.stop", { accountId, requestId: run.requestId });
      else {
        const previous = retryRequest.current;
        const guidance = styleGuidance.trim() || undefined;
        const same = previous?.accountId === accountId && previous.mode === options.mode && (promptText.trim() ? previous.promptText === promptText.trim() : previous.promptTemplateId === engine && !previous.promptText) &&
          previous.styleGuidance === guidance &&
          previous.reviewSettings?.maxRounds === options.reviewSettings?.maxRounds && previous.reviewSettings?.targetScore === options.reviewSettings?.targetScore;
        id = same ? previous.requestId : crypto.randomUUID();
        const request: DoubaoLyricStart = { accountId, mode: options.mode, promptTemplateId: engine || id, requestId: id,
          ...(promptText.trim() ? { promptText: promptText.trim() } : {}),
          ...(guidance ? { styleGuidance: guidance } : {}),
          ...doubaoReviewOptions(options.reviewSettings) };
        retryRequest.current = request;
        next = await call(options.reviewSettings ? "doubaoLyrics.startReviewed" : "doubaoLyrics.start", request);
        retryRequest.current = undefined;
      }
      setFocus(old => ({ id: next.requestId, seed: next, revision: old.revision + 1 }));
    } catch (cause) {
      setError(reason(cause));
      setFocus(old => ({ id, seed: running && run ? run : undefined, revision: old.revision + 1 }));
    } finally { inFlight.current = false; setBusy(false); }
  }
  const savedEngine = engines.value?.find(entry => entry.id === engine);
  const chosen = !!promptText.trim() || !!savedEngine;
  return <>
    <fieldset disabled={busy || running || snapshot.loading && !run}>
      <label>提示词引擎<textarea aria-label="提示词引擎" required={!engine} rows={5} maxLength={50_000} placeholder={savedEngine ? "已选用“" + savedEngine.name + "”，输入正文可替换" : "输入提示词"}
        value={promptText} onChange={event => {
          edited.current = true; setPromptText(event.target.value); setEngine(""); setError("");
        }}/></label>
      <details>
        <summary>从提示词库选择{savedEngine && " · " + savedEngine.name}</summary>
        <label>已保存的引擎<select aria-label="已保存的引擎" value={engine} onChange={event => {
          edited.current = true; setEngine(event.target.value); if (event.target.value) setPromptText(""); setError("");
        }}>
          <option value="">使用手填提示词</option>
          {engine && !chosen && <option disabled value={engine}>{engines.loading ? "正在读取引擎…" : "原提示词引擎不可用"}</option>}
          {(engines.value ?? []).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        {engines.loading && <p role="status">正在读取提示词引擎…</p>}
        {!!engines.error && <p role="alert">读取提示词引擎失败。 <button type="button" onClick={engines.refresh}>重新读取提示词引擎</button></p>}
        {engines.value?.length === 0 && <button type="button" onClick={() => go("accounts", "prompts")}>配置提示词引擎</button>}
      </details>
      <DoubaoLyricFields value={options} accounts={accounts} change={change} />
      <LyricStylePicker disabled={busy || running} onApply={text => { edited.current = true; setStyleApplied(true); setStyleGuidance(text); }} />
      {(styleApplied || !!styleGuidance) && <label>作词风格补充<textarea value={styleGuidance} maxLength={lyricStyleGuidanceLimit} rows={4}
        onChange={event => { edited.current = true; setStyleGuidance(event.target.value); }} /></label>}
    </fieldset>
    {!accounts.length && <button type="button" onClick={() => go("platform-accounts", "doubao_web")}>添加豆包账号</button>}
    <button type="button" className="primary" disabled={busy || !production || (!running && (!chosen || !DoubaoLyricOptionsSchema.safeParse(options).success || snapshot.loading || !!snapshot.error))}
      onClick={() => void execute()}>{running ? "停止作词" : "开始作词"}</button>
    {!production && <p role="status">请在真实本地库执行网页作词。</p>}
    {snapshot.loading && !run && <p role="status">正在核对作词记录…</p>}
    {!!snapshot.error && <p role="alert">{reason(snapshot.error)} <button type="button" onClick={snapshot.refresh}>重新读取作词记录</button></p>}
    {!!error && <p role="alert">{error}</p>}
    {run && <RunResult run={run} />}
  </>;
}

export function DoubaoLyricCard({ accounts }: { accounts: PlatformAccount[] }) {
  const [open, setOpen] = useState(false);
  const { go, data } = useStudio();
  const [draft, setDraft] = useState<UnassignedDraft>();
  const [selectedId, setSelectedId] = useState<string>();
  const selected = accounts.find(row => row.id === selectedId) ?? (accounts.length === 1 ? accounts[0] : undefined);
  const page = usePlatformPage("doubao_web", selected, "请选择豆包账号");
  return <article className="panel platform-management-card" aria-labelledby="platform-doubao-web">
    <PlatformCardHeader id="platform-doubao-web" title="豆包网页版" page={page}>
      <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>执行</button>
    </PlatformCardHeader>
    {accounts.length > 1 && <label>豆包账号<select aria-label="豆包账号" value={selected?.id ?? ""} onChange={event => setSelectedId(event.target.value)}>
      <option value="">选择账号</option>{accounts.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
    </select></label>}
    <div className="row actions"><button type="button" onClick={() => go("platform-accounts", "doubao_web")}>管理账号</button></div>
    {open && <PlatformAutomationPanel title="豆包网页版作词" onClose={() => { setOpen(false); setDraft(undefined); }}>
      <DoubaoRunForm key={data.mode + ":" + (selected?.id ?? "")} accounts={accounts}
        accountId={selected?.id ?? ""} draft={draft} selectAccount={(id, input) => { setDraft(input); setSelectedId(id); }} />
    </PlatformAutomationPanel>}
  </article>;
}
