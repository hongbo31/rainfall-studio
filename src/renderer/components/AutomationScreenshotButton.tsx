import React, { useCallback, useState } from "react";
import type { AutomationFailure, AutomationPlatform } from "../../shared/automation-browser";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const screenshotReasons: Record<string, string> = {
  "no-page": "报错时没有可截图的页面",
  "private-page": "页面含登录或验证信息",
  "unapproved-page": "页面已离开平台官网",
  "page-navigated": "截图期间页面切换",
  "capture-timeout": "截图超时",
  "capture-unreadable": "页面截图不可读取",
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

export function AutomationRunScreenshot({ runId, platform }: { runId: string; platform: AutomationPlatform }) {
  const request = useStudioRequest();
  const read = useCallback((): Promise<AutomationFailure[]> => request("automation.screenshot.list"), [request]);
  const failures = useCenterQuery(read, { key: "automation.screenshot.list", interval: 0 });
  const failure = failures.value?.find(item => item.runId === runId && item.platform === platform);
  return failure ? <AutomationScreenshotButton key={failure.id} screenshotId={failure.hasScreenshot ? failure.id : undefined}
    screenshotReason={failure.screenshotReason} /> : null;
}
