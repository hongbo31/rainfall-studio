import { z } from "zod";
import { miguBatchLimit } from "../shared/migu";
import { MiguPlanPublicationResultSchema, type PlanCenterRun } from "../shared/plan-center";
import { localPublicationPlatform } from "../shared/plan-workflow-graph";
import { CenterStore, canonical } from "./plan-center/storage";
import type { Studio } from "./studio";
import { miguGeneratedArchive } from "./download-archive";

const runScope = z.strictObject({ runId: z.uuid() });
const runUpdate = MiguPlanPublicationResultSchema.extend({
  ...runScope.shape,
  state: z.enum(["running", "waiting", "blocked", "completed", "failed", "stopped"]),
  reason: z.string().regex(/^[A-Z][A-Z0-9_]{1,119}$/u).optional(),
}).refine(({ publishedCount = 0, failedCount = 0 }) => publishedCount + failedCount <= miguBatchLimit);

function miguPublicationScope(run?: PlanCenterRun) {
  const workflow = run?.snapshot.workflow;
  if (!run?.snapshot.authorization.publish || !workflow?.graph?.nodes.includes("publish:migu")) return;
  const target = workflow.publications?.find(row => row.platform === "migu");
  if (target?.platform === "migu" && target.miguTemplateId) {
    return { id: run.id, accountId: target.accountId, templateId: target.miguTemplateId,
      ...(target.miguUploadDirectory && { directory: target.miguUploadDirectory }),
      ...(target.miguBatchLimit !== undefined && { batchLimit: target.miguBatchLimit }) };
  }
}

function linkedRun(run: PlanCenterRun) {
  return localPublicationPlatform(run.snapshot.workflow?.graph) !== "migu";
}

function readyItems(store: CenterStore, run: PlanCenterRun) {
  const scope = { field: "runId" as const, values: [run.id] };
  const items = store.all("item", scope).sort((a, b) => a.ordinal - b.ordinal);
  const archived = new Set(store.all("stage", scope).filter(stage => stage.stage === "materials" && stage.state === "succeeded")
    .map(stage => stage.itemId));
  return items.length === run.snapshot.count && items.every(item => item.workId && archived.has(item.id)) ? items : undefined;
}

function canRun(run?: PlanCenterRun) {
  return !!run && !run.stopRequested && (run.state === "running" || run.state === "waiting" ||
    run.state === "blocked" && linkedRun(run) && linkedActive(run));
}

export function planMiguDirectoryAction(studio: Studio, action: string, input: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const store = new CenterStore(studio.repo);
  if (action === "list") {
    z.strictObject({}).parse(input);
    return store.all("run", { field: "state", values: ["running", "waiting", "blocked", "stopping"] })
      .filter(run => canRun(run) && !studio.planCenterService().policyFailure(run.snapshot, run.source))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).flatMap(run => {
        const scope = miguPublicationScope(run);
        if (!scope) return [];
        if (!linkedRun(run)) return [scope];
        if (!linkedActive(run)) return [];
        const key = "plan-migu-generated:" + run.id;
        let generatedFiles = studio.repo.maybe("settings", key)?.value;
        if (!generatedFiles) {
          const items = readyItems(store, run);
          if (!items) return [];
          try { generatedFiles = items.flatMap(item => miguGeneratedArchive(studio, run, item.workId!)); }
          catch { generatedFiles = []; }
          studio.repo.save("settings", { id: key, value: generatedFiles });
        }
        return [{ ...scope, generatedFiles, templateRevision: run.snapshot.workflowSnapshot?.downloadTemplateRevision }];
      });
  }
  if (action === "active") {
    const { runId } = runScope.parse(input);
    const run = store.get("run", runId);
    return !!run && canRun(run) && !studio.planCenterService().policyFailure(run.snapshot, run.source) &&
      !!miguPublicationScope(run) && (!linkedRun(run) ||
      linkedActive(run) && !!studio.repo.maybe("settings", "plan-migu-generated:" + run.id));
  }
  if (action !== "record") throw Error("METHOD_NOT_ALLOWED");
  const { runId, state, reason, ...result } = runUpdate.parse(input);
  return studio.repo.transaction(() => {
    const run = store.get("run", runId);
    const scope = miguPublicationScope(run);
    if (!run || !scope) throw Error("MIGU_PLAN_SCOPE_CHANGED");
    if (linkedRun(run) && !studio.repo.maybe("settings", "plan-migu-generated:" + runId)) throw Error("MIGU_PLAN_SCOPE_CHANGED");
    // The publisher may observe an official result while the stopped window is closing.
    const stoppedWithResult = run.stopRequested && run.state === "stopped" && state !== "waiting" && state !== "running";
    const held = run.state === "blocked" && (run.reason === "MODULE_NOT_OPEN" || run.reason === "POLICY_UNAVAILABLE");
    if (!canRun(run) && !stoppedWithResult && !held) return run;
    const reportedCount = (result.publishedCount ?? 0) + (result.failedCount ?? 0);
    if (scope.batchLimit !== undefined && reportedCount > scope.batchLimit) throw Error("MIGU_PLAN_BATCH_LIMIT_EXCEEDED");
    const nextState = stoppedWithResult ? "stopped" : state;
    if (linkedRun(run)) {
      const publication = { ...result, state: nextState, reason };
      if (canonical(run.miguPublication) === canonical(publication)) return run;
      return store.put("run", { ...run, miguPublication: publication, updatedAt: studio.now().toISOString() });
    }
    if (run.state === nextState && run.reason === reason && canonical(run.miguPublication) === canonical(result)) return run;
    return store.put("run", { ...run, state: held && (state === "running" || state === "waiting") ? "blocked" : nextState,
      reason: held && (state === "running" || state === "waiting") ? run.reason : reason,
      miguPublication: result, updatedAt: studio.now().toISOString() });
  });
}

function linkedActive(run: PlanCenterRun) {
  const state = run.miguPublication?.state;
  return !state || state === "running" || state === "waiting";
}
