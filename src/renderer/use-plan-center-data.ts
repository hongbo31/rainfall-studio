import { useCallback } from 'react';
import type { PlanCenterHistory, PlanCenterRunDetail, PlanDashboardPage } from '../shared/plan-center';
import { useStudio, useStudioRequest } from './context';
import { useCenterQuery } from './use-center-query';

export function usePlanCenterData(planId: string | undefined, runId: string, page: number, query: string) {
  const request = useStudioRequest();
  const { data } = useStudio();
  const list = useCallback((): Promise<PlanDashboardPage> => request('planCenter.dashboard', { page, query }),
    [request, data.mode, page, query]);
  const loadHistory = useCallback((): Promise<PlanCenterHistory> => request('planCenter.history', { id: planId }), [request, planId, data.mode]);
  const loadRun = useCallback((): Promise<PlanCenterRunDetail> => request('planCenter.runDetail', { runId }), [request, runId, data.mode]);
  const dashboard = useCenterQuery(list, { key: `planCenter.dashboard:${data.mode}:${page}:${query}` });
  const history = useCenterQuery(planId ? loadHistory : null, {
    key: `planCenter.history:${data.mode}:${planId ?? ''}`, interval: runId ? 0 : 4000,
  });
  const run = useCenterQuery(runId ? loadRun : null, { key: `planCenter.runDetail:${data.mode}:${runId}` });
  const refresh = () => Promise.all([dashboard.refresh(), history.refresh(), run.refresh()]);
  return { dashboard, history, run, refresh };
}
