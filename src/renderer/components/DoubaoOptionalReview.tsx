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
    <label>自定义评分<input type="text" inputMode="numeric" required pattern="[0-9]+" placeholder="0～100" value={Number.isFinite(targetScore) ? targetScore : ""}
      onChange={event => {
        const score = /^\d+$/u.test(event.target.value) ? Number(event.target.value) : NaN;
        change({ ...value, ...doubaoReviewOptions({ maxRounds, targetScore: score }) });
      }} /></label>
    <label>循环次数<input type="text" inputMode="numeric" required pattern="[0-9]+" placeholder="1～10" value={Number.isFinite(maxRounds) ? maxRounds : ""}
      onChange={event => {
        const rounds = /^\d+$/u.test(event.target.value) ? Number(event.target.value) : NaN;
        change({ ...value, ...doubaoReviewOptions({ maxRounds: rounds, targetScore }) });
      }} /></label>
    {(!Number.isInteger(targetScore) || targetScore < 0 || targetScore > 100) && <p role="alert">自定义评分请输入 0～100 的整数</p>}
    {(!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 10) && <p role="alert">循环次数请输入 1～10 的整数</p>}
  </>;
}

export function DoubaoConfiguredReviewHistory({ run }: { run: DoubaoLyricRun }) {
  const settings = run.reviewSettings;
  if (!settings) return null;
  const reviews = run.reviews ?? [];
  const reviewing = run.state === "running" && run.phase === "review";
  const selected = reviews.find(review => review.round === run.selectedRound);
  return <>
    {reviewing && <p role="status">{run.round === 0 ? "原稿评分" : "第 " + run.round + " / " + settings.maxRounds + " 次优化后评分"} · 目标 {settings.targetScore} 分{run.score !== undefined && ` · 上轮 ${run.score} 分`}</p>}
    {run.phase === "title" && run.targetMet !== undefined && <p>
      {run.targetMet ? "已达到目标评分" : selected
        ? `未达标，已采用第 ${selected.round} 轮最高分稿（${selected.score} 分）`
        : "已使用最后一次优化稿"} · 目标 {settings.targetScore} 分
    </p>}
    {reviews.length > 0 && <details>
      <summary>歌词评分记录（{reviews.length} 轮）</summary>
      <ol>{reviews.map(review => <li key={review.round}>
        <strong>第 {review.round} 轮 · {review.score} 分</strong>
        {review.analysis && <p className="platform-text-output">{review.analysis}</p>}
      </li>)}</ol>
    </details>}
  </>;
}
