import React, { useCallback, useEffect, useRef, useState } from "react";
import { cleanMiguUploadDirectory, miguBatchLimit, miguErrors, type MiguFailureScreenshot, type MiguPreview,
  type MiguPublishSource, type MiguRunStatus } from "../../shared/migu";
import { isMiguLoginStep, miguLoginErrors } from "../../shared/migu-login";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import LoadingIndicator from "./LoadingIndicator";
import { MiguBatchLimitSelect, miguErrorCode, miguErrorText, MiguTemplateSelect, useMiguTemplates } from "./MiguTemplateSelection";

const runStates = {
  running: "正在发布",
  completed: "批次完成",
  partial_failed: "部分发布失败",
  failed: "发布失败",
  stopped: "发布已停止",
};

const runSteps: Record<string, string> = {
  preparing: "正在准备本批歌曲",
  "checking-login": "正在核对官网登录",
  "logging-in": "正在登录咪咕",
  "waiting-login": "正在等待官网登录结果",
  "confirming-identity": "需要核对发布账号",
  "checking-audio-drafts": "正在核对官网音频草稿",
  "opening-audio-upload": "正在打开官网音频上传页",
  "checking-duplicate-titles": "正在检查官网同名草稿",
  "uploading-audio": "正在上传音频",
  "checking-uploaded-audio": "正在核对已上传的音频",
  "uploading-lyrics": "正在上传歌词",
  "uploading-cover": "正在上传封面",
  "selecting-template": "正在选择官网模板",
  submitting: "正在提交审核",
  reconciling: "正在核对投稿结果",
  "cleaning-failed": "正在清理未提交材料",
  "cleaning-local": "正在清理本地文件",
};

function Titles({ label, titles }: { label: string; titles: string[] }) {
  return <ul className="migu-title-list" tabIndex={0} aria-label={label}>
    {titles.map((title, index) => <li key={index}>{title}</li>)}
  </ul>;
}

const screenshotReasons: Record<string, string> = {
  "no-page": "没有可用的浏览器页面。",
  "private-page": "该页面包含登录或验证信息。",
  "unapproved-page": "浏览器未进入咪咕官网。",
  "page-navigated": "官网页面在截图时发生跳转。",
  "capture-timeout": "截图超时。",
};

export function MiguFailureScreenshotDetails({ screenshot }: { screenshot: MiguFailureScreenshot }) {
  const request = useStudioRequest();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  const { id, reason, step } = screenshot;
  const open = async () => {
    if (!id || opening) return;
    setOpening(true);
    setError(false);
    try { await request("automation.screenshot.open", { id }); }
    catch { setError(true); }
    finally { setOpening(false); }
  };
  return <details>
    <summary>失败截图</summary>
    {runSteps[step] && <p>{runSteps[step]}</p>}
    {id ? <button type="button" disabled={opening} onClick={() => void open()}>{opening ? "正在打开…" : "打开截图"}</button>
      : <p>{screenshotReasons[reason ?? ""] ?? "未能保存失败截图。"}</p>}
    {error && <p role="alert">无法打开本次截图，文件可能已清理。</p>}
  </details>;
}

const manualLoginReasons = new Set([
  "MIGU_LOGIN_REQUIRED", "MIGU_LOGIN_UNVERIFIED", "MIGU_LOGIN_FORM_UNVERIFIED", "MIGU_LOGIN_CREDENTIALS_REQUIRED",
  "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE", "MIGU_LOGIN_REJECTED", "MIGU_LOGIN_CHALLENGE_REQUIRED",
  "MIGU_LOGIN_TERMS_REQUIRED", "MIGU_LOGIN_OUTCOME_UNKNOWN", "MIGU_IDENTITY_UNVERIFIED", "MIGU_ACCOUNT_CHANGED",
  "MIGU_AUDIO_TAB_UNAVAILABLE",
]);

