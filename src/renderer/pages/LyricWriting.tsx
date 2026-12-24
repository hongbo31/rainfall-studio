import { styleSummary } from "../../shared/lyric-styles";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiProviders, type ApiProfile, type CredentialStatus } from "../../shared/api-profiles";
import type { LyricJobHistoryCursor, LyricJobSummaryPage } from "../../shared/lyric-writing";
import { artistSongType } from "../../shared/local-artist";
import { canResumeLyricResponse, isLyricFormatIssue, lyricResultVersion, lyricWritingRequestLimit,
  type LyricJob, type LyricJobSummary, type LyricVersion } from "../../shared/lyric-writing";
import { accountSupportsTarget, type PlatformAccount } from "../../shared/platform-accounts";
import type { PlatformTarget } from "../../shared/platform-config";
import { usePublicationPlatforms } from "../use-publication-platforms";
import type { PromptSummary } from "../../shared/prompt-library";
import { localMusicians, PageHead, useStudio, useStudioRequest } from "../context";
import { isRendererQueryCancelled } from "../query-scheduler";
import { useCenterQuery } from "../use-center-query";
import ChoiceButtons from "../components/ChoiceButtons";
import HelpHint from "../components/HelpHint";
import LyricInspirationArtist from "../components/LyricInspirationArtist";
import LyricBlueprintResult from "../components/LyricBlueprintResult";
import LyricReviewNotes from "../components/LyricReviewNotes";
import LyricRequestLog, { lyricPhaseLabel } from "../components/LyricRequestLog";
import { miguCreationFields, miguErrorText, MiguTemplateSelect, useMiguTemplates } from "../components/MiguTemplateSelection";
import type { QishuiStudioSettings } from "../../shared/qishui";
import { planExecutionMessage, unsentTextReasons } from "../plan-execution-labels";
import type { LocalArtist } from "../components/LocalArtistCreator";

const states: Record<LyricJob["state"], string> = {
  ready: "等待执行", dispatching: "处理中", complete: "已完成", rejected: "未采用",
  stopped: "已停止", blocked: "需处理", unknown: "结果待核对",
};
const stateText = ({ kind, state }: Pick<LyricJob, "kind" | "state">) =>
  kind === "inspiration" && state === "rejected" ? "已完成" : states[state];
