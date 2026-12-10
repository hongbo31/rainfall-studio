import React from "react";
import { defaultDoubaoLyricOptions, type DoubaoLyricOptions, type DoubaoLyricRun } from "../../shared/doubao-lyrics";
import type { DoubaoReviewSettings } from "../../shared/doubao-review-settings";

export function doubaoReviewOptions(settings?: DoubaoReviewSettings) {
  if (settings) return { ...settings, reviewSettings: settings };
  return { maxRounds: defaultDoubaoLyricOptions.maxRounds, targetScore: defaultDoubaoLyricOptions.targetScore };
}

export function DoubaoOptionalReviewFields({ value, change }: {
  value: DoubaoLyricOptions; change: (next: DoubaoLyricOptions) => void;
}) {
  const settings = value.reviewSettings;
  return <>
    <label className="check">
      <input type="checkbox" checked={!!settings} onChange={event => {
        const next = event.target.checked ? { maxRounds: 3, targetScore: 90 } : undefined;
        change({ accountId: value.accountId, mode: value.mode, ...doubaoReviewOptions(next) });
      }}/>
      自定义评审轮数和目标分
    </label>
    {settings && <>
      <label>循环次数（最多评审轮数）<input type="number" min={1} max={10} step={1} required value={settings.maxRounds || ""}
        onChange={event => change({ ...value, ...doubaoReviewOptions({ ...settings, maxRounds: Number(event.target.value) }) })} /></label>
      <label>目标评分<input type="number" min={1} max={100} step={1} required value={settings.targetScore || ""}
        onChange={event => change({ ...value, ...doubaoReviewOptions({ ...settings, targetScore: Number(event.target.value) }) })} /></label>
    </>}
  </>;
}

export function DoubaoConfiguredReviewHistory({ run }: { run: DoubaoLyricRun }) {
  const settings = run.reviewSettings;
  if (!settings) return null;
  const reviews = run.reviews ?? [];
  const reviewing = run.state === "running" && run.phase === "review";
  return <>
    {reviewing && <p role="status">第 {Math.min(run.round + 1, settings.maxRounds)} / {settings.maxRounds} 轮评审 · 目标 {settings.targetScore} 分{run.score !== undefined && ` · 上轮 ${run.score} 分`}</p>}
    {run.phase === "title" && run.targetMet !== undefined && <p>{run.targetMet ? "已达到目标评分" : "已达到评审轮数上限"} · 目标 {settings.targetScore} 分</p>}
    {reviews.length > 0 && <details>
      <summary>歌词评审记录（{reviews.length} 轮）</summary>
      <ol>{reviews.map(review => <li key={review.round}>
        <strong>第 {review.round} 轮 · {review.score} 分</strong>
        {review.analysis && <p className="platform-text-output">{review.analysis}</p>}
      </li>)}</ol>
    </details>}
  </>;
}