function RunResult({ run, opening, recoveryOpened, onOpenAccount, confirmDisabled, confirming, onConfirm }: {
  run: MiguRunStatus;
  opening: boolean;
  recoveryOpened: boolean;
  onOpenAccount: () => void;
  confirmDisabled: boolean;
  confirming: boolean;
  onConfirm: (confirmationId: string) => void;
}) {
  const running = run.state === "running";
  const reason = run.reason ?? run.message;
  const loginStage = isMiguLoginStep(run.step) || !!reason && Object.hasOwn(miguLoginErrors, reason);
  const message = reason && miguErrorText({ code: reason }, run.reason || loginStage
    ? "咪咕发布未完成，请核对执行状态。" : reason);
  const needsReview = message === miguErrors.MIGU_OUTCOME_UNKNOWN || message?.startsWith("上次执行中断");
  const confirmation = running && run.step === "confirming-identity" ? run.identityConfirmation : undefined;
  const needsManualLogin = !running && (manualLoginReasons.has(reason ?? "") ||
    message?.includes("未登录，请先在账号管理") || message === miguErrors.MIGU_AUDIO_TAB_UNAVAILABLE);
  const title = running ? runSteps[run.step] ?? runStates.running : needsReview ? "发布结果待核对" : runStates[run.state];
  return <section className="migu-feedback migu-run-result" aria-label="发布结果">
    <p role="status"><strong>{title}</strong></p>
    {message && <p role={run.state === "failed" ? "alert" : undefined}>{message}</p>}
    {confirmation && <>
      {confirmation.maskedAccount && <p>官网账号 <code>{confirmation.maskedAccount}</code></p>}
      <p>官网达人 ID <code>{confirmation.creatorId}</code></p>
      <button type="button" className="primary" disabled={confirmDisabled} onClick={() => onConfirm(confirmation.confirmationId)}>
        {confirming ? "正在确认…" : "确认发布账号"}
      </button>
    </>}
    {needsManualLogin && <button type="button" disabled={opening} onClick={onOpenAccount}>
      {opening ? "正在打开…" : "打开专属登录窗口"}
    </button>}
    {needsManualLogin && recoveryOpened && <p role="status">请在专属窗口核对账号，登录后重新扫描。</p>}
    {!!run.publishedTitles.length && <details>
      <summary>已提交 {run.publishedTitles.length} 首</summary>
      <Titles label="已提交歌曲" titles={run.publishedTitles} />
    </details>}
    {!running && !run.publishedTitles.length && <p className="muted">已确认提交 0 首</p>}
    {!!run.failedTitles.length && <details>
      <summary>失败 {run.failedTitles.length} 首</summary>
      <Titles label="发布失败歌曲" titles={run.failedTitles} />
    </details>}
    {!running && <p className="muted">已清理 {run.removedFiles} 个本地文件</p>}
    {!!run.cleanupErrors?.length && <details>
      <summary>本地清理未完成 · {run.cleanupErrors.length} 项</summary>
      <Titles label="本地清理失败" titles={run.cleanupErrors} />
    </details>}
    {run.screenshot && <MiguFailureScreenshotDetails key={run.startedAt} screenshot={run.screenshot} />}
    {run.diagnosticsPath && <details>
      <summary>诊断日志</summary>
      <code>{run.diagnosticsPath}</code>
    </details>}
  </section>;
}

type Action = "scan" | "run" | "stop" | "recover";
const errors: Record<Action, string> = {
  scan: "扫描上传目录失败，请重试。",
  run: "启动发布失败，请核对执行状态后重新扫描。",
  stop: "停止发布失败，请核对执行状态后重试。",
  recover: "打开专属登录窗口失败，请重试。",
};

