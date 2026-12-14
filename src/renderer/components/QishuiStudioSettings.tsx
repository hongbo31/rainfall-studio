import React, { useCallback, useRef, useState } from "react";
import { qishuiRegions, QishuiStyleInputSchema, type QishuiStudioSettings, type QishuiStyleTemplate } from "../../shared/qishui";
import { coverResolutionInputSchema } from "../../shared/cover-handoff";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import { useQishuiStyles } from "../use-qishui-styles";
import PlatformAutomationPanel from "./PlatformAutomationPanel";
import { formatCoverResolution } from "./ArtistProfileFields";
import { PublicationCoverName, PublicationCoverPicker, uploadPublicationCover } from "./PublicationCoverPicker";
import "../platform-management.css";

function StyleEditor({ accountId, template, onClose, onSaved }: {
  accountId: string;
  template?: QishuiStyleTemplate;
  onClose: () => void;
  onSaved: () => void;
}) {
  const request = useStudioRequest();
  const { data } = useStudio();
  const readPrompts = useCallback((): Promise<PromptSummary[]> => request("promptLibrary.list"), [request]);
  const prompts = useCenterQuery(readPrompts, { key: `qishui-prompts:${data.mode}`, interval: 0 });
  const [name, setName] = useState(template?.name ?? "");
  const [values, setValues] = useState<QishuiStudioSettings>(template?.settings ?? {
    accountId, promptTemplateId: null, songType: "vocal", region: "global", artistLink: "none", voice: "female",
  });
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [removeCover, setRemoveCover] = useState(false);
  const [resolutionText, setResolutionText] = useState(() => formatCoverResolution(template?.cover?.resolution ?? 1440));
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patch = (change: Partial<QishuiStudioSettings>) => setValues(previous => ({ ...previous, ...change }));
  const input = QishuiStyleInputSchema.safeParse({ ...values, name, templateId: template?.id });
  const missingPrompt = !!values.promptTemplateId && !prompts.value?.some(prompt => prompt.id === values.promptTemplateId);
  const { data: resolution } = coverResolutionInputSchema.safeParse(resolutionText);
  const savedCover = removeCover ? undefined : template?.cover;
  const replacesCover = !!savedCover && savedCover.resolution !== resolution;
  const coverReady = coverFile ? resolution !== undefined : !replacesCover;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (flight.current || !input.success || missingPrompt || !coverReady) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      const cover = coverFile && resolution !== undefined
        ? { assetId: await uploadPublicationCover(request, coverFile, resolution), resolution } : removeCover ? null : undefined;
      await request("qishui.studio.styles.save", { ...input.data, ...(cover !== undefined && { cover }) });
      onSaved();
    } catch (cause) {
      const code = (cause as { code?: string } | null)?.code;
      setError(code === "QISHUI_STYLE_NAME_DUPLICATE" ? "该账号已有同名模版。"
        : code === "PUBLICATION_COVER_RESOLUTION" ? "静态封面的尺寸须与封面分辨率一致。"
          : cause instanceof Error && !code ? cause.message : "保存模版失败，请重试。");
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  return <PlatformAutomationPanel title={template ? "编辑风格模版" : "新增风格模版"} closeDisabled={busy} onClose={onClose}>
    <form onSubmit={event => void save(event)}>
      <PublicationCoverPicker file={coverFile} assetId={savedCover?.assetId} disabled={busy}
        onChange={file => { setCoverFile(file); setError(""); }}
        onRemove={() => {
          setCoverFile(null);
          setRemoveCover(!!template?.cover);
          setError("");
        }} />
      <fieldset disabled={busy} className="qishui-style-fields">
        <label>模版名称<input required autoFocus value={name} maxLength={60} onChange={event => setName(event.target.value)} /></label>
        <label>提示词<select value={values.promptTemplateId ?? ""} disabled={prompts.loading || !!prompts.error}
          onChange={event => patch({ promptTemplateId: event.target.value || null })}>
          <option value="">不指定</option>
          {missingPrompt && <option value={values.promptTemplateId ?? ""} disabled>原提示词不可用</option>}
          {prompts.value?.map(prompt => <option key={prompt.id} value={prompt.id}>{prompt.name}</option>)}
        </select></label>
        {!!prompts.error && <button type="button" onClick={() => void prompts.refresh()}>重试读取提示词</button>}
        <label>创作类型<select value={values.songType}
          onChange={event => patch({ songType: event.target.value === "instrumental" ? "instrumental" : "vocal" })}>
          <option value="vocal">带歌词</option><option value="instrumental">纯音乐</option>
        </select></label>
        <label>发行范围<select value={values.region}
          onChange={event => patch({ region: event.target.value as QishuiStudioSettings["region"] })}>
          {Object.entries(qishuiRegions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>关联其他平台音乐人主页<select value={values.artistLink}>
          <option value="none">不关联</option>
        </select></label>
        <label>性别<select value={values.voice}
          onChange={event => patch({ voice: event.target.value === "male" ? "male" : "female" })}>
          <option value="male">男</option><option value="female">女</option>
        </select></label>
        <label>封面分辨率<input value={resolutionText} aria-invalid={!!coverFile && resolution === undefined}
          placeholder="例如 1440 × 1440" onChange={event => setResolutionText(event.target.value)} /></label>
        {!coverReady && <small role="status">{resolution === undefined ? "请输入有效的方形封面分辨率。"
          : "请为新的封面分辨率选择图片。"}</small>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="button-row">
        <button type="submit" className="primary" disabled={busy || !input.success || missingPrompt || !coverReady}>{busy ? "正在保存…" : "保存模版"}</button>
      </div>
    </form>
  </PlatformAutomationPanel>;
}

export default function QishuiStudioSettings({ accountId }: { accountId: string }) {
  const { notify } = useStudio();
  const styles = useQishuiStyles(accountId);
  const [editor, setEditor] = useState<"new" | QishuiStyleTemplate>();
  const close = () => setEditor(undefined);
  return <section className="panel local-artist-creator" aria-label="风格模版">
    <div className="section-title">
      <h2>风格模版</h2>
      <button type="button" aria-haspopup="dialog" disabled={styles.loading || !!styles.error}
        onClick={() => setEditor("new")}>新增模版</button>
    </div>
    {styles.loading && <p role="status">正在读取风格模版…</p>}
    {!!styles.error && <button type="button" onClick={() => void styles.refresh()}>重试读取模版</button>}
    {!styles.error && styles.value?.length === 0 && <p className="muted">暂无风格模版</p>}
    {!!styles.value?.length && <ul className="local-artist-list" aria-label="风格模版列表">
      {styles.value.map(template => <li className="row" key={template.id}>
        <PublicationCoverName name={template.name} assetId={template.cover?.assetId} />
        <button type="button" aria-haspopup="dialog" aria-label={`编辑 ${template.name}`}
          disabled={styles.loading || !!styles.error} onClick={() => setEditor(template)}>编辑</button>
      </li>)}
    </ul>}
    {editor && <StyleEditor accountId={accountId} template={editor === "new" ? undefined : editor}
      onClose={close} onSaved={() => {
        close();
        void styles.refresh();
        notify("风格模版已保存");
      }} />}
  </section>;
}
