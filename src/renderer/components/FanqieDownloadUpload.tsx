import React, { useEffect, useRef, useState } from "react";
import { defaultFanqieDirectoryPreferences, fanqieDirectoryPreferencesSchema, fanqieDownloadIssues, isFanqieDownloadActive,
  isFanqieDownloadItemSettled, isFanqieRecycledRejection,
  type FanqieDownloadBatch, type FanqieDownloadBatchItem, type FanqieDownloadPreview, type FanqieSignatureStage } from "../../shared/fanqie-downloads";
import FanqieBatchFields, { type FanqieBatchDraft } from "./FanqieBatchFields";
import FanqieUploadAuthorization from "./FanqieUploadAuthorization";
import type { LocalArtist } from "./LocalArtistCreator";
import { rendererQueryRpcKey, scheduleRendererQuery } from "../query-scheduler";
import { useContractSmsPush } from "../use-contract-sms-push";

const batchStatus = {
  uploading: "正在上传",
  awaiting_signature: "合同待确认",
  complete: "批次已核对",
  needs_review: "需核对投稿",
};
const signatureStatus: Record<FanqieSignatureStage, { title: string; hint?: string }> = {
  manual_confirmation: { title: "等待你确认签署", hint: "在番茄页面核对合同后，点击「确认签署」。" },
  generating: { title: "合同生成中" },
  open_signing_page: { title: "等待打开签约页", hint: "若新标签页未打开，点番茄页面的「跳转授权」。" },
  open_existing_contract: { title: "正在打开本批合同" },
  verify_generated_contract: { title: "正在核对已生成的合同", hint: "核对本批作品后，自动处理下一批。" },
  complete_signing: { title: "正在自动验证签署", hint: "正在读取远控同步的新短信并填写验证码。" },
  review_document: { title: "正在自动签署文件", hint: "正在完成手写签名并点击签署。" },
  confirm_signature: { title: "正在完成签署后验证", hint: "正在读取远控短信并完成第二次验证。" },
  checking_receipt: { title: "正在核对签署回执", hint: "签约页已显示完成，等待番茄更新本批作品状态。" },
};
const itemStatus: Record<FanqieDownloadBatchItem["state"], string> = {
  queued: "未执行",
  uploading: "上传中",
  uploaded: "已上传",
  skipped: "已跳过",
  needs_review: "待核对",
  failed: "未上传",
};
const issueText = (issue: string, title?: string, state?: FanqieDownloadBatchItem["state"], missingArtistName?: string) => {
  const safeArtistName = missingArtistName?.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 80);
  if (issue === "FANQIE_ARTIST_NAME_NOT_FOUND" && safeArtistName)
    return `番茄合作艺人列表中找不到对应署名“${safeArtistName}”。`;
  const message = fanqieDownloadIssues[issue] ?? "请打开番茄账号窗口核对当前步骤。";
  if (title && ["FANQIE_AUDIO_JOB_PENDING", "FANQIE_DUPLICATE_AUDIO_PENDING", "FANQIE_AUDIO_ALREADY_RECORDED"].includes(issue)) {
    const action = issue === "FANQIE_AUDIO_ALREADY_RECORDED" ? "已找到投稿记录，按已投稿处理" :
      state === "skipped" ? "本首已跳过" :
      issue === "FANQIE_AUDIO_JOB_PENDING" && state === "needs_review" ? "本首待核对；确认未投稿后可单独重试" : "本首待核对";
    return `歌曲《${title}》：${message}${action}；其他可上传歌曲照常处理。`;
  }
  return title && ["FANQIE_COVER_READBACK_REQUIRED", "FANQIE_DOWNLOAD_COVER_REQUIRED"].includes(issue)
    ? `歌曲《${title}》：${message}` : message;
};
const uploadErrorText = (code: string, message: string) => code === "FANQIE_ARTIST_NAME_NOT_FOUND"
  ? message : fanqieDownloadIssues[code] ?? message;

