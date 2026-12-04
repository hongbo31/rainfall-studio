import type { PlanCenterItem, PlanCenterRun } from "../shared/plan-center";
import type { Repository, Row } from "./database";
import { CenterStore } from "./plan-center/storage";

export type PlanWorkScope = { run: PlanCenterRun; item: PlanCenterItem };

export function miguWorkOrigin({ run, item }: PlanWorkScope) {
  const template = run.snapshot.workflowSnapshot?.miguCreation;
  if (!template || run.snapshot.artistId) return;
  if (item.runId !== run.id) throw Error("PLAN_WORK_SCOPE");
  return { runId: run.id, itemId: item.id, accountId: template.accountId, templateId: template.templateId };
}

export function planWorkMatches(work: Row, scope: PlanWorkScope) {
  const origin = miguWorkOrigin(scope);
  if (!origin) return work.artistId === scope.run.snapshot.artistId;
  const recorded = work.miguCreation;
  return work.artistId === null && !!recorded && recorded.runId === origin.runId && recorded.itemId === origin.itemId &&
    recorded.accountId === origin.accountId && recorded.templateId === origin.templateId;
}

export function readMiguWorkScope(repo: Repository, work: Row): PlanWorkScope | undefined {
  if (!work.miguCreation) return;
  const store = new CenterStore(repo);
  const item = store.get("item", work.miguCreation.itemId);
  const run = item && store.get("run", item.runId);
  if (!run || !item || !miguWorkOrigin({ run, item }) || item.workId !== work.id || !planWorkMatches(work, { run, item }))
    throw Error("PLAN_WORK_SCOPE");
  return { run, item };
}
