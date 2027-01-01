import React from "react";
import { defaultDoubaoLyricOptions, type DoubaoLyricOptions, type DoubaoLyricRun } from "../../shared/doubao-lyrics";
import type { DoubaoReviewSettings } from "../../shared/doubao-review-settings";

export function doubaoReviewOptions(settings?: DoubaoReviewSettings) {
  const { maxRounds, targetScore } = settings ?? defaultDoubaoLyricOptions;
  return { maxRounds, targetScore, reviewSettings: { maxRounds, targetScore } };
}

export function DoubaoReviewFields({ value, change }: {
  value: DoubaoLyricOptions; change: (next: DoubaoLyricOptions) => void;
}) {
  const { maxRounds, targetScore } = value.reviewSettings ?? value;
  return <>
    <label>自定义评分<input type="number" min={0} max={100} step={1} required value={Number.isFinite(targetScore) ? targetScore : ""}
      onChange={event => change({ ...value, ...doubaoReviewOptions({ maxRounds, targetScore: event.target.valueAsNumber }) })} /></label>
    <label>循环次数<input type="number" min={1} max={10} step={1} required value={maxRounds || ""}
      onChange={event => change({ ...value, ...doubaoReviewOptions({ maxRounds: Number(event.target.value), targetScore }) })} /></label>
  </>;
}

export function DoubaoConfiguredReviewHistory({ run }: { run: DoubaoLyricRun }) {
  const settings = run.reviewSettings;
  if (!settings) return null;
  const reviews = run.reviews ?? [];
  const reviewing = run.state === "running" && run.phase === "review";
  return <>
    {reviewing && <p role="status">第 {Math.min(run.round + 1, settings.maxRounds)} / {settings.maxRounds} 轮评分 · 目标 {settings.targetScore} 分{run.score !== undefined && ` · 上轮 ${run.score} 分`}</p>}
    {run.phase === "title" && run.targetMet !== undefined && <p>{run.targetMet ? "已达到目标评分" : "已使用最后一次优化稿"} · 目标 {settings.targetScore} 分</p>}
    {reviews.length > 0 && <details>
      <summary>歌词评分记录（{reviews.length} 轮）</summary>
      <ol>{reviews.map(review => <li key={review.round}>
        <strong>第 {review.round} 轮 · {review.score} 分</strong>
        {review.analysis && <p className="platform-text-output">{review.analysis}</p>}
      </li>)}</ol>
    </details>}
  </>;
}
