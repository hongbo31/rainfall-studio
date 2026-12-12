import { createHash } from "node:crypto";
import { readBrowserStepLogs, type BrowserStepRow } from "./browser-step-log";

type Rpc = (method: string, input?: unknown) => Promise<{ ok: boolean; error?: { code?: string } }>;

function planStep(row: BrowserStepRow) {
  const sourceId = createHash("sha256").update(JSON.stringify(row)).digest("hex");
  const reason = [row.reason, row.code].filter(Boolean).join(" · ");
  return {
    at: row.at,
    action: row.operation === "click" ? "点击" : row.operation === "wait" ? "等待" : "页面阶段",
    target: row.target ?? row.step,
    ...(row.elapsedMs === undefined ? {} : { durationMs: row.elapsedMs }),
    outcome: row.phase === "begin" ? "started" : row.phase === "ok" ? "succeeded" : "failed",
    ...(reason ? { reason } : {}),
    sourceId,
  };
}

/** Import only the bound request's diagnostics. Core deduplicates replayed rows after restart. */
export async function importPlanBrowserSteps(rpc: Rpc, root: string, attemptId: string,
  platform: BrowserStepRow["platform"], requestId: string, since?: string) {
  const rows = (await readBrowserStepLogs(root, { platform, requestId, limit: 500 }))
    .filter(row => row.platform === platform && row.requestId === requestId && (!since || row.at >= since));
  if (!rows.length) return 0;
  const result = await rpc("internal.planCenter.stepLogs", { attemptId, logs: rows.reverse().map(planStep) });
  if (!result.ok) throw Error(result.error?.code ?? "PLAN_STEP_LOG_IMPORT_FAILED");
  return rows.length;
}
