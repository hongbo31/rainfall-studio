import { useCallback, useEffect, useState } from 'react';
import { defaultPlanCenterListPreferences, type PlanCenterListPreferences } from '../shared/plan-center';
import type { PlanCenterHistory, PlanCenterHistoryPage, PlanCenterRunDetail, PlanDashboardPageWithPreferences } from '../shared/plan-center';
import { useStudio, useStudioRequest } from './context';
import { useCenterQuery } from './use-center-query';

const preferenceWrites = new WeakMap<ReturnType<typeof useStudio>['call'], Promise<void>>();
const dashboardRevision = (value: PlanDashboardPageWithPreferences) => value.revisionToken;

export function usePlanCenterData(planId: string | undefined, runId: string, page: number, query: string,
  historyPage: number, legacyOpen: boolean) {
  const request = useStudioRequest();
  const { call, data: { mode }, notify } = useStudio();
  const [edits, setEdits] = useState<{ mode: string; patch: Partial<PlanCenterListPreferences> }>();
  const [knownPreferences, setKnownPreferences] = useState<{ mode: string; value: PlanCenterListPreferences }>();
  const { platform, pageSize } = edits && edits.mode === mode ? edits.patch : {};
  const hasEdits = platform !== undefined || pageSize !== undefined;
  const list = useCallback((): Promise<PlanDashboardPageWithPreferences> => {
    const load = () => request('planCenter.dashboard', {
      page, query, useSavedPreferences: true,
      ...(hasEdits && { preferences: {
        ...(platform !== undefined && { platform }),
        ...(pageSize !== undefined && { pageSize }),
      } }),
    });
    // Preserve a pending write when the user returns to this page before it commits.
    return (hasEdits ? undefined : preferenceWrites.get(call))?.then(load) ?? load();
  }, [call, request, mode, page, query, hasEdits, platform, pageSize]);
  const revisionProbe = useCallback((): Promise<string> => request('snapshot.revision', {scope:'plan'}, 'automatic'), [request]);
  const dashboard = useCenterQuery(list, {
    key: JSON.stringify(['planCenter.dashboard', mode, platform, pageSize, page, query]),
    interval: 1000, revisionProbe, revisionOf: dashboardRevision,
  });
  const loadedPreferences = dashboard.value?.preferences;
  useEffect(() => {
    if (loadedPreferences) setKnownPreferences({ mode, value: loadedPreferences });
  }, [mode, loadedPreferences]);
  const preferences = loadedPreferences ?? {
    ...defaultPlanCenterListPreferences,
    ...(knownPreferences && knownPreferences.mode === mode && knownPreferences.value),
    ...(platform !== undefined && { platform }),
    ...(pageSize !== undefined && { pageSize }),
  };
  const preferencesLoading = dashboard.loading && knownPreferences?.mode !== mode;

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
  const loadHistory = useCallback((): Promise<PlanCenterHistoryPage> =>
    request('planCenter.historyPage', { id: planId, page: historyPage }), [request, planId, historyPage, mode]);
  const loadLegacy = useCallback((): Promise<PlanCenterHistory['legacyHistory']> =>
    request('planCenter.legacyHistory', { id: planId }), [request, planId, mode]);
  const loadRun = useCallback((): Promise<PlanCenterRunDetail> => request('planCenter.runDetail', { runId }), [request, runId, mode]);
  const history = useCenterQuery(planId && !runId ? loadHistory : null, {
    key: `planCenter.historyPage:${mode}:${planId ?? ''}:${historyPage}`, interval: 4000, revisionProbe,
  });
  const legacy = useCenterQuery(planId && !runId && legacyOpen ? loadLegacy : null, {
    key: `planCenter.legacyHistory:${mode}:${planId ?? ''}`, interval: 0,
  });
  const run = useCenterQuery(runId ? loadRun : null, {
    key: `planCenter.runDetail:${mode}:${runId}`, interval: 1000,
  });
  const refresh = () => Promise.all([dashboard.refresh(), history.refresh(), run.refresh()]);
  return { dashboard, preferences, preferencesLoading, savePreferences, history, legacy, run, refresh };
}
