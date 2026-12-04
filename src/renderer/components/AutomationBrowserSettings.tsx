import React, { useCallback, useId, useState } from "react";
import { automationPlatformNames, defaultAutomationBrowserMode, type AutomationBrowserPreference, type AutomationFailure } from "../../shared/automation-browser";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const missingScreenshot: Record<string, string> = {
  "no-page": "报错时没有可截图的页面",
  "private-page": "页面含登录或验证信息",
  "unapproved-page": "页面已离开平台官网",
  "page-navigated": "截图期间页面切换",
  "capture-timeout": "截图超时",
  "capture-unreadable": "页面截图不可读取",
};

export default function AutomationBrowserSettings() {
  const headingId = useId();
  const request = useStudioRequest();
  const readSettings = useCallback((): Promise<AutomationBrowserPreference> => request("automation.browser.settings"), [request]);
  const settings = useCenterQuery(readSettings, { key: "automation.browser.settings", interval: 0 });
  const readFailures = useCallback((): Promise<AutomationFailure[]> => request("automation.screenshot.list"), [request]);
  const failures = useCenterQuery(readFailures, { key: "automation.screenshot.list", interval: 10_000 });
  const [openError, setOpenError] = useState("");
  const [saved, setSaved] = useState<AutomationBrowserPreference>();
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<"saved" | "failed">();

  const save = async (mode: string) => {
    setSaving(true);
    setSaveResult(undefined);
    try {
      setSaved(await request("automation.browser.configure", { mode }));
      setSaveResult("saved");
    } catch { setSaveResult("failed"); }
    finally { setSaving(false); }
  };

  const open = async (id: string) => {
    setOpenError("");
    try { await request("automation.screenshot.open", { id }); }
    catch { setOpenError("无法打开截图，文件可能已过期。"); }
  };

  return <>
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId}>窗口显示方式</h2>
      <div className="form-grid">
        <select aria-labelledby={headingId} aria-busy={saving || settings.loading}
          disabled={saving || (!saved && !settings.value)}
          value={(saved ?? settings.value)?.mode ?? defaultAutomationBrowserMode}
          onChange={event => void save(event.currentTarget.value)}>
          <option value="visible">显示窗口</option>
          <option value="background">后台运行</option>
        </select>
      </div>
      {!!settings.error && <div className="button-row">
        <p role="alert">无法读取窗口显示方式。</p>
        <button type="button" onClick={() => void settings.refresh()}>重新读取设置</button>
      </div>}
      {saveResult === "saved" && <p role="status">已保存，下次启动自动化时生效。</p>}
      {saveResult === "failed" && <p role="alert">保存失败，请重试。</p>}
    </section>
    <section className="panel" aria-label="最近执行失败">
      <div className="button-row">
        <h2>最近执行失败</h2>
        <button type="button" onClick={() => void failures.refresh()}>刷新</button>
      </div>
      {openError && <p className="notice" role="alert">{openError}</p>}
      {!!failures.error && <p role="alert">无法读取执行截图。</p>}
      {failures.value?.length === 0 && <p className="muted">暂无失败记录</p>}
      {!!failures.value?.length && <ul>
        {failures.value.map(failure => <li key={failure.id}>
          <time dateTime={failure.at}>{new Date(failure.at).toLocaleString()}</time>
          {` · ${automationPlatformNames[failure.platform]} · ${failure.step}`}
          {failure.code && ` · ${failure.code}`} {failure.hasScreenshot
            ? <button type="button" aria-label={`查看截图 · ${automationPlatformNames[failure.platform]} · ${failure.step}`} onClick={() => void open(failure.id)}>查看截图</button>
            : <span className="muted">{missingScreenshot[failure.screenshotReason ?? ""] ?? "截图不可用"}</span>}
          {failure.runId && <details><summary>执行 ID</summary><code>{failure.runId}</code></details>}
        </li>)}
      </ul>}
    </section>
  </>;
}
