import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { publicationTaskPlanLimit, type PublicationPlan, type PublicationPlanPage } from "../../shared/publication-tasks";
import { publicationPlatforms, type PlatformTarget } from "../../shared/platform-config";
import { useStudio, useStudioRequest } from "../context";
import { rendererQueryRpcKey } from "../query-scheduler";
import { useCenterQuery } from "../use-center-query";
import LoadingIndicator from "./LoadingIndicator";

const pageSize = 50;

const planTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function planInfo(plan: PublicationPlan) {
  const updatedAt = plan.updatedAt ? Date.parse(plan.updatedAt) : NaN;
  return [plan.artistName, plan.repeatedTitle && Number.isFinite(updatedAt) ? planTime.format(updatedAt) : "",
    plan.repeatedTitle ? plan.id.slice(0, 8) : ""].filter(Boolean).join(" · ");
}

export default function PublicationPlanPicker({ initialPlans, initialIds, onConfirm, onClose }: {
  initialPlans: PublicationPlan[];
  initialIds: string[];
  onConfirm: (ids: string[]) => void;
  onClose: () => void;
}) {
  const { data } = useStudio();
  const call = useStudioRequest();
  const [selection, setSelection] = useState(() => ({
    ids: initialIds,
    plans: new Map(initialPlans.map(plan => [plan.id, plan])),
  }));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<{ query: string; page: number; platform?: PlatformTarget }>({ query: "", page: 1 });
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const heading = useId();
  const term = query.trim();
  const searchPending = term !== filter.query;
  const readPage = useCallback((): Promise<PublicationPlanPage> =>
    call("publicationTasks.plansPage", { ...filter, pageSize }), [call, filter]);
  const pageQuery = useCenterQuery(searchPending ? null : readPage, {
    key: rendererQueryRpcKey(data.mode, "publicationTasks.plansPage", { ...filter, pageSize }),
    interval: 0,
  });
  const { refresh: refreshPage } = pageQuery;
  const page = pageQuery.value;
  const pageCount = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;
  const canPrevious = !!page && page.page > 1;
  const canNext = !!page && page.page < pageCount;
  const results = page?.plans ?? [];
  const visiblePlans = new Map(results.map(plan => [plan.id, plan]));
  const { ids } = selection;
  const loading = searchPending || pageQuery.loading;

  useEffect(() => {
    if (!searchPending) return;
    const timer = setTimeout(() => setFilter(current => ({ ...current, query: term, page: 1 })), 250);
    return () => clearTimeout(timer);
  }, [searchPending, term]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    search.current?.focus();
    return () => { element?.close(); };
  }, []);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    const refreshOnReturn = async () => {
      if (document.visibilityState === "hidden" || refreshing) return;
      refreshing = true;
      try {
        const selected = ids.length ? call("publicationTasks.plansByIds", { ids }, "automatic").then((plans: PublicationPlan[]) => {
          if (!active) return;
          setSelection(current => {
            const saved = new Map(current.plans);
            for (const id of ids) saved.delete(id);
            for (const plan of plans) saved.set(plan.id, plan);
            return { ...current, plans: saved };
          });
        }).catch(() => undefined) : undefined;
        await Promise.all([refreshPage(), selected]);
      } finally {
        refreshing = false;
      }
    };
    document.addEventListener("visibilitychange", refreshOnReturn);
    window.addEventListener("focus", refreshOnReturn);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", refreshOnReturn);
      window.removeEventListener("focus", refreshOnReturn);
    };
  }, [call, ids, refreshPage]);

  const finish = (action: () => void) => {
    dialog.current?.close();
    action();
  };
  const add = (plan: PublicationPlan) => setSelection(current => {
    if (current.ids.includes(plan.id) || current.ids.length >= publicationTaskPlanLimit) return current;
    return { ids: [...current.ids, plan.id], plans: new Map(current.plans).set(plan.id, plan) };
  });
  const remove = (id: string) => setSelection(current => {
    const plans = new Map(current.plans);
    plans.delete(id);
    return { ids: current.ids.filter(item => item !== id), plans };
  });
  const move = (id: string, delta: number) => setSelection(current => {
    const index = current.ids.indexOf(id), target = index + delta;
    if (index < 0 || target < 0 || target >= current.ids.length) return current;
    const next = current.ids.slice();
    [next[index], next[target]] = [next[target], next[index]];
    return { ...current, ids: next };
  });

  return <dialog className="plan-editor publication-plan-picker scroll-panel" ref={dialog} aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); finish(onClose); }}>
    <div className="section-title">
      <h2 id={heading}>选择关联计划</h2>
      <button type="button" onClick={() => finish(onClose)}>关闭</button>
    </div>
    <div className="scroll-panel-body">
    <div className="publication-plan-picker-grid">
      <section aria-label="计划中心的计划" aria-busy={loading}>
        <label>搜索计划<input ref={search} type="search" value={query} onChange={event => setQuery(event.target.value)}
          maxLength={500} placeholder="按计划名称或艺人查找" /></label>
        <label>发布平台<select value={filter.platform ?? ""} onChange={event => {
          const platform = publicationPlatforms.find(option => option.id === event.target.value)?.id;
          setFilter({ query: term, page: 1, ...(platform && { platform }) });
        }}>
          <option value="">全部平台</option>
          {publicationPlatforms.map(platform => <option key={platform.id} value={platform.id}>{platform.label}</option>)}
        </select></label>
        {loading ? <p role="status"><LoadingIndicator label="正在读取计划…" /></p> :
          !!pageQuery.error ? <p className="plan-error" role="alert">读取计划失败。
            <button type="button" onClick={() => void pageQuery.refresh()}>重试</button>
          </p> : results.length ? <ul className="publication-plan-choices">
          {results.map(plan => {
            const checked = ids.includes(plan.id);
            const info = planInfo(plan);
            return <li key={plan.id}>
              <label className="check">
                <input type="checkbox" checked={checked} disabled={!checked && ids.length >= publicationTaskPlanLimit}
                  onChange={event => event.target.checked ? add(plan) : remove(plan.id)} />
                <span>{plan.title}{info && <small>{info}</small>}</span>
              </label>
            </li>;
          })}
        </ul> : <p className="muted">{query || filter.platform ? "没有匹配的计划。" : "计划中心暂无可关联的音乐计划。"}</p>}
        {(!page || pageCount > 1) && <nav className="button-row" aria-label="计划选择分页">
          {page && <span>第 {page.page}/{pageCount} 页</span>}
          <button type="button" aria-disabled={!canPrevious} disabled={!!page && !canPrevious}
            onClick={() => { if (canPrevious) setFilter({ ...filter, page: page.page - 1 }); }}>上一页</button>
          <button type="button" aria-disabled={!canNext} disabled={!!page && !canNext}
            onClick={() => { if (canNext) setFilter({ ...filter, page: page.page + 1 }); }}>下一页</button>
        </nav>}
      </section>
      <section aria-label="执行顺序">
        <h3>执行顺序 <small aria-live="polite">{ids.length}/{publicationTaskPlanLimit}</small></h3>
        {ids.length ? <ol className="publication-plan-order">
          {ids.map((id, index) => {
            const plan = visiblePlans.get(id) ?? selection.plans.get(id);
            const title = plan?.title ?? "不可用计划";
            const info = plan ? planInfo(plan) : id.slice(0, 8);
            return <li key={id}>
              <div className="publication-plan-order-row">
                <span>{title}{info && <small>{info}</small>}</span>
                <div className="publication-plan-order-actions">
                  <button type="button" aria-label={"上移 " + title} disabled={index === 0} onClick={() => move(id, -1)}>上移</button>
                  <button type="button" aria-label={"下移 " + title} disabled={index === ids.length - 1} onClick={() => move(id, 1)}>下移</button>
                  <button type="button" aria-label={"移除 " + title} onClick={() => remove(id)}>移除</button>
                </div>
              </div>
            </li>;
          })}
        </ol> : <p className="muted">尚未选择计划。</p>}
      </section>
    </div>
    <div className="plan-editor-footer">
      <button type="button" onClick={() => finish(onClose)}>取消</button>
      <button className="primary" type="button" onClick={() => finish(() => onConfirm(ids))}>确认关联</button>
    </div>
    </div>
  </dialog>;
}
