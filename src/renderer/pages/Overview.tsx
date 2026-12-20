import HelpNote from "../components/HelpNote";
import OverviewReferrals from "../components/OverviewReferrals";
import React, { useCallback, useState } from "react";
import { useStudio, PageHead, WorkCard, Badge, label } from "../context";
import { accountSupportsTarget, type PlatformAccount } from "../../shared/platform-accounts";
import { platformTargets } from "../../shared/platform-config";
import { useCenterQuery } from "../use-center-query";
import { useWorksByIds } from "../use-works";
import { useSeriesPage, type SeriesItem } from "../use-series";
import "../overview.css";

function SeriesWorkTitles({ workIds }: { workIds: string[] }) {
  const query = useWorksByIds(workIds ?? []);
  const names = new Map<string, string>((query.value ?? []).map((work: { id: string; title: string }) => [work.id, work.title]));
  return <p>{query.loading ? "正在读取作品…" : query.error
    ? <><span role="alert">读取作品失败</span> <button type="button" onClick={() => void query.refresh()}>重试</button></>
    : workIds.map(id => names.get(id)).filter(Boolean).join(" → ")}</p>;
}

function SeriesRow({ item }: { item: SeriesItem }) {
  const [open, setOpen] = useState(false);
  return <details className="row" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><b>{item.title}</b> <Badge>{item.workIds.length} 首</Badge></summary>
    {open && <div>{item.story && <small>{item.story}</small>}<SeriesWorkTitles workIds={item.workIds} /></div>}
  </details>;
}
export default function Overview() {
  const { data, go, call, selected } = useStudio();
  const [seriesTitle, setSeriesTitle] = useState("");
  const [seriesStory, setSeriesStory] = useState("");
  const [savingSeries, setSavingSeries] = useState(false);
  const [seriesError, setSeriesError] = useState("");
  const [managingSeries, setManagingSeries] = useState(false);
  const loadWorkSummary = useCallback(() => call("works.summary", {}, { refreshSnapshot: false }), [call]);
  const summaryQuery = useCenterQuery(loadWorkSummary, {
    key: `works.summary:${data.mode}:${data.revisionToken ?? ""}`, interval: 0,
  });
  const seriesQuery = useSeriesPage();
  const series = seriesQuery.items;
  const loadExceptionSummary = useCallback(() => call("exceptions.summary", {}, { refreshSnapshot: false }), [call]);
  const exceptionsQuery = useCenterQuery(loadExceptionSummary, {
    key: `exceptions.summary:${data.mode}:${data.revisionToken ?? ""}`, interval: 0,
  });
  const exceptions = exceptionsQuery.value ?? { total: 0, recent: [] };
  const summary = summaryQuery.value ?? { total: 0, audioA: 0, recent: [] };
  const selectedWorksQuery = useWorksByIds(selected ?? []);
  const workTitles = new Map<string, string>((selectedWorksQuery.value ?? [])
    .map((work: { id: string; title: string }) => [work.id, work.title]));
  const recentWorks = [...summary.recent].reverse();
  const selectedSeriesWorkIds = (selected ?? []).filter(id => workTitles.has(id));
  const saveSeries = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingSeries || !seriesTitle.trim()) return;
    setSavingSeries(true);
    setSeriesError("");
    try {
      await call("series.save", { title: seriesTitle.trim(), story: seriesStory, workIds: selectedSeriesWorkIds }, { refreshSnapshot: true });
      setSeriesTitle("");
      setSeriesStory("");
    } catch (error) {
      setSeriesError(error instanceof Error ? error.message : "无法保存系列");
    } finally {
      setSavingSeries(false);
    }
  };
  const r = data.resources;
  const needsPublicationAccount =
    data.mode === "production" &&
    !(data.accounts ?? []).some((account: PlatformAccount) =>
      platformTargets.some((target) => accountSupportsTarget(account.provider, target)),
    );
  const createButtonClass = needsPublicationAccount ? undefined : "primary";
  return (
    <>
      <PageHead
        title="总览"
        action={
          <div className="button-row">
            {needsPublicationAccount && (
              <button className="primary" onClick={() => go("platform-accounts")}>绑定平台账号</button>
            )}
            <button className={createButtonClass} onClick={() => go("chat")}>
              {summary.total ? "聊聊新想法" : "创建第一首作品"}
            </button>
            {summary.total > 0 && (
              <button onClick={() => go("chat")}>整理已有作品</button>
            )}
          </div>
        }
      />
      <OverviewReferrals />
      <section className="overview-creation-data" aria-labelledby="overview-creation-data-title">
        <h2 id="overview-creation-data-title">创作数据</h2>
        <div className="stats">
          <div>
            <small>本地作品</small>
            <strong>
              {summary.total}
              <em>首</em>
            </strong>
            <span>
              {summary.audioA} 首已有音频
              <HelpNote label="本地音频保留期">计划生成音频在作品库内保留 7 天。</HelpNote>
            </span>
          </div>
          <div>
            <small>成品目标进度</small>
            <strong>
              {r.finished}
              <em>首成品</em>
            </strong>
            <HelpNote label="成品计数">版本和平台数量不重复计数。</HelpNote>
          </div>
          <div>
            <small>生成预算 · 本地上限</small>
            <strong>¥ {(r.cost.available / 100).toFixed(0)}</strong>
            <span>
              预占 ¥ {(r.cost.reserved / 100).toFixed(2)} · 平台余额未知
            </span>
          </div>
          <div>
            <small>今日候选预算</small>
            <strong>
              {r.candidate.available}
              <em>个可用</em>
            </strong>
            <span>
              已用 {r.candidate.spent} · 预占 {r.candidate.reserved}
            </span>
          </div>
        </div>
      </section>
      <section className="series">
        <div>
          <h2>{series[0]?.title || "系列与专辑"}</h2>
          {series[0]?.story && <p>{series[0].story}</p>}
        </div>
        <div className="series-art">雨</div>
      </section>
      <details className="panel" onToggle={event => setManagingSeries(event.currentTarget.open)}>
        <summary>管理系列</summary>
        {managingSeries && <>
          {series.map(item => <SeriesRow item={item} key={item.id} />)}
          {seriesQuery.loading && <p>正在读取系列…</p>}
          {seriesQuery.error && <p role="alert">读取系列失败 <button type="button" onClick={() => void seriesQuery.refresh()}>重试</button></p>}
          {seriesQuery.loadMoreError && <p role="alert">加载更多系列失败 <button type="button" onClick={() => void seriesQuery.loadMore()}>重试</button></p>}
          {seriesQuery.hasMore && <button type="button" disabled={seriesQuery.loadingMore}
            onClick={() => void seriesQuery.loadMore()}>{seriesQuery.loadingMore ? "正在加载…" : "加载更多系列"}</button>}
        </>}
        <form onSubmit={event => void saveSeries(event)}>
          <div className="form-grid">
            <label>新系列 / 专辑名<input value={seriesTitle} required onChange={event => setSeriesTitle(event.target.value)} /></label>
            <label>故事线<input value={seriesStory} onChange={event => setSeriesStory(event.target.value)} /></label>
          </div>
          <div className="button-row">
            <button type="button" onClick={() => go("chat")}>选择作品</button>
            <span>{selectedSeriesWorkIds.length ? selectedSeriesWorkIds.map(id => workTitles.get(id)).join(" → ") : "已选 0 首"}</span>
            <button type="submit" disabled={savingSeries || !seriesTitle.trim()}>按当前选择顺序建立系列</button>
          </div>
          {seriesError && <p role="alert">{seriesError}</p>}
        </form>
      </details>
      <div className="section-title">
        <h2>最近作品</h2>
        <button onClick={() => go("chat")}>查看全部 →</button>
      </div>
      {recentWorks.length ? (
        <div className="work-grid">
          {recentWorks.map((w: any) => (
            <WorkCard key={w.id} work={w} />
          ))}
        </div>
      ) : (
        <div className="panel empty">暂无作品。</div>
      )}
      <div className="split section-gap">
        <div className="panel">
          <h2>{"计划中心"}</h2>
          <button onClick={() => go("plans")}>{"管理计划与执行历史"}</button>
        </div>
        <div className="panel">
          <h2>
            待处理与异常 <Badge>{exceptions.total}</Badge>
          </h2>
          {exceptions.recent.map((e: any) => (
            <div key={e.id} className="row">
              <div>
                {label(e.code)}
                <small>
                  远端结果：
                  {e.remoteOutcome === "unknown" ? "未知" : "未进行真实投稿"}
                </small>
              </div>
            </div>
          ))}
          {!exceptions.total && <p>目前没有待处理异常。</p>}
          <button onClick={() => go("publish")}>查看任务中心 →</button>
        </div>
      </div>
      <div className="capability-strip">
        <span>
          音乐生成 <Badge>官方生成后导入</Badge>
        </span>
        <span>
          AI 封面 <Badge>Codex 协作 / 本地导入</Badge>
        </span>
        <span>
          发布 <Badge>材料准备 / 模拟演练</Badge>
        </span>
        <span>
          统计 <Badge>CSV 导入</Badge>
        </span>
      </div>
    </>
  );
}
