import { randomUUID } from "node:crypto";
import type { PlanCenterItem, PlanCenterPlan, PlanCenterRun } from "../shared/plan-center";
import { tianyinWriter } from "../shared/tianyin-lyrics";
import { workflowLyricComposition } from "../shared/plan-workflow-fields";
import { TianyinLyrics, type TianyinLyricJob } from "./tianyin-lyrics";
import type { Studio } from "./studio";
import type { Repository } from "./database";
import { CenterStore } from "./plan-center/storage";

function songTitle(plan: PlanCenterPlan, item: PlanCenterItem, suffix = "") {
  const base = (plan.title || "未命名计划").trim().slice(0, 40).replace(/[\\/:*?"<>|]+/g, " ").trim();
  return `${base}-${item.ordinal}${suffix}`.slice(0, 60);
}

export function tianyinPlanIssue(repo: Repository, plan: PlanCenterPlan) {
  const options = plan.workflow?.tianyinLyrics;
  if (!options) return "TIANYIN_NODE_CONFIG_REQUIRED";
  if (!options.accountId || repo.maybe("accounts", options.accountId)?.provider !== "netease") return "TIANYIN_ACCOUNT_REQUIRED";
  if (!options.writer.trim() || !options.prompt.trim()) return "TIANYIN_NODE_CONFIG_REQUIRED";
  if (!tianyinWriter(options.writer).name) return "TIANYIN_NODE_CONFIG_REQUIRED";
}

export function tianyinPlanMaterial(repo: Repository, attemptId: string, jobId: string, plan: PlanCenterPlan) {
  const job = new TianyinLyrics(repo).status({ requestId: jobId });
  if (!job || job.state !== "completed" || job.owner?.attemptId !== attemptId || !job.result?.lyrics.trim() ||
      (plan.workflow?.tianyinLyrics?.accountId && job.accountId !== plan.workflow.tianyinLyrics.accountId))
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const lyrics = job.result.lyrics.trim();
  if (workflowLyricComposition(plan.songType, plan.workflow) === "instrumental") {
    return { source: "workflow" as const, title: job.title, alternateTitle: job.alternateTitle, style: job.style };
  }
  return {
    source: "workflow" as const, title: job.title, alternateTitle: job.alternateTitle,
    style: job.style, lyrics, musicPrompt: job.style, tianyinLyricRunId: jobId,
  };
}

const progress: Record<TianyinLyricJob["state"], string> = {
  queued: "LYRIC_CREATING_DRAFT",
  running: "LYRIC_CREATING_DRAFT",
  completed: "LYRIC_CREATING_DRAFT",
  failed: "WORKFLOW_LYRICS_REQUIRED",
  stopped: "WORKFLOW_LYRICS_STOPPED",
};

export function tickTianyinPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem, next: { state: string; attemptId?: string }) {
  const store = new CenterStore(s.repo), center = s.planCenterService(), jobs = s.tianyinLyricsService();
  const options = run.snapshot.workflow!.tianyinLyrics!;
  const existing = next.attemptId ? store.get("stage", next.attemptId) : undefined;
  if (existing && (existing.runId !== run.id || existing.itemId !== item.id || existing.stage !== "lyric_write")) return;

  if (run.stopRequested && existing && !existing.externalTaskId) {
    if (existing.state === "unknown") center.reconcile({ attemptId: existing.id, status: "not_found",
      evidenceId: existing.id, source: "system", actor: "netease-tianyin" });
    if (existing.state === "dispatching") center.record({ attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_STOPPED" });
    return;
  }

  if (existing?.externalTaskId) {
    if (!["dispatching", "waiting", "unknown"].includes(existing.state)) return;
    let job: TianyinLyricJob | null = null;
    try { job = jobs.status({ requestId: existing.externalTaskId }); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== "TIANYIN_RUN_MISSING") throw error;
    }
    if (!job || job.owner?.attemptId !== existing.id || job.owner.runId !== run.id || job.owner.itemId !== item.id) {
      center.record({ attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_EVIDENCE_REQUIRED" });
      return;
    }
    if (run.stopRequested && (job.state === "queued" || job.state === "running")) jobs.stop(job.requestId);
    if (run.stopRequested || job.state === "stopped" || job.state === "failed" || job.state === "completed") {
      const status = !run.stopRequested && job.state === "completed" ? "succeeded" as const : "failed" as const;
      const reason = run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : job.reason;
      const record = { attemptId: existing.id, evidenceId: job.requestId, status, reason };
      const finish = (outcome: typeof record) => existing.state === "unknown"
        ? center.reconcile({ ...outcome, source: "provider", actor: "netease-tianyin" }) : center.record(outcome);
      try { finish(record); }
      catch (error) {
        if (status !== "succeeded" || !(error instanceof Error) ||
          (error.message !== "WORKFLOW_LYRICS_EVIDENCE_REQUIRED" &&
            !/^WORKFLOW_(MUSIC|PULE)_INPUT(S_REQUIRED|_VALUE_INVALID)$/.test(error.message))) throw error;
        finish({ ...record, status: "failed", reason: error.message });
      }
    } else if (existing.state !== "unknown" && existing.reason !== progress[job.state]) {
      center.record({ attemptId: existing.id, status: "waiting", reason: progress[job.state] });
    }
    return;
  }

  if (run.stopRequested || !["ready", "dispatching"].includes(next.state)) return;
  s.repo.transaction(() => {
    const attempt = existing ?? center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
    if (!("id" in attempt) || typeof attempt.id !== "string" || attempt.state !== "dispatching") return;
    try {
      const issue = tianyinPlanIssue(s.repo, run.snapshot);
      if (issue) throw Error(issue);
      const writer = tianyinWriter(options.writer);
      const job = jobs.start({
        requestId: randomUUID(), accountId: options.accountId, writer: writer.name, prompt: options.prompt,
        title: songTitle(run.snapshot, item), alternateTitle: songTitle(run.snapshot, item, "B"),
        style: writer.musicStyle,
      }, { runId: run.id, itemId: item.id, attemptId: attempt.id });
      center.record({ attemptId: attempt.id, status: "waiting", externalTaskId: job.requestId, reason: progress.queued });
    } catch (error) {
      center.record({ attemptId: attempt.id, status: "failed", reason: error instanceof Error &&
        /^TIANYIN_[A-Z_]+$/.test(error.message) ? error.message : "TIANYIN_LYRIC_SETUP_FAILED" });
    }
  });
}
