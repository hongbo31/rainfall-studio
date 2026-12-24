import React, { useCallback, useEffect, useState } from "react";
import PlatformAutomationPanel from "./PlatformAutomationPanel";
import PlatformCardHeader from "./PlatformCardHeader";
import type { PlatformAccount } from "../../shared/platform-accounts";
import { tianyinPromptLimit, tianyinReasonLabels } from "../../shared/tianyin-lyrics";
import { useStudio } from "../context";
import { LyricStylePicker } from "./LyricStyleLibrary";

type Writer = { name: string; style: string };

const errors: Record<string, string> = {
  TIANYIN_LOGIN_REQUIRED: "请先在网易天音窗口登录，再重新读取作词人。",
  TIANYIN_WRITER_REQUIRED: "请先选择作词人。",
  TIANYIN_PROMPT_REQUIRED: "请先填写要作词的文案。",
  TIANYIN_WRITER_MISSING: "页面上没有找到这个作词人，请重新读取作词人列表。",
  TIANYIN_PROMPT_BOX_MISSING: "页面上没有找到输入框，请确认已经进入 AI作词 页面。",
  TIANYIN_GENERATE_BUTTON_MISSING: "页面上没有找到“生成”按钮，请核对天音页面是否有改版。",
  TIANYIN_RESULT_TIMEOUT: "等待生成结果超时，请在窗口里确认是否仍在生成。",
  TIANYIN_ACTION: "不支持的操作。",
};

function message(code: string) {
  return errors[code] ?? tianyinReasonLabels[code] ?? "操作失败，请重试。";
}

export default function TianyinLyricCard({ accounts }: { accounts: PlatformAccount[] }) {
  const { go } = useStudio();
  const [selected, setSelected] = useState("");
  const accountId = accounts.find(account => account.id === selected)?.id ?? (accounts.length === 1 ? accounts[0].id : "");
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [feedback, setFeedback] = useState<{ scope: string; text: string; error?: boolean }>();
  const page = {
    opening,
    feedback: feedback?.scope === accountId ? feedback : undefined,
    open: async () => {
      if (opening || !accountId) return;
      setOpening(true);
      try {
        const result = await window.rainfall.neteaseTianyin("open", { accountId });
        if (!result.ok) throw Error(result.error.message);
        const state = result.value as { needsLogin?: boolean };
        setFeedback({ scope: accountId, text: state.needsLogin ? "已打开网易天音，请先在窗口里登录。" : "已打开网易天音。" });
      } catch (cause) {
        setFeedback({ scope: accountId, text: cause instanceof Error ? cause.message : "打开页面失败，请重试。", error: true });
      } finally {
        setOpening(false);
      }
    },
  };
  return <article className="panel platform-management-card" aria-labelledby="platform-netease-tianyin">
    <PlatformCardHeader id="platform-netease-tianyin" title="网易天音" page={page} openDisabled={!accountId}>
      <button type="button" className="primary" disabled={!accountId} aria-haspopup="dialog" onClick={() => setOpen(true)}>执行</button>
    </PlatformCardHeader>
    <label>网易天音账号<select disabled={opening} value={accountId} onChange={event => {
      setSelected(event.target.value);
      setOpen(false);
    }}>
      <option value="">{accounts.length ? "选择网易天音账号" : "暂无网易天音账号"}</option>
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>
    {!accounts.length && <button type="button" onClick={() => go("platform-accounts", "netease_tianyin")}>管理账号</button>}
    <p className="muted">AI作词 · 先读取作词人，选人后按文案生成歌词</p>
    {open && accountId && <PlatformAutomationPanel key={accountId} title="网易天音作词" onClose={() => setOpen(false)}>
      <TianyinPanel accountId={accountId} />
    </PlatformAutomationPanel>}
  </article>;
}

