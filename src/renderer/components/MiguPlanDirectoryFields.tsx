import React, { useCallback, useId } from "react";
import { MiguUploadDirectorySchema, type MiguPublishSelection } from "../../shared/migu";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import LoadingIndicator from "./LoadingIndicator";
import { miguErrorText } from "./MiguTemplateSelection";

export default function MiguPlanDirectoryFields({ selection, value, busy, onChange }: {
  selection?: MiguPublishSelection;
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
}) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const hintId = useId();
  const { accountId = "", templateId = "" } = selection ?? {};
  const readDefault = useCallback((): Promise<{ path: string | null }> => request("migu.planPath", { accountId, templateId }),
    [request, accountId, templateId]);
  const defaultDirectory = useCenterQuery(selection ? readDefault : null, {
    key: `migu.planPath:${data.mode}:${accountId}:${templateId}`, interval: 0,
  });
  const directory = MiguUploadDirectorySchema.safeParse(value);
  const usesDefaultDirectory = directory.success && !directory.data;
  return <div className="migu-feedback">
    <label>上传目录<input type="text" value={value} disabled={!selection || busy} maxLength={32767}
      aria-invalid={!directory.success} aria-describedby={hintId} placeholder="请输入或粘贴本机路径"
      onChange={event => onChange(event.target.value)} /></label>
    <p id={hintId} className="muted">{selection ? "执行时自动扫描上传目录及模板的 A/B 子目录。留空使用模板默认目录。" : "请先选择发布账号和模板。"}</p>
    {!directory.success && <p className="notice" role="alert">请输入有效的本机绝对路径。</p>}
    {usesDefaultDirectory && defaultDirectory.loading && <small role="status" className="muted"><LoadingIndicator label="正在读取模板默认目录…" /></small>}
    {defaultDirectory.value?.path && <small className="muted">模板默认目录 · <code>{defaultDirectory.value.path}</code></small>}
    {usesDefaultDirectory && defaultDirectory.value && !defaultDirectory.value.path && <p className="muted">请在配置中心设置下载目录，或输入自定义目录。</p>}
    {usesDefaultDirectory && !!defaultDirectory.error && <div className="migu-feedback">
      <p className="notice" role="alert">{miguErrorText(defaultDirectory.error, "无法读取模板默认目录。")}</p>
      <button type="button" disabled={busy} onClick={() => void defaultDirectory.refresh()}>重试读取目录</button>
    </div>}
  </div>;
}
