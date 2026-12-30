import { drawStylePrompt } from "./lyric-styles";
import { randomUUID } from "node:crypto";
import { recordPlanLyricPerformance } from "./plan-lyric-performance";
import type { PlanCenterItem, PlanCenterPlan, PlanCenterRun } from "../shared/plan-center";
import type { DoubaoPhase } from "../shared/doubao-lyrics";
import { planLyricPromptEngine, workflowLyricComposition } from "../shared/plan-workflow-fields";
import { DoubaoLyrics } from "./doubao-lyrics";
import type { Studio } from "./studio";
import type { Repository } from "./database";
import { CenterStore } from "./plan-center/storage";

export function doubaoPlanEngine(plan: PlanCenterPlan) {
  return planLyricPromptEngine(plan);
}
export function doubaoPlanIssue(repo: Repository, plan: PlanCenterPlan) {
  const options = plan.workflow?.doubaoLyrics;
  const account = options && repo.maybe("accounts", options.accountId);
  if (account?.provider !== "doubao_web" || account.deleted) return "DOUBAO_ACCOUNT_REQUIRED";
  const engine = doubaoPlanEngine(plan);
  if (!engine || !(engine.content ?? repo.maybe("promptTemplates", engine.id)?.content)?.trim()) return "DOUBAO_ENGINE_REQUIRED";
}
export function doubaoPlanMaterial(repo: Repository, attemptId: string, jobId: string, plan: PlanCenterPlan) {
  const opts = plan.workflow!.doubaoLyrics!;
  const job = new DoubaoLyrics(repo).status({ accountId: opts.accountId, requestId: jobId });
  if (!job?.result || job.state !== "completed" || job.owner?.attemptId !== attemptId ||
      job.promptTemplateId !== doubaoPlanEngine(plan)?.id) throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const lyrics = job.result.lyrics?.trim() ? job.result.lyrics : undefined;
  if (workflowLyricComposition(plan.songType, plan.workflow) === "vocal" && lyrics === undefined)
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  return { source: "workflow", ...job.result, ...(lyrics === undefined ? { lyrics: undefined } : {}),
    musicPrompt: job.result.style, doubaoLyricRunId: jobId };
}

const lyricProgress: Record<DoubaoPhase, string> = {
  generate: "LYRIC_CREATING_DRAFT",
  review: "DOUBAO_LYRIC_REVIEW",
  rewrite: "DOUBAO_LYRIC_REWRITE",
  title: "LYRIC_GENERATING_TITLES",
};

export function tickDoubaoPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem, next: { state: string; attemptId?: string },
  guidance?: string) {
  const store = new CenterStore(s.repo), center = s.planCenterService(), jobs = s.doubaoLyricsService();
  const options = run.snapshot.workflow!.doubaoLyrics!;
  const existing = next.attemptId ? store.get("stage", next.attemptId) : undefined;
  if (existing && (existing.runId !== run.id || existing.itemId !== item.id || existing.stage !== "lyric_write")) return;
  if (run.stopRequested && existing && !existing.externalTaskId) {
    if (existing.state === "unknown") center.reconcile({ attemptId: existing.id, status: "not_found",
      evidenceId: existing.id, source: "system", actor: "doubao-web" });
    if (existing.state === "dispatching") center.record({ attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_STOPPED" });
    return;
  }
  if (existing?.externalTaskId) {
    const input = { accountId: options.accountId, requestId: existing.externalTaskId };
    if (!["dispatching", "waiting", "unknown"].includes(existing.state)) return;
    let job;
    try { job = jobs.status(input); } catch (error) {
      if (!(error instanceof Error) || error.message !== "DOUBAO_RUN_MISSING") throw error;
    }
    if (!job || job.owner?.attemptId !== existing.id || job.owner.runId !== run.id || job.owner.itemId !== item.id) {
      center.record({ attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_EVIDENCE_REQUIRED" });
      return;
    }
    if (run.stopRequested) jobs.stop(input);
    const result = { phase: job.phase, round: job.round, ...(job.score !== undefined && { score: job.score }) };
    if (run.stopRequested || job.state === "stopped" || job.state === "failed" || job.state === "completed") {
      const status = !run.stopRequested && job.state === "completed" ? "succeeded" as const : "failed" as const;
      const reason = run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : job.reason;
      const record = { attemptId: existing.id, evidenceId: job.requestId, status, reason, result };
      const finish = (outcome: typeof record) => existing.state === "unknown"
        ? center.reconcile({ ...outcome, source: "provider", actor: "doubao-web" }) : center.record(outcome);
      try { finish(record); }
      catch (error) {
        if (status !== "succeeded" || !(error instanceof Error) ||
          (error.message !== "WORKFLOW_LYRICS_EVIDENCE_REQUIRED" &&
            !/^WORKFLOW_(MUSIC|PULE)_INPUT(S_REQUIRED|_VALUE_INVALID)$/.test(error.message))) throw error;
        finish({ ...record, status: "failed", reason: error.message });
      }
    } else if (existing.state !== "unknown" &&
        (existing.result?.phase !== result.phase || existing.result?.round !== job.round || existing.reason !== lyricProgress[job.phase])) {
      center.record({ attemptId: existing.id, status: "waiting", reason: lyricProgress[job.phase], result });
    }
    return;
  }
  if (run.stopRequested || !["ready", "dispatching"].includes(next.state)) return;
  s.repo.transaction(() => {
    const attempt = existing ?? center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
    if (!("id" in attempt) || typeof attempt.id !== "string" || attempt.state !== "dispatching") return;
    try {
      const engine = doubaoPlanEngine(run.snapshot);
      if (!engine?.content) throw Error("DOUBAO_ENGINE_REQUIRED");
      const workflow = run.snapshot.workflow!;
      const input = { ...options, requestId: randomUUID(), promptTemplateId: engine.id };
      const style = engine.lyricStyleId ? drawStylePrompt(s.repo, engine.lyricStyleId, run.snapshot.songType === "instrumental") : undefined;
      const kind = workflowLyricComposition(run.snapshot.songType, workflow);
      const owner = {
        runId: run.id, itemId: item.id, attemptId: attempt.id, templateContent: style?.content ?? engine.content,
        styleReferenceId: style?.referenceId,
        kind: style && kind === "auto" ? run.snapshot.songType : kind,
        theme: workflow.inspiration || run.snapshot.theme || run.snapshot.storyContext?.storyBeat,
        guidance,
      };
      recordPlanLyricPerformance(s, run, "lyric.doubao-local-start");
      const job = options.reviewSettings ? jobs.startReviewed(input, owner) : jobs.start(input, owner);
      center.record({ attemptId: attempt.id, status: "waiting", externalTaskId: job.requestId,
        reason: lyricProgress[job.phase], result: { phase: job.phase, round: job.round } });
    } catch (error) {
      center.record({ attemptId: attempt.id, status: "failed", reason: error instanceof Error &&
        /^DOUBAO_[A-Z_]+$/.test(error.message) ? error.message : "DOUBAO_LYRIC_SETUP_FAILED" });
    }
  });
}
