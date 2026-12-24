import React, { useCallback, useId, useState } from "react";
import { lyricStylePageSize, type LyricStyleList, type LyricStyleReference } from "../../shared/lyric-styles";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

export function LyricStylePicker({ onApply, disabled }: { onApply: (text: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>从风格模块选择</summary>
    {open && <LyricStyleLibrary disabled={disabled} onApply={text => { onApply(text); setOpen(false); }} />}
  </details>;
}

export default function LyricStyleLibrary({ onApply, disabled }: { onApply?: (text: string) => void; disabled?: boolean }) {
  const request = useStudioRequest();
  const key = useId();
  const [genre, setGenre] = useState("");
  const [age, setAge] = useState("");
  const [emotion, setEmotion] = useState("");
  const [query, setQuery] = useState("");
  const [instrumental, setInstrumental] = useState(!onApply);
  const [category, setCategory] = useState("");
  const directories = !onApply && !category;
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const load = useCallback((): Promise<LyricStyleList> => request("lyricStyles.list", {
    genre, age, emotion, query, page, includeInstrumental: instrumental, directories, category: category || undefined,
  }), [request, genre, age, emotion, query, page, instrumental, directories, category]);
  const loadDetail = useCallback((): Promise<LyricStyleReference[]> => request("lyricStyles.read", { ids: selected }), [request, selected]);
  const list = useCenterQuery(load, { key: `lyric-style-library:${key}:${category}`, interval: 0 });
  const detail = useCenterQuery(selected.length ? loadDetail : null, { interval: 0 });
  const rows = list.value;
  const rules = [...new Set(detail.value?.flatMap(row => row.rules) ?? [])];
  const navigate = (name: string) => {
    setCategory(name);
    setQuery("");
    setSelected([]);
    setPage(1);
  };

  return <div className="lyric-style-library">
    {category && <nav className="style-directory-path" aria-label="风格目录位置">
      <button className="link-button" type="button" onClick={() => navigate("")}>全部风格目录</button>
      <span aria-hidden="true">/</span><strong>{category}</strong>
    </nav>}
    {!!list.error && <p role="alert">读取风格失败。 <button type="button" onClick={() => void list.refresh()}>重试</button></p>}
    {list.loading && !rows && <small role="status">正在读取风格…</small>}
    {rows?.count === 0 && <small>暂无可用风格。</small>}
    {!!rows?.count && <>
      <div className="button-row">
        {!category && <>
          <label>曲风<select value={genre} onChange={event => { setGenre(event.target.value); setEmotion(""); setPage(1); }}>
            <option value="">全部</option>{rows.genres.map(item => <option key={item}>{item}</option>)}
          </select></label>
          <label>年龄标签<select value={age} onChange={event => { setAge(event.target.value); setEmotion(""); setPage(1); }}>
            <option value="">全部</option>{rows.ages.map(item => <option key={item}>{item}</option>)}
          </select></label>
          <label>核心情绪<select value={emotion} onChange={event => { setEmotion(event.target.value); setPage(1); }}>
            <option value="">全部</option>{rows.emotions.map(item => <option key={item}>{item}</option>)}
          </select></label>
        </>}
        <label>{onApply ? "参考歌名或歌手" : category ? "搜索子目录" : "搜索风格目录或参考"}
          <input type="search" value={query} maxLength={120} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
      </div>
      {!category && <label className="check"><input type="checkbox" checked={instrumental} onChange={event => {
        setInstrumental(event.target.checked); setGenre(""); setAge(""); setEmotion(""); setPage(1);
      }} />显示纯音乐</label>}
      {directories ? <div className="style-directory-grid" role="group" aria-label="风格目录">
        {!rows.directories?.length && <small>没有匹配的目录。</small>}
        {rows.directories?.map(folder => <button key={folder.name} type="button" onClick={() => navigate(folder.name)}>
          <span className="style-folder-icon" aria-hidden="true" />
          <span>{folder.name}</span><small>{folder.count} 组</small>
        </button>)}
      </div> : category ? <div className="style-directory-grid" role="group" aria-label="参考子目录">
        {!rows.rows.length && <small>没有匹配的子目录。</small>}
        {rows.rows.map(row => <button key={row.id} type="button" aria-pressed={selected.includes(row.id)}
          onClick={() => setSelected(selected.includes(row.id) ? [] : [row.id])}>
          <span className="style-folder-icon" aria-hidden="true" />
          <span>{row.folder ?? row.title}</span>
        </button>)}
      </div> : <fieldset disabled={disabled}>
        <legend>选择参考（最多 2 首）</legend>
        {rows.rows.length === 0 && <small>没有匹配的参考。</small>}
        {rows.rows.map(row => <label key={row.id} className="check">
          <input type="checkbox" checked={selected.includes(row.id)} disabled={selected.length >= 2 && !selected.includes(row.id)}
            onChange={event => setSelected(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          {row.title} · {row.category}{row.singer && ` · ${row.singer}`}{row.emotion && ` · ${row.emotion}`}
        </label>)}
      </fieldset>}
      {!directories && (!category || rows.total > lyricStylePageSize) && <div className="button-row">
        <button type="button" disabled={rows.page <= 1} onClick={() => setPage(rows.page - 1)}>上一页</button>
        <small>{rows.page} / {Math.max(1, Math.ceil(rows.total / lyricStylePageSize))} 页 · {rows.total} 条</small>
        <button type="button" disabled={rows.page * lyricStylePageSize >= rows.total} onClick={() => setPage(rows.page + 1)}>下一页</button>
        {onApply && !!selected.length && <button type="button" onClick={() => setSelected([])}>清空已选（{selected.length}）</button>}
      </div>}
    </>}
    {!!detail.error && <p role="alert">参考读取失败。 <button type="button" onClick={() => void detail.refresh()}>重试</button></p>}
    {detail.value?.map(row => <div key={row.id}>
      <strong>{category ? row.folder ?? row.title : row.title}</strong>{!row.builtIn && !row.emotion && !row.singer && <small> · 汇总待核对</small>}
      <label>作词规则<textarea rows={4} value={row.rules.join("\n")} readOnly /></label>
      <details><summary>风格描述词</summary><textarea readOnly rows={4} aria-label="风格描述词" value={row.description ?? row.music} /></details>
      {row.analysis && <details><summary>歌词分析</summary><textarea readOnly rows={8} aria-label="歌词分析" value={row.analysis} /></details>}
    </div>)}
    {onApply && <button type="button" disabled={disabled || !rules.length} onClick={() => onApply(rules.join("\n"))}>填入作词规则</button>}
  </div>;
}