const networkStageNames: Record<NonNullable<NonNullable<LyricJob["textIssue"]>["transport"]>["stage"], string> = {
  preflight: "连接前", connected: "连接完成", dispatch_allowed: "派发已核准", write_finished: "本地写入完成",
  response_headers: "收到响应头", response_complete: "响应接收完成",
};
function LyricNetworkDiagnostic({ issue }: { issue: LyricJob["textIssue"] }) {
  if (!issue?.transport && !issue?.operationId) return null;
  return <details><summary>本次文本请求诊断</summary><p>
    {issue.transport && `最后网络阶段：${networkStageNames[issue.transport.stage]} · ${Math.round(issue.transport.elapsedMs)} 毫秒`}
    {issue.operationId && ` · 本地操作号 ${issue.operationId}`}
  </p></details>;
}
const errors: Record<string, string> = {
  CREDENTIAL_REQUIRED: "请到配置中心保存所选文本 API 的 Key。",
  SECURE_STORAGE_UNAVAILABLE: "无法读取安全存储中的 API Key。",
  TEXT_PROFILE_REVISION_CHANGED: "文本模型配置已更新，请重新选择配置并开始作词。",
  LYRIC_DEFAULT_PROFILE_CHANGED: "配置中心的默认文本 API 已变化，请核对模型和预算后重新开始。",
  LYRIC_MUSICIAN_SONG_TYPE_CHANGED: "所选艺人的创作类型已更新，请重新确认后开始。",
  LYRIC_ARTIST_CHANGED: "所选艺人资料已更新，请核对资料后重新确认。",
  ARTIST_ACCOUNT_MISMATCH: "艺人已不在所选账号下，请重新选择。",
  ACCOUNT_PROVIDER_MISMATCH: "账号已不适用于所选发布平台，请重新选择。",
  MIGU_TEMPLATE_CHANGED: "咪咕风格模板已更新，请核对模板内容后重新确认。",
  MIGU_PROMPT_CHANGED: "咪咕风格模板的提示词引擎已更新，请核对后重新确认。",
  REVISION_CONFLICT: "文本模型配置已更新，请重新选择配置并开始作词。",
  TEXT_PROFILE_OR_PRICE_REQUIRED: "请配置文本模型和计价信息。",
  SQLITE_ERROR: "本地作词任务准备失败，未调用文本 API。请保留执行记录。",
  TEXT_CONFIGURATION_UNAVAILABLE: "文本配置无法使用，请核对模型、计价和 API Key。",
  TEXT_BUDGET_INSUFFICIENT: "剩余预算不足以进行下一步。",
  TEXT_ACTUAL_COST_EXCEEDED_BUDGET: "回传用量超过任务上限，已停止继续调用。",
  TEXT_COST_RANGE: "回传用量无法按当前计价计算，请核对平台账单和本机计价。",
  TEXT_OUTCOME_UNKNOWN: "本轮执行结果待核对，已停止后续调用。",
  TEXT_USAGE_UNKNOWN: "模型没有返回可核对的用量，已停止后续调用。",
  TEXT_MODEL_UNVERIFIED: "模型响应与所选配置不一致，请核对返回模型 ID。",
  LYRIC_INPUT_TOO_LARGE: "创作输入过长，请缩短灵感或提示词。",
  LYRIC_RESULT_INVALID: "模型返回的内容格式不完整，请核对配置后重新作词。",
  LYRIC_BLUEPRINT_DUPLICATE: "借鉴曲目与该引擎近期记录重复，请核对曲名诊断。",
  LYRIC_BLUEPRINT_SAME_RESPONSE: "本轮选择的借鉴曲目彼此重复，请核对曲名诊断。",
  LYRIC_BLUEPRINT_INVALID: "模型返回的借鉴蓝本格式有误，请核对提示词引擎。",
  LYRIC_PIPELINE_RESTART_REQUIRED: "旧版作词流程已结束，请核对原执行记录后再开始新任务。",
  LYRIC_REVIEW_INVALID: "评审格式未通过校验，请核对执行记录。",
  LYRIC_REVIEW_RETRY_EXHAUSTED: "模型未返回有效的评审结果，请核对执行记录。",
  LYRIC_REVIEW_RETRY_BUDGET_INSUFFICIENT: "剩余预算不足以再次请求评审，请核对预算。",
  LYRIC_REQUEST_LIMIT_REACHED: "本次作词已达到请求次数上限，请新建任务。",
  LYRIC_REVIEW_SCOPE_MISMATCH: "评分与歌词版本不匹配，请核对执行记录。",
  LYRIC_STYLE_OR_THEME_MISMATCH: "优化稿与本次风格或主题不符，请核对引擎与蓝本。",
  LYRIC_TITLE_DUPLICATE_EXHAUSTED: "模型未能给出两个未重复的歌名，请核对执行记录。",
  LYRIC_TITLE_RETRY_BUDGET_INSUFFICIENT: "剩余预算不足以重新生成唯一歌名，请核对预算后重新开始。",
  LYRIC_TITLE_REPAIR_REQUIRED: planExecutionMessage("LYRIC_TITLE_REPAIR_REQUIRED"),
  LYRIC_TITLE_REPAIR_UNAVAILABLE: "补名状态已变化，请返回作词记录后重新打开。",
  LYRIC_CROSS_SONG_DUPLICATE: "歌词与同一提示词引擎的近期作品重复，本稿未采用。",
  LYRIC_CROSS_SONG_DUPLICATE_RETRIES_EXHAUSTED: "歌词与同一提示词引擎的近期作品重复，本稿未采用。",
  LYRIC_CROSS_SONG_DUPLICATE_BUDGET_INSUFFICIENT: "歌词与近期作品重复，剩余预算不足以继续创作。",
  PLAN_MANAGED_LYRICS: "请在原计划的执行记录操作。",
  TEXT_PROCESS_INTERRUPTED: "上次调用被中断，支出与结果待核对。",
  RESTORED_REQUIRES_REVIEW: "任务已从备份恢复，请核对原调用记录。",
  NOT_FOUND: "所选账号、艺人、提示词或任务已删除，请重新选择。",
};
const reasonText = (code: string, sqliteKind?: string) => {
  if (code === "SQLITE_ERROR" && sqliteKind) {
    const sqliteLabels: Record<string, string> = {
      "malformed-json": "作词历史数据格式异常",
      "missing-table": "本地数据库缺少所需数据表",
      "missing-column": "本地数据库缺少所需字段",
      "missing-function": "本地数据库缺少所需函数",
      "sql-syntax": "本地数据库查询语句异常",
      "function-arguments": "本地数据库函数参数异常",
      "sqlite-other": "本地数据库查询失败",
    };
    return `本地作词任务初始化失败：${sqliteLabels[sqliteKind] ?? "数据库查询失败"}；任务未创建，本次文本 API 请求未发送。请保留执行记录。`;
  }
  return errors[code] ?? unsentTextReasons[code] ?? (canResumeLyricResponse(code) || code === "TEXT_CONTENT_FILTERED" || code === "TEXT_HTTP_RESPONSE_INVALID"
    ? planExecutionMessage(code) : miguErrorText({ code }, "操作未完成，请核对任务状态和文本 API 配置。"));
};
const active = (job: LyricJob) => job.state === "ready" || job.state === "dispatching";
const money = (micros: number, currency: string) => `${String(micros / 1_000_000)} ${currency}`;
function normalizeHistoryPage(value: unknown): LyricJobSummaryPage {
  if (Array.isArray(value)) return { items: value as LyricJobSummary[], hasMore: false, nextCursor: null };
  const page = value as LyricJobSummaryPage;
  return { items: page.items ?? [], hasMore: page.hasMore === true, nextCursor: page.nextCursor ?? null };
}