function TianyinPanel({ accountId }: { accountId: string }) {
  const [writers, setWriters] = useState<Writer[]>([]);
  const [writer, setWriter] = useState("");
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<{ title: string; lyrics: string }>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const call = useCallback(async (action: "status" | "open" | "writers" | "generate", input?: { writer: string; prompt: string }) => {
    const result = await window.rainfall.neteaseTianyin(action, { accountId, ...input });
    if (!result.ok) throw Error(result.error.code);
    return result.value as any;
  }, [accountId]);

  useEffect(() => {
    void call("status").then(state => { if (state?.opened) setNotice("窗口已打开。"); }).catch(() => undefined);
  }, [call]);

  async function run(action: "open" | "writers" | "generate") {
    if (busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      if (action === "open") {
        const state = await call("open");
        setNotice(state.needsLogin ? "已打开网易天音，请先在窗口里登录。" : "已打开网易天音。");
      } else if (action === "writers") {
        const state = await call("writers");
        if (state.needsLogin) {
          setError(message("TIANYIN_LOGIN_REQUIRED"));
        } else if (!state.writers?.length) {
          const probe = state.probe ? ` ｜正文：${state.probe.text} ｜iframe：${state.probe.frames.join(" , ")}` : "";
          setError(`没有识别到作词人，请确认页面已进入 AI作词 的作词人选择区。当前页面：${state.url ?? "未知"}${probe}`);
        } else {
          setWriters(state.writers);
          setWriter(current => current || state.writers[0].name);
          setNotice(`已识别 ${state.writers.length} 位作词人。`);
        }
      } else {
        if (!writer) throw Error("TIANYIN_WRITER_REQUIRED");
        if (!prompt.trim()) throw Error("TIANYIN_PROMPT_REQUIRED");
        setNotice("正在生成，请稍候…");
        setResult(undefined);
        const { title, lyrics } = await call("generate", { writer, prompt });
        setResult({ title, lyrics });
        setNotice("网易天音已返回歌名和歌词。");
      }
    } catch (cause) {
      setError(message((cause as Error).message));
    } finally {
      setBusy("");
    }
  }

  const chosen = writers.find(row => row.name === writer);

  return <>
    <div className="row actions">
      <button type="button" disabled={!!busy} onClick={() => void run("open")}>{busy === "open" ? "正在打开…" : "打开网易天音"}</button>
      <button type="button" disabled={!!busy} onClick={() => void run("writers")}>{busy === "writers" ? "正在识别…" : "读取作词人"}</button>
    </div>
    <label>作词人<select aria-label="作词人" value={writer} disabled={!!busy || !writers.length}
      onChange={event => setWriter(event.target.value)}>
      <option value="">{writers.length ? "选择作词人" : "请先读取作词人"}</option>
      {writers.map(row => <option key={row.name} value={row.name}>{row.name}{row.style ? ` · ${row.style}` : ""}</option>)}
    </select></label>
    {chosen?.style && <p className="muted">作词风格：{chosen.style}</p>}
    <label>作词文案
      <textarea aria-label="作词文案" rows={6} value={prompt} maxLength={tianyinPromptLimit} placeholder="粘贴第三步准备好的文案"
        onChange={event => { setPrompt(event.target.value); setError(""); }} />
    </label>
    <LyricStylePicker disabled={!!busy} onApply={text => {
      const combined = [prompt.trimEnd(), `作词风格参考\n${text}`].filter(Boolean).join("\n\n");
      if (combined.length > tianyinPromptLimit) { setError(`合并后的作词文案超过 ${tianyinPromptLimit} 字，请先精简原文案。`); return; }
      setPrompt(combined);
      setError("");
    }} />
    <button type="button" className="primary" disabled={!!busy || !writer || !prompt.trim() || prompt.length > tianyinPromptLimit}
      onClick={() => void run("generate")}>{busy === "generate" ? "生成中…" : "开始生成"}</button>
    {notice && <p className="muted" role="status">{notice}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
    {result && <>
      <label>网易天音-歌名<input readOnly value={result.title} /></label>
      <label>网易天音-歌词<textarea rows={10} readOnly value={result.lyrics} /></label>
    </>}
  </>;
}
