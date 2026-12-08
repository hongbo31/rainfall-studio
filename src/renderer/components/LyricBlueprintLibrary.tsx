import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { lyricBlueprintWindow, type LyricBlueprintCount, type LyricBlueprintLibraryView } from "../../shared/lyric-blueprints";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudioRequest } from "../context";
import LoadingIndicator from "./LoadingIndicator";

export default function LyricBlueprintLibrary({ prompt, onClose }: { prompt: PromptSummary; onClose: () => void }) {
  const request = useStudioRequest();
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  const [view, setView] = useState<LyricBlueprintLibraryView>();
  const [count, setCount] = useState<LyricBlueprintCount | null>(null);
  const [pending, setPending] = useState<"read" | "save">();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [showTitles, setShowTitles] = useState(false);

  const read = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending("read");
    setError("");
    setSaved(false);
    try {
      const next: LyricBlueprintLibraryView = await request("promptLibrary.blueprints.read", { id: prompt.id });
      setView(next);
      setCount(next.count);
    } catch { setError("读取蓝本记录失败，请重试。"); }
    finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }, [prompt.id, request]);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    void read();
  }, [read]);

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlight.current || !view || view.count === count) return;
    inFlight.current = true;
    setPending("save");
    setError("");
    setSaved(false);
    try {
      const next: LyricBlueprintLibraryView = await request("promptLibrary.blueprints.save", { id: prompt.id, count });
      setView(next);
      setCount(next.count);
      setSaved(true);
    } catch { setError("保存蓝本设置失败，请重试。"); }
    finally {
      inFlight.current = false;
      setPending(undefined);
    }
  };

  const automatic = view?.count === null && view.effectiveCount !== null ? ` · ${view.effectiveCount} 首` : "";
  return <dialog ref={dialog} className="plan-confirm" aria-labelledby={titleId} onClose={onClose}
    onCancel={event => { if (pending === "save") event.preventDefault(); }}>
    <div className="section-title">
      <h2 id={titleId}>蓝本歌曲</h2>
      <button type="button" autoFocus disabled={pending === "save"} onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <p className="muted">{prompt.name}</p>
    {pending && <p role="status"><LoadingIndicator label={pending === "read" ? "正在读取蓝本记录…" : "正在保存蓝本设置…"} /></p>}
    {error && <p role="alert" className="notice">{error}</p>}
    {!view && error && <button type="button" disabled={!!pending} onClick={() => void read()}>重新读取</button>}
    {view && <>
      <form onSubmit={save}>
        <label>每次借鉴
          <select value={count ?? "auto"} disabled={!!pending} onChange={event => {
            setCount(event.target.value === "auto" ? null : Number(event.target.value) as LyricBlueprintCount);
            setSaved(false);
          }}>
            <option value="auto">按提示词引擎判断{automatic}</option>
            <option value={0}>不使用蓝本</option>
            <option value={1}>1 首</option>
            <option value={2}>2 首</option>
          </select>
        </label>
        <div className="button-row">
          <button type="submit" className="primary" disabled={!!pending || view.count === count}>保存设置</button>
          {saved && <span role="status">已保存</span>}
        </div>
      </form>
      <details onToggle={event => setShowTitles(event.currentTarget.open)}>
        <summary>近期借鉴 · {view.recent}/{lyricBlueprintWindow} 首</summary>
        {showTitles && (view.recentTitles.length
          ? <ul>{view.recentTitles.slice().reverse().map(title => <li key={title}>{title}</li>)}</ul>
          : <p className="muted">暂无借鉴记录。</p>)}
      </details>
    </>}
  </dialog>;
}
