import { isFanqieRecycledRejection, type FanqieDownloadBatch } from "../../shared/fanqie-downloads";
import type { PlanWorkflowPublicationTarget } from "../../shared/plan-center";
import type { FanqieUploadBroker } from "./upload-broker";

type Job = {
  id: string;
  state: "running" | "waiting";
  target: PlanWorkflowPublicationTarget;
  reconcile: boolean;
  prepareContract?: boolean;
};
type Options = {
  rpc: (method: string, input?: unknown) => Promise<any>;
  forAccount: (id: string) => Promise<Pick<FanqieUploadBroker, "publishPlanDirectory" | "releasePlanDirectoryPending">>;
  available: () => boolean;
  generation: () => number;
};
const emptyReason = "FANQIE_DOWNLOADS_EMPTY";
const noLocalAudio = "FANQIE_DOWNLOAD_AUDIO_NOT_FOUND";
const failedReason = "FANQIE_DIRECTORY_RUN_FAILED";
const cleanupPending = "FANQIE_DOWNLOAD_CLEANUP_PENDING";
const reasonOf = (error: unknown) => error instanceof Error && /^[A-Z0-9_]{1,120}$/.test(error.message)
  ? error.message : failedReason;

function outcome(batch: FanqieDownloadBatch) {
  if (batch.state === "awaiting_signature" && !batch.issue)
    return { state: "waiting", reason: batch.preferences?.signContract === false
      ? "FANQIE_DIRECTORY_CONTRACT_GENERATION_PENDING" : "FANQIE_DIRECTORY_CONTRACT_PENDING" };
  const pendingReceipts = batch.items.filter(item => item.state === "needs_review" && item.issue === "FANQIE_AUDIO_JOB_PENDING");
  const duplicateAudio = batch.items.filter(item => item.state === "needs_review" && item.issue === "FANQIE_DUPLICATE_AUDIO_PENDING");
  const missingCovers = batch.items.filter(item => item.issue === "FANQIE_DOWNLOAD_COVER_REQUIRED");
  const coverFailures = batch.items.filter(item => item.issue === "FANQIE_DOWNLOAD_COVER_GENERATION_FAILED" ||
    item.issue === "FANQIE_DOWNLOAD_COVER_API_REQUIRED");
  const titles = (items: typeof pendingReceipts) =>
    `${items.slice(0, 5).map(item => `《${item.title}》`).join("、")}${items.length > 5 ? `等另外 ${items.length - 5} 首` : ""}`;
  const missingCoverDetail = (() => {
    if (!missingCovers.length) return undefined;
    const titleCounts = new Map<string, number>();
    for (const item of missingCovers) {
      const title = item.title.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 60);
      titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    }
    const visibleLimit = pendingReceipts.length || duplicateAudio.length ? 2 : 5;
    const names = missingCovers.slice(0, visibleLimit).map(item => {
      const title = item.title.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 60) || "未命名歌曲";
      const audioName = item.audioName.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 80);
      return titleCounts.get(title) === 1 ? `《${title}》` : `《${title}》（${audioName}）`;
    });
    const more = missingCovers.length > names.length ? `等另外 ${missingCovers.length - names.length} 首` : "";
    return `缺少对应的 JPG 或 PNG 封面：${names.join("、")}${more}。`;
  })();
  const unmapped = pendingReceipts.filter(item => item.pendingSubmissionIssue === "FANQIE_SUBMISSION_REJECTION_UNMAPPED");
  const pendingDetailText = [
    pendingReceipts.length ? `已取得作品回执 ${batch.items.filter(item => item.state === "uploaded" && item.workId).length} 首，待核对 ${pendingReceipts.length} 首。` : "",
    unmapped.length ? `其中 ${unmapped.length} 首来自提交失败提示未指明唯一歌曲的批次，请先核对番茄回执。` : "",
    pendingReceipts.length ? `可释放的未决回执：${titles(pendingReceipts)}。` : "",
    duplicateAudio.length ? `重复音频待核对：${titles(duplicateAudio)}；此类歌曲不会通过释放回执解除保护。` : "",
    missingCoverDetail ?? "",
    coverFailures.length ? `封面待补齐的歌曲：${titles(coverFailures)}。` : "",
  ].filter(Boolean).join(" ") || undefined;
  const pendingDetail = pendingDetailText && (pendingDetailText.length > 1000
    ? `${pendingDetailText.slice(0, 999)}…` : pendingDetailText);
  if (batch.state !== "complete")
    return { state: "blocked", reason: pendingReceipts.length ? "FANQIE_AUDIO_JOB_PENDING" : duplicateAudio.length ? "FANQIE_DUPLICATE_AUDIO_PENDING" : batch.issue ?? "FANQIE_RECONCILIATION_REQUIRED", reasonDetail: pendingDetail };
  const review = batch.items.find(item => item.state === "needs_review");
  if (review) return { state: "blocked", reason: pendingReceipts.length ? "FANQIE_AUDIO_JOB_PENDING" : duplicateAudio.length ? "FANQIE_DUPLICATE_AUDIO_PENDING" : review.issue ?? batch.issue ?? "FANQIE_RECONCILIATION_REQUIRED", reasonDetail: pendingDetail };
  const failed = batch.items.find(item => item.state === "failed" && !isFanqieRecycledRejection(item));
  const issue = batch.issue ?? failed?.issue;
  if (issue || failed)
    return { state: "failed", reason: issue ?? failedReason, reasonDetail: pendingDetail };
  const uploaded = batch.items.filter(item => item.state === "uploaded").length;
  const rejected = batch.items.filter(isFanqieRecycledRejection).length;
  if (uploaded) return {
    state: "completed", reason: batch.cleanupPending ? cleanupPending : undefined,
    ...(rejected ? { reasonDetail: `已确认投稿 ${uploaded} 首，番茄拒绝并回收 ${rejected} 首。` } : {}),
  };
  if (rejected) return { state: "failed", reason: "FANQIE_ALL_SONGS_REJECTED" };
  return { state: "stopped", reason: emptyReason };
}

