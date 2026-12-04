import { useCallback } from 'react';
import type { PlanCenterHistory, PlanCenterHistoryPage, PlanCenterRunDetail, PlanDashboardPage } from '../shared/plan-center';
import { useStudio, useStudioRequest } from './context';
import { useCenterQuery } from './use-center-query';

export function usePlanCenterData(planId: string | undefined, runId: string, page: number, query: string,
  historyPage: number, legacyOpen: boolean) {
  const request = useStudioRequest();
  const { data } = useStudio();
  const list = useCallback((): Promise<PlanDashboardPage> => request('planCenter.dashboard', { page, query }),
    [request, data.mode, page, query]);
  const loadHistory = useCallback((): Promise<PlanCenterHistoryPage> =>
    request('planCenter.historyPage', { id: planId, page: historyPage }), [request, planId, historyPage, data.mode]);
  const loadLegacy = useCallback((): Promise<PlanCenterHistory['legacyHistory']> =>
    request('planCenter.legacyHistory', { id: planId }), [request, planId, data.mode]);
  const loadRun = useCallback((): Promise<PlanCenterRunDetail> => request('planCenter.runDetail', { runId }), [request, runId, data.mode]);
  const dashboard = useCenterQuery(list, { key: `planCenter.dashboard:${data.mode}:${page}:${query}` });
  const history = useCenterQuery(planId && !runId ? loadHistory : null, {
    key: `planCenter.historyPage:${data.mode}:${planId ?? ''}:${historyPage}`, interval: 4000,
  });
  const legacy = useCenterQuery(planId && !runId && legacyOpen ? loadLegacy : null, {
    key: `planCenter.legacyHistory:${data.mode}:${planId ?? ''}`, interval: 0,
  });
  const run = useCenterQuery(runId ? loadRun : null, { key: `planCenter.runDetail:${data.mode}:${runId}` });
  const refresh = () => Promise.all([dashboard.refresh(), history.refresh(), run.refresh()]);
  return { dashboard, history, legacy, run, refresh };
}
