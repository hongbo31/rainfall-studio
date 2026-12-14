import React from "react";
import type { LyricBlueprintSelection } from "../../shared/lyric-blueprints";
import { useStudio } from "../context";

function safeEvidenceLink(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port) return url.href;
  } catch { /* Old records may have invalid links. */ }
  return null;
}

function EvidenceLink({ href, name, copyLabel }: { href: string; name: string; copyLabel: string }) {
  const { notify } = useStudio();
  const url = safeEvidenceLink(href);
  if (!url) return <span>{name}</span>;
  if (typeof window === "undefined" || location.protocol !== "app:") {
    return <a href={url} target="_blank" rel="noopener noreferrer">{name}</a>;
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      notify("已复制链接");
    } catch {
      notify("无法复制链接，请重试。");
    }
  };
  return <span>{name} <button type="button" className="link-button" onClick={() => void copy()}>{copyLabel}</button></span>;
}

export default function LyricBlueprintResult({ titles, selection }: { titles?: string[]; selection?: LyricBlueprintSelection }) {
  if (titles) return titles.length ? <details>
    <summary>借鉴蓝本 · {titles.length} 首</summary>
    <ul>{titles.map(title => <li key={title}>{title}</li>)}</ul>
  </details> : null;
  if (!selection?.tracks.length) return null;
  const { tracks, requestedCount } = selection;
  return <details>
    <summary>参考蓝本 · {tracks.length}{tracks.length < requestedCount ? "/" + requestedCount : ""} 首</summary>
    <ul>
      {tracks.map(track => <li key={track.trackUrl}>
        <EvidenceLink href={track.trackUrl} name={track.title} copyLabel="复制歌曲链接" />
        {" · "}{track.artist}{" · "}
        <EvidenceLink href={track.sourceUrl} name={track.sourceName} copyLabel="复制来源链接" />
        {track.rank !== undefined && " · 第 " + track.rank + " 名"}{" · "}
        <time dateTime={track.observedOn}>{track.observedOn}</time>
      </li>)}
    </ul>
  </details>;
}
