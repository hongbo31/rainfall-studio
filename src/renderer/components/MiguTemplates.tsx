import React, { useCallback, useEffect, useRef, useState } from "react";
import { COVER_RESOLUTION_MAX, COVER_RESOLUTION_MIN, coverResolutionInputSchema } from "../../shared/cover-handoff";
import {
  miguBatchLimit, miguCopyrightProofMode, miguCopyrightScopes, miguCoverResolution, miguCreatorDeclarations, miguGenres, miguLanguages,
  MiguTemplateInputSchema, type MiguTemplate,
} from "../../shared/migu";
import type { PromptSummary } from "../../shared/prompt-library";
import { useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import { formatCoverResolution } from "./ArtistProfileFields";
import HelpNote from "./HelpNote";
import { MiguBatchLimitSelect, miguErrorCode, miguErrorText, MiguTemplateReadError, useMiguTemplates } from "./MiguTemplateSelection";
import PlatformAutomationPanel from "./PlatformAutomationPanel";
import { PublicationCoverName, PublicationCoverPicker, uploadPublicationCover } from "./PublicationCoverPicker";
import "../platform-management.css";

type TemplateFields = Omit<MiguTemplate, "id" | "accountId" | "revision" | "copyrightProofMode" | "copyrightProofPath">;
type TemplateDraft = Omit<TemplateFields, "language" | "copyrightScope" | "creatorDeclaration" | "coverResolution"> & {
  language: TemplateFields["language"] | "";
  copyrightScope: TemplateFields["copyrightScope"] | "";
  creatorDeclaration: TemplateFields["creatorDeclaration"] | "";
  coverResolution: string;
};

const emptyTemplate: TemplateDraft = {
  name: "", promptTemplateId: "", language: "", instrumental: false, gender: "female", genres: [],
  copyrightScope: "", creatorDeclaration: "", aName: "", bName: "", batchLimit: miguBatchLimit,
  coverResolution: formatCoverResolution(miguCoverResolution),
  generateCover: true, coverAssetId: null,
};

function GenrePicker({ value, onChange }: {
  value: TemplateDraft["genres"];
  onChange: (genres: TemplateDraft["genres"]) => void;
}) {
  return <details className="migu-genres" onKeyDown={event => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }}>
    <summary>曲风流派 <span className="muted">{value.length ? value.join("、") : "选择曲风"}</span></summary>
    <div className="migu-genre-options" role="group" aria-label="曲风流派">
      {miguGenres.map(genre => <label key={genre} className="check">
        <input type="checkbox" checked={value.includes(genre)} onChange={event =>
          onChange(miguGenres.filter(option => option === genre ? event.target.checked : value.includes(option)))} />{genre}
      </label>)}
    </div>
  </details>;
}

