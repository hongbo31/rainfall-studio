import { drawStyleContext, drawStylePrompt } from "./lyric-styles";
import { randomUUID } from "node:crypto";
import { recordPlanLyricPerformance } from "./plan-lyric-performance";
import type { PlanCenterItem, PlanCenterPlan, PlanCenterRun } from "../shared/plan-center";
import { TianyinLyricOptionsSchema, tianyinPromptLimit, tianyinWriter } from "../shared/tianyin-lyrics";
import { tianyinBeforeNaming, tianyinLyricUpstream } from "../shared/plan-workflow-graph";
import { lyricFormatDetail, lyricResultVersion, type LyricJob } from "../shared/lyric-writing";
import { planLyricPromptEngine, tianyinNeedsUpstream, workflowLyricComposition, workflowOutputText } from "../shared/plan-workflow-fields";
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
  if (!options || !TianyinLyricOptionsSchema.safeParse(options).success) return "TIANYIN_NODE_CONFIG_REQUIRED";
  const account = options.accountId && repo.maybe("accounts", options.accountId);
  if (!account || !["netease_tianyin", "netease"].includes(account.provider) || account.deleted)
    return "TIANYIN_ACCOUNT_REQUIRED";
  const upstream = tianyinLyricUpstream(plan.workflow?.graph);
  if (options.promptSource?.kind === "upstream" && !upstream) return "TIANYIN_UPSTREAM_REQUIRED";
  if (options.promptSource?.kind === "style" && !planLyricPromptEngine(plan)?.lyricStyleId) return "TIANYIN_STYLE_REQUIRED";
  if (options.promptSource?.kind === "engine" && !enginePrompt(repo, plan)) return "TIANYIN_ENGINE_REQUIRED";
}

function enginePrompt(repo: Repository, plan: PlanCenterPlan) {
  const engine = planLyricPromptEngine(plan);
  return (engine?.content ?? (engine && repo.maybe("promptTemplates", engine.id)?.content))?.trim();
}

function boundedPrompt(text: string | undefined) {
  return text?.trim().slice(0, tianyinPromptLimit).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() ?? "";
}

export function tianyinPlanMaterial(repo: Repository, attemptId: string, jobId: string, plan: PlanCenterPlan) {
  const job = new TianyinLyrics(repo).status({ requestId: jobId });
  if (!job || job.state !== "completed" || job.owner?.attemptId !== attemptId || !job.result?.lyrics.trim() ||
      (plan.workflow?.tianyinLyrics?.accountId && job.accountId !== plan.workflow.tianyinLyrics.accountId))
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const afterWriter = tianyinBeforeNaming(plan.workflow?.graph);
  const node = afterWriter ? "lyrics" : tianyinLyricUpstream(plan.workflow?.graph);
  const attempt = new CenterStore(repo).get("stage", attemptId);
  const upstreamId = attempt?.result?.tianyinUpstreamJobId;
  const upstream = node && typeof upstreamId === "string"
    ? repo.maybe("lyricJobs", upstreamId) as (LyricJob & { planAttemptId?: string }) | undefined : undefined;
  const upstreamVersion = upstream?.state === "complete" && upstream.planAttemptId === attemptId
    ? lyricResultVersion(upstream) : undefined;
  if (tianyinNeedsUpstream(plan.workflow) && !upstreamVersion) throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const styleReferenceId = attempt?.result?.styleReferenceId;
  const names = plan.workflow?.titleOnly ? upstreamVersion : undefined;
  if (names && (!names.title.trim() || !names.alternateTitle.trim() || names.title === names.alternateTitle))
    throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
  const title = names?.title ?? job.result.title ?? job.title;
  const lyrics = job.result.lyrics.trim();
  return {
    ...(node && upstreamVersion && { nodeOutputs: {
      [node]: { title: upstreamVersion.title, alternateTitle: upstreamVersion.alternateTitle,
        ...(!names && { style: upstreamVersion.style, lyrics: upstreamVersion.lyrics }) },
      ...(afterWriter && { tianyin_lyrics: { title: job.result.title ?? job.title, lyrics, style: job.style } }),
    } }),
    source: "workflow" as const, title,
    ...(typeof styleReferenceId === "string" && { styleReferenceId }),
    alternateTitle: names?.alternateTitle ?? (job.result.title ? Array.from(title).slice(0, 58).join("") + " B" : job.alternateTitle),
    style: job.style, musicPrompt: job.style, tianyinLyricRunId: jobId,
    tianyinTitle: job.result.title, tianyinLyrics: lyrics,
    ...(workflowLyricComposition(plan.songType, plan.workflow) !== "instrumental" ? { lyrics } : {}),
  };
}

const progress: Record<TianyinLyricJob["state"], string> = {
  queued: "LYRIC_CREATING_DRAFT",
  running: "LYRIC_CREATING_DRAFT",
  completed: "LYRIC_CREATING_DRAFT",
  failed: "WORKFLOW_LYRICS_REQUIRED",
  stopped: "WORKFLOW_LYRICS_STOPPED",
};

