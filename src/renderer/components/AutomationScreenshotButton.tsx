import React, { useCallback, useState } from "react";
import type { AutomationFailure } from "../../shared/automation-browser";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const screenshotReasons: Record<string, string> = {
  "private-layout": "敏感页面仅保留脱敏布局",
  "interrupted": "执行中断，未能保存中断前的页面",
  "no-page": "报错时没有可截图的页面",
  "private-page": "页面含登录或验证信息",
  "unapproved-page": "页面已离开平台官网",
  "page-navigated": "截图期间页面切换",
  "capture-timeout": "截图超时",
  "capture-unreadable": "页面截图不可读取",
  "diagnostics-unavailable": "失败截图保存失败",
};

export default function AutomationScreenshotButton({ screenshotId, screenshotReason }: {
  screenshotId?: string;
  screenshotReason?: string;
}) {
  const request = useStudioRequest();
  const [openFailed, setOpenFailed] = useState(false);
  if (!screenshotId) return <small className="muted">{screenshotReasons[screenshotReason ?? ""] ?? "截图不可用"}</small>;
  const open = async () => {
    setOpenFailed(false);
    try { await request("automation.screenshot.open", { id: screenshotId }); }
    catch { setOpenFailed(true); }
  };
  return <>
    <button type="button" onClick={() => void open()}>查看失败截图</button>
    {openFailed && <small role="alert">无法打开截图，文件可能已过期。</small>}
  </>;
}

export function useAutomationRunFailures(runId?: string, updatedAt?: string) {
  const request = useStudioRequest();
  const read = useCallback((): Promise<AutomationFailure[]> => request("automation.screenshot.list", { runId }), [request, runId]);
  return useCenterQuery(runId ? read : null, { key: `automation.screenshot.list:${runId}:${updatedAt ?? ""}`, interval: 0 }).value;
}

type StageEvidence = { id: string; stage: string; state: string; reason?: string; updatedAt?: string; platform?: string; browserError?: string };
const generationSteps = new Set(["opening", "login", "form", "upload", "waiting_existing_generation", "processing", "generation", "rename"]);
const downloadSteps = new Set(["opening", "download", "receive"]);
export const failedAutomationStage = ({state}: Pick<StageEvidence, "state">) =>
  ["failed", "unknown", "not_found", "blocked", "confirmed_unsent"].includes(state);

export function automationStageFailure(failures: AutomationFailure[] | undefined, stage: StageEvidence) {
  if (!failedAutomationStage(stage) || !failures?.length) return;
  const exact = failures.find(row => row.attemptId === stage.id);
  if (exact) return exact;
  const stageTime = Date.parse(stage.updatedAt ?? "");
  if (!Number.isFinite(stageTime)) return;
  // Legacy captures did not carry attempt identity. Require a scoped reason and nearby timestamp.
  const legacy = failures.filter(row => {
    if (row.attemptId || !row.code || Math.abs(Date.parse(row.at) - stageTime) > 30_000) return false;
    const sameReason = row.code === stage.reason || row.code === stage.browserError ||
      (row.code === "PLAN_MUSIC_FAILED" && stage.reason === "SUNO_CN_BROWSER_INTERRUPTED");
    if (!sameReason) return false;
    if (stage.stage === "music_submit") return generationSteps.has(row.step);
    if (stage.stage === "music_assets") return downloadSteps.has(row.step);
    if (stage.stage === "publication") return row.platform === stage.platform;
    return row.step === stage.stage;
  });
  if (legacy.length === 1) return legacy[0];
}

export function AutomationFailureScreenshot({ failure }: { failure?: AutomationFailure }) {
  return failure ? <AutomationScreenshotButton key={failure.id} screenshotId={failure.hasScreenshot ? failure.id : undefined}
    screenshotReason={failure.screenshotReason} /> : null;
}

export function AutomationStageScreenshot({ stage, result, failure }: {
  stage: Pick<StageEvidence, "state">;
  result?: { screenshotId?: unknown; screenshotReason?: unknown };
  failure?: AutomationFailure;
}) {
  if (!failedAutomationStage(stage)) return null;
  if (typeof result?.screenshotId === "string" && result.screenshotId)
    return <AutomationScreenshotButton key={result.screenshotId} screenshotId={result.screenshotId} />;
  if (failure?.hasScreenshot) return <AutomationFailureScreenshot failure={failure} />;
  if (typeof result?.screenshotReason === "string")
    return <AutomationScreenshotButton screenshotReason={result.screenshotReason} />;
  if (failure) return <AutomationFailureScreenshot failure={failure} />;
  return <small className="muted">未记录失败截图</small>;
}