function TemplateEditor({ accountId, template, onClose, onChanged }: {
  accountId: string;
  template?: MiguTemplate;
  onClose: () => void;
  onChanged: (message?: string) => void;
}) {
  const { data } = useStudio();
  const request = useStudioRequest();
  const loadPrompts = useCallback((): Promise<PromptSummary[]> => request("promptLibrary.list"), [request]);
  const prompts = useCenterQuery(loadPrompts, { key: `migu.prompts:${data.mode}`, interval: 0 });
  const [draft, setDraft] = useState<TemplateDraft>(() => {
    if (!template) return emptyTemplate;
    const { id, accountId, revision, copyrightProofMode, copyrightProofPath, ...draft } = template;
    return { ...draft, batchLimit: draft.batchLimit ?? miguBatchLimit,
      coverResolution: formatCoverResolution(draft.coverResolution ?? miguCoverResolution) };
  });
  const [saving, setSaving] = useState(false);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [issue, setIssue] = useState<{ code?: string; message: string }>();
  const flight = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { nameInput.current?.focus(); }, []);

  const promptChoices = prompts.value ?? [];
  const knownPrompt = promptChoices.some(prompt => prompt.id === draft.promptTemplateId);
  const fields = MiguTemplateInputSchema.shape;
  const badName = (["name", "aName", "bName"] as const).some(field =>
    draft[field].trim() && !fields[field].safeParse(draft[field]).success);
  const distinctNames = draft.aName.trim().normalize().toLocaleLowerCase("en-US") !==
    draft.bName.trim().normalize().toLocaleLowerCase("en-US");
  const { data: coverResolution } = coverResolutionInputSchema.safeParse(draft.coverResolution);
  const valid = draft.name.trim() && draft.aName.trim() && draft.bName.trim() && !badName && distinctNames && knownPrompt &&
    draft.language && draft.genres.length && draft.copyrightScope && draft.creatorDeclaration && coverResolution !== undefined &&
    (draft.generateCover || !!coverFile || !!draft.coverAssetId);

  function patch<K extends keyof TemplateDraft>(key: K, value: TemplateDraft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
  }

  const clearCoverIssue = () => setIssue(previous => previous?.code === "REVISION_CONFLICT" ? previous : undefined);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || flight.current || issue?.code === "REVISION_CONFLICT") return;
    flight.current = true;
    setSaving(true);
    setIssue(undefined);
    try {
      const coverAssetId = coverFile ? await uploadPublicationCover(request, coverFile, coverResolution!) : draft.coverAssetId;
      await request("migu.templates.save", {
        ...draft, accountId, coverResolution, coverAssetId, copyrightProofMode: miguCopyrightProofMode,
        name: draft.name.trim(), aName: draft.aName.trim(), bName: draft.bName.trim(),
        ...(template && { templateId: template.id, expectedRevision: template.revision }),
      });
      onChanged("风格模板已保存");
    } catch (cause) {
      setIssue({ code: miguErrorCode(cause), message: miguErrorText(cause,
        cause instanceof Error ? cause.message : "保存风格模板失败，请重试。") });
    } finally {
      flight.current = false;
      setSaving(false);
    }
  };

  return <PlatformAutomationPanel title={template ? "编辑咪咕风格模板" : "新增咪咕风格模板"}
    className="migu-template-editor" onClose={onClose} closeDisabled={saving}>
    <form className="migu-feedback" onSubmit={event => void save(event)}>
      <PublicationCoverPicker file={coverFile} assetId={draft.coverAssetId} disabled={saving}
        onChange={file => { setCoverFile(file); clearCoverIssue(); }}
        onRemove={() => {
          setCoverFile(null);
          setDraft(previous => ({ ...previous, coverAssetId: null, generateCover: true }));
          clearCoverIssue();
        }} />
      <fieldset className="migu-fields" aria-label="模板设置" disabled={saving}>
        <div>
          <label>模板名称<input ref={nameInput} required value={draft.name} maxLength={30}
            onChange={event => patch("name", event.target.value)} /></label>
          <HelpNote label="官网模板说明">官网已有同名模板时沿用官网设置。创建新模板时使用这里填写的发布配置。</HelpNote>
        </div>
        <label>提示词引擎<select value={draft.promptTemplateId} required disabled={prompts.loading}
          onChange={event => patch("promptTemplateId", event.target.value)}>
          <option value="">选择提示词引擎</option>
          {draft.promptTemplateId && !knownPrompt && <option value={draft.promptTemplateId} disabled>原提示词引擎不可用</option>}
          {promptChoices.map(prompt => <option key={prompt.id} value={prompt.id}>{prompt.name}</option>)}
        </select></label>
        <label>语种<select value={draft.language} required onChange={event =>
          patch("language", miguLanguages.find(language => language === event.target.value) ?? "")}>
          <option value="">选择语种</option>
          {miguLanguages.map(language => <option key={language}>{language}</option>)}
        </select></label>
        <label className="check migu-instrumental"><input type="checkbox" checked={draft.instrumental}
          onChange={event => patch("instrumental", event.target.checked)} />纯音乐</label>
        {!draft.instrumental && <label>演唱性别<select value={draft.gender}
          onChange={event => patch("gender", event.target.value === "male" ? "male" : "female")}>
          <option value="female">女声</option><option value="male">男声</option>
        </select></label>}
        <div className="migu-wide"><GenrePicker value={draft.genres} onChange={value => patch("genres", value)} /></div>
        <label>版权授权范围<select value={draft.copyrightScope} required onChange={event =>
          patch("copyrightScope", miguCopyrightScopes.find(scope => scope === event.target.value) ?? "")}>
          <option value="">选择版权授权范围</option>
          {miguCopyrightScopes.map(scope => <option key={scope}>{scope}</option>)}
        </select></label>
        <label>创作者声明<select value={draft.creatorDeclaration} required onChange={event =>
          patch("creatorDeclaration", miguCreatorDeclarations.find(declaration => declaration === event.target.value) ?? "")}>
          <option value="">选择创作者声明</option>
          {miguCreatorDeclarations.map(declaration => <option key={declaration}>{declaration}</option>)}
        </select></label>
        <label className="migu-wide">版权证明（可选）<select defaultValue={miguCopyrightProofMode}>
          <option value={miguCopyrightProofMode}>{miguCopyrightProofMode}</option>
        </select></label>
        <label>A名称<input required value={draft.aName} maxLength={fields.aName.maxLength ?? undefined}
          onChange={event => patch("aName", event.target.value)} /></label>
        <label>B名称<input required value={draft.bName} maxLength={fields.bName.maxLength ?? undefined}
          onChange={event => patch("bName", event.target.value)} /></label>
        <MiguBatchLimitSelect label="每批上传上限" value={draft.batchLimit} onChange={value => patch("batchLimit", value)} />
        <label>封面分辨率<input required value={draft.coverResolution} aria-invalid={coverResolution === undefined}
          maxLength={20} onChange={event => setDraft(previous => ({ ...previous,
            coverResolution: event.target.value, coverAssetId: null }))} /></label>
        <label>是否生成封面<select value={String(draft.generateCover)} onChange={event =>
          patch("generateCover", event.target.value === "true")}>
          <option value="true">是</option><option value="false">否</option>
        </select></label>
      </fieldset>
      {badName && <p className="notice" role="alert">模板名称、A名称和B名称须能用作文件夹名称。</p>}
      {!distinctNames && draft.aName.trim() && draft.bName.trim() && <p className="notice" role="alert">A名称和B名称须不同。</p>}
      {coverResolution === undefined && <p className="notice" role="alert">
        请输入边长为 {COVER_RESOLUTION_MIN}–{COVER_RESOLUTION_MAX} 像素的正方形尺寸，例如 1440 × 1440。
      </p>}
      {!draft.generateCover && !coverFile && !draft.coverAssetId &&
        <p className="notice" role="alert">请选择与封面分辨率一致的静态封面。</p>}
      {prompts.loading && <p className="muted" role="status">正在读取提示词引擎…</p>}
      {!!prompts.error && <div className="migu-feedback">
        <p className="notice" role="alert">读取提示词引擎失败，请重试。</p>
        <button type="button" onClick={() => void prompts.refresh()}>重试读取引擎</button>
      </div>}
      {prompts.value?.length === 0 && !prompts.error && <p className="muted" role="status">请先在配置中心创建提示词引擎。</p>}
      {issue && <div className="migu-feedback">
        <p className="notice" role="alert">{issue.message}</p>
        {issue.code === "REVISION_CONFLICT" && <button type="button" onClick={() => onChanged()}>返回模板列表</button>}
      </div>}
      <div className="button-row">
        <button type="submit" className="primary" disabled={!valid || saving || issue?.code === "REVISION_CONFLICT"}>
          {saving ? "正在保存…" : "保存模板"}
        </button>
      </div>
    </form>
  </PlatformAutomationPanel>;
}

