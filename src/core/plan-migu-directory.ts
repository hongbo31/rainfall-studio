import { z } from "zod";
import { miguBatchLimit } from "../shared/migu";
import { MiguPlanPublicationResultSchema, type PlanCenterRun } from "../shared/plan-center";
import { localPublicationPlatform } from "../shared/plan-workflow-graph";
import { CenterStore, canonical } from "./plan-center/storage";
import type { Studio } from "./studio";

const runScope = z.strictObject({ runId: z.uuid() });
const runUpdate = MiguPlanPublicationResultSchema.extend({
  ...runScope.shape,
  state: z.enum(["running", "waiting", "blocked", "completed", "failed", "stopped"]),
  reason: z.string().regex(/^[A-Z][A-Z0-9_]{1,119}$/u).optional(),
}).refine(({ publishedCount = 0, failedCount = 0 }) => publishedCount + failedCount <= miguBatchLimit);

function miguPublicationScope(run?: PlanCenterRun) {
  const workflow = run?.snapshot.workflow;
  if (!run?.snapshot.authorization.publish || localPublicationPlatform(workflow?.graph) !== "migu") return;
  const target = workflow?.publications?.[0];
  if (target?.platform === "migu" && target.miguTemplateId) {
    return { id: run.id, accountId: target.accountId, templateId: target.miguTemplateId,
      ...(target.miguUploadDirectory && { directory: target.miguUploadDirectory }),
      ...(target.miguBatchLimit !== undefined && { batchLimit: target.miguBatchLimit }) };
  }
}

function canRun(run?: PlanCenterRun) {
  return !!run && !run.stopRequested && (run.state === "running" || run.state === "waiting");
}

export function planMiguDirectoryAction(studio: Studio, action: string, input: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const store = new CenterStore(studio.repo);
  if (action === "list") {
    z.strictObject({}).parse(input);
    return store.all("run", { field: "state", values: ["running", "waiting", "blocked", "stopping"] })
      .filter(canRun).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).flatMap(run => miguPublicationScope(run) ?? []);
  }
  if (action === "active") {
    const { runId } = runScope.parse(input);
    const run = store.get("run", runId);
    return canRun(run) && !!miguPublicationScope(run);
  }
  if (action !== "record") throw Error("METHOD_NOT_ALLOWED");
  const { runId, state, reason, ...result } = runUpdate.parse(input);
  return studio.repo.transaction(() => {
    const run = store.get("run", runId);
    const scope = miguPublicationScope(run);
    if (!run || !scope) throw Error("MIGU_PLAN_SCOPE_CHANGED");
    // The publisher may observe an official result while the stopped window is closing.
    const stoppedWithResult = run.stopRequested && run.state === "stopped" && state !== "waiting" && state !== "running";
    if (!canRun(run) && !stoppedWithResult) return run;
    const reportedCount = (result.publishedCount ?? 0) + (result.failedCount ?? 0);
    if (scope.batchLimit !== undefined && reportedCount > scope.batchLimit) throw Error("MIGU_PLAN_BATCH_LIMIT_EXCEEDED");
    const nextState = stoppedWithResult ? "stopped" : state;
    if (run.state === nextState && run.reason === reason && canonical(run.miguPublication) === canonical(result)) return run;
    return store.put("run", { ...run, state: nextState, reason, miguPublication: result, updatedAt: studio.now().toISOString() });
  });
}
