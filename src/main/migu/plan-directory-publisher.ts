import type { RpcResult } from "../../shared/contracts";
import { miguLoginErrors } from "../../shared/migu-login";
import type { MiguFailureScreenshot } from "../../shared/migu";
import { miguPublicationFailure, type MiguPlanRunScope, type MiguPublication } from "./publication";

type Options = {
  publication: MiguPublication;
  rpc: (method: string, input: unknown) => Promise<RpcResult>;
  available: () => boolean;
  generation: () => number | string;
};
type Run = Omit<MiguPlanRunScope, "runId"> & { id: string };
type WorkspaceGeneration = ReturnType<Options["generation"]>;
type Update = {
  state: "running" | "waiting" | "completed" | "failed" | "blocked" | "stopped";
  reason?: string;
  detail?: string;
  publishedCount?: number;
  failedCount?: number;
  remainingCount?: number;
  diagnosticsPath?: string;
  screenshot?: MiguFailureScreenshot;
};
const reviewReasons = new Set([
  ...Object.keys(miguLoginErrors),
  "MIGU_LOGIN_REQUIRED", "MIGU_ACCOUNT_CHANGED", "MIGU_AGREEMENT_REQUIRED", "MIGU_OUTCOME_UNKNOWN", "MIGU_PLAN_INTERRUPTED",
  "MIGU_ALREADY_SUBMITTED", "MIGU_MATERIALS_INCOMPLETE", "MIGU_LOCAL_CLEANUP_FAILED",
  "MIGU_WORKFLOW_MATERIALS_CHANGED",
]);
const preflightDetails: Record<string, string> = {
  DOWNLOAD_ROOT_INVALID: "请在配置中心重新选择有效的下载目录。",
  DOWNLOAD_ROOT_UNAVAILABLE: "配置中心的下载目录无法访问，请核对路径和磁盘连接。",
  DOWNLOAD_ROOT_CHANGED: "配置中心的下载目录已变化，请重新选择下载目录。",
  MIGU_PLAN_SCOPE_CHANGED: "已登记的咪咕批次与当前计划的账号、模板、上传目录或每批上传上限不一致，请核对执行记录。",
};
const stageLabels: Record<string, string> = {
  preparing: "正在准备咪咕发布歌曲",
  "checking-login": "正在核对咪咕官网登录",
  "logging-in": "正在自动登录咪咕",
  "waiting-login": "正在等待咪咕登录结果",
  "checking-audio-drafts": "正在核对咪咕官网音频草稿",
  "opening-audio-upload": "正在打开咪咕音频上传页",
  "checking-duplicate-titles": "正在检查咪咕同名草稿",
  "uploading-audio": "正在向咪咕上传音频",
  "checking-uploaded-audio": "正在核对已上传的咪咕音频",
  "uploading-lyrics": "正在向咪咕上传歌词",
  "uploading-cover": "正在向咪咕上传封面",
  "selecting-template": "正在选择咪咕官网模板",
  submitting: "正在向咪咕提交审核",
  reconciling: "正在核对咪咕投稿结果",
  "cleaning-failed": "正在清理咪咕未发布草稿",
  "cleaning-local": "正在清理咪咕发布完成的本地材料",
};

function summarize(result: NonNullable<Awaited<ReturnType<MiguPublication["startPlan"]>>>): Update {
  const { state, step, reason, diagnosticsPath, screenshot } = result;
  if (state === "running") return { state, detail: stageLabels[step] ?? "正在执行咪咕发布", diagnosticsPath };
  const publishedCount = result.publishedTitles.length;
  const failedCount = result.failedTitles.length;
  const counts = `咪咕已提交 ${publishedCount} 首，失败 ${failedCount} 首。` +
    (state === "completed" && result.remainingCount ? `另有 ${result.remainingCount} 首留在生成目录。` : "");
  const detail = result.message ?? (reason === "MIGU_LOCAL_CLEANUP_FAILED" ? counts + "本地文件清理未完成。" : counts);
  return {
    state: state === "stopped" ? "stopped" : reason && reviewReasons.has(reason) ? "blocked" :
      state === "completed" ? "completed" : "failed",
    reason, detail, publishedCount, failedCount, remainingCount: result.remainingCount, diagnosticsPath, screenshot,
  };
}