export function tickTianyinPlanLyrics(s: Studio, run: PlanCenterRun, item: PlanCenterItem,
  next: { state: string; attemptId?: string }, startUpstream: (attemptId: string, upstream?: { style: string; lyrics: string }) => LyricJob) {
  const store = new CenterStore(s.repo), center = s.planCenterService(), jobs = s.tianyinLyricsService();
  const options = run.snapshot.workflow!.tianyinLyrics!;
  const nameAfterWriter = tianyinBeforeNaming(run.snapshot.workflow?.graph);
  const existing = next.attemptId ? store.get("stage", next.attemptId) : undefined;
  if (existing && (existing.runId !== run.id || existing.itemId !== item.id || existing.stage !== "lyric_write")) return;

  const upstreamId = typeof existing?.result?.tianyinUpstreamJobId === "string" ? existing.result.tianyinUpstreamJobId : undefined;
  const aiJob = upstreamId ? s.repo.maybe("lyricJobs", upstreamId) : undefined;
  if (upstreamId && (!aiJob || aiJob.planAttemptId !== existing?.id)) {
    if (existing) {
      const failure = { attemptId: existing.id, status: "failed" as const, reason: "WORKFLOW_LYRICS_EVIDENCE_REQUIRED" };
      if (existing.state === "unknown") center.reconcile({ ...failure, evidenceId: existing.id, source: "system", actor: "netease-tianyin" });
      else if (existing.state === "dispatching" || existing.state === "waiting") center.record(failure);
    }
    return;
  }
  if (run.stopRequested && existing && !existing.externalTaskId) {
    if (upstreamId) s.lyricWritingService().stop(upstreamId);
    if (existing.state === "unknown") center.reconcile({ attemptId: existing.id, status: "not_found",
      evidenceId: existing.id, source: "system", actor: "netease-tianyin" });
    if (existing.state === "dispatching" || existing.state === "waiting") center.record({ attemptId: existing.id, status: "failed", reason: "WORKFLOW_LYRICS_STOPPED" });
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
    if (nameAfterWriter && run.stopRequested && upstreamId) s.lyricWritingService().stop(upstreamId);
    if (nameAfterWriter && !run.stopRequested && job.state === "completed") {
      try {
        if (!job.result?.lyrics.trim()) throw Error("WORKFLOW_LYRICS_EVIDENCE_REQUIRED");
        if (!upstreamId) {
          const context = { style: job.style, lyrics: job.result.lyrics };
          s.repo.transaction(() => {
            const naming = startUpstream(existing.id, context);
            center.record({ attemptId: existing.id, status: "waiting", reason: "TIANYIN_WAITING_NAMING",
              result: { ...existing.result, tianyinUpstreamJobId: naming.id } });
          });
          return;
        }
        const naming = s.lyricWritingService().read(upstreamId);
        if (naming.state === "ready" || naming.state === "dispatching") {
          const issue = lyricFormatDetail(naming.textIssue);
          if (existing.state === "waiting" && JSON.stringify(existing.result?.lyricFormatIssue ?? null) !== JSON.stringify(issue))
            center.record({ attemptId: existing.id, status: "waiting", reason: issue ? "LYRIC_FORMAT_RETRYING" : "TIANYIN_WAITING_NAMING",
              result: { ...existing.result, lyricFormatIssue: issue } });
          return;
        }
        if (naming.state === "unknown") {
          if (existing.state !== "unknown") center.record({ attemptId: existing.id, status: "unknown",
            reason: naming.reason ?? "TEXT_OUTCOME_UNKNOWN" });
          return;
        }
        if (naming.state !== "complete") throw Error(naming.reason ?? "TIANYIN_UPSTREAM_FAILED");
      } catch (error) {
        const reason = error instanceof Error && /^(TIANYIN|LYRIC|TEXT|WORKFLOW)_[A-Z_]+$/.test(error.message)
          ? error.message : "TIANYIN_UPSTREAM_FAILED";
        const failure = { attemptId: existing.id, status: "failed" as const, reason, evidenceId: job.requestId };
        if (existing.state === "unknown") center.reconcile({ ...failure, source: "system", actor: "netease-tianyin" });
        else center.record(failure);
        return;
      }
    }
    if (run.stopRequested || job.state === "stopped" || job.state === "failed" || job.state === "completed") {
      const status = !run.stopRequested && job.state === "completed" ? "succeeded" as const : "failed" as const;
      const reason = run.stopRequested || job.state === "stopped" ? "WORKFLOW_LYRICS_STOPPED" : job.reason;
      const record = { attemptId: existing.id, evidenceId: job.requestId, status, reason,
        ...(nameAfterWriter && { result: { ...existing.result, lyricFormatIssue: undefined } }) };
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

  if (run.stopRequested || !["ready", "dispatching"].includes(next.state) &&
      !(upstreamId && ["waiting", "unknown"].includes(next.state))) return;
  const linkedUpstreamJobId = s.repo.transaction(() => {
    const attempt = existing ?? center.claim({ runId: run.id, itemId: item.id, stage: "lyric_write" });
    if (!("id" in attempt) || typeof attempt.id !== "string" ||
        !(attempt.state === "dispatching" || upstreamId && ["waiting", "unknown"].includes(attempt.state))) return;
    let stageResult = existing?.result;
    try {
      const issue = tianyinPlanIssue(s.repo, run.snapshot);
      if (issue) throw Error(issue);
      const attemptId = attempt.id;
      const source = options.promptSource;
      let prompt = source?.kind === "engine" ? enginePrompt(s.repo, run.snapshot) : options.prompt;
      if (!nameAfterWriter && tianyinNeedsUpstream(run.snapshot.workflow)) {
        if (!upstreamId) {
          return s.repo.transaction(() => {
            const upstream = startUpstream(attemptId);
            center.record({ attemptId, status: "waiting", reason: "TIANYIN_WAITING_UPSTREAM",
              result: { ...existing?.result, tianyinUpstreamJobId: upstream.id } });
            return upstream.id;
          });
        }
        const upstream = s.lyricWritingService().read(upstreamId);
        const formatIssue = lyricFormatDetail(upstream.textIssue);
        stageResult = { ...stageResult, lyricFormatIssue: formatIssue };
        if (upstream.state !== "complete") {
          if (upstream.state === "ready" || upstream.state === "dispatching") {
            const reason = formatIssue ? "LYRIC_FORMAT_RETRYING" : "TIANYIN_WAITING_UPSTREAM";
            if (attempt.state === "waiting" && (attempt.reason !== reason ||
                JSON.stringify(existing?.result?.lyricFormatIssue ?? null) !== JSON.stringify(formatIssue)))
              center.record({ attemptId, status: "waiting", reason, result: stageResult });
            return;
          }
          if (upstream.state === "unknown") {
            if (existing?.state !== "unknown") center.record({ attemptId: attempt.id, status: "unknown",
              reason: upstream.reason ?? "TEXT_OUTCOME_UNKNOWN", result: existing?.result });
            return;
          }
          throw Error(upstream.reason ?? "TIANYIN_UPSTREAM_FAILED");
        }
        if (source?.kind === "upstream") {
          prompt = workflowOutputText(lyricResultVersion(upstream), source.field);
          if (!prompt.trim()) throw Error("TIANYIN_UPSTREAM_OUTPUT_REQUIRED");
        }
      }
      const category = planLyricPromptEngine(run.snapshot)?.lyricStyleId;
      if (source?.kind === "engine" && category) {
        const selected = drawStylePrompt(s.repo, category, run.snapshot.songType === "instrumental", tianyinPromptLimit);
        prompt = selected.content;
        stageResult = { ...stageResult, styleReferenceId: selected.referenceId };
      }
      if (source?.kind === "style" && (source.description || source.analysis)) {
        if (!category) throw Error("TIANYIN_STYLE_REQUIRED");
        const referenceId = aiJob?.styleReferenceId;
        const selected = drawStyleContext(s.repo, category, {
          ...source, prompt: options.prompt, limit: tianyinPromptLimit, referenceId,
        });
        prompt = selected.content;
        stageResult = { ...stageResult, styleReferenceId: selected.referenceId };
      }
      const writer = tianyinWriter(options.writer);
      recordPlanLyricPerformance(s, run, "lyric.tianyin-local-start");
      const job = jobs.start({
        requestId: randomUUID(), accountId: options.accountId, writer: writer.name, prompt: boundedPrompt(prompt),
        title: songTitle(run.snapshot, item), alternateTitle: songTitle(run.snapshot, item, "B"),
        style: writer.musicStyle,
      }, { runId: run.id, itemId: item.id, attemptId: attempt.id });
      center.record({ attemptId: attempt.id, status: attempt.state === "unknown" ? "unknown" : "waiting",
        externalTaskId: job.requestId, reason: progress.queued, result: stageResult });
    } catch (error) {
      const reason = error instanceof Error && /^(TIANYIN|LYRIC|TEXT|WORKFLOW)_[A-Z_]+$/.test(error.message)
        ? error.message : "TIANYIN_LYRIC_SETUP_FAILED";
      const failure = { attemptId: attempt.id, status: "failed" as const, reason, result: stageResult };
      if (attempt.state === "unknown") center.reconcile({ ...failure, evidenceId: upstreamId ?? attempt.id,
        source: "system", actor: "netease-tianyin" });
      else center.record(failure);
    }
  });
  if (linkedUpstreamJobId) recordPlanLyricPerformance(s, run, "lyric.job-linked", linkedUpstreamJobId);
}
