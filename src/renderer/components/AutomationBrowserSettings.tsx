import React, { useCallback, useId, useState } from "react";
import { defaultAutomationBrowserMode, type AutomationBrowserPreference } from "../../shared/automation-browser";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

export default function AutomationBrowserSettings() {
  const headingId = useId();
  const request = useStudioRequest();
  const readSettings = useCallback((): Promise<AutomationBrowserPreference> => request("automation.browser.settings"), [request]);
  const settings = useCenterQuery(readSettings, { key: "automation.browser.settings", interval: 0 });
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

  return <section className="panel" aria-labelledby={headingId}>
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
  </section>;
}
