import React, { useCallback, useId, useState } from "react";
import { lyricStyleChunkSize, lyricStylePageSize, lyricStyleZipLimit, type LyricStyleList, type LyricStyleReference } from "../../shared/lyric-styles";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const importErrors: Record<string, string> = {
  LYRIC_STYLE_EMPTY: "ZIP 中没有找到成对的歌词分析和风格描述。",
  LYRIC_STYLE_LIMIT: "压缩包资料超过导入限制。",
  LYRIC_STYLE_INVALID: "ZIP 无法读取或内容损坏。",
};

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function LyricStylePicker({ onApply, disabled }: { onApply: (text: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>从风格模块选择</summary>
    {open && <LyricStyleLibrary disabled={disabled} onApply={text => { onApply(text); setOpen(false); }} />}
  </details>;
}

export default function LyricStyleLibrary({ onApply, disabled }: { onApply?: (text: string) => void; disabled?: boolean }) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const key = useId();
  const [genre, setGenre] = useState("");
  const [age, setAge] = useState("");
  const [emotion, setEmotion] = useState("");
  const [query, setQuery] = useState("");
  const [instrumental, setInstrumental] = useState(false);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const load = useCallback((): Promise<LyricStyleList> => request("lyricStyles.list", {
    genre, age, emotion, query, page, includeInstrumental: instrumental,
  }), [request, genre, age, emotion, query, page, instrumental]);
  const loadDetail = useCallback((): Promise<LyricStyleReference[]> => request("lyricStyles.read", { ids: selected }), [request, selected]);
  const list = useCenterQuery(load, { key: `lyric-style-library:${key}`, interval: 0 });
  const detail = useCenterQuery(selected.length ? loadDetail : null, { interval: 0 });
  const rows = list.value;
  const rules = [...new Set(detail.value?.flatMap(row => row.rules) ?? [])];

  const importZip = async (file: File) => {
    setError(""); setNotice("");
    if (!file.size || file.size > lyricStyleZipLimit) { setError("请选择不超过 24 MiB 的 ZIP。"); return; }
    const uploadId = crypto.randomUUID(), total = Math.ceil(file.size / lyricStyleChunkSize);
    setProgress("正在读取 ZIP…");
    try {
      let count: number | undefined;
      for (let index = 0; index < total; index++) {
        const part = file.slice(index * lyricStyleChunkSize, (index + 1) * lyricStyleChunkSize);
        const result = await request("lyricStyles.uploadChunk", { uploadId, index, total, base64: await base64(part) });
        count = result.count;
        setProgress(`正在导入 ${index + 1}/${total}…`);
      }
      setNotice(`已导入 ${count ?? 0} 条参考`);
      await list.refresh();
    } catch (cause) {
      const code = (cause as { code?: string } | undefined)?.code ?? (cause instanceof Error ? cause.message : "");
      setError(importErrors[code] ?? "导入失败，请重新选择 ZIP。");
    } finally { setProgress(""); }
  };

  return <div className="lyric-style-library">
    {!onApply && data.mode === "production" && <label>导入作词风格 ZIP<input type="file" accept=".zip,application/zip"
      disabled={!!progress} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void importZip(file);
      }} /></label>}
    {(progress || notice) && <small role="status">{progress || notice}</small>}
    {error && <p role="alert">{error}</p>}
    {!!list.error && <p role="alert">读取风格失败。 <button type="button" onClick={() => void list.refresh()}>重试</button></p>}
    {list.loading && !rows && <small role="status">正在读取风格…</small>}
    {rows?.count === 0 && <small>请先在配置中心的「提示词管理 → 风格模块」导入 ZIP。</small>}
    {!!rows?.count && <>
      <div className="button-row">
        <label>曲风<select value={genre} onChange={event => { setGenre(event.target.value); setEmotion(""); setPage(1); }}>
          <option value="">全部</option>{rows.genres.map(item => <option key={item}>{item}</option>)}
        </select></label>
        <label>年龄标签<select value={age} onChange={event => { setAge(event.target.value); setEmotion(""); setPage(1); }}>
          <option value="">全部</option>{rows.ages.map(item => <option key={item}>{item}</option>)}
        </select></label>
        <label>核心情绪<select value={emotion} onChange={event => { setEmotion(event.target.value); setPage(1); }}>
          <option value="">全部</option>{rows.emotions.map(item => <option key={item}>{item}</option>)}
        </select></label>
        <label>参考歌名或歌手<input type="search" value={query} maxLength={120} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={instrumental} onChange={event => {
        setInstrumental(event.target.checked); setGenre(""); setAge(""); setEmotion(""); setPage(1);
      }} />显示纯音乐</label>
      <fieldset disabled={disabled}>
        <legend>选择参考（最多 2 首）</legend>
        {rows.rows.length === 0 && <small>没有匹配的参考。</small>}
        {rows.rows.map(row => <label key={row.id} className="check">
          <input type="checkbox" checked={selected.includes(row.id)} disabled={selected.length >= 2 && !selected.includes(row.id)}
            onChange={event => setSelected(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          {row.title} · {row.category}{row.singer && ` · ${row.singer}`}{row.emotion && ` · ${row.emotion}`}
        </label>)}
      </fieldset>
      <div className="button-row">
        <button type="button" disabled={rows.page <= 1} onClick={() => setPage(rows.page - 1)}>上一页</button>
        <small>{rows.page} / {Math.max(1, Math.ceil(rows.total / lyricStylePageSize))} 页 · {rows.total} 条</small>
        <button type="button" disabled={rows.page * lyricStylePageSize >= rows.total} onClick={() => setPage(rows.page + 1)}>下一页</button>
        {!!selected.length && <button type="button" onClick={() => setSelected([])}>清空已选（{selected.length}）</button>}
      </div>
    </>}
    {!!detail.error && <p role="alert">参考读取失败。 <button type="button" onClick={() => void detail.refresh()}>重试</button></p>}
    {detail.value?.map(row => <div key={row.id}>
      <strong>{row.title}</strong>{!row.emotion && !row.singer && <small> · 汇总待核对</small>}
      <label>作词规则<textarea rows={4} value={row.rules.join("\n")} readOnly /></label>
      <details><summary>音乐描述</summary><p>{row.music}</p></details>
    </div>)}
    {onApply && <button type="button" disabled={disabled || !rules.length} onClick={() => onApply(rules.join("\n"))}>填入作词规则</button>}
  </div>;
}
