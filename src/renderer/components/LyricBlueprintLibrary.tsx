import React, { useEffect, useId, useRef, useState } from "react";
import {
  lyricBlueprintImportLimit, lyricBlueprintSourceLimit, lyricBlueprintWindow, normalizeLyricBlueprintSource,
  type LyricBlueprintCount, type LyricBlueprintLibraryView,
} from "../../shared/lyric-blueprints";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudioRequest } from "../context";
import LoadingIndicator from "./LoadingIndicator";

type Operation = "read" | "save" | "sync" | "import";
const browserRequestLimit = 1024 * 1024;
const importMethod = "promptLibrary.blueprints.import";
const statusLabels: Record<Operation, string> = {
  read: "正在读取蓝本歌曲…",
  save: "正在保存蓝本设置…",
  sync: "正在同步榜单…",
  import: "正在导入曲目…",
};
const errorLabels: Record<string, string> = {
  LYRIC_BLUEPRINT_IMPORT_INVALID: "曲目文件格式有误，请核对列顺序、来源链接和编码。",
  LYRIC_BLUEPRINT_IMPORT_TOO_LARGE: "曲目文件过大，请拆分后重新导入。",
  LYRIC_BLUEPRINT_SOURCE_UNSUPPORTED: "请填写网易云音乐公开榜单链接，每行一个。",
  LYRIC_BLUEPRINT_SOURCE_LIMIT: "最多填写 " + lyricBlueprintSourceLimit + " 个榜单链接。",
  LYRIC_BLUEPRINT_SOURCE_REQUIRED: "请先填写网易云榜单链接。",
  LYRIC_BLUEPRINT_SOURCE_HTTP_FAILED: "读取网易云榜单失败，请检查网络后重试。",
  LYRIC_BLUEPRINT_SOURCE_INVALID: "未能识别榜单曲目，请核对链接后重试。",
  LYRIC_BLUEPRINT_CONFIG_CHANGED: "蓝本设置已变更，请重新读取。",
};
const beijingDateTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export default function LyricBlueprintLibrary({ prompt, onClose }: {
  prompt: PromptSummary;
  onClose: () => void;
}) {
  const request = useStudioRequest();
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  const importHelpId = useId();
  const [view, setView] = useState<LyricBlueprintLibraryView>();
  const [count, setCount] = useState<LyricBlueprintCount | null>(null);
  const [sourceText, setSourceText] = useState("");
  const [pending, setPending] = useState<Operation>();
  const [error, setError] = useState("");
  const [reloadRequired, setReloadRequired] = useState(false);
  const [notice, setNotice] = useState("");
  const sources = [...new Set(sourceText.split(/\r?\n/u).map(line => line.trim()).filter(Boolean))];
  const dirty = !!view && (count !== view.count || sources.join("\n") !== view.sources.join("\n"));
  const canClose = !pending || pending === "read";
  const selectable = !pending && !reloadRequired;

  const loadForm = (next: LyricBlueprintLibraryView) => {
    setView(next);
    setCount(next.count);
    setSourceText(next.sources.join("\n"));
    setReloadRequired(false);
  };

  const run = async (operation: Operation, task: () => Promise<void>, fallback: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(operation);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (cause) {
      const code = (cause as { code?: string } | null)?.code ?? (cause instanceof Error ? cause.message : "");
      setError(errorLabels[code] ?? fallback);
      if (code === "LYRIC_BLUEPRINT_CONFIG_CHANGED") setReloadRequired(true);
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  };

  const read = () => run("read", async () => {
    loadForm(await request("promptLibrary.blueprints.read", { id: prompt.id }));
  }, "读取蓝本歌曲失败，请重试。");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    void read();
  }, []);

  const save = async () => {
    const normalized = [...new Set(sources.map(normalizeLyricBlueprintSource))];
    if (normalized.length > lyricBlueprintSourceLimit) throw Error("LYRIC_BLUEPRINT_SOURCE_LIMIT");
    loadForm(await request("promptLibrary.blueprints.save", { id: prompt.id, count, sources: normalized }));
  };

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!dirty || !selectable) return;
    void run("save", async () => {
      await save();
      setNotice("已保存蓝本设置。");
    }, "保存蓝本设置失败，请重试。");
  };

  const sync = () => run("sync", async () => {
    if (dirty) await save();
    const next: LyricBlueprintLibraryView = await request("promptLibrary.blueprints.sync", { id: prompt.id });
    setView(next);
    setNotice(next.failedSources ? next.failedSources + " 个榜单同步失败，可再次同步。" : "已更新榜单曲目。");
  }, "同步榜单失败，请重试。");

  const importList = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void run("import", async () => {
      const browser = window.location.protocol !== "app:";
      if (file.size > (browser ? browserRequestLimit : 3 * lyricBlueprintImportLimit + 3))
        throw Error("LYRIC_BLUEPRINT_IMPORT_TOO_LARGE");
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID"); }
      if (!text.trim()) throw Error("LYRIC_BLUEPRINT_IMPORT_INVALID");
      const input = { id: prompt.id, text };
      if (text.length > lyricBlueprintImportLimit || browser && new TextEncoder().encode(
        JSON.stringify({ channel: "rainfall:call", args: [importMethod, input] }),
      ).length > browserRequestLimit) throw Error("LYRIC_BLUEPRINT_IMPORT_TOO_LARGE");
      setView(await request(importMethod, input));
      setNotice("曲目已导入。");
    }, "导入曲目失败，请核对文件后重试。");
  };

  return <dialog ref={dialog} className="plan-confirm" aria-labelledby={titleId} onClose={onClose}
    onCancel={event => { if (!canClose) event.preventDefault(); }}>
    <div className="section-title">
      <h2 id={titleId}>蓝本歌曲</h2>
      <button type="button" autoFocus disabled={!canClose} onClick={() => dialog.current?.close()}>关闭</button>
    </div>
    <p className="muted">{prompt.name}</p>
    {pending && <p role="status"><LoadingIndicator label={statusLabels[pending]} /></p>}
    {error && <p role="alert" className="notice">{error}</p>}
    {(!view && error || reloadRequired) && <button type="button" disabled={!!pending} onClick={() => void read()}>重新读取</button>}
    {view && <>
      <p className="muted">候选 {view.candidates} 首 · 可选 {view.available} 首 · 最近已用 {view.recent}/{lyricBlueprintWindow} 首</p>
      {view.lastSyncedAt && <p className="muted">上次同步 <time dateTime={view.lastSyncedAt}>
        {beijingDateTime.format(new Date(view.lastSyncedAt))}
      </time></p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={submit}>
        <label>每次选用
          <select value={count ?? "auto"} disabled={!selectable} onChange={event =>
            setCount(event.target.value === "auto" ? null : Number(event.target.value) as LyricBlueprintCount)
          }>
            <option value="auto">按提示词自动{view.count === null && (view.effectiveCount ? " · " + view.effectiveCount + " 首" : " · 不使用蓝本")}</option>
            <option value={0}>不使用蓝本</option>
            <option value={1}>1 首</option>
            <option value={2}>2 首</option>
          </select>
        </label>
        <label>网易云榜单链接
          <textarea rows={4} value={sourceText} placeholder="每行一个公开榜单链接" disabled={!selectable}
            onChange={event => setSourceText(event.target.value)} spellCheck={false} />
        </label>
        <div className="button-row">
          <button type="submit" className="primary" disabled={!selectable || !dirty}>保存设置</button>
          <button type="button" disabled={!selectable || sources.length === 0} onClick={() => void sync()}>
            {dirty ? "保存并同步" : "同步榜单"}
          </button>
        </div>
      </form>
      <label>导入曲目
        <input type="file" accept=".csv,.tsv" aria-describedby={importHelpId} disabled={!selectable} onChange={importList} />
      </label>
      <details id={importHelpId}>
        <summary>导入格式</summary>
        <p>使用 UTF-8 编码的 CSV 或 TSV。按顺序填写歌名、歌手、歌曲链接、来源链接、来源名称、风格笔记。风格笔记可留空。</p>
      </details>
    </>}
  </dialog>;
}
