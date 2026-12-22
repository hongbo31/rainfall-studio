import type { Studio } from "./studio";
import type { PlanCenterRun } from "../shared/plan-center";

export function recordPlanLyricPerformance(s: Studio, run: PlanCenterRun,
  label: "lyric.local-start" | "lyric.job-linked" | "lyric.doubao-local-start" | "lyric.tianyin-local-start",
  lyricJobId?: string) {
  if (run.source !== "publication_task") return;
  try { s.recordCorePerformance({ kind: "plan-work", label, durationMs: 0, traceId: run.id, operationId: lyricJobId }); }
  catch { /* Diagnostics must not change the result of a claimed step. */ }
}
