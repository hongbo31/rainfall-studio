import React, { useCallback } from "react";
import { miguErrors, type MiguTemplate } from "../../shared/migu";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";

export function miguErrorCode(cause: unknown) {
  return (cause as { code?: string } | null)?.code;
}

export function miguErrorText(cause: unknown, fallback: string) {
  const code = miguErrorCode(cause);
  return code && Object.hasOwn(miguErrors, code) ? miguErrors[code] : fallback;
}

export function useMiguTemplates(accountId?: string) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const read = useCallback((): Promise<MiguTemplate[]> => request("migu.templates.list", { accountId }),
    [accountId, request]);
  return useCenterQuery(accountId ? read : null, { key: `migu.templates:${data.mode}:${accountId ?? ""}`, interval: 0 });
}

export function MiguTemplateReadError({ error, retry }: { error: unknown; retry: () => void }) {
  return <div className="migu-feedback">
    <p className="notice" role="alert">{miguErrorText(error, "读取风格模板失败，请重试。")}</p>
    <button type="button" onClick={retry}>重试读取模板</button>
  </div>;
}

export function MiguTemplateSelect({ query, value, onChange, disabled, onManage }: {
  query: ReturnType<typeof useMiguTemplates>;
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  onManage: () => void;
}) {
  const templates = query.value ?? [];
  return <div className="migu-feedback">
    <label>风格模板<select value={value} disabled={disabled || query.loading || !templates.length}
      onChange={event => onChange(event.target.value)}>
      <option value="">选择风格模板</option>
      {value && !templates.some(template => template.id === value) &&
        <option value={value} disabled>{query.loading ? "正在读取原模板…" : "原模板不可用"}</option>}
      {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
    </select></label>
    {query.loading && <p className="muted" role="status">正在读取风格模板…</p>}
    {!!query.error && <MiguTemplateReadError error={query.error} retry={() => void query.refresh()} />}
    {query.value && !query.error && !templates.length && <div className="migu-feedback">
      <p className="muted" role="status">该账号暂无风格模板。</p>
      <button type="button" disabled={disabled} onClick={onManage}>管理风格模板</button>
    </div>}
  </div>;
}