export default function MiguAutomation({ accountId, onBusy }: { accountId: string; onBusy: (busy: boolean) => void }) {
  const { data, go } = useStudio();
  const request = useStudioRequest();
  const templates = useMiguTemplates(accountId);
  const [templateId, setTemplateId] = useState("");
  const [directoryDraft, setDirectoryDraft] = useState<string>();
  const [batchLimitDraft, setBatchLimitDraft] = useState<number>();
  const [scanned, setScanned] = useState<{ preview: MiguPreview; source: MiguPublishSource }>();
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [actionError, setActionError] = useState("");
  const [commandResult, setCommandResult] = useState<MiguRunStatus | null>();
  const [statusVersion, setStatusVersion] = useState(0);
  const [polling, setPolling] = useState(false);
  const [recoveryOpened, setRecoveryOpened] = useState(false);
  const [identityError, setIdentityError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [usedConfirmationId, setUsedConfirmationId] = useState<string>();
  const flight = useRef(false);
  const identityFlight = useRef(false);

  const template = templates.value?.find(row => row.id === templateId);
  const templateLimit = template?.batchLimit ?? miguBatchLimit;
  const loadPath = useCallback((): Promise<{ path: string | null }> => request("migu.path", { accountId, templateId }),
    [accountId, templateId, request]);
  const path = useCenterQuery(template ? loadPath : null, { key: `migu.path:${data.mode}:${accountId}:${templateId}`, interval: 0 });
  const uploadPath = directoryDraft ?? path.value?.path ?? "";
  const directory = cleanMiguUploadDirectory(uploadPath);
  const preview = scanned?.preview;

  const loadStatus = useCallback((): Promise<MiguRunStatus | null> => request("migu.status", { accountId }), [accountId, request]);
  const status = useCenterQuery(pending === "run" || pending === "stop" ? null : loadStatus, {
    key: `migu.status:${data.mode}:${accountId}:${statusVersion}`, interval: polling ? 1500 : 0,
  });
  const run = status.value === undefined ? commandResult : status.value;
  const running = run?.state === "running";
  useEffect(() => { setPolling(running); }, [running]);
  const keepPage = !!pending || confirming || !!running && (run.step === "preparing" || isMiguLoginStep(run.step));
  useEffect(() => { onBusy(keepPage); }, [onBusy, keepPage]);

  const clearPreview = () => { setScanned(undefined); setConsent(false); };
  const manageAccount = () => go("platform-accounts", "migu");
  const locked = !!pending || running;
  const canRun = !locked && status.value !== undefined && !status.error && !!preview?.batchKey && !!preview.songs.length;

  const perform = async (action: Action, task: () => Promise<void>) => {
    if (flight.current) return;
    flight.current = true;
    setPending(action);
    setActionError("");
    try {
      await task();
    } catch (cause) {
      setActionError(miguErrorText(cause, errors[action]));
    } finally {
      if (action === "run" || action === "stop") setStatusVersion(version => version + 1);
      flight.current = false;
      setPending(undefined);
    }
  };

  const scan = () => {
    if (!template || !directory || locked) return;
    const manualDirectory = directory === path.value?.path ? undefined : directory;
    const source = { accountId, templateId, ...(manualDirectory && { directory: manualDirectory }),
      ...(batchLimitDraft !== undefined && { batchLimit: batchLimitDraft }) };
    void perform("scan", async () => {
      clearPreview();
      setRecoveryOpened(false);
      setIdentityError("");
      const preview: MiguPreview = await request("migu.preview", source);
      setScanned({ preview, source });
    });
  };

  const start = () => {
    if (!template || !canRun || !consent || !scanned || !preview?.batchKey) return;
    const batchKey = preview.batchKey;
    void perform("run", async () => {
      clearPreview();
      setCommandResult(await request("migu.run", { ...scanned.source, batchKey }));
    });
  };

  const stop = () => {
    if (!running) return;
    void perform("stop", async () => {
      setCommandResult(await request("migu.stop", { accountId }));
    });
  };
  const openFailedAccount = () => void perform("recover", async () => {
    setRecoveryOpened(false);
    await request("accountSession.open", { accountId });
    setRecoveryOpened(true);
  });
  const confirmIdentity = async (confirmationId: string) => {
    if (identityFlight.current || flight.current || usedConfirmationId === confirmationId ||
      !running || run.identityConfirmation?.confirmationId !== confirmationId) return;
    identityFlight.current = true;
    setConfirming(true);
    setIdentityError("");
    try {
      await request("migu.run.confirmIdentity", { accountId, confirmationId });
      setUsedConfirmationId(confirmationId);
    } catch (cause) {
      if (miguErrorCode(cause) === "MIGU_IDENTITY_CONFIRMATION_EXPIRED") setUsedConfirmationId(confirmationId);
      setIdentityError(miguErrorText(cause, "确认发布账号失败，请重试。"));
    } finally {
      identityFlight.current = false;
      setConfirming(false);
    }
  };

  return <div className="migu-feedback migu-automation">
    <MiguTemplateSelect query={templates} value={templateId} disabled={locked} onManage={manageAccount}
      onChange={id => { setTemplateId(id); setDirectoryDraft(undefined); setBatchLimitDraft(undefined); clearPreview(); setActionError(""); }} />
    {template && <section className="migu-feedback" aria-label="上传目录">
      <label>上传目录
        <input type="text" value={uploadPath} disabled={locked} placeholder="粘贴本机文件夹的完整路径"
          autoComplete="off" spellCheck={false} maxLength={32767} onChange={event => {
            setDirectoryDraft(event.target.value);
            clearPreview();
            setActionError("");
          }} />
      </label>
      <MiguBatchLimitSelect label="本次上传上限" value={batchLimitDraft ?? templateLimit} disabled={locked}
        onChange={limit => {
          setBatchLimitDraft(limit === templateLimit ? undefined : limit);
          clearPreview();
          setActionError("");
        }} />
      {path.loading && directoryDraft === undefined && <p className="muted" role="status"><LoadingIndicator label="正在读取上传目录…" /></p>}
      {!!path.error && directoryDraft === undefined && <div className="migu-feedback">
        <p className="notice" role="alert">{miguErrorText(path.error, "读取上传目录失败，请重试。")}</p>
        <button type="button" disabled={locked} onClick={() => void path.refresh()}>重试读取目录</button>
      </div>}
      <div className="button-row">
        <button type="button" disabled={locked || !directory} onClick={scan}>{pending === "scan" ? "正在扫描…" : "扫描上传目录"}</button>
      </div>
    </section>}
    {preview && <section className="migu-feedback" aria-label="批次预览">
      <p role="status">{preview.songs.length ? `本批待发布 ${preview.songs.length} 首` : "此目录暂无可发布歌曲"}
        {!!preview.skipped && ` · 跳过 ${preview.skipped} 项`}
        {!!preview.missingLyrics && ` · 缺同名歌词 ${preview.missingLyrics} 首（纯音乐也需配套）`}
        {!!preview.blocked && ` · 待核对 ${preview.blocked} 项`}</p>
      {!!preview.blocked && <p className="muted">请在官网核对待确认的歌曲。</p>}
      {!!preview.songs.length && <>
        <Titles label="待发布歌曲" titles={preview.songs} />
        <label className="check"><input type="checkbox" checked={consent} disabled={!canRun}
          onChange={event => setConsent(event.target.checked)} />
          我确认发布本批歌曲。批次完成后会清理本批音频、歌词和封面，包括已确认失败的歌曲。
        </label>
        <button type="button" className="primary" disabled={!canRun || !consent} onClick={start}>开始发布</button>
      </>}
    </section>}
    {pending === "run" && <p role="status"><LoadingIndicator label="正在启动发布…" /></p>}
    {(running || pending === "stop") && <button type="button" disabled={!!pending} onClick={stop}>
      {pending === "stop" ? "正在停止…" : "停止发布"}
    </button>}
    {actionError && <p className="notice" role="alert">{actionError}</p>}
    {identityError && running && run.step === "confirming-identity" && pending !== "stop" &&
      <p className="notice" role="alert">{identityError}</p>}
    {status.loading && !run && !pending && <p className="muted" role="status">正在读取发布状态…</p>}
    {!!status.error && <div className="migu-feedback">
      <p className="notice" role="alert">{miguErrorText(status.error, "读取发布状态失败，请刷新进度。")}</p>
      <button type="button" disabled={!!pending} onClick={() => void status.refresh()}>刷新进度</button>
    </div>}
    {run && <RunResult run={run} opening={pending === "recover"} recoveryOpened={recoveryOpened}
      onOpenAccount={openFailedAccount} confirmDisabled={!!pending || confirming || usedConfirmationId === run.identityConfirmation?.confirmationId}
      confirming={confirming} onConfirm={id => void confirmIdentity(id)} />}
  </div>;
}
