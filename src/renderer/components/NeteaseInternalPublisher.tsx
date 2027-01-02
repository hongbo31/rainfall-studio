import React, { useCallback, useEffect, useRef, useState } from "react";
import { neteaseLoginMessages } from "../../shared/netease-login";
import { neteaseAlbumSchemas, neteaseCoverHint, neteaseTemplateSchema, type NeteaseAlbumStatus } from "../../shared/netease-album";
import { date, useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import type { LocalArtist } from "./LocalArtistCreator";

type Preview = { titles: string[]; batches: number; hasCover: boolean; reviewTitles?: string[] };
const sourceFields = neteaseAlbumSchemas["netease.album.preview"].shape;
const progress = {
  choose: "正在选择歌曲目录…", preview: "正在核对歌曲和歌词…", start: "正在启动上传…",
  stop: "正在停止…", show: "正在打开官网…", check: "正在核对官网结果…", code: "正在回填验证码…",
};
type Action = keyof typeof progress;
const stages = { idle: "", running: "正在上传", waiting: "等待本人确认", failed: "上传失败", done: "已提交", stopped: "已停止" };

function SongList({ titles, review = false }: { titles?: string[]; review?: boolean }) {
  const heading = review ? "待核对歌曲" : "歌曲清单";
  return titles?.length ? <details open={review}>
    <summary>{heading} · {titles.length} 首</summary>
    <ol tabIndex={0} aria-label={heading}>{titles.map((title, i) => <li key={i}>{title}</li>)}</ol>
  </details> : null;
}

export default function NeteaseInternalPublisher({ accountId, onBusy }: { accountId: string; onBusy: (busy: boolean) => void }) {
  const { data, go } = useStudio();
  const request = useStudioRequest();
  const artists: LocalArtist[] = (data.accountLocalArtists ?? []).filter((artist: LocalArtist) =>
    artist.accountId === accountId && !!artist.defaults?.neteaseAlbum);
  const [selected, setSelected] = useState(artists.length === 1 ? artists[0].id : "");
  const artist = artists.find(row => row.id === selected);
  const template = artist?.defaults?.neteaseAlbum;
  const [directory, setDirectory] = useState("");
  const [batchLimit, setBatchLimit] = useState("50");
  const limit = Number(batchLimit);
  const validLimit = sourceFields.batchLimit.safeParse(limit).success;
  const path = sourceFields.directory.safeParse(directory);
  const [preview, setPreview] = useState<Preview>();
  const [consent, setConsent] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState<NeteaseAlbumStatus>();
  const [version, setVersion] = useState(0);
  const flight = useRef(false);
  const load = useCallback((): Promise<NeteaseAlbumStatus> =>
    request("netease.album.status", { accountId }, "automatic"), [accountId, request]);
  const query = useCenterQuery(!data.accountLocalArtists || pending ? null : load, {
    key: `netease.album.status:${accountId}:${version}`,
    interval: status?.state === "running" ? 1500 : status?.state === "waiting" ? 5000 : 0,
  });
  useEffect(() => { if (query.value) setStatus(query.value); }, [query.value]);
  const running = status?.state === "running";
  const waiting = status?.state === "waiting";
  const active = running || waiting;
  const locked = !!pending || !!query.error || !status;
  const failure = status?.lastFailure;
  const trackFailure = status?.state === "failed" &&
    /^网易云：第(\d{1,2})首(歌词等待歌曲上传|歌曲文件传输出错|歌曲上传|歌曲等待音频|(?:滚动)?歌词)/u.exec(status.message);
  const failedTitle = trackFailure && status.titles?.[Number(trackFailure[1]) - 1];
  const uploadFailure = trackFailure && /上传|等待音频|文件传输出错/u.test(trackFailure[2]);
  const failedArtist = artists.find(row => row.id === failure?.artistId && neteaseTemplateSchema.safeParse(row.defaults?.neteaseAlbum).success);
  const needsReview = !!preview?.reviewTitles?.length;
  useEffect(() => { onBusy(running || pending === "start"); }, [onBusy, running, pending]);
  const reset = () => { setPreview(undefined); setConsent(false); setReviewed(false); setError(""); };
  useEffect(reset, [artist?.id, artist?.revision]);

  function restoreFailure() {
    if (!failure) return;
    reset();
    setSelected(failedArtist?.id ?? "");
    setDirectory(failure.directory);
    setBatchLimit(String(failure.batchLimit));
  }

  async function perform(action: Action, code?: string) {
    if (flight.current || action === "start" && (!preview || needsReview && !reviewed)) return;
    flight.current = true;
    setPending(action);
    setError("");
    const source = { accountId, artistId: selected, directory: path.data, batchLimit: limit };
    try {
      if (action === "choose") {
        const result = await request("netease.album.choose", { accountId });
        if (result?.directory) { reset(); setDirectory(result.directory); }
      } else if (action === "preview") {
        reset();
        setPreview(await request("netease.album.preview", source));
      } else {
        const input = action === "start" ? { ...source, allowGenerateCover: !preview?.hasCover && consent,
          ...(needsReview && { reviewedUnsubmitted: reviewed }) }
          : action === "code" ? { accountId, code } : { accountId };
        if (action === "start") reset();
        setStatus(await request("netease.album." + action, input));
      }
    } catch (cause) {
      const reason = (cause as { code?: string })?.code ?? "";
      setError(action === "code" ? "回填失败，请核对官网页面后重新输入。"
        : reason === "NETEASE_ALBUM_COVER_RESOLUTION" ? neteaseCoverHint
        : neteaseLoginMessages[reason] ?? (cause instanceof Error ? cause.message : "操作未完成，请重试。"));
    } finally {
      flight.current = false;
      setPending(undefined);
      setVersion(old => old + 1);
    }
  }

  return <section className="netease-album" aria-label="普通专辑">
    {!active && <MusicianWindow accountId={accountId} locked={!!pending} />}
    {status && status.state !== "idle" && <section className="netease-progress" aria-label="发布进度">
      <strong>{status.album ? status.album + " · " : ""}{stages[status.state]}</strong>
      <p>第 {status.batch}/{status.batches} 批 · 已提交 {status.completed}/{status.total} 首</p>
      {!!status.removedFiles && <p>已清理 {status.removedFiles} 个上传文件</p>}
      {!!status.cleanupSkipped && <p role="alert">{status.cleanupSkipped} 个文件已变更或正在占用，未删除，请核对本地目录。</p>}
      <p role={status.state === "failed" ? "alert" : "status"}>{status.message}</p>
      {failedTitle && <p>请核对《{failedTitle}》{uploadFailure ? "的官网上传状态。" : "的同名 TXT 和官网歌词框。"}</p>}
      <SongList titles={status.titles} />
      {waiting && <>
        <p>请保留官网窗口，收到提交成功回执后再关闭。{status.deadline && <>等待至 {date(status.deadline)}。</>}</p>
        {status.verification === "是" ? <form key={status.batch} onSubmit={event => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem("code") as HTMLInputElement;
          const code = input.value;
          input.value = "";
          void perform("code", code);
        }}>
          <small className="muted">支持手机授权时，请在手机上确认。也可本人手动输入。</small>
          <label>短信验证码<input type="password" name="code" required inputMode="numeric" autoComplete="off"
            pattern="[0-9]{4,8}" maxLength={8} placeholder="4–8 位数字" disabled={!!pending} /></label>
          <button type="submit" disabled={!!pending}>回填验证码</button>
        </form> : <p className="muted">本人在官网输入验证码，最长等待 24 小时。</p>}
      </>}
      {(active || failedTitle) && <div className="button-row">
        <button type="button" disabled={!!pending} onClick={() => void perform("show")}>查看官网窗口</button>
        {waiting && <button type="button" disabled={!!pending} onClick={() => void perform("check")}>核对提交结果</button>}
        {active && <button type="button" disabled={!!pending} onClick={() => void perform("stop")}>停止本次</button>}
      </div>}
    </section>}
    {query.loading && !status && <p role="status">正在读取发布进度…</p>}
    {!!query.error && <div role="alert">发布进度读取失败。<button type="button" onClick={() => void query.refresh()}>重试</button></div>}
    {!active && <>
      {failure && <section className="netease-progress" aria-label="上次失败">
        <strong>上次失败 · {date(failure.at)}</strong>
        {status?.state !== "failed" && <p>{failure.message}</p>}
        <p>{failedArtist?.name ?? "模板已失效，请重新选择"} · 每批 {failure.batchLimit} 首</p>
        <small>{failure.directory}</small>
        {failure.message.includes("歌词") && <p>重新开始前，请先核对官网草稿、待提交和已提交记录。回填配置只恢复本地参数。</p>}
        <button type="button" disabled={locked} onClick={restoreFailure}>回填上次失败配置</button>
      </section>}
      <label>风格模板<select value={artist?.id ?? ""} disabled={!artists.length || !!pending}
        onChange={event => { reset(); setSelected(event.target.value); }}>
        <option value="">{artists.length ? "选择风格模板" : "暂无可用模板"}</option>
        {artists.map(row => <option key={row.id} value={row.id}>{row.name} · {row.defaults?.neteaseAlbum?.album}</option>)}
      </select></label>
      {!artists.length && <button type="button" onClick={() => go("platform-accounts", "netease")}>前往账号管理补全风格模板</button>}
      {template && !neteaseTemplateSchema.safeParse(template).success ?
        <button type="button" onClick={() => go("platform-accounts", "netease")}>前往账号管理补全模板字段</button> : template && <>
        <p className="muted">{template.albumType} · {template.songType} · {template.songVersion} · {template.language} · {template.authorization} · {template.genres.join("、")}</p>
        {template.ai === "是" && <p>AI 工具 · {template.aiTool === "其他" ? template.otherAiTool : template.aiTool}</p>}
        <details>
          <summary>查看模板配置</summary>
          <p>A名称 · {template.aName}　B名称 · {template.bName}</p>
          <p>专辑版本 · {template.albumVersion}　是否为 AI 作品 · {template.ai}　验证码回填 · {template.verification}</p>
          {!!template.moods.length && <p>情绪 · {template.moods.join("、")}</p>}
          {!!template.scenes.length && <p>场景 · {template.scenes.join("、")}</p>}
          <p>风格描述 · {template.description}</p>
        </details>
        <label>每批上传上限<input type="number" required min={1} max={50} step={1} inputMode="numeric"
          value={batchLimit} disabled={!!pending} aria-invalid={!validLimit}
          onChange={event => { reset(); setBatchLimit(event.target.value); }} /></label>
        {!validLimit && <small role="alert">请输入 1–50 的整数。</small>}
        <label>歌曲上传地址<input type="text" required maxLength={32767} autoComplete="off" spellCheck={false}
          placeholder="输入本机歌曲文件夹的完整路径" value={directory} disabled={!!pending}
          aria-invalid={!!directory && !path.success}
          onChange={event => { reset(); setDirectory(event.target.value); }} /></label>
        {!!directory && !path.success && <small role="alert">请填写本机文件夹的完整路径。</small>}
        <div className="button-row">
          <button type="button" disabled={!!pending} onClick={() => void perform("choose")}>选择目录</button>
          <button type="button" disabled={locked || !path.success || !validLimit} onClick={() => void perform("preview")}>预检歌曲</button>
        </div>
        <small className="muted">MP3 或 WAV，每批最多 50 首。{template.language === "纯音乐" ? "同名 TXT 用于风格描述。" : "每首歌需配同名 TXT 歌词。"}</small>
        {preview && <section className="netease-progress" aria-label="歌曲预检">
          <strong>{template.album} · {preview.titles.length} 首，共 {preview.batches} 批</strong>
          <SongList titles={preview.titles} />
          {needsReview && <>
            <SongList titles={preview.reviewTitles} review />
            <label className="check">
              <input type="checkbox" checked={reviewed} disabled={!!pending} onChange={event => setReviewed(event.target.checked)} />
              我已核对官网，本批尚未提交
            </label>
          </>}
          {preview.hasCover ? <p>新建专辑使用模板封面</p> : <label className="check">
            <input type="checkbox" checked={consent} disabled={!!pending} onChange={event => setConsent(event.target.checked)} />
            允许新建专辑时调用默认图像模型生成封面，可能计费
          </label>}
          {!preview.hasCover && !consent && <small className="muted">仅使用官网已有同名专辑。</small>}
          <p>提交成功后删除本批音频和已使用的同名 TXT，保留模板封面。</p>
          <small>预检范围含所选目录及现有的「{template.aName}」「{template.bName}」子目录。</small>
          <p>每批需本人在官网阅读协议并签约。活动投稿期间作品无法修改。</p>
          <button type="button" className="primary" disabled={locked || !preview.titles.length || needsReview && !reviewed}
            onClick={() => void perform("start")}>开始上传</button>
        </section>}
      </>}
    </>}
    {pending && <p role="status">{progress[pending]}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
  </section>;
}

type SessionState = {
  opened: boolean;
  url: string;
  loggedIn: boolean;
  loginName: string;
};

function MusicianWindow({ accountId, locked }: { accountId: string; locked: boolean }) {
  const [state, setState] = useState<SessionState>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const read = useCallback(async () => {
    try {
      const result = await window.rainfall.neteaseSession("status", { accountId });
      if (!result.ok) throw Error(result.error.message);
      setState(result.value as SessionState);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取网易云状态失败。");
    }
  }, [accountId]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => { void read(); }, 5000);
    return () => clearInterval(timer);
  }, [read]);

  async function run(action: "open" | "uploadPage" | "close") {
    if (busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      const result = await window.rainfall.neteaseSession(action, { accountId });
      if (!result.ok) throw Error(result.error.code);
      if (action === "close") {
        setNotice("已关闭网易云窗口。");
      } else {
        const fallback = (result.value as { uploadFallback?: boolean }).uploadFallback;
        setNotice(action === "open" ? "已在窗口打开网易音乐人后台。" : fallback
          ? "上传直达页已失效。已打开音乐人首页，请登录后从后台进入作品发布。"
          : "已打开上传作品页面。");
      }
      await read();
    } catch (cause) {
      const code = (cause as Error).message;
      setError(neteaseLoginMessages[code] ?? (code === "NETEASE_ACTION" ? "不支持的操作。" : "操作失败，请重试。"));
    } finally {
      setBusy("");
    }
  }

  const loggedIn = state?.loggedIn === true;

  return <section aria-label="音乐人窗口">
    <p className="muted">
      窗口状态：{state?.opened ? "已打开" : "未打开"} · {loggedIn ? "已登录" : "未登录"}
      {state?.loginName ? `（${state.loginName}）` : ""}
    </p>
    <div className="button-row">
      <button type="button" disabled={!!busy || locked} onClick={() => void run("open")}>
        {busy === "open" ? "正在打开…" : "打开音乐人窗口"}
      </button>
      <button type="button" disabled={!!busy || locked || !state?.opened} onClick={() => void run("uploadPage")}>
        {busy === "uploadPage" ? "正在打开…" : "进入上传页"}
      </button>
      <button type="button" disabled={!!busy || locked || !state?.opened} onClick={() => void run("close")}>关闭窗口</button>
    </div>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
  </section>;
}