/** Polls only the Core's active directory plans and reuses each Main batch journal. */
export function createPlanMiguDirectoryPublisher(options: Options) {
  let listing = false;
  const advancing = new Set<string>();
  const sent = new Map<string, string>();
  const observed = new Map<string, { scope: MiguPlanRunScope; generation: WorkspaceGeneration }>();
  const validWorkspace = (generation: WorkspaceGeneration) => options.available() && options.generation() === generation;
  async function call<T>(action: string, input: unknown = {}): Promise<T> {
    const result = await options.rpc("internal.planMiguDirectory." + action, input);
    if (!result.ok) throw Error(result.error.code);
    return result.value as T;
  }

  async function report(runId: string, update: Update, generation: WorkspaceGeneration) {
    if (!validWorkspace(generation)) return;
    const signature = JSON.stringify(update);
    if (sent.get(runId) !== signature) {
      await call("record", { runId, ...update, detail: update.detail?.slice(0, 1000) });
      if (!validWorkspace(generation)) return;
      sent.set(runId, signature);
    }
    if (update.state !== "waiting" && update.state !== "running") observed.delete(runId);
  }

  async function advance({ id: runId, ...selection }: Run, generation: WorkspaceGeneration) {
    const current = () => validWorkspace(generation);
    if (!current()) return;
    let unavailable = false;
    const isActive = async () => {
      if (!current()) return false;
      try {
        return await call<boolean>("active", { runId }) === true && current();
      } catch (error) {
        unavailable = true;
        throw error;
      }
    };
    let update: Update;
    const scope: MiguPlanRunScope = { ...selection, runId };
    try {
      const result = await options.publication.startPlan(scope, isActive);
      if (!result || !current()) return;
      observed.set(runId, { scope, generation });
      update = summarize(result);
    } catch (error) {
      if (unavailable) return;
      const failure = miguPublicationFailure(error);
      if (failure.code === "MIGU_RUN_BUSY" || failure.code === "MIGU_SOURCE_BUSY") {
        update = { state: "waiting", reason: "MIGU_WAITING_ACCOUNT", detail: "等候本账号或本批素材的咪咕发布空闲。" };
      } else {
        update = { state: reviewReasons.has(failure.code) ? "blocked" : "failed", reason: failure.code,
          detail: preflightDetails[failure.code] ?? failure.message };
      }
    }
    await report(runId, update, generation);
  }

  async function settleStopped(scope: MiguPlanRunScope, generation: WorkspaceGeneration) {
    if (!validWorkspace(generation)) return;
    const result = options.publication.planStatus(scope);
    if (result && result.state !== "running") await report(scope.runId, summarize(result), generation);
    else if (!result) observed.delete(scope.runId);
  }

  function schedule(runId: string, work: () => Promise<void>) {
    if (advancing.has(runId)) return;
    advancing.add(runId);
    void work().catch(() => undefined).finally(() => advancing.delete(runId));
  }

  async function pump() {
    if (listing || !options.available()) return;
    listing = true;
    const generation = options.generation();
    try {
      const runs = await call<Run[]>("list");
      if (!validWorkspace(generation)) return;
      const active = new Set(runs.map(run => run.id));
      options.publication.stopInactivePlans(active);
      for (const id of sent.keys()) if (!active.has(id)) sent.delete(id);
      for (const run of runs) schedule(run.id, () => advance(run, generation));
      // A stop removes the Core job immediately. Read the existing Main batch only
      // until it reports its terminal outcome, including possible external acceptance.
      for (const [runId, batch] of observed) {
        if (generation !== batch.generation) observed.delete(runId);
        else if (!active.has(runId)) schedule(runId, () => settleStopped(batch.scope, generation));
      }
    } finally { listing = false; }
  }

  async function prune() {
    if (!options.available()) return { removed: 0, errors: 0 };
    const generation = options.generation();
    const active = new Set((await call<Run[]>("list")).map(run => run.id));
    for (const [runId, batch] of observed) if (batch.generation === generation) active.add(runId);
    return validWorkspace(generation) ? options.publication.prunePlanStatuses(active) : { removed: 0, errors: 0 };
  }

  return { pump, prune, stop: (runId: string) => options.publication.stopPlan(runId) };
}
