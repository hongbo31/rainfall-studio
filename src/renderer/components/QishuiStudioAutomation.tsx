import React, { useCallback, useId, useRef, useState } from "react";
import { qishuiInstrumentalStyleSuffix, qishuiModels, qishuiPromptLimit, qishuiRegions, qishuiStudioCreationErrors, qishuiStudioStepLabels as steps, type QishuiStudioInput, type QishuiStudioRun,
  type QishuiStudioSettings } from "../../shared/qishui";
import type { SavedPrompt } from "../../shared/prompt-library";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const errors: Record<string, string> = {
  ...qishuiStudioCreationErrors,
  QISHUI_STUDIO_LOGIN_REQUIRED: "请先在该账号的专属登录窗口登录汽水音乐。",
  QISHUI_STUDIO_LOGIN_OR_PAGE_REQUIRED: "未进入经典创作模式，请核对登录和官网页面。",
  QISHUI_STUDIO_SETTINGS_REQUIRED: "请先在账号管理保存汽水创作与发行设置。",
  QISHUI_STUDIO_MODEL_UNAVAILABLE: "未能在汽水官网选中指定模型，请核对官网模型选项。",
  QISHUI_STUDIO_BUSY: "该账号已有汽水创作正在执行。",
  QISHUI_GENERATE_UNAVAILABLE: "官网生成按钮不可用，请核对模型、输入长度和官网额度。",
  QISHUI_STYLE_TOO_LONG: "风格描述过长，请精简后重试。",
  QISHUI_GENERATION_ALREADY_RUNNING: "官网还有歌曲正在生成，请等完成后再执行。",
  QISHUI_GENERATION_AMBIGUOUS: "生成已提交，无法唯一确认本次候选歌曲，请在官网核对。",
  QISHUI_GENERATION_TIMEOUT: "等待两首候选歌曲超时，请查看官网作品记录。",
  QISHUI_CANDIDATE_UNAVAILABLE: "请在官网「我的资产」中找到本次歌曲，打开「发行全曲」。",
  QISHUI_RELEASE_ENTRY_UNAVAILABLE: "本次歌曲的「发行全曲」按钮暂不可操作，请查看官网窗口。",
  QISHUI_RELEASE_PAGE_UNVERIFIED: "未能确认本次歌曲的官方发行页，请查看官网窗口。",
  QISHUI_RELEASE_PUBLISH_UNAVAILABLE: "发行页的「发布歌曲」按钮暂不可操作，请查看官网窗口。",
  QISHUI_GENERATION_RECEIPT_UNKNOWN: "生成结果待核对，请查看官网作品记录。",
  QISHUI_RELEASE_SONG_MISMATCH: "发行页歌名与本次候选不符，流程已暂停。",
  QISHUI_RELEASE_PREFILLED_AUDIO_INVALID: "官网标记预填的完整版音频校验失败，请查看官网窗口或失败截图。",
  QISHUI_RELEASE_PREFILLED_SONG_INVALID: "官网标记预填歌曲信息校验失败，请查看官网窗口或失败截图。",
  QISHUI_AUTHORIZATION_DIALOG_TIMEOUT: "点击发布歌曲后，90 秒内未收到可核对的歌曲授权确认，请查看官网窗口或失败截图。",
  QISHUI_RELEASE_SETTINGS_UNAVAILABLE: "未能进入汽水官网的发布设置，请查看官网窗口。",
  QISHUI_RELEASE_DATA_TIMEOUT: "发行页、完整版音频或抖音音频片段在 5 分钟内未就绪，请查看官网窗口。",
  QISHUI_AUTHORIZATION_CHANGED: "官网授权内容已发生变化，请打开官网窗口核对。",
  QISHUI_RELEASE_RECEIPT_UNKNOWN: "尚未确认审核回执，请查看官网作品状态。",
};