export default function FanqieDownloadUpload({ accountId, artistCredits, onBusy }: {
  accountId: string;
  artistCredits?: LocalArtist["profile"];
  onBusy: (busy: boolean) => void;
}) {
  const [preview, setPreview] = useState<FanqieDownloadPreview>();
  const [batch, setBatch] = useState<FanqieDownloadBatch | null>(null);
  const [scan, setScan] = useState(0);
  const [loading, setLoading] = useState(true);
  const [consent, setConsent] = useState(false);
  const [draft, setDraft] = useState<Partial<FanqieBatchDraft>>({});
  const [busy, setBusy] = useState(false);
  const [editingSetup, setEditingSetup] = useState(false);
  const [savingSetup, setSavingSetup] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const flight = useRef(false);
  const running = busy || batch?.state === "uploading";
  const completed = batch?.state === "complete" && !batch.issue && batch.items.every(isFanqieDownloadItemSettled) &&
    batch.items.some(item => item.state === "uploaded");

  useEffect(() => {
    let current = true;
    setLoading(true);
    setConsent(false);
    void window.rainfall.fanqieUpload("previewDownloads", { accountId }).then(reply => {
      if (!current) return;
      if (!reply.ok) throw Error(uploadErrorText(reply.error.code, reply.error.message));
      const value: FanqieDownloadPreview = reply.value;
      setPreview(value);
      if (value.batch !== undefined) setBatch(value.batch);
    }).catch(cause => {
      if (current) {
        setPreview(undefined);
        setError(cause instanceof Error ? cause.message : "读取下载目录失败。");
      }
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [accountId, scan]);

  useEffect(() => {
    if (!running) return;
    let current = true;
    const timer = setInterval(() => {
      const input = { accountId };
      void scheduleRendererQuery(rendererQueryRpcKey("production", "fanqieCatalog.status", input), () => window.rainfall.fanqieCatalog("status", input), true).promise.then(reply => {
        if (current && reply.ok) setProgress(reply.value.progress ?? "");
      }).catch(() => undefined);
    }, 1000);
    return () => { current = false; clearInterval(timer); };
  }, [accountId, running]);

  useEffect(() => {
    if (busy || !batch?.hasDiagnostics || batch.state === "complete" && !batch.cleanupPending) return;
    let current = true;
    const timer = setInterval(() => {
      void scheduleRendererQuery(`fanqieUpload.downloadStatus:${accountId}`, () => window.rainfall.fanqieUpload("downloadStatus", { accountId }), true).promise.then(reply => {
        if (!current || !reply.ok || reply.value?.id !== batch.id) return;
        const updated: FanqieDownloadBatch = reply.value;
        setBatch(updated);
        if (updated.state === "complete" && !updated.cleanupPending) setScan(value => value + 1);
      }).catch(() => undefined);
    }, 2000);
    return () => { current = false; clearInterval(timer); };
  }, [accountId, batch?.id, batch?.hasDiagnostics, batch?.state, batch?.cleanupPending, busy]);

  const previousBatch = batch?.state !== "complete" ? batch : null;
  const savedBatchSettings = previousBatch?.preferences;
  const savedLimit = savedBatchSettings?.limit ?? preview?.limit ?? defaultFanqieDirectoryPreferences.limit;
  const savedSignContract = savedBatchSettings?.signContract ?? preview?.signContract ?? defaultFanqieDirectoryPreferences.signContract;
  const limit = draft.limit ?? String(savedLimit);
  const signContract = draft.signContract ?? savedSignContract;
  useContractSmsPush(batch?.state === "awaiting_signature" && signContract === true, accountId);
  const settings = fanqieDirectoryPreferencesSchema.safeParse({ limit: Number(limit), signContract });
  const ready = preview?.items.filter(item => !item.issue).length ?? 0;
  const blockedSummary = preview?.items.reduce<Record<string, number>>((counts, item) => {
    if (item.issue) counts[item.issue] = (counts[item.issue] ?? 0) + 1;
    return counts;
  }, {}) ?? {};
  const blockedMessage = (issue: string) => {
    if (!preview) return fanqieDownloadIssues[issue] ?? issue;
    if (issue === "FANQIE_ARTIST_NAME_NOT_FOUND") {
      const names = [...new Set(preview.items.filter(item => item.issue === issue)
        .map(item => item.singer.replace(/[\u0000-\u001f\u007f]/gu, " ").trim()).filter(Boolean))];
      const visibleNames = names.slice(0, 5);
      const missingArtistName = names.length > visibleNames.length
        ? `${visibleNames.join("、")}等${names.length}位` : visibleNames.join("、");
      return issueText(issue, undefined, undefined, missingArtistName);
    }
    if (issue === "FANQIE_DOWNLOAD_COVER_REQUIRED") {
      const missing = preview.items.filter(item => item.issue === issue);
      const titleCounts = new Map<string, number>();
      for (const item of missing) {
        const title = item.title.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 100);
        titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
      }
      const names = missing.map(item => {
        const title = item.title.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 100) || "未命名歌曲";
        const audioName = item.audioName.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 120);
        return titleCounts.get(title) === 1 ? `《${title}》` : `《${title}》（${audioName}）`;
      });
      const visibleNames = names.slice(0, 5);
      const more = names.length > visibleNames.length ? `等另外 ${names.length - visibleNames.length} 首` : "";
      return `缺少对应的 JPG 或 PNG 封面：${visibleNames.join("、")}${more}。`;
    }
    return fanqieDownloadIssues[issue] ?? issue;
  };
  const count = settings.success ? Math.min(ready, settings.data.limit) : 0;
  const active = isFanqieDownloadActive(batch);
  const cleanupBatch = batch?.state === "needs_review" &&
    (batch.issue === "FANQIE_DOWNLOAD_CLEANUP_FAILED" || batch.issue === "FANQIE_DOWNLOAD_CLEANUP_PENDING") ? batch : null;
  const reconcileBatch = batch && !cleanupBatch && (batch.state === "needs_review" ||
    batch.state === "complete" && batch.items.some(item => item.state === "skipped" &&
      ["FANQIE_AUDIO_JOB_PENDING", "FANQIE_DUPLICATE_AUDIO_PENDING"].includes(item.issue ?? ""))) ? batch : null;
  const showSetup = !running && !active && (editingSetup ||
    preview?.configurationRequired && !cleanupBatch && (!reconcileBatch || error === fanqieDownloadIssues.FANQIE_CONFIGURATION_REQUIRED));
  const canConfirm = !loading && !running && !active && !!preview &&
    !preview.rootIssue && settings.success && (!!cleanupBatch || !!reconcileBatch || !preview.configurationRequired && count > 0);
  const signature = batch?.state === "awaiting_signature" && batch.signatureStage ? signatureStatus[batch.signatureStage] : undefined;

  const run = async (retryUnsubmitted?: FanqieDownloadBatchItem) => {
    if (flight.current || !canConfirm || !consent || !preview || !settings.success) return;
    if (retryUnsubmitted && !window.confirm(
      `请先在番茄账号核对原任务。确认官网没有《${retryUnsubmitted.title}》后，才会重新上传；如果官网已有作品，请取消并先核对回执。`,
    )) return;
    flight.current = true;
    setBusy(true);
    setConsent(false);
    setProgress("");
    setError("");
    onBusy(true);
    try {
      const targetBatch = cleanupBatch ?? reconcileBatch;
      const reply = targetBatch
        ? await window.rainfall.fanqieUpload("reconcileDownloads", {
          accountId, batchId: targetBatch.id, preferences: settings.data,
          ...(retryUnsubmitted ? { retryUnsubmittedId: retryUnsubmitted.id, confirmUnsubmitted: true } : {}),
        })
        : await window.rainfall.fanqieUpload("publishDownloads", {
          accountId, fingerprint: preview.fingerprint, consent: true, ...settings.data,
          ...(previousBatch ? { replaceBatchId: previousBatch.id } : {}),
        });
      if (!reply.ok) throw Error(uploadErrorText(reply.error.code, reply.error.message));
      setBatch(reply.value);
      setScan(value => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "番茄操作未完成。");
      setScan(value => value + 1);
    } finally {
      flight.current = false;
      setBusy(false);
      onBusy(false);
    }
  };

  const showDiagnostics = async (scanOnly = false) => {
    try {
      const reply = await window.rainfall.fanqieUpload("openDownloadDiagnostics", { accountId, scan: scanOnly });
      if (!reply.ok) throw Error(uploadErrorText(reply.error.code, reply.error.message));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : issueText("FANQIE_DIAGNOSTICS_OPEN_FAILED"));
    }
  };
  const openSigningWindow = async () => {
    if (!batch?.signingWindowRequired || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError("");
    onBusy(true);
    try {
      const reply = await window.rainfall.fanqieUpload("openDownloadSigning", { accountId, batchId: batch.id });
      if (!reply.ok) throw Error(uploadErrorText(reply.error.code, reply.error.message));
      setBatch(reply.value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "未能打开番茄签约窗口。");
    } finally {
      flight.current = false;
      setBusy(false);
      onBusy(false);
    }
  };

  return <>
    {showSetup ? <section aria-labelledby="fanqie-release-setup">
      <div className="section-title">
        <h3 id="fanqie-release-setup">番茄发布设置</h3>
        {editingSetup && <button type="button" disabled={savingSetup} onClick={() => setEditingSetup(false)}>取消编辑</button>}
      </div>
      <FanqieUploadAuthorization accountId={accountId} artistCredits={artistCredits}
        onBusy={value => { setSavingSetup(value); onBusy(value); }}
        onSaved={() => {
          setEditingSetup(false);
          setError("");
          setConsent(false);
          setScan(value => value + 1);
        }} />
    </section> : <form onSubmit={event => {
      event.preventDefault();
      void run();
    }}>
      <FanqieBatchFields value={{ limit, signContract }} valid={settings.success} disabled={running} onChange={changes => {
        setDraft(current => ({ ...current, ...changes }));
        setConsent(false);
      }} />
      {!!count && !active && <p className="muted">本批最多处理 {count} 首</p>}
      <label className="inline-check">
        <input type="checkbox" checked={consent} disabled={!canConfirm} onChange={event => setConsent(event.target.checked)} />
        确认发布权、AI 标注、署名和现有歌词。允许补齐素材和生成待签合同，缺封面按默认图像 API 计费。
      </label>
      <button type="submit" className="primary" disabled={!canConfirm || !consent}>
        {cleanupBatch ? "重试回收" : reconcileBatch ? "核对投稿并继续" : "执行上传"}
      </button>
    </form>}
    {running && <p role="status">{progress || "正在上传本批歌曲…"}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
    <section className="fanqie-downloads" aria-label="下载目录歌曲">
      <div className="section-title fanqie-download-heading">
        <h3>下载目录歌曲</h3>
        <div>
          {preview && !preview.configurationRequired && !showSetup && !previousBatch &&
            <button type="button" disabled={loading || running} onClick={() => {
              setEditingSetup(true);
              setConsent(false);
            }}>发布设置</button>}
          {preview?.hasDiagnostics && <button type="button" disabled={loading || running} onClick={() => void showDiagnostics(true)}>打开扫描日志</button>}
          <button type="button" disabled={loading || running || savingSetup} onClick={() => { setError(""); setScan(value => value + 1); }}>重新扫描</button>
        </div>
      </div>
      {loading && <p role="status">正在扫描下载目录…</p>}
      {preview?.rootIssue && <p className="notice" role="alert">{issueText(preview.rootIssue)}</p>}
      {preview && !preview.rootIssue && !loading && <p className="muted">
        {preview.items.length ? `共发现 ${preview.items.length} 首 · ${ready} 首待预检` : "该账号的下载目录下暂无歌曲。"}
      </p>}
      {preview && !preview.rootIssue && !loading && preview.items.length > 0 && ready === 0 && <p className="notice" role="status">
        当前没有可安全投稿的歌曲：{Object.entries(blockedSummary).map(([issue, count]) =>
          `${count} 首${blockedMessage(issue)}`).join("；") || "请重新扫描并查看逐首状态"}
      </p>}
      {!!preview?.items.length && <ul className="fanqie-download-list" aria-label="扫描结果" tabIndex={0}>
        {preview.items.map(item => <li key={item.id}>
          <strong>{item.title}</strong><span>{item.singer}</span>
          <small title={item.folder}>{item.folder} / {item.audioName}</small>
          {item.release && <small>{item.release.musicType === "cover" ? "翻唱" : "原创"} · {item.release.songAttribute === "multi_version" ? "多版本" : "原版"} · {item.release.ai ? "AI 作品" : "非 AI 作品"}{item.release.proofRequired ? " · 需版权证明" : ""}</small>}
          {item.issue && <small>{issueText(item.issue, item.title, undefined, item.singer)}</small>}
          {!item.issue && item.needsCover && <small>上传前自动生成封面</small>}
        </li>)}
      </ul>}
    </section>
    {!busy && batch && <section aria-label="最近一批投稿">
      <div className="section-title fanqie-download-heading">
        <h3>最近一批投稿</h3>
        {batch.signingWindowRequired && <button type="button" disabled={running} onClick={() => void openSigningWindow()}>打开签约窗口</button>}
        {batch.hasDiagnostics && <button type="button" disabled={running} onClick={() => void showDiagnostics()}>打开执行日志</button>}
      </div>
      <p role="status">{cleanupBatch ? "下载文件待回收" : completed ? "本次已完成" : signature?.title ?? batchStatus[batch.state]}</p>
      {batch.cleanupPending && <p role="status">{issueText("FANQIE_DOWNLOAD_CLEANUP_PENDING")}</p>}
      {batch.round !== undefined && <p className="muted">第 {batch.round} 批 · {batch.remaining ?? 0} 首待处理</p>}
      {signature?.hint && !batch.issue && !batch.signingWindowRequired && <p className="muted">{signature.hint}</p>}
      {batch.issue && <p className="notice" role="alert">
        {issueText(batch.issue)}
        {batch.issue === "FANQIE_COVER_READBACK_REQUIRED" && batch.items.some(item => item.state === "needs_review") && <>
          <br />待核对歌曲：{batch.items.filter(item => item.state === "needs_review").map(item => item.title).join("、")}
        </>}
      </p>}
      <ul className="fanqie-download-list" aria-label="投稿结果" tabIndex={0}>
        {batch.items.map(item => <li key={item.id}>
          <strong>{item.title}</strong><span>{item.singer}</span>
          <small>{item.round ? `第 ${item.round} 批 · ` : ""}{isFanqieRecycledRejection(item) ? "番茄已拒绝 · 已回收" : item.officialStatus ?? itemStatus[item.state]}{item.workId ? ` · 作品 ID ${item.workId}` : ""}</small>
          {item.pendingSubmissionIssue
            ? <small>上次确认上传后，番茄提示提交失败，未能定位到具体歌曲。请先核对投稿回执。</small>
            : item.issue && <small>{issueText(item.issue, item.title, item.state, item.singer)}</small>}
          {reconcileBatch && item.state === "needs_review" && item.issue === "FANQIE_AUDIO_JOB_PENDING" &&
            <button type="button" disabled={!consent || running} onClick={() => void run(item)}>官网确认未投稿并重试</button>}
        </li>)}
      </ul>
    </section>}
  </>;
}