type LyricCreationScope = { platform: PlatformTarget | ""; accountId: string; artistId: string; templateId: string };
const emptyScope: LyricCreationScope = { platform: "", accountId: "", artistId: "", templateId: "" };

export default function LyricWriting({ onTransfer }: { onTransfer: (draft: Pick<LyricVersion, "title" | "alternateTitle" | "style" | "lyrics">) => void }) {
  const { data, call, go, notify, refresh, exportArtifact } = useStudio();
  const request = useStudioRequest();
  const publicationPlatforms = usePublicationPlatforms();
  const artists: LocalArtist[] = localMusicians(data);
  const [mode, setMode] = useState<"inspiration" | "musician">("inspiration");
  const [inspirationScope, setInspirationScope] = useState(emptyScope);
  const [musicianScope, setMusicianScope] = useState(emptyScope);
  const [profileChoice, setProfileChoice] = useState("default");
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ApiProfile[] | null>(null);
  const [configRefresh, setConfigRefresh] = useState(0);
  const [credential, setCredential] = useState<(CredentialStatus & { profileRevision: number }) | null>(null);
  const [history, setHistory] = useState<LyricJobSummary[]>([]);
  const [historyCursor, setHistoryCursor] = useState<LyricJobHistoryCursor | null>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [job, setJob] = useState<LyricJob | null>(null);
  const [showProgress, setShowProgress] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [savedPrompt, setSavedPrompt] = useState("");
  const followDefault = profileChoice === "default";
  const profileId = followDefault ? defaultProfileId : profileChoice;
  const profile = profiles?.find(item => item.id === profileId);
  const defaultProfile = profiles?.find(item => item.id === defaultProfileId);
  const supported = profile?.providerId === "deepseek" || profile?.providerId === "doubao";
  const profileRevision = profile?.revision;
  const credentialProfileId = supported && profile?.modelId && profile.textPricing ? profile.id : undefined;
  const currentCredential = credential?.profileId === credentialProfileId && credential?.profileRevision === profileRevision ? credential : null;
  const apiReady = currentCredential?.configured === true;
  const providerName = apiProviders.find(item => item.id === profile?.providerId)?.name;
  const apiStatus = !profiles ? "正在读取模型 API 配置…"
    : !profile ? (followDefault ? "请在模型 API 中设置默认歌词与提示词配置，或在这里选择一项。" : "这项配置已不可用，请重新选择。")
    : !supported ? "AI作词支持模型 API 中的 DeepSeek 和豆包。"
    : !profile.modelId ? "这项配置缺少模型 ID。"
    : !profile.textPricing ? "这项配置缺少模型计价。"
    : !currentCredential ? "正在检查 API Key…"
    : currentCredential.state === "unavailable" ? "无法读取这项配置的 API Key。"
    : !apiReady ? "请在模型 API 中为这项配置保存 API Key。"
    : `${providerName} · ${profile.modelId} · Key 已保存`;
  const inspirationMode = mode === "inspiration";
  const scope = inspirationMode ? inspirationScope : musicianScope;
  const { platform, accountId, artistId, templateId } = scope;
  const miguCreation = platform === "migu";
  const fanqieCreation = platform === "fanqie";
  const artistLabel = fanqieCreation ? "风格模板" : "艺人信息";
  const qishuiCreation = platform === "qishui";
  const accountCreation = miguCreation || qishuiCreation;
  const accounts: PlatformAccount[] = (data.accounts ?? []).filter((account: PlatformAccount) => platform && accountSupportsTarget(account.provider, platform));
  const account = accounts.find(item => item.id === accountId);
  const roster = account ? artists.filter(item => item.accountId === account.id) : [];
  const artist = accountCreation ? undefined : (inspirationMode ? roster : artists).find(item => item.id === artistId);
  const readQishui = useCallback((): Promise<QishuiStudioSettings | null> =>
    request("qishui.studio.settings", { accountId }), [request, accountId]);
  const qishuiQuery = useCenterQuery(qishuiCreation && account ? readQishui : null,
    { key: `qishui-lyric-settings:${data.mode}:${accountId}`, interval: 0 });
  const qishui = qishuiQuery.value?.accountId === accountId && !qishuiQuery.error ? qishuiQuery.value : undefined;
  const miguTemplates = useMiguTemplates(miguCreation ? account?.id : undefined);
  const miguTemplate = !miguTemplates.error
    ? miguTemplates.value?.find(item => item.id === templateId && item.accountId === account?.id) : undefined;
  const songType = qishui?.songType ?? (miguTemplate ? miguTemplate.instrumental ? "instrumental" : "vocal" : artistSongType(artist?.defaults));
  const instrumental = songType === "instrumental";
  const writesLyrics = !inspirationMode && !instrumental;
  const manualRequestLimit = lyricWritingRequestLimit(writesLyrics);
  const production = data.mode === "production";
  const loadPrompts = useCallback((): Promise<PromptSummary[]> => request("promptLibrary.list"), [request]);
  const promptLibrary = useCenterQuery(production ? loadPrompts : null, { key: `lyricWriting.prompts:${data.mode}`, interval: 0 });
  const source = qishui ?? miguTemplate ?? artist;
  const linkedTemplate = styleSummary(source?.lyricStyleId) ?? (!promptLibrary.error
    ? promptLibrary.value?.find(item => item.id === source?.promptTemplateId) : undefined);
  const creationSourceReady = accountCreation ? !!account && !!(miguTemplate || qishui) && !!linkedTemplate : !!artist && (!inspirationMode || !!account);
  const runningId = job && active(job) ? job.id : null;
  const canStart = creationSourceReady && !!profile && apiReady && consent && !busy && !runningId;
  const changeScope = (next: LyricCreationScope) => {
    if (inspirationMode) setInspirationScope(next);
    else setMusicianScope(next);
    setConsent(false);
    setError("");
  };

  useEffect(() => {
    if (!production) return;
    let mounted = true;
    void Promise.all([call("apiProfile.list"), call("generationConfig.read"), call("lyricWriting.list", { limit: 50 })])
      .then(([allProfiles, defaults, jobs]) => {
        if (!mounted) return;
        setProfiles((allProfiles as ApiProfile[]).filter(p => p.kind === "text"));
        setDefaultProfileId(defaults.roles.text);
        const page = normalizeHistoryPage(jobs);
        setHistory(page.items);
        setHistoryCursor(page.nextCursor);
        setHistoryHasMore(page.hasMore);
      }).catch(() => { if (mounted) setError("读取作词配置失败，请重新打开本页。"); });
    return () => { mounted = false; };
  }, [call, production, configRefresh]);

  useEffect(() => {
    if (!production) return;
    const refreshConfig = () => {
      setConfigRefresh(count => count + 1);
      void promptLibrary.refresh();
      if (miguCreation) void miguTemplates.refresh();
      if (qishuiCreation && accountId) void qishuiQuery.refresh();
    };
    window.addEventListener("focus", refreshConfig);
    return () => window.removeEventListener("focus", refreshConfig);
  }, [production, miguCreation, qishuiCreation, accountId, promptLibrary.refresh, miguTemplates.refresh, qishuiQuery.refresh]);

  useEffect(() => {
    setConsent(false);
  }, [profileId, profileRevision, artist?.id, artist?.revision, miguTemplate?.id, miguTemplate?.revision, linkedTemplate?.revision,
    qishui?.accountId, qishui?.songType, qishui?.voice, qishui?.promptTemplateId, qishui?.lyricStyleId, qishui?.region]);

  useEffect(() => {
    if (!production || !credentialProfileId || !profileRevision) return;
    let mounted = true;
    setCredential(null);
    const unavailable = () => {
      if (mounted) setCredential({ profileId: credentialProfileId, profileRevision, configured: false, state: "unavailable" });
    };
    void window.rainfall.apiCredentialStatus({ profileId: credentialProfileId }).then(result => {
      if (!mounted) return;
      if (result.ok) setCredential({ ...result.value, profileRevision });
      else unavailable();
    }).catch(unavailable);
    return () => { mounted = false; };
  }, [production, credentialProfileId, profileRevision, configRefresh]);

  useEffect(() => {
    if (!runningId) return;
    let mounted = true;
    let reading = false;
    const refresh = async (automatic = false) => {
      if (reading) return;
      reading = true;
      try {
        const next: LyricJob = await call("lyricWriting.read", { id: runningId }, {
          refreshSnapshot: false, queryPriority: automatic ? "automatic" : "interactive",
        });
        if (!mounted) return;
        setJob(current => current?.id === runningId ? next : current);
        if (!active(next)) setHistory(previous => previous.map(item => item.id === next.id
          ? { ...item, state: next.state, phase: next.phase, title: lyricResultVersion(next)?.title ?? next.inspirationResult?.title ?? null } : item));
      } catch (error) {
        if (mounted && !isRendererQueryCancelled(error)) setError("暂时无法刷新任务状态。");
      } finally {
        reading = false;
      }
    };
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh(true);
    }, 1800);
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") void refresh(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      mounted = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [call, runningId]);

  const perform = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (cause) {
      const code = (cause as { code?: string } | null)?.code;
      const sqliteKindMatch = code === "SQLITE_ERROR" && cause instanceof Error
        ? /^本地作词任务初始化失败（SQLite ([a-z-]+)）/u.exec(cause.message) : null;
      const sqliteKind = sqliteKindMatch?.[1];
      setError(reasonText(code ?? "", sqliteKind));
      if (code === "LYRIC_DEFAULT_PROFILE_CHANGED" || code === "TEXT_PROFILE_REVISION_CHANGED") {
        setConsent(false);
        setConfigRefresh(count => count + 1);
      }
      if (code === "LYRIC_MUSICIAN_SONG_TYPE_CHANGED" || code === "LYRIC_ARTIST_CHANGED" ||
          code === "ARTIST_ACCOUNT_MISMATCH" || code === "ACCOUNT_PROVIDER_MISMATCH" || code === "NOT_FOUND" ||
          code === "MIGU_ACCOUNT_REQUIRED") {
        setConsent(false);
        await refresh().catch(() => {});
      }
      if (miguCreation && (code === "MIGU_TEMPLATE_REQUIRED" || code === "MIGU_TEMPLATE_CHANGED" ||
          code === "MIGU_PROMPT_REQUIRED" || code === "MIGU_PROMPT_CHANGED")) {
        setConsent(false);
        await Promise.all([miguTemplates.refresh(), promptLibrary.refresh()]);
      }
    } finally { inFlight.current = false; setBusy(false); }
  };
  const open = (id: string) => perform(async () => {
    setJob(await call("lyricWriting.read", { id }));
    setShowProgress(true);
  });
  const start = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canStart || !profile) return;
    void perform(async () => {
      const config = { id: crypto.randomUUID(), profileId: profile.id, profileRevision: profile.revision, followDefault, consent: true };
      let result: LyricJob;
      if (qishui && linkedTemplate) {
        result = await call("lyricWriting.startQishui", { ...config, qishuiSettings: qishui,
          promptTemplateRevision: linkedTemplate.revision, mode, maxRewrites: 0 });
      } else if (account && miguTemplate && linkedTemplate) {
        result = await call("lyricWriting.startMigu", { ...config, accountId: account.id, templateId: miguTemplate.id,
          templateRevision: miguTemplate.revision, promptTemplateRevision: linkedTemplate.revision, mode,
          maxRewrites: 0 });
      } else if (artist && inspirationMode) {
        result = await call("lyricWriting.startInspiration", { ...config, platform, accountId, artistId: artist.id, artistRevision: artist.revision });
      } else if (artist) {
        result = await call("lyricWriting.start", { ...config, mode, inspiration: "", artistId: artist.id, expectedSongType: songType,
          maxRewrites: 0 });
      } else return;
      setJob(result);
      setConsent(false);
      setShowProgress(true);
      const page = normalizeHistoryPage(await call("lyricWriting.list", { limit: 50 }));
      setHistory(page.items);
      setHistoryCursor(page.nextCursor);
      setHistoryHasMore(page.hasMore);
    });
  };
  const loadMoreHistory = async () => {
    if (!historyHasMore || !historyCursor || historyLoading) return;
    setHistoryLoading(true);
    try {
      const page = normalizeHistoryPage(await call("lyricWriting.list", { limit: 50, cursor: historyCursor }));
      setHistory(current => {
        const known = new Set(current.map(item => item.id));
        return [...current, ...page.items.filter(item => !known.has(item.id))];
      });
      setHistoryCursor(page.nextCursor);
      setHistoryHasMore(page.hasMore);
    } catch { setError("读取更多作词记录失败，请重试。"); }
    finally { setHistoryLoading(false); }
  };

  const rejectedDraft = job?.state === "rejected" && job.reason?.startsWith("LYRIC_CROSS_SONG_DUPLICATE");
  const version = job && !rejectedDraft ? lyricResultVersion(job) : undefined;
  const finished = job?.state === "complete" || job?.state === "rejected";
  const inspirationResult = finished ? job?.inspirationResult : undefined;
  const result = finished && !inspirationResult ? version : undefined;
  const draft = !result && !inspirationResult && !rejectedDraft ? job?.draft ?? version : undefined;
  const style = result?.style ?? draft?.style;
  const lyrics = result?.lyrics ?? draft?.lyrics;
  const review = job?.draft?.review;
  const repairProgress = job?.titleRepairPending && active(job) ? planExecutionMessage("LYRIC_TITLE_REPAIRING") : null;
  const textIssue = job?.textIssue;
  const formatProgress = textIssue && isLyricFormatIssue(textIssue.reason)
    ? `${job && active(job) ? "正在补齐作词回包 · " : ""}${planExecutionMessage(textIssue.reason)}${typeof textIssue.retries === "number" ? ` · 已重试 ${textIssue.retries} 次` : ""}`
    : undefined;
  const jobReason = formatProgress ?? (job?.reason && (job.titleRepairPending && job.planManaged
    ? "待补歌名，草稿已保存。请在本次计划的执行记录继续。"
    : reasonText(job.reason)));
  const stop = (id: string) => void perform(async () => { setJob(await call("lyricWriting.stop", { id })); });
  const titleRepairAction = job?.state === "blocked" && job.titleRepairPending && !job.stopRequested && !job.planManaged && (
      <div className="button-row">
        <button type="button" disabled={busy} aria-describedby="lyric-title-retry-cost" onClick={() => void perform(async () => {
          setJob(await call("lyricWriting.retryTitle", { id: job.id, consent: true }));
        })}>继续补歌名</button>
        <small className="muted" id="lyric-title-retry-cost">继续取名可能产生文本服务费用。</small>
      </div>
    );
  const titleRepairResult = finished && job?.titleRepaired &&
    <p className="muted">{planExecutionMessage("LYRIC_TITLE_REPAIRED")}</p>;
  const copy = (value: string) => {
    if (!navigator.clipboard) {
      setError("无法访问剪贴板，请手动选中文本复制。");
      return;
    }
    void navigator.clipboard.writeText(value).then(() => notify("已复制"))
      .catch(() => setError("无法访问剪贴板，请手动选中文本复制。"));
  };

  return (
    <>
      <PageHead title={showProgress ? "作词记录" : "AI作词"} action={showProgress && <div className="button-row">
        <button type="button" onClick={() => setShowProgress(false)}>返回 AI作词</button>
        {result && <button type="button" className="primary" onClick={() => onTransfer({
          title: result.title, alternateTitle: result.alternateTitle, style: result.style, lyrics: result.lyrics,
        })}>快速生成</button>}
      </div>} />
      {error && <p className="notice" role="alert">{error}</p>}
      {!showProgress && (!production ? <section className="panel"><p>切换到真实本地库后可使用文本 API 作词。</p></section> : (
        <section className="panel">
          <form onSubmit={start}>
            <ChoiceButtons label="作词方式" value={mode} onChange={value => { setMode(value as typeof mode); setConsent(false); }}
              choices={[{ value: "inspiration", label: "灵感模式" },
                { value: "musician", label: ["migu", "fanqie"].includes(musicianScope.platform) ? "按风格模板"
                  : musicianScope.platform === "qishui" ? "按汽水账号" : "按艺人信息" }]} />
            <div className={inspirationMode || accountCreation ? "lyric-inspiration-selects" : "form-grid"}>
              <label>发布平台<select aria-label="发布平台" value={platform} required={inspirationMode} onChange={event => {
                changeScope({ ...emptyScope, platform: event.target.value as PlatformTarget | "" });
              }}>
                <option value="">{inspirationMode ? "选择发布平台" : "按艺人所属平台"}</option>
                {publicationPlatforms.filter(item => inspirationMode || item.id === "migu" || item.id === "qishui")
                  .map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select></label>
              {(inspirationMode || accountCreation) && <label>发布账号<select aria-label="发布账号" value={account?.id ?? ""} required disabled={!accounts.length}
                onChange={event => changeScope({ ...emptyScope, platform, accountId: event.target.value })}>
                <option value="">{!platform ? "先选择发布平台" : accounts.length ? "选择发布账号" : "暂无账号"}</option>
                {accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>}
              {qishuiCreation ? null : miguCreation ? account && <MiguTemplateSelect query={miguTemplates} value={templateId} disabled={busy}
                onChange={id => changeScope({ ...scope, templateId: id })} onManage={() => go("platform-accounts", "migu")} />
                : inspirationMode ? <label>{artistLabel}<select aria-label={artistLabel} value={artist?.id ?? ""} required disabled={!roster.length}
                  onChange={event => changeScope({ ...scope, artistId: event.target.value })}>
                  <option value="">{!account ? "先选择发布账号" : roster.length ? (fanqieCreation ? "选择风格模板" : "选择艺人")
                    : fanqieCreation ? "该账号暂无风格模板" : "该账号暂无艺人"}</option>
                  {roster.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                : <label>{artistLabel}<select aria-label={artistLabel} value={artistId} required onChange={event => changeScope({ ...scope, artistId: event.target.value })}>
                  <option value="">{artists.length ? (fanqieCreation ? "选择风格模板" : "选择默认歌手") : "请先添加" + artistLabel}</option>
                  {artists.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                </select></label>}
            </div>
            {platform && (!accounts.length || (account && !accountCreation && !roster.length)) && <div className="button-row">
              <button type="button" onClick={() => go("platform-accounts", account?.provider ?? platform)}>打开账号管理</button>
            </div>}
            {qishuiCreation && account && <>
              {qishuiQuery.loading || promptLibrary.loading ? <p role="status">正在读取汽水创作配置…</p>
                : qishui && linkedTemplate ? <dl className="plan-workflow-fields" aria-label="汽水创作配置">
                  <div><dt>提示词引擎</dt><dd>{linkedTemplate.name}</dd></div>
                  <div><dt>创作类型</dt><dd>{instrumental ? "纯音乐" : "带歌词"}</dd></div>
                  {!instrumental && <div><dt>性别</dt><dd>{qishui.voice === "male" ? "男" : "女"}</dd></div>}
                </dl> : <div className="button-row">
                  {!!(qishuiQuery.error || promptLibrary.error) && <button type="button" onClick={() => {
                    void qishuiQuery.refresh(); void promptLibrary.refresh();
                  }}>重新读取</button>}
                  <button type="button" onClick={() => go("platform-accounts", "qishui")}>配置汽水提示词引擎</button>
                </div>}
            </>}
            {miguTemplate && <>
              <dl className="plan-workflow-fields" aria-label="风格模板资料">
                {Object.entries(miguCreationFields(miguTemplate, linkedTemplate?.name)).map(([label, value]) =>
                  value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
              {promptLibrary.loading && <p className="muted" role="status">正在读取提示词引擎…</p>}
              {!!promptLibrary.error && <div className="migu-feedback">
                <p className="notice" role="alert">读取提示词引擎失败，请重试。</p>
                <button type="button" onClick={() => void promptLibrary.refresh()}>重试读取引擎</button>
              </div>}
              {promptLibrary.value && !promptLibrary.error && !linkedTemplate && <div className="migu-feedback">
                <p className="notice" role="alert">模板的提示词引擎已不可用，请更新模板。</p>
                <button type="button" onClick={() => go("platform-accounts", "migu")}>管理风格模板</button>
              </div>}
            </>}
            {artist && (inspirationMode ? <LyricInspirationArtist artist={artist} templateName={linkedTemplate?.name} configurationLabel={fanqieCreation ? artistLabel : undefined} />
              : <div className="form-grid">
                <label>提示词模板<input readOnly value={linkedTemplate?.name ?? "内置作词提示词"} /></label>
                <label>创作类型<input readOnly value={instrumental ? "纯音乐" : "带歌词"} /></label>
              </div>)}
            <div className="form-grid">
              <label>配置中心的文本 API<select value={profileChoice} aria-describedby="lyric-text-api-status"
                onChange={e => { setProfileChoice(e.target.value); setConsent(false); }}>
                <option value="default">跟随配置中心默认 · {defaultProfile?.label ?? "未设置"}</option>
                {profileChoice !== "default" && profiles && !profile && <option value={profileChoice} disabled>原配置不可用</option>}
                {profiles?.map(item => <option value={item.id} key={item.id}>{item.label} · {item.modelId ?? "待填模型"}</option>)}
              </select></label>
            </div>
            <div className="button-row">
              <span id="lyric-text-api-status" className="muted" role="status">{apiStatus}</span>
              <button type="button" onClick={() => go("accounts", "models")}>打开模型 API</button>
            </div>
            {!inspirationMode && !accountCreation && !artists.length && <div className="button-row"><button type="button" onClick={() => go("platform-accounts")}>添加艺人信息</button></div>}
            <label className="inline-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
              同意发送创作资料，按所选模型计价调用文本 API，本次生成流程上限 {manualRequestLimit} 次
            </label>
            <div className="button-row">
              <button className="primary" type="submit" disabled={!canStart}>{writesLyrics ? "开始作词" : "开始创作"}</button>
              <HelpHint label="创作流程">{writesLyrics ? "先生成风格与歌词，优化歌词并评分后生成两个歌名。" : "先生成风格，再生成两个歌名。"}遇到重复蓝本或歌名会在本次预算内重试。</HelpHint>
            </div>
          </form>
        </section>
      ))}
      {showProgress && job && <>
        <section className="panel">
          <div className="section-title"><h2>执行进度</h2>
            {active(job) && <button type="button" disabled={busy || job.stopRequested} onClick={() => stop(job.id)}>停止后续调用</button>}
          </div>
          <p role="status">{job.stopRequested && active(job) ? "正在停止" : repairProgress ?? <>
            {stateText(job)}{!finished && ` · ${lyricPhaseLabel(job.phase)}`}
          </>}</p>
          <p className="muted">{[job.miguCreation?.templateName, job.musicianName, job.templateName, job.modelId,
            `已用 ${money(job.spentMicros, job.currency)}`].filter(Boolean).join(" · ")}</p>
          {jobReason && <p role="alert">{jobReason}</p>}
          {titleRepairAction}
          {titleRepairResult}
          <LyricBlueprintResult titles={job.referenceTitles} selection={job.blueprint} />
          <LyricNetworkDiagnostic issue={job.textIssue} />
          <LyricRequestLog entries={job.requestLogs} />
        </section>
        {(style || inspirationResult) && <section className="panel" aria-labelledby="lyric-creation-result">
          <div className="section-title"><h2 id="lyric-creation-result">{result || inspirationResult ? "创作结果" : "创作草稿"}</h2>
            {result && <button type="button" onClick={() => void exportArtifact("lyricResult", { jobId: job.id, versionId: result.id })}>下载 TXT</button>}
          </div>
          {review && lyrics && <details open>
            <summary>歌词评分 · {review.score} 分</summary>
            {review.analysis && <label>歌词分析<textarea readOnly rows={5} value={review.analysis} /></label>}
          </details>}
          {(result || inspirationResult) && <div className="form-grid">
            <label>歌名一<input readOnly value={result?.title ?? inspirationResult?.title ?? ""} /></label>
            <label>歌名二<input readOnly value={result?.alternateTitle ?? inspirationResult?.alternateTitle ?? ""} /></label>
          </div>}
          {style && <label>风格描述<textarea readOnly rows={4} value={style} /></label>}
          {lyrics && <label>歌词<textarea readOnly rows={12} value={lyrics} /></label>}
          {result && <div className="button-row">
            {lyrics && <button type="button" onClick={() => copy(lyrics)}>复制歌词</button>}
            <button type="button" onClick={() => copy(result.style)}>复制风格</button>
          </div>}
          {inspirationResult && <label>灵感内容<textarea rows={8} readOnly value={inspirationResult.inspiration} /></label>}
        </section>}
        {!job.pipelineVersion && !rejectedDraft && job.versions.some(item => item.review || item.id !== version?.id) &&
          <section className="panel"><details>
            <summary>历次稿件与评审</summary>
            {job.versions.map((item, index) => (item.review || item.id !== version?.id) && <details key={item.id}>
              <summary>第 {index + 1} 稿{item.review && ` · ${item.review.score} 分`}</summary>
              {item.review && <LyricReviewNotes review={item.review} />}
              {item.id !== version?.id && item.lyrics && <label>第 {index + 1} 稿歌词<textarea readOnly rows={8} value={item.lyrics} /></label>}
            </details>)}
          </details></section>}
        {job.suggestedPrompt && <section className="panel"><details>
          <summary>已保存的提示词建议</summary>
          <label>提示词<textarea readOnly rows={9} value={job.suggestedPrompt} /></label>
          <div className="button-row">
            <button type="button" onClick={() => copy(job.suggestedPrompt!)}>复制提示词</button>
            <button type="button" disabled={busy || savedPrompt === job.id} onClick={() => void perform(async () => {
              await call("promptLibrary.save", {
                id: crypto.randomUUID(), name: `${job.templateName ?? result?.title ?? "AI作词"} · 优化版`,
                content: job.suggestedPrompt, expectedRevision: null,
              });
              setSavedPrompt(job.id);
              await promptLibrary.refresh();
              notify("已另存到提示词管理");
            })}>另存到提示词管理</button>
          </div>
        </details></section>}
      </>}
      {!showProgress && !!history.length && <section className="panel"><h2>作词记录</h2><ul className="local-artist-list">
        {history.map(item => <li className="row" key={item.id}>
          <span>{item.title || item.musicianName || item.inspiration} · {stateText(item.id === job?.id ? job : item)}</span>
          <button type="button" disabled={busy} onClick={() => void open(item.id)}>查看</button>
        </li>)}
      </ul>{historyHasMore && <button type="button" disabled={historyLoading || busy} onClick={() => void loadMoreHistory()}>{historyLoading ? "正在读取…" : "加载更多"}</button>}</section>}
    </>
  );
}