export default function QishuiStudioAutomation({ accountId, requestScope, savedFailure, onBusy }: {
  accountId: string;
  requestScope?: string;
  savedFailure?: Pick<QishuiStudioRun, "step" | "reason" | "title" | "screenshotId">;
  onBusy: (busy: boolean) => void;
}) {
  const request = useStudioRequest();
  const { data, go } = useStudio();
  const promptId = useId();
  const [creationMode, setCreationMode] = useState<QishuiStudioInput["creationMode"]>("inspiration");
  const [model, setModel] = useState("");
  const [inspiration, setInspiration] = useState("");
  const [style, setStyle] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState<string>();
  const flight = useRef(false);
  const [confirmedRun, setConfirmedRun] = useState<string>();
  const readSettings = useCallback((): Promise<QishuiStudioSettings | null> => request("qishui.studio.settings", { accountId }), [request, accountId]);
  const readStatus = useCallback((): Promise<QishuiStudioRun | null> => request("qishui.studio.status", { accountId }), [request, accountId]);
  const settingsQuery = useCenterQuery(requestScope ? null : readSettings,
    { key: `qishui-execution-settings:${data.mode}:${accountId}`, interval: 0 });
  const progress = useCenterQuery(readStatus, { key: `qishui-run:${data.mode}:${accountId}`, interval: 1800 });
  const settings = settingsQuery.value;
  const candidate = progress.value;
  const savedRun: QishuiStudioRun | undefined = requestScope && savedFailure ? {
    ...savedFailure, requestId: requestScope, state: "unknown",
  } : undefined;
  const scopedRun = !requestScope || candidate?.requestId === requestScope ? candidate : undefined;
  const run = savedRun && (!scopedRun || scopedRun.reason === "QISHUI_GENERATION_RECEIPT_UNKNOWN") ? savedRun : scopedRun;
  const active = run?.state === "running" || run?.state === "authorization";
  const pure = settings?.songType === "instrumental";
  const advanced = creationMode === "professional";
  const styleLimit = pure ? qishuiPromptLimit - qishuiInstrumentalStyleSuffix.length : qishuiPromptLimit;
  const prompt = advanced ? style : inspiration;
  const promptLimit = advanced ? styleLimit : qishuiPromptLimit;
  const setPrompt = advanced ? setStyle : setInspiration;
  const canStart = !!settings && !settingsQuery.error && !progress.error && !progress.loading && !active && !busy &&
    (advanced ? !!style.trim() && style.trim().length <= styleLimit && (pure || !!lyrics.trim()) : !!inspiration.trim());
  const invoke = async (perform: () => Promise<unknown>) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await perform();
    } catch (cause) {
      const code = (cause as { code?: string })?.code;
      setError((code && errors[code]) || "操作未完成，请核对汽水窗口后重试。");
    } finally {
      flight.current = false;
      setBusy(false);
      onBusy(false);
    }
  };
  const start = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canStart) return;
    void invoke(async () => {
      const id = requestId ?? crypto.randomUUID();
      setRequestId(id);
      setConfirmedRun(undefined);
      await request("qishui.studio.start", {
        accountId, requestId: id, creationMode, ...(model ? { model } : {}),
        inspiration: advanced ? "" : inspiration,
        style: advanced ? style : "",
        lyrics: advanced && !pure ? lyrics : "",
      });
      setRequestId(undefined);
      await progress.refresh();
    });
  };
  const fillPrompt = () => void invoke(async () => {
    if (!settings?.promptTemplateId) return;
    const saved: SavedPrompt = await request("promptLibrary.get", { id: settings.promptTemplateId });
    if (saved.content.length > promptLimit) {
      setError(`提示词超过当前输入上限（${promptLimit} 字），请填写精简后的内容。`);
      return;
    }
    setPrompt(saved.content);
  });
  const runCommand = (method: string, extra = {}) => {
    if (!run) return;
    void invoke(async () => {
      await request(method, { accountId, requestId: run.requestId, ...extra });
      setConfirmedRun(undefined);
      await progress.refresh();
    });
  };

  return <section className="qishui-studio" aria-label="汽水创作与发行">
    {settingsQuery.loading && <p role="status">正在读取汽水设置…</p>}
    {!!settingsQuery.error && <button type="button" onClick={() => void settingsQuery.refresh()}>重试读取设置</button>}
    {settingsQuery.value === null && <button type="button" onClick={() => go("platform-accounts", "qishui")}>去配置汽水账号</button>}
    {!requestScope && settings && <form onSubmit={start}>
      <fieldset className="qishui-studio-fields" aria-label="创作参数" disabled={busy || active}>
        <div className="qishui-studio-options">
          <label>创作模式<select aria-label="创作模式" value={creationMode} onChange={event =>
            setCreationMode(event.target.value === "professional" ? "professional" : "inspiration")}>
            <option value="inspiration">灵感创作</option><option value="professional">专业模式</option>
          </select></label>
          <label>模型选择<select aria-label="模型选择" value={model} onChange={event => setModel(event.target.value)}>
            <option value="">沿用官网选择</option>
            {qishuiModels.map(name => <option key={name} value={name}>{name}</option>)}
          </select></label>
        </div>
        {advanced && !pure && <label>歌词<textarea required maxLength={2000} rows={5} value={lyrics}
          onChange={event => setLyrics(event.target.value)} /></label>}
        <div>
          <div className="qishui-studio-prompt-heading">
            <label htmlFor={promptId}>{advanced ? "风格描述" : "灵感"}</label>
            {settings.promptTemplateId && <button type="button" onClick={fillPrompt} disabled={!!prompt}>载入账号提示词</button>}
          </div>
          <textarea id={promptId} required maxLength={promptLimit} rows={advanced ? 4 : 5} value={prompt}
            onChange={event => setPrompt(event.target.value)} />
        </div>
        <div className="qishui-studio-footer button-row">
          <p className="muted">{pure ? "纯音乐" : "带歌词"}
            {advanced && !pure && (settings.voice === "male" ? " · 男声" : " · 女声")} · {qishuiRegions[settings.region]} · 不关联主页</p>
          <button type="submit" className="primary" disabled={!canStart}>开始生成</button>
        </div>
      </fieldset>
    </form>}
    {!!progress.error && <button type="button" onClick={() => void progress.refresh()}>重试读取执行状态</button>}
    {requestScope && !run && !progress.error && <p role="status">
      {progress.loading ? "正在读取汽水执行…" : "本次官网窗口不可用，请核对执行记录。"}
    </p>}
    {run && <section className="qishui-studio-run" aria-label="本次执行">
      <p role="status">{run.title && `《${run.title}》 · `}
        {run.reason === "QISHUI_CANDIDATE_UNAVAILABLE" ? "已生成 · 未打开全曲发行"
          : run.state === "stopped" ? "已停止后续操作" : run.state === "failed" ? "执行失败"
          : run.state === "unknown" ? "结果待核对"
            : requestScope && run.state === "authorization" ? "本次执行停在旧版授权步骤" : steps[run.step]}</p>
      {run.reason && <p role="alert">{run.reason !== "QISHUI_CANDIDATE_UNAVAILABLE" && `${steps[run.step]} · `}
        {errors[run.reason] ?? "官网页面或控件无法确认，请查看对应窗口。"}</p>}
      {!requestScope && run.state === "authorization" && run.terms && <>
        <details open><summary>本次歌曲授权条款</summary><p>{run.terms}</p></details>
        <label className="check"><input type="checkbox" checked={confirmedRun === run.requestId} disabled={busy}
          onChange={event => setConfirmedRun(event.target.checked ? run.requestId : undefined)} />我已核对本次授权协议，同意授权并提交审核。</label>
        <button type="button" className="primary" disabled={busy || confirmedRun !== run.requestId}
          onClick={() => runCommand("qishui.studio.authorize", { confirmed: true })}>同意授权并发布</button>
      </>}
      <div className="button-row">
        <button type="button" disabled={busy} onClick={() => runCommand("qishui.studio.openRun")}>查看官网窗口</button>
        {!requestScope && active && !["submitting-release", "waiting-review"].includes(run.step) &&
          <button type="button" disabled={busy} onClick={() => runCommand("qishui.studio.stop")}>停止后续操作</button>}
        {run.screenshotId && <button type="button" disabled={busy}
          onClick={() => void invoke(() => request("automation.screenshot.open", { id: run.screenshotId }))}>查看失败截图</button>}
      </div>
    </section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