/** Local publication uses the account's directory uploader and its original receipt journal. */
export function createPlanFanqieDirectoryPublisher(options: Options) {
  let scanning = false;
  let recovering = false;
  const activeRuns = new Set<string>();
  const call = async (action: string, input: unknown = {}) => {
    const result = await options.rpc("internal.planFanqieDirectory." + action, input);
    if (!result.ok) throw Error(result.error?.code ?? failedReason);
    return result.value;
  };
  async function retryCleanup(input: unknown) {
    if (!options.available()) throw Error("PRODUCTION_REQUIRED");
    const generation = options.generation();
    const check = async () => {
      if (!options.available() || generation !== options.generation()) throw Error("WORKSPACE_CHANGED");
    };
    const { id, target }: Pick<Job, "id" | "target"> = await call("cleanupScope", input);
    await check();
    if (activeRuns.has(id)) throw Error("FANQIE_BROWSER_BUSY");
    activeRuns.add(id);
    try {
      const upload = await options.forAccount(target.accountId);
      const { accountKey, configurationHash } = target;
      const batch = await upload.publishPlanDirectory({ id, accountKey, configurationHash, prepareContract: false }, "cleanup", check);
      await check();
      await call("record", { runId: id, state: "completed", reason: batch.cleanupPending ? cleanupPending : undefined });
      return { runId: id };
    } finally { activeRuns.delete(id); }
  }
  async function releasePending(input: unknown) {
    if (!options.available()) throw Error("PRODUCTION_REQUIRED");
    const generation=options.generation();
    const scope: {runId:string;accountId:string;accountKey:string;configurationHash:string} =
      await call("releasePendingScope",input);
    const check=async()=>{
      if(!options.available()||generation!==options.generation())throw Error("WORKSPACE_CHANGED");
      const current:{runId:string;accountId:string;accountKey:string;configurationHash:string}=
        await call("releasePendingScope",{runId:scope.runId});
      if(current.runId!==scope.runId||current.accountId!==scope.accountId||current.accountKey!==scope.accountKey||
        current.configurationHash!==scope.configurationHash)throw Error("FANQIE_BATCH_SCOPE_CHANGED");
    };
    await check();
    if(activeRuns.has(scope.runId))throw Error("FANQIE_BROWSER_BUSY");
    activeRuns.add(scope.runId);
    try{
      const upload=await options.forAccount(scope.accountId);
      const released=await upload.releasePlanDirectoryPending({id:scope.runId,accountId:scope.accountId,
        accountKey:scope.accountKey,configurationHash:scope.configurationHash,check});
      const titles=released.titles.slice(0,5).map(title=>`《${title}》`).join("、");
      const remaining=released.releasedCount>5?`等另外 ${released.releasedCount-5} 首`:"";
      await call("record",{runId:scope.runId,state:"blocked",reason:"FANQIE_PENDING_RECEIPT_RELEASED_FOR_RETRY",
        reasonDetail:`已释放 ${released.releasedCount} 首歌曲、归档 ${released.archivedJobCount} 条同音频未决任务：${titles}${remaining}。请返回计划列表点击“立刻执行”重新扫描并上传。`});
      return released;
    }finally{activeRuns.delete(scope.runId);}
  }
  async function recoverLegacyCleanup() {
    if (recovering || !options.available()) return;
    recovering = true;
    try {
      const jobs: { runId: string }[] = await call("listCleanup");
      await Promise.allSettled(jobs.map(retryCleanup));
    } finally { recovering = false; }
  }
  async function runJob(accountId: string, job:Job, generation: number) {
    const current = () => options.available() && options.generation() === generation;
    try {
      if (!current()) return;
      const { id, target, state, reconcile, prepareContract } = job;
      const scope = { runId: id };
      const check = async () => {
        if (!current()) throw Error("WORKSPACE_CHANGED");
        await call("current", scope);
        if (!current()) throw Error("WORKSPACE_CHANGED");
      };
      let result;
      try {
        await check();
        const { accountKey, configurationHash, fanqieBatch } = target;
        const upload = await options.forAccount(accountId);
        const batch = await upload.publishPlanDirectory({
          id, accountId, accountKey, configurationHash, preferences: fanqieBatch, prepareContract,
        }, reconcile ? "reconcile" : state === "waiting" ? "observe" : "start", check);
        result = outcome(batch);
      } catch (error) {
        const reason = reasonOf(error);
        if (["FANQIE_BROWSER_BUSY", "WORKSPACE_CHANGED", "STOP_REQUESTED"].includes(reason)) return;
        if (reason === noLocalAudio) result = { state: "completed", reason };
        else result = { state: reason === emptyReason ? "stopped" : "failed", reason };
      }
      if (current()) await call("record", { ...scope, ...result });
    } catch {/* The next pump retries this run without holding other run queues. */}
    finally { activeRuns.delete(job.id); }
  }
  return { retryCleanup, recoverLegacyCleanup, async pump() {
    if (scanning || !options.available()) return;
    scanning = true;
    const generation = options.generation();
    try {
      const jobs: Job[] = await call("list");
      if (!options.available() || generation !== options.generation()) return;
      for (const job of jobs) {
        if (activeRuns.has(job.id)) continue;
        activeRuns.add(job.id);
        void runJob(job.target.accountId, job, generation);
      }
    } finally { scanning = false; }
  }, releasePending };
}
