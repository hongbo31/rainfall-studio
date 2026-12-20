import React, { useCallback } from "react";
import type { MemberReferralSummary } from "../../shared/membership";
import { useCenterQuery } from "../use-center-query";
import { useMembershipAccount } from "./Membership";

type ReferralResult = { state: "unavailable" } | { state: "ready"; summary: MemberReferralSummary };
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

function ReferralSummary({ accountId }: { accountId: string }) {
  const load = useCallback(async (): Promise<ReferralResult> => {
    const result = await window.rainfall.call("membership.referralSummary");
    if (!result.ok) {
      if (result.error.code === "ROUTE_MISSING") return { state: "unavailable" };
      throw Error(result.error.message);
    }
    return { state: "ready", summary: result.value as MemberReferralSummary };
  }, []);
  const query = useCenterQuery(load, { key: `membership.referralSummary:${accountId}`, interval: 0 });
  const summary = !query.error && query.value?.state === "ready" ? query.value.summary : undefined;
  if (!summary) return <div className="panel">
    {query.error
      ? <div className="row"><span role="status">暂无法读取推荐数据</span><button onClick={() => void query.refresh()}>重试</button></div>
      : <p role="status">{query.value?.state === "unavailable" ? "推荐暂未开放" : "正在读取推荐数据…"}</p>}
  </div>;

  return <>
    <dl className="overview-referral-stats">
      <div><dt>我的邀请码</dt><dd><code>{summary.inviteCode ?? "未分配"}</code></dd></div>
      <div><dt>直属推荐</dt><dd>{summary.direct}<small> 人</small></dd></div>
      <div><dt>团队人数</dt><dd>{summary.downstream}<small> 人</small></dd></div>
    </dl>
    <details className="panel overview-referral-details">
      <summary>查看推荐</summary>
      <p>推荐人邀请码 <strong>{summary.isRoot ? "根账号" : summary.inviterCode ?? "未分配"}</strong></p>
      <p>团队人数包含直属推荐，按后台当前归属统计。</p>
      <div className="row">
        <small>统计时间 <time dateTime={summary.asOf}>{dateTime.format(new Date(summary.asOf))}</time></small>
        <button onClick={() => void query.refresh()}>刷新推荐</button>
      </div>
    </details>
  </>;
}

export default function OverviewReferrals() {
  const account = useMembershipAccount();
  return <section className="overview-referrals" aria-labelledby="overview-referrals-title">
    <h2 id="overview-referrals-title">我的推荐</h2>
    {account
      ? <ReferralSummary key={account.id} accountId={account.id} />
      : <div className="panel"><p role="status">推荐暂未开放</p></div>}
  </section>;
}
