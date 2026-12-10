import { useCallback, useState } from 'react';
import { defaultPlanCenterListPreferences, type PlanCenterListPreferences, type PlanDashboardPageRequest } from '../shared/plan-center';
import type { PlanCenterHistory, PlanCenterHistoryPage, PlanCenterRunDetail, PlanDashboardPage } from '../shared/plan-center';
import { useStudio, useStudioRequest } from './context';
import { useCenterQuery } from './use-center-query';

const preferenceWrites = new WeakMap<ReturnType<typeof useStudio>['call'], Promise<void>>();

export function usePlanCenterListPreferences() {
  const request = useStudioRequest();
  const { call, data: { mode }, notify } = useStudio();
  const [edits, setEdits] = useState<{ mode: string; patch: Partial<PlanCenterListPreferences> }>();
  const read = useCallback((): Promise<PlanCenterListPreferences> => {
    const load = () => request('planCenter.listPreferences', {});
    return preferenceWrites.get(call)?.then(load) ?? load();
  }, [call, request]);
  const saved = useCenterQuery(read, { key: 'planCenter.listPreferences:' + mode, interval: 0 });
  const preferences = { ...defaultPlanCenterListPreferences, ...saved.value, ...(edits && edits.mode === mode ? edits.patch : {}) };

  const savePreferences = (patch: Partial<PlanCenterListPreferences>) => {
    setEdits(previous => ({ mode, patch: { ...(previous && previous.mode === mode ? previous.patch : {}), ...patch } }));
    const write = async () => {
      await request('planCenter.saveListPreferences', patch);
    };
    const pending = (preferenceWrites.get(call)?.then(write) ?? write()).catch(() => notify('计划列表设置保存失败'));
    preferenceWrites.set(call, pending);
    void pending.finally(() => {
      if (preferenceWrites.get(call) === pending) preferenceWrites.delete(call);
    });
  };
  return { preferences, preferencesLoading: saved.loading, savePreferences };
}

export function usePlanCenterData(planId: string | undefined, runId: string, listQuery: PlanDashboardPageRequest | null,
  historyPage: number, legacyOpen: boolean) {
  const request = useStudioRequest();
  const { data } = useStudio();
  const { page, query, platform, pageSize } = listQuery ?? {};
  const list = useCallback((): Promise<PlanDashboardPage> => request('planCenter.dashboard',
    { page, query, pageSize, ...(platform ? { platform } : {}) }), [request, data.mode, page, query, platform, pageSize]);
  const revisionProbe = useCallback((): Promise<string> => request('snapshot.revision', {scope:'plan'}, 'automatic'), [request]);
  const loadHistory = useCallback((): Promise<PlanCenterHistoryPage> =>
    request('planCenter.historyPage', { id: planId, page: historyPage }), [request, planId, historyPage, data.mode]);
  const loadLegacy = useCallback((): Promise<PlanCenterHistory['legacyHistory']> =>
    request('planCenter.legacyHistory', { id: planId }), [request, planId, data.mode]);
  const loadRun = useCallback((): Promise<PlanCenterRunDetail> => request('planCenter.runDetail', { runId }), [request, runId, data.mode]);
  const dashboard = useCenterQuery(listQuery ? list : null, {
    key: JSON.stringify(['planCenter.dashboard', data.mode, platform, pageSize, page, query]),
    interval: 1000, revisionProbe,
  });
  const history = useCenterQuery(planId && !runId ? loadHistory : null, {
    key: `planCenter.historyPage:${data.mode}:${planId ?? ''}:${historyPage}`, interval: 4000, revisionProbe,
  });
  const legacy = useCenterQuery(planId && !runId && legacyOpen ? loadLegacy : null, {
    key: `planCenter.legacyHistory:${data.mode}:${planId ?? ''}`, interval: 0,
  });
  const run = useCenterQuery(runId ? loadRun : null, {
    key: `planCenter.runDetail:${data.mode}:${runId}`, interval: 1000,
  });
  const refresh = () => Promise.all([dashboard.refresh(), history.refresh(), run.refresh()]);
  return { dashboard, history, legacy, run, refresh };
}