export default function MiguTemplates({ accountId }: { accountId: string }) {
  const request = useStudioRequest();
  const query = useMiguTemplates(accountId);
  const [editor, setEditor] = useState<"new" | MiguTemplate>();
  const [deleting, setDeleting] = useState<MiguTemplate>();
  const [removing, setRemoving] = useState(false);
  const [deleteIssue, setDeleteIssue] = useState<{ code?: string; message: string }>();
  const [message, setMessage] = useState("");
  const flight = useRef(false);
  const addButton = useRef<HTMLButtonElement>(null);

  const changed = (message?: string) => {
    setEditor(undefined);
    setMessage(message ?? "");
    void query.refresh();
  };

  const remove = async (template: MiguTemplate) => {
    if (flight.current) return;
    flight.current = true;
    setRemoving(true);
    setDeleteIssue(undefined);
    try {
      await request("migu.templates.delete", { accountId, templateId: template.id, expectedRevision: template.revision });
      setDeleting(undefined);
      setMessage("风格模板已删除");
      await query.refresh();
      addButton.current?.focus();
    } catch (cause) {
      const code = miguErrorCode(cause);
      setDeleteIssue({ code, message: miguErrorText(cause, "删除风格模板失败，请重试。") });
      if (code === "REVISION_CONFLICT") void query.refresh();
    } finally {
      flight.current = false;
      setRemoving(false);
    }
  };

  return <section className="panel migu-templates" aria-label="咪咕风格模板">
    <div className="section-title">
      <h2>咪咕风格模板</h2>
      <button type="button" ref={addButton} aria-haspopup="dialog" onClick={() => { setMessage(""); setEditor("new"); }}>
        新增模板
      </button>
    </div>
    {query.loading && <p className="muted" role="status">正在读取风格模板…</p>}
    {!!query.error && <MiguTemplateReadError error={query.error} retry={() => void query.refresh()} />}
    {query.value?.length === 0 && !query.error && <p className="muted">暂无风格模板</p>}
    {!!query.value?.length && <ul className="migu-template-list" aria-label="风格模板列表" tabIndex={0}>
      {query.value.map(template => <li key={template.id}>
        <PublicationCoverName name={template.name} assetId={template.coverAssetId} />
        <div className="button-row">
          <button type="button" aria-label={`编辑模板 ${template.name}`} aria-haspopup="dialog"
            onClick={() => { setMessage(""); setEditor(template); }}>编辑</button>
          <button type="button" aria-label={`删除模板 ${template.name}`} aria-haspopup="dialog"
            onClick={() => { setDeleteIssue(undefined); setMessage(""); setDeleting(template); }}>删除</button>
        </div>
      </li>)}
    </ul>}
    {message && <p role="status">{message}</p>}
    {editor && <TemplateEditor accountId={accountId} template={editor === "new" ? undefined : editor}
      onClose={() => setEditor(undefined)} onChanged={changed} />}
    {deleting && <PlatformAutomationPanel title="删除风格模板" onClose={() => setDeleting(undefined)} closeDisabled={removing}>
      <p>删除「{deleting.name}」？</p>
      {deleteIssue && <p className="notice" role="alert">{deleteIssue.message}</p>}
      <div className="button-row">
        <button type="button" disabled={removing} onClick={() => setDeleting(undefined)}>取消</button>
        <button type="button" disabled={removing || deleteIssue?.code === "REVISION_CONFLICT"} onClick={() => void remove(deleting)}>
          {removing ? "正在删除…" : "确认删除"}
        </button>
      </div>
    </PlatformAutomationPanel>}
  </section>;
}
