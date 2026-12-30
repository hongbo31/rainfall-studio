import path from "node:path";
import { z } from "zod";
import { NeteasePlanResultSchema, type PlanCenterRun } from "../shared/plan-center";
import { localPublicationPlatform, isQishuiStudioWorkflow } from "../shared/plan-workflow-graph";
import { CenterStore, canonical } from "./plan-center/storage";
import type { Studio } from "./studio";
import { planGeneratedArchive, neteaseExportKey } from "./download-archive";
import { planWorkflowPublicationIssue } from "./plan-workflow";

const scope = z.strictObject({ runId:z.uuid() });
const update = NeteasePlanResultSchema.extend(scope.shape).refine(row =>
  row.completed <= row.total && row.batch <= row.batches &&
  (row.state !== "completed" || row.completed === row.total && row.total > 0));
const linked = (run:PlanCenterRun) => localPublicationPlatform(run.snapshot.workflow?.graph) !== "netease";
function selection(run:PlanCenterRun) {
  const workflow = run.snapshot.workflow;
  if (!run.snapshot.authorization.publish || !workflow?.graph?.nodes.includes("publish:netease")) return;
  const target = workflow.publications?.find(row => row.platform === "netease");
  if (target?.neteaseTemplateId && target.neteaseTemplateRevision)
    return { runId:run.id, accountId:target.accountId, artistId:target.neteaseTemplateId,
      directory:target.neteaseUploadDirectory ?? "", batchLimit:50,
      revision:target.neteaseTemplateRevision, allowGenerateCover:target.neteaseGenerateCover === true };
}

function canDispatch(studio:Studio,run:PlanCenterRun) {
  return !run.stopRequested && ["running","waiting"].includes(run.state) && !run.snapshot.needsConfiguration.length &&
    !studio.planCenterService().policyFailure(run.snapshot, run.source) &&
    (!run.neteasePublication || ["running","waiting"].includes(run.neteasePublication.state));
}

function generated(studio: Studio, store:CenterStore, run:PlanCenterRun) {
  const filter = {field:"runId" as const,values:[run.id]};
  const items = store.all("item",filter);
  const steps = store.all("stage",filter);
  if (items.length !== run.snapshot.count) return;
  const workflow = run.snapshot.workflow!;
  if (isQishuiStudioWorkflow(workflow.graph)) {
    const jobs = steps.filter(a=>a.stage === "music_submit" && a.state === "succeeded");
    if (jobs.length !== items.length || !items.every(item=>jobs.some(stage=>stage.itemId===item.id))) return;
    const generatedFiles = jobs.flatMap(stage => (["A","B"] as const).flatMap(variant => {
      if (!stage.externalTaskId) throw Error("NETEASE_ALBUM_CHANGED");
      const saved = studio.repo.maybe("settings",neteaseExportKey(workflow.accountId,stage.externalTaskId,variant))?.value;
      if (!saved || canonical(saved.target)!==canonical(workflow.qishuiStudio?.publication)) throw Error("NETEASE_ALBUM_CHANGED");
      return saved.files as {file:string;sha256:string}[];
    }));
    return { generatedFiles, directory:path.dirname(path.dirname(generatedFiles[0].file)) };
  }
  const ready = new Set(steps.filter(a=>a.stage === "materials" && a.state === "succeeded").map(a=>a.itemId));
  if (!items.every(item=>item.workId && ready.has(item.id))) return;
  const generatedFiles = items.flatMap(item=>planGeneratedArchive(studio, run, item.workId!, "netease"));
  if (!generatedFiles.length) throw Error("NETEASE_ALBUM_CHANGED");
  return { generatedFiles, directory:path.dirname(path.dirname(generatedFiles[0].file)) };
}

export function planNeteaseDirectoryAction(studio: Studio, action: string, input: unknown) {
  if (studio.mode !== "production") throw Error("PRODUCTION_REQUIRED");
  const store = new CenterStore(studio.repo);
  const claimKey = (id:string) => "plan-netease-claim:" + id;
  if (action === "list") {
    z.strictObject({}).parse(input);
    return store.all("run",{field:"state",values:["running","waiting"]}).flatMap<NonNullable<ReturnType<typeof selection>> & { issue?:string; interrupted?:boolean; generatedFiles?:{file:string;sha256:string}[] }>(run=>{
      const args = selection(run);
      if (!args || !canDispatch(studio,run)) return [];
      const issue = planWorkflowPublicationIssue(studio.repo,run.snapshot);
      if (issue) return [{...args,issue}];
      const interrupted = !!studio.repo.maybe("settings",claimKey(run.id))?.value;
      if (interrupted || !linked(run)) return [{ ...args, interrupted }];
      try {
        const assets = generated(studio,store,run);
        return assets ? [{...args,...assets}] : [];
      } catch { return [{ ...args, issue:"NETEASE_ALBUM_CHANGED" }]; }
    });
  }
  if (action !== "record") {
    const {runId} = scope.parse(input);
    const run = store.get("run",runId);
    if (!run || !selection(run) || !canDispatch(studio, run)) return false;
    const key = claimKey(runId);
    const claimed = !!studio.repo.maybe("settings",key)?.value;
    if (action === "active") return claimed && !planWorkflowPublicationIssue(studio.repo,run.snapshot);
    if (action === "release") { studio.repo.save("settings",{ id:key, value:false }); return true; }
    if (action !== "claim") throw Error("METHOD_NOT_ALLOWED");
    if (claimed || planWorkflowPublicationIssue(studio.repo,run.snapshot)) return false;
    studio.repo.save("settings",{id:key,value:true});
    return true;
  }
  const {runId,...result} = update.parse(input);
  return studio.repo.transaction(()=>{
    const run = store.get("run",runId);
    if (!run || !selection(run) || !canDispatch(studio,run)) return;
    if (result.state === "completed" && !studio.repo.maybe("settings",claimKey(run.id))?.value) throw Error("NETEASE_ALBUM_WAIT");
    if (run.neteasePublication && canonical(run.neteasePublication)===canonical(result)) return;
    const reason = result.state === "completed" ? undefined : result.detail;
    const row = store.put("run",{ ...run, neteasePublication:result, updatedAt:studio.now().toISOString(),
      ...(!linked(run) && {state:result.state, reason, reasonDetail:reason}) });
    return row.id;
  });
}
