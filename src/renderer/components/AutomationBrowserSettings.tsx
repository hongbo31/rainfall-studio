import React, { useCallback, useEffect, useId, useState } from "react";
import { automationPlatformNames, defaultAutomationBrowserMode, type AutomationBrowserPreference, type AutomationFailureHistory } from "../../shared/automation-browser";
import { useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

const missingScreenshot: Record<string, string> = {
  "interrupted": "任务中断前未留下页面截图",
  "no-page": "报错时没有可截图的页面",
  "private-page": "页面含登录或验证信息",
  "unapproved-page": "页面已离开平台官网",
  "page-navigated": "截图期间页面切换",
  "capture-timeout": "截图超时",
  "capture-unreadable": "页面截图不可读取",
  "diagnostics-unavailable": "诊断文件写入失败",
};

const beijingTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export default function AutomationBrowserSettings() {
  const headingId = useId();
  const dateLabelId = useId();
  const request = useStudioRequest();
  const readSettings = useCallback((): Promise<AutomationBrowserPreference> => request("automation.browser.settings"), [request]);
  const settings = useCenterQuery(readSettings, { key: "automation.browser.settings", interval: 0 });
  const [requestedDate, setRequestedDate] = useState<string>();
  const [lastDays, setLastDays] = useState<AutomationFailureHistory["days"]>([]);
  const readHistory = useCallback((): Promise<AutomationFailureHistory> =>
    request("automation.screenshot.history", requestedDate ? { date: requestedDate } : {}), [request, requestedDate]);
  const history = useCenterQuery(readHistory, { key: "automation.screenshot.history:" + (requestedDate ?? ""), interval: 10_000 });
  const days = history.value?.days ?? lastDays;
  const today = days[0]?.date;
  const selectedDate = history.value?.date ?? requestedDate ?? today ?? "";
  const [openErrorDate, setOpenErrorDate] = useState<string>();
  const [saved, setSaved] = useState<AutomationBrowserPreference>();
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<"saved" | "failed">();

  useEffect(() => {
    if (!history.value) return;
    setLastDays(history.value.days);
    if (requestedDate && history.value.date !== requestedDate) setRequestedDate(undefined);
  }, [history.value, requestedDate]);

  const save = async (mode: string) => {
    setSaving(true);
    setSaveResult(undefined);
    try {
      setSaved(await request("automation.browser.configure", { mode }));
      setSaveResult("saved");
    } catch { setSaveResult("failed"); }
    finally { setSaving(false); }
  };

  const open = async (id: string, artifact?: 'html') => {
    setOpenErrorDate(undefined);
    try { await request("automation.screenshot.open", artifact ? { id, artifact } : { id }); }
    catch { setOpenErrorDate(selectedDate); }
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
        <button type="button" onClick={() => void history.refresh()}>刷新</button>
      </div>
      {days.length > 0 && <div className="form-grid">
        <label>
          <span id={dateLabelId}>日期（北京时间）</span>
          <select aria-labelledby={dateLabelId} value={selectedDate} onChange={event => {
            const date = event.currentTarget.value;
            setOpenErrorDate(undefined);
            setRequestedDate(date === today ? undefined : date);
          }}>
            {days.map(({ date, count }) => <option key={date} value={date}>
              {date === today && "今天 · "}{date} · {count} 条
            </option>)}
          </select>
        </label>
      </div>}
      {openErrorDate === selectedDate && <p className="notice" role="alert">无法打开诊断文件，文件可能已过期。</p>}
      {!!history.error && <p role="alert">无法读取失败记录。</p>}
      {history.loading && <p className="muted" role="status">正在读取失败记录…</p>}
      {history.value?.failures.length === 0 && <p className="muted">当天暂无失败记录</p>}
      {!!history.value?.failures.length && <ul>
        {history.value.failures.map(failure => <li key={failure.id}>
          <time dateTime={failure.at}>{beijingTime.format(new Date(failure.at))}</time>
          {` · ${automationPlatformNames[failure.platform]} · ${failure.step}`}
          {failure.code === "QISHUI_EXPORT_RECEIPT_UNKNOWN" ? " · 导出中断前" : failure.code && ` · ${failure.code}`} {failure.hasScreenshot
            ? <button type="button" aria-label={`查看截图 · ${automationPlatformNames[failure.platform]} · ${failure.step}`} onClick={() => void open(failure.id)}>查看截图</button>
            : <span className="muted">{missingScreenshot[failure.screenshotReason ?? ""] ?? "截图不可用"}</span>}
          {failure.hasHtml && <button type="button" onClick={() => void open(failure.id, "html")}>定位 HTML</button>}
          {failure.htmlReason && <span className="muted">{failure.htmlReason === "diagnostics-unavailable"
            ? " · HTML 写入失败" : " · HTML 不可读取"}</span>}
          {failure.runId && <details><summary>执行 ID</summary><code>{failure.runId}</code></details>}
        </li>)}
      </ul>}
    </section>
  </>;
}
