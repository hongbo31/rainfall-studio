import { styleSummary } from "../../shared/lyric-styles";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { imageApiModels, supportsImageApiModel, type ApiProfile } from "../../shared/api-profiles";
import { defaultFanqieDirectoryPreferences, fanqieDirectoryPreferencesSchema,
  type FanqieDirectoryPreferences } from "../../shared/fanqie-downloads";
import type { GenerationRole } from "../../shared/generation-config";
import { artistSongType, type ArtistProfile, type SecondSinger } from "../../shared/local-artist";
import { defaultDoubaoLyricOptions, DoubaoLyricOptionsSchema } from "../../shared/doubao-lyrics";
import { doubaoLyricsNode, isDoubaoLyricWorkflow, isTianyinLyricWorkflow, tianyinLyricsNode, tianyinBeforeNaming, tianyinLyricUpstream } from "../../shared/plan-workflow-graph";
import { DoubaoLyricFields } from "./DoubaoLyricAutomation";
import { TianyinLyricFields } from "./TianyinLyricFields";
import { defaultTianyinLyricOptions, TianyinLyricOptionsSchema, type TianyinLyricOptions } from "../../shared/tianyin-lyrics";
import { doubaoReviewOptions } from "./DoubaoOptionalReview";
import { miguBatchLimit, MiguBatchLimitSchema, MiguUploadDirectorySchema, type PublicationDownloadTarget } from "../../shared/migu";
import { accountSupportsTarget, type PlatformAccount } from "../../shared/platform-accounts";
import { platformTargets, type PlatformConfiguration, type PlatformTarget } from "../../shared/platform-config";
import { imageApiProviders, imageCredentialProfiles } from "../../shared/platform-image";
import type { ImageApiProviderId } from "../../shared/platform-image";
import { useImageCredential } from "../image-credential";
import {
  connectedPlanWorkflowGraph, planGenerationCountLimit, PlanGenerationCountSchema, PlanWorkflowGraphSchema,
  type PlanCenterPlan, type PlanCenterPlanInput, type PlanWorkflowGraph, type PlanWorkflowPublicationTarget,
} from "../../shared/plan-center";
import { isQishuiStudioWorkflow, localPublicationPlatform, qishuiStudioNode, qishuiStudioUsesLyrics, workflowProvider, workflowPublicationPlatforms, workflowSequence } from "../../shared/plan-workflow-graph";
import { QishuiAiSongSchema, qishuiAiVideoModels, qishuiInstrumentalStyleSuffix, qishuiModels, qishuiPromptLimit, qishuiRegions,
  resolveQishuiPlanStyle, type QishuiAiSongInput, type QishuiStudioInput } from "../../shared/qishui";
import { useQishuiStyles } from "../use-qishui-styles";
import { browserMusicProvider, browserMusicProviders, defaultWorkflowQishuiAiInputs, defaultWorkflowQishuiInputs, withoutWorkflowLyrics,
  workflowBrowserMusic, workflowLyricComposition, workflowLyricFields, workflowQishuiInputFields, workflowQishuiInputsComplete,
  tianyinNeedsUpstream, workflowSourceIsLyrics,
  type WorkflowBrowserMusic, type WorkflowNodeOutput, type WorkflowQishuiAiInputs, type WorkflowQishuiInputs, type WorkflowQishuiRelease } from "../../shared/plan-workflow-fields";
import { musicUpstreamOutputs, publicationWorkflowHandler, qishuiReleaseSources, workflowNodesCatalog, type WorkflowNodeDefinition } from "../../shared/platform-directory";
import type { PromptSummary, SavedPrompt } from "../../shared/prompt-library";
import { fanqieScope } from "../fanqie-accounts";
import { names, useStudio, useStudioRequest } from "../context";
import { neteaseAlbumSchemas, neteaseTemplateSchema } from "../../shared/netease-album";
import { usePlanWorkflowArtists } from "../use-plan-workflow-artists";
import { fanqieStyleName } from "../fanqie-style-name";
import { useCenterQuery } from "../use-center-query";
import { usePublicationPlatforms } from "../use-publication-platforms";
import { workflowNodePlatformKey } from "../../shared/membership-policy";
import { membershipPolicyIssue, policyUnavailable, readMembershipPolicy } from "../membership-policy-view";
import FanqieBatchFields, { type FanqieBatchDraft } from "./FanqieBatchFields";
import MiguPlanDirectoryFields from "./MiguPlanDirectoryFields";
import { miguCreationFields, miguErrorText, MiguTemplateSelect, useMiguTemplates } from "./MiguTemplateSelection";
import PlanWorkflowCanvas from "./PlanWorkflowCanvas";
import LoadingIndicator from "./LoadingIndicator";

const genderLabels = { female: "女声", male: "男声", other: "其他" };
const modeLabels = { inspiration: "输入灵感", musician: "按艺人信息" };
const defaultSchedule = { kind: "daily", localTime: "09:00" } as const;
const musicInputLabels = { title: "歌名", alternateTitle: "B 版歌名（可选）", style: "音乐风格", lyrics: "歌词" } as const;
const qishuiInputLabels = { title: "歌名一", alternateTitle: "歌名二", inspiration: "灵感", style: "风格描述", lyrics: "歌词" } as const;
const excludedStudioReleaseLinkFields = new Set(["writingMode", "title", "alternateTitle", "conversationUrl"]);
const isSelectableQishuiReleaseLink = ({ nodeId, field }: { nodeId: string; field: string }) =>
  nodeId !== qishuiStudioNode || !excludedStudioReleaseLinkFields.has(field);
type AiNamedMaterial = QishuiAiSongInput["materials"]["characters"][number];
const emptyAiNamedMaterial = (): AiNamedMaterial => ({ path: "", name: "" });
const emptyAiSong = (): QishuiAiSongInput => ({ modelCategory: "auto", inspiration: "",
  materials: { referenceImages: [], characters: [], scenes: [] } });

function AiSongPathEntries({ label, paths, max, onChange }: {
  label: string; paths: string[]; max: number; onChange: (paths: string[]) => void;
}) {
  return <fieldset className="plan-workflow-ai-materials" aria-label={label}>
    <legend>{label} · 最多 {max} 项</legend>
    {paths.map((path, index) => <div className="form-grid" key={index}>
      <label>{label}地址 {index + 1}<input maxLength={32767} value={path} placeholder="文件或目录地址"
        onChange={event => onChange(paths.map((item, at) => at === index ? event.target.value : item))} /></label>
      <button type="button" disabled={paths.length === 1} onClick={() => onChange(paths.filter((_, at) => at !== index))}>删除{label} {index + 1}</button>
    </div>)}
    <button type="button" disabled={paths.length >= max} onClick={() => onChange([...paths, ""])}>添加{label}</button>
  </fieldset>;
}

function AiSongNamedEntries({ label, entries, max, onChange }: {
  label: string; entries: AiNamedMaterial[]; max: number; onChange: (entries: AiNamedMaterial[]) => void;
}) {
  const update = (index: number, field: keyof AiNamedMaterial, value: string) =>
    onChange(entries.map((entry, at) => at === index ? { ...entry, [field]: value } : entry));
  return <fieldset className="plan-workflow-ai-materials" aria-label={label}>
    <legend>{label} · 最多 {max} 项</legend>
    {entries.map((entry, index) => <div className="form-grid" key={index}>
      <label>{label}地址 {index + 1}<input maxLength={32767} value={entry.path} placeholder="文件或目录地址"
        onChange={event => update(index, "path", event.target.value)} /></label>
      <label>{label}名称 {index + 1}<input maxLength={100} value={entry.name}
        onChange={event => update(index, "name", event.target.value)} /></label>
      <label>{label}描述 {index + 1}<textarea maxLength={2000} rows={2} value={entry.description ?? ""}
        onChange={event => update(index, "description", event.target.value)} /></label>
      {max > 1 && <button type="button" disabled={entries.length === 1}
        onClick={() => onChange(entries.filter((_, at) => at !== index))}>删除{label} {index + 1}</button>}
    </div>)}
    {max > 1 && <button type="button" disabled={entries.length >= max}
      onClick={() => onChange([...entries, emptyAiNamedMaterial()])}>添加{label}</button>}
  </fieldset>;
}
const musicInputLabel = (field: keyof typeof musicInputLabels, textMode = false) =>
  field === "style" && textMode ? "音乐风格 / 文生灵感来源" : musicInputLabels[field];
type ProfileIds = Partial<Record<GenerationRole, string | null>>;
type PlatformWorkflowCatalog = { nodes: readonly WorkflowNodeDefinition[]; profiles: ApiProfile[]; defaults: ProfileIds };

const profileLabel = (profile: ApiProfile) => profile.modelId ? `${profile.label} · ${profile.modelId}` : profile.label;

export function planWorkflowLabel(graph?: PlanWorkflowGraph, catalog = workflowNodesCatalog) {
  return workflowSequence(graph ?? connectedPlanWorkflowGraph)
    .map(step => step.map(id => catalog.find(node => node.id === id)?.label ?? id).join(" / ")).join(" → ");
}

function ReadonlyFields({ values }: { values: Record<string, string | undefined | null> }) {
  return <dl className="plan-workflow-fields">
    {Object.entries(values).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "未设置"}</dd></div>)}
  </dl>;
}

function singerFields(profile?: ArtistProfile, secondSinger?: SecondSinger) {
  return {
    ...(secondSinger ? { "A 版歌手": profile?.singer, "B 版歌手": secondSinger.name } : { 歌手: profile?.singer }),
    性别: profile?.gender && genderLabels[profile.gender],
  };
}

function musicianFields(profile?: ArtistProfile, genre?: string, template?: string) {
  return {
    提示词引擎: template, 风格: genre, 默认词作者: profile?.lyricist, 默认曲作者: profile?.composer,
    签约模式: profile?.contractMode === "exclusive" ? "独家签约" : profile?.contractMode === "non_exclusive" ? "非独家签约" : undefined,
    音色: profile?.voicePersona,
  };
}

function canonicalBrowserMusic(config: WorkflowBrowserMusic): WorkflowBrowserMusic {
  if (config.provider !== "suno_cn" || config.creationMode !== "text") return config;
  const { inspiration, ...inputs } = config.inputs;
  return { ...config, inputs: { ...inputs, style: inputs.style ?? inspiration } };
}

const lyricOutputs = (instrumental: boolean) => Object.entries(workflowLyricFields).filter(([key]) => !instrumental || key !== "lyrics");

function MusicNodeSettings({ config, accounts, instrumental, upstream, sourceOutputs, inherited, inheritedLabel, hasImageProfile, skipImage, onChange }: {
  config: WorkflowBrowserMusic; accounts: PlatformAccount[]; instrumental: boolean; upstream: string;
  sourceOutputs: WorkflowNodeOutput[];
  inherited?: Record<string, string | undefined | null>; inheritedLabel: string; hasImageProfile: boolean; skipImage?: boolean;
  onChange: (value: WorkflowBrowserMusic) => void;
}) {
  const outputs = sourceOutputs.filter(option => !instrumental || !workflowSourceIsLyrics(option.key));
  const inputs = instrumental ? withoutWorkflowLyrics(config.inputs) : config.inputs;
  const accountLabel = browserMusicProviders[config.provider].label + " 账号";
  const image = config.coverImage;
  const textMode = config.provider === "suno_cn" && config.creationMode === "text";
  return <>
    {inherited && <fieldset><legend>{inheritedLabel}</legend><ReadonlyFields values={inherited} /></fieldset>}
    <div className="form-grid plan-workflow-models">
    <label>{accountLabel}<select aria-label={accountLabel} value={config.accountId ?? ""} onChange={event =>
      onChange({ ...config, accountId: event.target.value || undefined })}>
      <option value="">{accounts.length ? "选择账号" : "暂无可用账号"}</option>
      {config.accountId && !accounts.some(account => account.id === config.accountId) &&
        <option value={config.accountId} disabled>原账号不可用</option>}
      {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>
    {!skipImage && <><label>提供商 / 渠道<select aria-label="提供商 / 渠道" value={image?.providerId ?? ""} onChange={event => {
      const provider = imageApiProviders.find(item => item.id === event.target.value);
      onChange({ ...config, coverImage: provider && { providerId: provider.id } });
    }}>
      <option value="">选择图像渠道</option>
      {imageApiProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
    </select></label>
    <label>图像模型<select aria-label="图像模型" value={image?.modelId ?? ""} disabled={!image} onChange={event => {
      if (image) onChange({ ...config, coverImage: { ...image, modelId: event.target.value || undefined } });
    }}>
      <option value="">选择图像模型</option>
      {imageApiModels(image?.providerId ?? null).map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
    </select></label></>}
    </div>
    {!skipImage && image && !hasImageProfile && <p className="muted" role="status">请在配置中心保存所选图像渠道的 API Key。</p>}
    <p className="muted">{upstream ? `上游节点 · ${upstream}` : "请先连接上游节点。"}</p>
    {config.provider === "suno_cn" && <label>苏诺创作模式<select aria-label="苏诺创作模式" value={config.creationMode}
      onChange={event => onChange({ ...config, creationMode: event.target.value === "text" ? "text" : "custom" })}>
      <option value="custom">自定义模式</option>
      <option value="text">文生音乐</option>
    </select></label>}
    <div className="form-grid plan-workflow-models">
      {(Object.keys(musicInputLabels) as (keyof typeof musicInputLabels)[])
        .filter(key => key !== "lyrics" || !instrumental && !textMode).map(key =>
        <label key={key}>{musicInputLabel(key, textMode)}<select aria-label={musicInputLabel(key, textMode)} disabled={!upstream}
          value={(key === "style" && textMode ? inputs.style ?? inputs.inspiration : inputs[key]) ?? ""} onChange={event => {
          const updatedInputs = { ...config.inputs, [key]: event.target.value || undefined };
          if (key === "style" && textMode) updatedInputs.inspiration = undefined;
          onChange({ ...config, inputs: updatedInputs });
        }}>
          <option value="">{key === "alternateTitle" ? "留空" : "选择上游字段"}</option>
          {outputs.map(({ key: field, label }) => <option key={field} value={field}>{label}</option>)}
        </select></label>)}
    </div>
  </>;
}

export function PlanWorkflowSummary({ plan, profiles, artistName }: {
  plan: PlanCenterPlan; profiles: Pick<ApiProfile, "id" | "label">[]; artistName?: string;
}) {
  const { data } = useStudio();
  const localPlatform = localPublicationPlatform(plan.workflow?.graph);
  const localTarget = plan.workflow?.publications?.find(target => target.platform === localPlatform);
  const templates = useMiguTemplates(localPlatform === "migu" ? localTarget?.accountId : undefined);
  const songType = plan.songType === "instrumental" ? "纯音乐" : "带歌词";
  if (!plan.workflow) {
    const source = { dot: "dot 素材", manual: "本地素材", provider: "模型创作", pule_prompt: "谱乐提示词", creation: "创作中心", workflow: "AI作词 → 创作中心" };
    return <ReadonlyFields values={{ 艺人信息: plan.artistSnapshot?.name ?? artistName, 内容渠道: source[plan.material.source],
      ...(plan.songType ? { 歌曲类型: songType } : {}) }} />;
  }
  if (plan.workflow.qishuiStudio) {
    const { qishuiStudio, qishuiStudioSnapshot } = plan.workflow;
    const account = (data.accounts as PlatformAccount[] | undefined)?.find(account => account.id === plan.workflow?.accountId);
    return <ReadonlyFields values={{
      发布平台: names.qishui, 发布账号: account?.name, 歌曲类型: songType,
      写歌模式: qishuiStudio.writingMode === "ai" ? "AI 写歌" : "经典创作模式",
      ...(qishuiStudio.styleFields?.length && { 灵感参考: qishuiStudio.styleFields
        .map(field => field === "description" ? "风格描述" : "歌词分析").join("、") }),
      ...(plan.workflow.titleOnly && { 作词模式: "只生成歌名" }),
      ...(qishuiStudio.writingMode === "ai" ? {} : {
        创作模式: qishuiStudio.creationMode === "professional" ? "专业模式" : "灵感创作" }),
      模型: qishuiStudio.writingMode === "ai" ? qishuiStudio.aiSong?.model ?? "自动" : qishuiStudio.model ?? "沿用官网选择",
      发行范围: qishuiStudioSnapshot && qishuiRegions[qishuiStudioSnapshot.region],
      风格模版: qishuiStudioSnapshot?.styleTemplateName ?? qishuiStudioSnapshot?.prompt?.name,
    }} />;
  }
  if (localPlatform) {
    const batch = localTarget?.fanqieBatch;
    const template = templates.value?.find(row => row.id === localTarget?.miguTemplateId);
    const miguLimit = localTarget?.miguBatchLimit ?? template?.batchLimit;
    return <ReadonlyFields values={{
      发布平台: names[localPlatform],
      发布账号: (data.accounts as PlatformAccount[] | undefined)?.find(account => account.id === plan.workflow?.accountId)?.name,
      ...(localPlatform === "netease" ? { 歌曲上传地址:localTarget?.neteaseUploadDirectory, 验证签约:"本人在官网确认" } : localPlatform === "migu" ? {
        风格模板: template?.name ?? (templates.loading ? "正在读取风格模板…" : "风格模板不可用"),
        上传目录: localTarget?.miguUploadDirectory ?? "模板默认目录（配置中心）",
        每批上传上限: miguLimit === undefined && templates.loading ? "正在读取…" : String(miguLimit ?? miguBatchLimit),
      } : { 作品来源: "配置中心的下载目录" }),
      ...(batch ? { 每批上传上限: String(batch.limit), 是否签约: batch.signContract ? "签署后继续" : "合同生成后继续" } : {}),
    }} />;
  }
  const { platform, downloadTarget, mode, inspiration } = plan.workflow;
  const browserConfig = workflowBrowserMusic(plan.workflow);
  const browser = browserConfig && canonicalBrowserMusic(browserConfig);
  const browserTextMode = browser?.provider === "suno_cn" && browser.creationMode === "text";
  const browserInputs = browser && (plan.songType === "instrumental" ? withoutWorkflowLyrics(browser.inputs) : browser.inputs);
  const snapshot = plan.workflowSnapshot;
  const templateCreation = platform === "migu" && !plan.artistId;
  const miguSource = snapshot?.miguCreation;
  const configured = (role: GenerationRole) => {
    const route = plan.routeSnapshot?.[role];
    return [profiles.find(profile => profile.id === route?.profileId)?.label, route?.modelId].filter(Boolean).join(" · ");
  };
  return <>
    <ReadonlyFields values={{
      ...(!templateCreation && { [platform === "fanqie" ? "风格模板" : "艺人信息"]: plan.artistSnapshot?.name ?? artistName }), 歌曲类型: songType, 账号: snapshot?.accountName,
      ...(platform ? { 平台: names[platform] } : {}),
      ...(downloadTarget && {
        生成目录的发布平台: names[downloadTarget.platform],
        生成目录的发布账号: data.accounts?.find((account: PlatformAccount) => account.id === downloadTarget.accountId)?.name,
        ...(downloadTarget.platform === "migu" && { 风格模板: miguSource?.templateName ?? snapshot?.downloadTemplateName }),
      }),
      ...(!templateCreation && plan.songType !== "instrumental" && snapshot?.artist ? singerFields(snapshot.artist, snapshot.secondSinger) : {}),
    }} />
    <details className="plan-workflow-summary">
      <summary>{planWorkflowLabel(plan.workflow.graph, data.platformWorkflow?.nodes)}</summary>
      <ReadonlyFields values={{
        ...(templateCreation ? { 提示词引擎: miguSource?.prompt.name ?? snapshot?.template?.name, 语种: miguSource?.language, 曲风: miguSource?.genres.join("、") }
          : musicianFields(snapshot?.artist, String(plan.artistSnapshot?.defaults.genre ?? ""), snapshot?.template?.name)),
        作词模式: plan.workflow.titleOnly ? "只生成歌名" : (templateCreation || platform === "fanqie") && mode === "musician" ? "按风格模板" : modeLabels[mode],
        ...(mode === "inspiration" ? { 创作灵感: inspiration } : {}),
        ...(plan.workflow.doubaoLyrics ? {
          豆包账号: data.accounts?.find((a: PlatformAccount) => a.id === plan.workflow?.doubaoLyrics?.accountId)?.name,
          豆包模式: plan.workflow.doubaoLyrics.mode === "fast" ? "快速" : "专家",
          自定义评分: String(plan.workflow.doubaoLyrics.reviewSettings?.targetScore ?? plan.workflow.doubaoLyrics.targetScore),
          循环次数: String(plan.workflow.doubaoLyrics.reviewSettings?.maxRounds ?? plan.workflow.doubaoLyrics.maxRounds),
        } : { 文本API: configured("text") }),
        封面图片配置: plan.outputs.cover ? configured("image") : "关闭",
        ...(browser ? {
          [browserMusicProviders[browser.provider].label + " 账号"]: data.accounts?.find((account: PlatformAccount) => account.id === browser.accountId)?.name,
          ...(browser.provider === "suno_cn" ? { 苏诺创作模式: browser.creationMode === "text" ? "文生音乐" : "自定义模式" } : {}),
          ...Object.fromEntries(Object.entries(browserInputs ?? {})
            .filter(([field]) => field !== "inspiration" && !(browserTextMode && field === "lyrics"))
            .map(([field, output]) => [musicInputLabel(field as keyof typeof musicInputLabels, browserTextMode),
              musicUpstreamOutputs(plan.workflow?.graph, "music:" + browser.provider).find(option => option.key === output)?.label ?? output])),
        } : { 音乐生成配置: configured("music") }),
      }} />
    </details>
  </>;
}

function ProfileSelect({ label, value, profiles, fallback, matching, onChange, blocked }: {
  label: string; value: string; profiles: ApiProfile[]; fallback?: ApiProfile; matching: boolean; onChange: (id: string) => void;
  blocked: (provider: string) => boolean;
}) {
  return <label>{label}<select value={value} onChange={event => onChange(event.target.value)}>
    <option value="" disabled={!!fallback && blocked(fallback.providerId)}>{matching ? "匹配配置" : "配置中心默认"}{fallback ? ` · ${profileLabel(fallback)}` : ""}</option>
    {value && !profiles.some(profile => profile.id === value) && <option value={value}>原配置不可用</option>}
    {profiles.map(profile => <option key={profile.id} value={profile.id} disabled={blocked(profile.providerId)}>{profileLabel(profile)}</option>)}
  </select></label>;
}

export default function PlanWorkflowForm({ initial, busy, error, onClose, onSave }: {
  initial?: PlanCenterPlan;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSave: (plan: PlanCenterPlanInput) => void;
}) {
  const { data, go, membershipPolicy, notify } = useStudio();
  const call = useStudioRequest();
  const publicationPlatforms = usePublicationPlatforms();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [doubaoOptions, setDoubaoOptions] = useState<typeof defaultDoubaoLyricOptions>(() => ({
    ...defaultDoubaoLyricOptions,
    accountId: initial?.workflow?.doubaoLyrics?.accountId ?? defaultDoubaoLyricOptions.accountId,
    mode: initial?.workflow?.doubaoLyrics?.mode ?? defaultDoubaoLyricOptions.mode,
    ...doubaoReviewOptions(initial?.workflow?.doubaoLyrics?.reviewSettings ?? initial?.workflow?.doubaoLyrics),
  }));
  const [platform, setPlatform] = useState<PlatformTarget | "">(initial?.workflow?.platform ?? "");
  const tianyinAccounts: PlatformAccount[] = (data.accounts ?? []).filter((account: PlatformAccount) => account.provider === "netease_tianyin");
  const savedTianyinAccountId = initial?.workflow?.tianyinLyrics?.accountId;
  const legacyTianyinAccount: PlatformAccount | undefined = savedTianyinAccountId
    ? (data.accounts ?? []).find((account: PlatformAccount) => account.id === savedTianyinAccountId && account.provider === "netease")
    : undefined;
  const [tianyinOptions, setTianyinOptions] = useState<TianyinLyricOptions>(() => ({
    ...defaultTianyinLyricOptions,
    accountId: initial?.workflow?.tianyinLyrics?.accountId ?? (tianyinAccounts.length === 1 ? tianyinAccounts[0].id : undefined),
    writer: initial?.workflow?.tianyinLyrics?.writer ?? defaultTianyinLyricOptions.writer,
    prompt: initial?.workflow?.tianyinLyrics?.prompt ?? "",
    promptSource: initial?.workflow?.tianyinLyrics?.promptSource ??
      (initial?.workflow?.tianyinLyrics ? { kind: "custom" } : undefined),
  }));
  const [artistId, setArtistId] = useState(initial?.artistId ?? "");
  const [selectedArtistAccountId, setSelectedArtistAccountId] = useState(initial?.workflow?.accountId ?? "");
  const [fallbackAccountId, setFallbackAccountId] = useState(initial?.workflow?.accountId ?? "");
  const [savedDownloadTarget, setSavedDownloadTarget] = useState(initial?.workflow?.downloadTarget);
  const [countValue, setCountValue] = useState(String(initial?.count ?? 1));
  const [workflow, setWorkflow] = useState<PlanWorkflowGraph>(() => initial?.workflow
    ? structuredClone(initial.workflow.graph ?? connectedPlanWorkflowGraph) : { nodes: [], edges: [] });
  const [selectedNodeId, setSelectedNode] = useState(() => {
    const localPlatform = localPublicationPlatform(initial?.workflow?.graph);
    return localPlatform ? `publish:${localPlatform}` : isQishuiStudioWorkflow(initial?.workflow?.graph) ? qishuiStudioNode : "";
  });
  const [qishuiDraft, setQishuiDraft] = useState<Omit<QishuiStudioInput, "accountId" | "requestId"> & { promptTemplateId?: string; styleTemplateId?: string }>(() => {
    const saved = initial?.workflow?.qishuiStudio;
    return { writingMode: "classic", creationMode: "inspiration", inspiration: "", style: "", lyrics: "",
      exportMode: "mixing-mastering", masteringStyle: "standard", ...saved,
      publication: saved?.publication ?? { platform: "qishui" } };
  });
  const qishuiWritingMode = qishuiDraft.writingMode ?? "classic";
  const [styleFields, setStyleFields] = useState(initial?.workflow?.qishuiStudio?.styleFields ?? []);
  const [qishuiRelease, setQishuiRelease] = useState<WorkflowQishuiRelease>(initial?.workflow?.qishuiRelease ?? {});
  const aiSong = qishuiDraft.aiSong ?? emptyAiSong();
  const setAiSong = (next: QishuiAiSongInput) => setQishuiDraft(previous => ({ ...previous, aiSong: next }));
  const [qishuiInputs, setQishuiInputs] = useState<WorkflowQishuiInputs>(() =>
    initial?.workflow?.qishuiStudio?.inputs ??
    (qishuiStudioUsesLyrics(initial?.workflow?.graph) ? defaultWorkflowQishuiInputs : {}));
  const [qishuiAiInputs, setQishuiAiInputs] = useState<WorkflowQishuiAiInputs>(() =>
    initial?.workflow?.qishuiStudio?.aiInputs ??
    (qishuiStudioUsesLyrics(initial?.workflow?.graph) ? defaultWorkflowQishuiAiInputs : { inspiration: [] }));
  const [qishuiAccountId, setQishuiAccountId] = useState(initial?.workflow?.qishuiStudio || initial?.workflow?.platform === "qishui"
    ? initial.workflow.accountId : "");
  const nodeSettings = useRef<HTMLFieldSetElement>(null);
  const [browserDraft, setBrowserDraft] = useState(() => {
    const config = workflowBrowserMusic(initial?.workflow);
    if (!config || !initial?.workflow?.pule || !initial.outputs.cover) return config;
    const image = initial.routeSnapshot?.image;
    const provider = imageApiProviders.find(item => item.id === image?.providerId);
    if (image?.source !== "override" || !image.profileId || !image.modelId || !provider ||
        !supportsImageApiModel(provider.id, image.modelId)) return config;
    return { ...config, coverImage: { providerId: provider.id, modelId: image.modelId, profileId: image.profileId } };
  });
  const [publicationChoices, setPublicationChoices] = useState<Partial<Record<PlatformTarget, PlanWorkflowPublicationTarget>>>(() =>
    Object.fromEntries(initial?.workflow?.publications?.map(target => [target.platform, target]) ?? []));
  const [miguBatchLimitDraft, setMiguBatchLimitDraft] = useState<string | undefined>(() => {
    const saved = publicationChoices.migu?.miguBatchLimit;
    return saved === undefined ? undefined : String(saved);
  });
  const [fanqieBatchDrafts, setFanqieBatchDrafts] = useState<Partial<Record<string, Partial<FanqieBatchDraft>>>>({});
  const [fanqieAccountDefaults, setFanqieAccountDefaults] = useState<{ accountId: string; batch: FanqieDirectoryPreferences }>();
  const [mode, setMode] = useState<"inspiration" | "musician">(initial?.workflow?.mode ?? "musician");
  const [namesOnly, setNamesOnly] = useState(!!initial?.workflow?.titleOnly);
  const [lyricFields, setLyricFields] = useState<("description" | "analysis")[]>(
    initial?.workflow?.lyricStyleFields ?? ["description", "analysis"]);
  const [inspiration, setInspiration] = useState(initial?.workflow?.inspiration ?? "");
  const [profileOverrides, setProfileOverrides] = useState(() => {
    const routing = initial?.routing;
    const savedOverride = (role: GenerationRole) => routing?.[role].source === "override" ? routing[role].profileId ?? "" : "";
    return { text: savedOverride("text"), image: savedOverride("image"), music: savedOverride("music") };
  });
  const [cover, setCover] = useState(initial?.outputs.cover ?? true);
  const [initialProfiles, setProfiles] = useState<ApiProfile[]>([]);
  const [initialDefaults, setDefaults] = useState<ProfileIds>({});
  const [loadError, setLoadError] = useState(false);
  const [refreshingMiguSource, setRefreshingMiguSource] = useState(false);
  const localPlatform = localPublicationPlatform(workflow);
  const qishuiStudio = isQishuiStudioWorkflow(workflow);
  const qishuiSetup = qishuiStudio || (platform === "qishui" &&
    workflow.nodes.every(id => id === "lyrics" || id === doubaoLyricsNode || id === tianyinLyricsNode || id.startsWith("text:")));
  const qishuiUpstream = workflow.edges.find(edge => edge.to === qishuiStudioNode)?.from;
  const studioWithLyrics = !!qishuiUpstream;
  const qishuiAdvanced = qishuiDraft.creationMode === "professional";
  const localPublication = !!localPlatform;
  const miguCreation = !qishuiStudio && !localPublication && platform === "migu";
  const miguScope = localPlatform === "migu" || miguCreation;
  const miguLinked = !localPublication && workflow.nodes.includes("publish:migu");
  const showGeneration = !qishuiSetup && !localPublication && (!miguScope || workflow.nodes.length > 0);
  const directory: PlatformWorkflowCatalog | undefined = data.platformWorkflow;
  const hasDirectory = !!directory;
  const loadPrompts = useCallback((): Promise<PromptSummary[]> => call("promptLibrary.list"), [call]);

  useEffect(() => {
    if (hasDirectory || !showGeneration && !studioWithLyrics) return;
    let current = true;
    void Promise.allSettled([call("apiProfile.list"), call("generationConfig.read")])
      .then(([list, config]) => {
        if (!current) return;
        if (list.status === "fulfilled" && list.value) setProfiles(list.value);
        if (config.status === "fulfilled" && config.value) setDefaults(config.value.roles);
        setLoadError([list, config].some(result => result.status === "rejected"));
      });
    return () => { current = false; };
  }, [call, hasDirectory, showGeneration, studioWithLyrics]);
  useEffect(() => {
    nodeSettings.current?.scrollIntoView({ block: "nearest" });
  }, [selectedNodeId]);

  const accounts: PlatformAccount[] = data.accounts ?? [];
  const doubaoAccounts = accounts.filter(row => row.provider === "doubao_web");
  const useDoubao = isDoubaoLyricWorkflow(workflow);
  const validDoubao = DoubaoLyricOptionsSchema.safeParse(doubaoOptions).success &&
    doubaoAccounts.some(row => row.id === doubaoOptions.accountId);
  const useTianyin = isTianyinLyricWorkflow(workflow);
  const tianyinUpstream = tianyinLyricUpstream(workflow);
  const tianyinAccountId = tianyinOptions.accountId ?? (tianyinAccounts.length === 1 ? tianyinAccounts[0].id : undefined);
  const catalog = directory?.nodes ?? workflowNodesCatalog;
  const platformBlocked = (key: string) => !!membershipPolicyIssue(membershipPolicy, "platforms", key);
  const canvasCatalog = membershipPolicy?.required ? catalog.map(node => {
    const issue = membershipPolicyIssue(membershipPolicy, "platforms", workflowNodePlatformKey(node.id));
    return issue ? { ...node, available: false, reason: issue } : node;
  }) : catalog;
  const authorizeAdd = membershipPolicy?.required ? async (id: string) => {
    const access = await readMembershipPolicy().catch(() => undefined);
    const issue = access
      ? membershipPolicyIssue(access, "modules", "plans") ?? membershipPolicyIssue(access, "platforms", workflowNodePlatformKey(id))
      : policyUnavailable;
    if (issue) notify(issue);
    return !issue;
  } : undefined;
  const afterWriter = tianyinBeforeNaming(workflow);
  const namingActive = namesOnly && workflow.nodes.includes("lyrics") && !useDoubao;
  const profiles = directory?.profiles ?? initialProfiles;
  const defaults = directory?.defaults ?? initialDefaults;
  const configurations: PlatformConfiguration[] = data.platformConfigurations ?? [];

  const publicationNodeTargets = workflowPublicationPlatforms(workflow).filter((id): id is PlatformTarget => platformTargets.some(target => target === id));
  const titleOf = (id: string) => catalog.find(node => node.id === id)?.label ?? id;
  const publicationAccounts = (platform: PlatformTarget) => accounts.filter(row => accountSupportsTarget(row.provider, platform));
  const qishuiGeneratorAccounts = accounts.filter(row => row.provider === "miaoxiang");
  const legacyQishuiGeneratorAccount = accounts.find(row => row.id === qishuiAccountId && row.provider === "qishui");
  const qishuiPublicationPlatform = qishuiDraft.publication.platform;
  const qishuiPublicationPlatformLabel = publicationPlatforms.find(item => item.id === qishuiPublicationPlatform)?.label ??
    (qishuiPublicationPlatform === "qishui" ? "汽水音乐" : qishuiPublicationPlatform === "migu" ? "咪咕音乐" :
      qishuiPublicationPlatform === "fanqie" ? "番茄音乐" : "发布平台");
  const qishuiPublicationChoices = publicationAccounts(qishuiPublicationPlatform);
  const qishuiPublicationAccountId = "accountId" in qishuiDraft.publication
    ? qishuiDraft.publication.accountId ?? "" : "";
  const qishuiGraphPublications = publicationNodeTargets;
  const qishuiReleaseLinked = workflow.edges.some(edge => edge.from === qishuiStudioNode && edge.to === "publish:qishui");
  const qishuiReleaseOptions = qishuiReleaseLinked ? qishuiReleaseSources(workflow) : [];
  const qishuiLinkOptions = qishuiReleaseOptions.filter(isSelectableQishuiReleaseLink);
  const releaseLinkKey = (source: { nodeId: string; field: string }) => JSON.stringify([source.nodeId, source.field]);
  const releaseLink = qishuiRelease.link && isSelectableQishuiReleaseLink(qishuiRelease.link) ? qishuiRelease.link : undefined;
  const releaseLinkValue = releaseLink ? releaseLinkKey(releaseLink) : "";
  const releaseLyrics = qishuiRelease.lyrics;
  const lyricSourceValue = releaseLyrics ? releaseLinkKey(releaseLyrics) : "";
  const lyricSources = qishuiReleaseOptions.filter(
    (source): source is typeof source & NonNullable<WorkflowQishuiRelease["lyrics"]> =>
      source.field === "lyrics" || source.field === "style",
  );
  const releaseLinkReady = !releaseLink || qishuiLinkOptions.some(option => releaseLinkKey(option) === releaseLinkValue);
  const releaseLyricsReady = !releaseLyrics || lyricSources.some(option => releaseLinkKey(option) === lyricSourceValue);
  const qishuiPublicationGraphMatches = qishuiGraphPublications.length === 0 ||
    qishuiGraphPublications.length === 1 && qishuiGraphPublications[0] === qishuiPublicationPlatform;
  const qishuiMiguTemplates = useMiguTemplates(qishuiSetup && qishuiPublicationPlatform === "migu"
    ? qishuiPublicationAccountId : undefined);
  const qishuiMiguTemplate = qishuiMiguTemplates.value?.find(row => row.accountId === qishuiPublicationAccountId &&
    row.id === (qishuiDraft.publication.platform === "migu" ? qishuiDraft.publication.templateId : undefined));
  const qishuiFanqieArtists = usePlanWorkflowArtists(qishuiSetup && ["fanqie","netease"].includes(qishuiPublicationPlatform) && !!qishuiPublicationAccountId,
    qishuiPublicationAccountId, "artistId" in qishuiDraft.publication ? qishuiDraft.publication.artistId : "");
  const studioArtists = qishuiFanqieArtists.choices.filter(row => !!qishuiPublicationAccountId && row.accountId === qishuiPublicationAccountId);
  const qishuiFanqieArtist = studioArtists.find(row => row.id ===
    ("artistId" in qishuiDraft.publication ? qishuiDraft.publication.artistId : undefined));
  const qishuiFanqieCover = qishuiFanqieArtist?.defaults as { generateCover?: boolean; coverAssetId?: string } | undefined;
  const qishuiGeneratesCover = qishuiPublicationPlatform === "migu" ? qishuiMiguTemplate?.generateCover !== false
    : qishuiPublicationPlatform === "fanqie" ? qishuiFanqieCover?.generateCover !== false : false;
  const qishuiStaticCoverAssetId = qishuiPublicationPlatform === "migu" ? qishuiMiguTemplate?.coverAssetId
    : qishuiFanqieCover?.coverAssetId;
  const qishuiTargetStyles = useQishuiStyles(qishuiSetup && qishuiPublicationPlatform === "qishui"
    ? qishuiPublicationAccountId : undefined);
  const qishuiTargetStyle = resolveQishuiPlanStyle(qishuiTargetStyles.value ?? [], {
    styleTemplateId: qishuiDraft.publication.platform === "qishui"
      ? qishuiDraft.publication.styleTemplateId ?? (qishuiPublicationAccountId === qishuiAccountId ? qishuiDraft.styleTemplateId : undefined) : undefined,
    promptTemplateId: qishuiDraft.publication.platform === "qishui" && qishuiPublicationAccountId === qishuiAccountId
      ? qishuiDraft.promptTemplateId : undefined,
  });
  const qishuiTargetSongType = qishuiMiguTemplate ? qishuiMiguTemplate.instrumental ? "instrumental" : "vocal"
    : qishuiFanqieArtist ? artistSongType(qishuiFanqieArtist.defaults)
      : qishuiTargetStyle?.settings.songType;
  const qishuiInstrumentalRelease = qishuiPublicationPlatform === "qishui" && qishuiTargetSongType === "instrumental";
  const qishuiReleaseReady = !qishuiReleaseLinked || (qishuiInstrumentalRelease || releaseLinkReady) && releaseLyricsReady;
  const qishuiStyleLimit = qishuiTargetSongType === "instrumental"
    ? qishuiPromptLimit - qishuiInstrumentalStyleSuffix.length : qishuiPromptLimit;
  const qishuiTargetVoice = qishuiMiguTemplate?.gender ??
    (qishuiFanqieArtist?.defaults?.voice === "male" || qishuiFanqieArtist?.defaults?.voice === "female"
      ? qishuiFanqieArtist.defaults.voice : qishuiFanqieArtist?.profile?.gender === "male" || qishuiFanqieArtist?.profile?.gender === "female"
        ? qishuiFanqieArtist.profile.gender : undefined) ?? qishuiTargetStyle?.settings.voice;
  const qishuiEngine = qishuiDraft.publication.platform === "migu" ? qishuiMiguTemplate
    : "artistId" in qishuiDraft.publication ? qishuiFanqieArtist : qishuiTargetStyle?.settings;
  const qishuiPromptId = qishuiEngine?.promptTemplateId;
  const readQishuiPrompt = useCallback((): Promise<SavedPrompt | null> => qishuiPromptId
    ? call("promptLibrary.get", { id: qishuiPromptId }) : Promise.resolve(null), [call, qishuiPromptId]);
  const qishuiPromptQuery = useCenterQuery(qishuiPromptId ? readQishuiPrompt : null,
    { key: `qishui-plan-prompt:${data.mode}:${qishuiPromptId ?? ""}`, interval: 0 });
  const qishuiPrompt = styleSummary(qishuiEngine?.lyricStyleId) ??
    (!qishuiPromptQuery.error && qishuiPromptQuery.value?.content.trim() ? qishuiPromptQuery.value : undefined);
  const imageProfileOptions = profiles.filter(profile => profile.kind === "image" &&
    supportsImageApiModel(profile.providerId, profile.modelId));
  const qishuiImageChoice = qishuiDraft.coverImage;
  const imageProviderId = qishuiImageChoice?.providerId ?? imageApiProviders.find(provider =>
    imageProfileOptions.some(profile => profile.providerId === provider.id))?.id;
  const qishuiImageProfiles = imageProviderId ? imageCredentialProfiles(profiles, imageProviderId, defaults.image) : [];
  const qishuiImageProfileId = qishuiImageChoice?.profileId ?? qishuiImageProfiles[0]?.id;
  const qishuiImageCredential = useImageCredential(imageProviderId, false, qishuiImageProfileId);
  const qishuiImageProfile = qishuiImageProfiles.find(profile => profile.id === qishuiImageProfileId);
  const qishuiImageModelId = qishuiImageChoice?.modelId ?? qishuiImageCredential.profile?.modelId ??
    imageApiModels(imageProviderId ?? null)[0]?.id;
  useEffect(() => {
    if (!qishuiSetup || qishuiAccountId || !qishuiGeneratorAccounts.length) return;
    const configured = qishuiGeneratorAccounts.find(account => account.provider === "miaoxiang") ?? qishuiGeneratorAccounts[0];
    setQishuiAccountId(configured.id);
  }, [qishuiSetup, qishuiAccountId, qishuiGeneratorAccounts.map(account => account.id).join("|")]);
  const defaultAccount = (target: PlatformTarget) => {
    const options = publicationAccounts(target);
    const configured = configurations.find(config => config.target === target)?.accountId;
    return options.find(row => row.id === configured)?.id ?? (options.length === 1 ? options[0].id : "");
  };
  const miguChoice: PlanWorkflowPublicationTarget = publicationChoices.migu ?? {
    platform: "migu",
    accountId: savedDownloadTarget?.platform === "migu" ? savedDownloadTarget.accountId : defaultAccount("migu"),
    miguTemplateId: savedDownloadTarget?.platform === "migu" ? savedDownloadTarget.templateId : undefined,
  };
  const miguDirectory = MiguUploadDirectorySchema.safeParse(miguChoice.miguUploadDirectory ?? "");
  const usesMiguDestination = miguScope || miguLinked;
  const destination = usesMiguDestination ? {
    platform: "migu" as const, accountId: miguChoice.accountId, templateId: miguChoice.miguTemplateId,
  } : savedDownloadTarget;
  const downloadAccounts = destination ? publicationAccounts(destination.platform) : [];
  const downloadAccount = downloadAccounts.find(row => row.id === destination?.accountId);
  const miguTemplates = useMiguTemplates((miguScope || showGeneration) && destination?.platform === "migu" ? downloadAccount?.id : undefined);
  const miguTemplate = !miguTemplates.error && destination?.platform === "migu"
    ? miguTemplates.value?.find(row => row.accountId === downloadAccount?.id && row.id === destination.templateId) : undefined;
  const miguBatchLimitValue = miguBatchLimitDraft ?? String(miguTemplate?.batchLimit ?? miguBatchLimit);
  const miguLimit = MiguBatchLimitSchema.safeParse(Number(miguBatchLimitValue)).data;
  const downloadTarget: PublicationDownloadTarget | undefined = showGeneration && downloadAccount ? (
    destination?.platform === "fanqie" ? { platform: "fanqie", accountId: downloadAccount.id }
      : miguTemplate ? { platform: "migu", accountId: downloadAccount.id, templateId: miguTemplate.id } : undefined
  ) : undefined;
  const scopedPlatform = miguScope ? "" : platform;
  const scopedAccounts = scopedPlatform ? publicationAccounts(scopedPlatform) : [];
  const scopedAccount = scopedAccounts.find(row => row.id === fallbackAccountId);
  const artistLookup = usePlanWorkflowArtists(showGeneration && !miguCreation && (!scopedPlatform || !!scopedAccount), scopedAccount?.id, artistId);
  const fanqieSource = qishuiSetup && qishuiPublicationPlatform === "fanqie" ? qishuiFanqieArtists
    : showGeneration && scopedPlatform === "fanqie" ? artistLookup : undefined;
  const promptLibrary = useCenterQuery(showGeneration || fanqieSource ? loadPrompts : null,
    { key: `workflow.prompts:${data.mode}`, interval: 0 });
  const prompts = promptLibrary.value ?? [];
  const refreshRoster = fanqieSource?.refreshRoster;
  const refreshArtist = fanqieSource?.refreshArtist;
  const refreshPrompts = promptLibrary.refresh;
  const refreshStyles = useCallback(() => {
    void refreshRoster?.();
    void refreshArtist?.();
    void refreshPrompts();
  }, [refreshRoster, refreshArtist, refreshPrompts]);
  useEffect(() => {
    if (!refreshRoster) return;
    let timer: ReturnType<typeof setTimeout>;
    let day = new Date().toDateString();
    const schedule = () => {
      clearTimeout(timer);
      const now = new Date();
      if (day !== now.toDateString()) {
        day = now.toDateString();
        refreshStyles();
      }
      timer = setTimeout(schedule, now.setHours(24, 0, 0, 0) - Date.now() + 100);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [refreshRoster, refreshStyles]);
  const fanqieLabels = new Map(fanqieSource?.choices.map(row =>
    [row.id, fanqieStyleName(row, promptLibrary.value, promptLibrary.error)]));
  const labels = [...fanqieLabels.values()];
  const templateLabel = (row: { id: string; name: string }) => {
    const label = fanqieLabels.get(row.id);
    if (!label) return row.name;
    return labels.indexOf(label) === labels.lastIndexOf(label) ? label : label + " · " + row.name;
  };
  const artists = artistLookup.choices;
  const availableArtists = scopedPlatform ? artists.filter(row => scopedAccount && (row.accountId === scopedAccount.id ||
    !row.accountId && row.id === initial?.artistId && initial?.workflow?.platform === scopedPlatform &&
      initial?.workflow?.accountId === scopedAccount.id)) : artists;
  const selectedArtist = artistLookup.selected;
  const artistAccountChanged = selectedArtist?.accountId && selectedArtist.accountId !== selectedArtistAccountId;
  const artist = miguCreation || artistAccountChanged ? undefined : availableArtists.find(row => row.id === artistId);
  const account = miguCreation ? downloadAccount : scopedPlatform ? scopedAccount
    : accounts.find(row => row.id === (artist?.accountId || fallbackAccountId));
  const publicationTarget = (target: PlatformTarget): PlanWorkflowPublicationTarget => {
    if (target === "migu") return miguChoice;
    const choice = publicationChoices[target];
    if (localPublication) return choice ?? { platform: target, accountId: (scopedPlatform === target && scopedAccount?.id) || defaultAccount(target) };
    if (target !== scopedPlatform) return choice ?? { platform: target, accountId: defaultAccount(target) };
    const accountId = scopedAccount?.id ?? "";
    return choice?.accountId === accountId ? choice : { platform: target, accountId };
  };
  const publications = publicationNodeTargets.map(target => ({ ...publicationTarget(target) }));
  const neteaseLinked = workflow.nodes.includes("publish:netease");
  const skipsSongCover = neteaseLinked || platform === "netease" && !publications.length;
  const neteaseTarget = publications.find(row=>row.platform === "netease");
  const neteaseAccountId = qishuiSetup && qishuiPublicationPlatform === "netease" ? qishuiPublicationAccountId : neteaseTarget?.accountId;
  const selectedNeteaseId = qishuiSetup && qishuiDraft.publication.platform === "netease"
    ? qishuiDraft.publication.artistId : neteaseTarget?.neteaseTemplateId ?? (artist?.accountId === neteaseAccountId ? artist?.id : undefined);
  const neteaseTemplates = usePlanWorkflowArtists(!qishuiSetup && neteaseLinked && !!neteaseAccountId, neteaseAccountId, selectedNeteaseId ?? "");
  const neteaseStyles = (qishuiSetup ? studioArtists : neteaseTemplates.choices)
    .filter(row=>!!neteaseAccountId && row.accountId === neteaseAccountId && neteaseTemplateSchema.safeParse(row.defaults?.neteaseAlbum).success);
  const neteaseStyle = neteaseStyles.find(row=>row.id === selectedNeteaseId) ?? (!selectedNeteaseId && neteaseStyles.length === 1 ? neteaseStyles[0] : undefined);
  if (neteaseTarget && neteaseStyle) {
    neteaseTarget.neteaseTemplateId = neteaseStyle.id;
    neteaseTarget.neteaseTemplateRevision = neteaseStyle.revision;
  }
  const neteaseDirectory = neteaseAlbumSchemas["netease.album.preview"].shape.directory.safeParse(neteaseTarget?.neteaseUploadDirectory ?? "");
  const fanqieTarget = publications.find(target => target.platform === "fanqie");
  const localTarget = localPlatform ? publications.find(target => target.platform === localPlatform) : undefined;
  const fanqieAccountId = fanqieTarget?.accountId ?? "";
  const savedFanqieBatch = fanqieTarget?.fanqieBatch;
  useEffect(() => {
    if (!fanqieAccountId || savedFanqieBatch) return;
    let current = true;
    const read = async () => {
      let batch = defaultFanqieDirectoryPreferences;
      try {
        const result = await window.rainfall.fanqieUpload("configuration", fanqieScope(fanqieAccountId));
        const saved = fanqieDirectoryPreferencesSchema.safeParse(result.ok ? result.value.configuration?.directoryPreferences : undefined);
        if (saved.success) batch = saved.data;
      } catch {
        // A draft can use the default settings while the account is unavailable.
      }
      if (current) setFanqieAccountDefaults({ accountId: fanqieAccountId, batch });
    };
    void read();
    return () => { current = false; };
  }, [fanqieAccountId, savedFanqieBatch]);
  const accountBatch = fanqieAccountDefaults?.accountId === fanqieAccountId ? fanqieAccountDefaults.batch : undefined;
  const defaultBatch = savedFanqieBatch ?? accountBatch ?? defaultFanqieDirectoryPreferences;
  const fanqieBatchDraft = { limit: String(defaultBatch.limit), signContract: defaultBatch.signContract, ...fanqieBatchDrafts[fanqieAccountId] };
  const fanqieBatch = fanqieDirectoryPreferencesSchema.safeParse({ ...fanqieBatchDraft, limit: Number(fanqieBatchDraft.limit) });
  const publishes = publications.length > 0;
  const incompatiblePublication = miguCreation && publications.some(target => target.platform !== "migu");
  const source = miguTemplate ?? artist;
  const template = styleSummary(source?.lyricStyleId) ?? prompts.find(row => row.id === source?.promptTemplateId);
  const doubaoEngine = qishuiSetup ? qishuiPrompt : template;
  const styleCategory = (qishuiSetup ? qishuiEngine : source)?.lyricStyleId ?? undefined;
  const titleOnly = namingActive
    ? afterWriter ? { source: "upstream" as const }
      : { source: "style" as const }
    : undefined;
  const chooseLyricFields = !!styleCategory && workflow.nodes.includes("lyrics") && !useDoubao && !afterWriter;
  const validMode = (!chooseLyricFields || lyricFields.length > 0) && (titleOnly ? afterWriter || !!doubaoEngine
    : !afterWriter && (mode === "musician" || !!inspiration.trim()));
  const lyricSettings = { mode, inspiration: mode === "inspiration" && !titleOnly ? inspiration.trim() : "",
    ...(chooseLyricFields && { lyricStyleFields: lyricFields }),
    ...(titleOnly && { titleOnly, mode: "musician" as const }) };
  const legacyDirectoryUnavailable = !usesMiguDestination && destination && (!downloadAccount ||
    error === "WORKFLOW_FANQIE_DOWNLOAD_SINGER_REQUIRED" || destination.platform === "migu" && (
      miguTemplates.value && !miguTemplates.error && !miguTemplate ||
      miguTemplate && promptLibrary.value && !promptLibrary.error && !template));
  const miguFields = miguCreation && miguTemplate ? miguCreationFields(miguTemplate, template?.name) : undefined;
  const instrumental = qishuiSetup ? qishuiTargetSongType === "instrumental"
    : miguTemplate?.instrumental ?? artistSongType(artist?.defaults) === "instrumental";
  const selectedNode = workflow.nodes.includes(selectedNodeId) ? catalog.find(node => node.id === selectedNodeId) : undefined;
  const selectedPublication = publications.find(target => "publish:" + target.platform === selectedNodeId);
  const textProvider = workflowProvider(workflow, "text"), musicProvider = workflowProvider(workflow, "music");
  const browserProvider = browserMusicProvider(musicProvider);
  const browserConfig: WorkflowBrowserMusic | undefined = browserProvider
    ? browserDraft?.provider === browserProvider ? browserDraft : { provider: browserProvider, creationMode: "custom", inputs: {} } : undefined;
  const browser = browserConfig && canonicalBrowserMusic(browserConfig);
  const browserAccounts = accounts.filter(row => row.provider === browserProvider);
  const browserUpstream = workflow.edges.find(link => link.to === "music:" + browserProvider)?.from;
  const browserOutputs = musicUpstreamOutputs(workflow, "music:" + browserProvider, catalog, namingActive);
  const imageChoice = browser?.coverImage;
  const coverProfile = imageChoice && imageCredentialProfiles(profiles, imageChoice.providerId, defaults.image).find(profile =>
    !imageChoice.profileId || profile.id === imageChoice.profileId);
  const coverRequired = !skipsSongCover && (publishes || !!miguTemplate);
  const coverEnabled = !skipsSongCover && (!!browser || cover || coverRequired);
  const inherited = artist && {
    ...musicianFields(artist.profile, artist.defaults?.genre, template?.name),
    创作类型: instrumental ? "纯音乐" : "带歌词",
    封面分辨率: artist.defaults?.coverResolution ? `${artist.defaults.coverResolution} × ${artist.defaults.coverResolution}` : undefined,
    歌手数量: artist.secondSinger ? "2 位" : "1 位",
    ...singerFields(artist.profile, artist.secondSinger),
    ...(artist.profile?.timbreWeight !== undefined ? { 音色权重: String(artist.profile.timbreWeight) } : {}),
    ...(artist.profile?.styleWeight !== undefined ? { 风格权重: String(artist.profile.styleWeight) } : {}),
  };
  const textProfiles = profiles.filter(p => p.kind === "text" && p.modelId && p.textPricing && (!textProvider || p.providerId === textProvider));
  const imageProfiles = profiles.filter(p => p.kind === "image" &&
    (p.providerId === "local_image" || p.providerId === "dot_image" || supportsImageApiModel(p.providerId, p.modelId)));
  const musicProfiles = profiles.filter(p => p.kind === "music" && p.modelId &&
    catalog.some(node => node.id === `music:${p.providerId}` && node.available) && (!musicProvider || p.providerId === musicProvider));
  const defaultFor = (role: GenerationRole, options: ApiProfile[]) => options.find(row => row.id === defaults[role]) ??
    (role !== "image" && workflowProvider(workflow, role) && options.length === 1 ? options[0] : undefined);
  const selected = (role: GenerationRole, options: ApiProfile[]) => profileOverrides[role]
    ? options.find(row => row.id === profileOverrides[role]) : defaultFor(role, options);
  const music = selected("music", musicProfiles);
  const savedTianyinSource = tianyinOptions.promptSource;
  const useSavedField = savedTianyinSource?.kind === "upstream" &&
    (!titleOnly || ["title", "alternateTitle"].includes(savedTianyinSource.field));
  const resolveTianyinSource = (): NonNullable<TianyinLyricOptions["promptSource"]> => {
    if (savedTianyinSource?.kind === "custom") return savedTianyinSource;
    if (savedTianyinSource?.kind === "style" || savedTianyinSource?.kind === "engine") {
      if (!styleCategory) return { kind: "engine" };
      if (savedTianyinSource.kind === "style") return savedTianyinSource;
    } else if (tianyinUpstream) {
      if (useSavedField) return savedTianyinSource;
      return { kind: "upstream", field: titleOnly ? "title" : instrumental ? "style" : "lyrics" };
    }
    if (styleCategory) return { kind: "style", description: true, analysis: true };
    return { kind: "engine" };
  };
  const tianyinSource = resolveTianyinSource();
  const tianyinConfig = { ...tianyinOptions, accountId: tianyinAccountId, promptSource: tianyinSource };
  const tianyinUsesText = useTianyin && tianyinNeedsUpstream({ graph: workflow, titleOnly, tianyinLyrics: tianyinConfig,
    qishuiStudio: qishuiStudio ? { ...qishuiDraft, inputs: Object.fromEntries(
      workflowQishuiInputFields(qishuiDraft.creationMode, instrumental).map(key => [key, qishuiInputs[key]])),
      aiInputs: qishuiAiInputs } : undefined, browserMusic: browser });
  const validTianyin = TianyinLyricOptionsSchema.safeParse(tianyinConfig).success &&
    (tianyinAccounts.some(account => account.id === tianyinAccountId) ||
      !!legacyTianyinAccount && legacyTianyinAccount.id === tianyinAccountId) &&
    (tianyinSource.kind !== "style" || !!styleCategory) &&
    (tianyinSource.kind !== "engine" || !!doubaoEngine) &&
    (!tianyinUsesText || !!selected("text", textProfiles));
  const count = Number(countValue);
  const validCount = PlanGenerationCountSchema.safeParse(count).success;
  const connectedGraph = PlanWorkflowGraphSchema.safeParse(workflow).success;
  const completeGraph = connectedGraph && workflow.nodes.every(id => catalog.some(node => node.id === id && node.available));
  const completeBrowserInputs = !browser || browser.provider !== "suno_cn" || browser.creationMode !== "text" ||
    !!browser.inputs.style && (!instrumental || !workflowSourceIsLyrics(browser.inputs.style));
  const configuredDownload = !destination || downloadTarget && (!miguTemplate || !!template && (!!miguTemplate.lyricStyleId || !promptLibrary.error));
  const creativeSource = miguCreation ? miguTemplate && template : artistLookup.verified && artist;
  const completeGeneration = creativeSource && account && validCount && configuredDownload &&
    validMode && (!useDoubao || validDoubao && !!doubaoEngine) &&
    (!useTianyin || validTianyin);
  const completeLocalPublication = localTarget && (localTarget.platform === "migu"
    ? !!downloadAccount && !!miguTemplate && miguDirectory.success && miguLimit !== undefined
    : localTarget.platform === "netease" ? !!neteaseStyle && neteaseDirectory.success
    : publicationAccounts("fanqie").some(row => row.id === localTarget.accountId));
  const qishuiUpstreamOutputs = musicUpstreamOutputs(workflow, qishuiStudioNode, catalog, namingActive)
    .filter(output => qishuiWritingMode === "ai" || !instrumental || !workflowSourceIsLyrics(output.key));
  const qishuiUpstreamOutputKeys = new Set(qishuiUpstreamOutputs.map(output => output.key));
  const qishuiInputFields = workflowQishuiInputFields(qishuiDraft.creationMode, instrumental);
  const qishuiModeInputs = instrumental ? withoutWorkflowLyrics(qishuiInputs) : qishuiInputs;
  const availableQishuiInputs: WorkflowQishuiInputs = studioWithLyrics
    ? Object.fromEntries(Object.entries(qishuiModeInputs).filter(([, source]) => qishuiUpstreamOutputKeys.has(source)))
    : qishuiModeInputs;
  const qishuiMappedInputsReady = qishuiInputFields.every(field => {
    const source = availableQishuiInputs[field];
    return !!source && qishuiUpstreamOutputKeys.has(source);
  });
  const qishuiAiInspirationSources = qishuiAiInputs.inspiration.filter(key => qishuiUpstreamOutputKeys.has(key));
  const qishuiAiTitleASource = qishuiAiInputs.titleA && qishuiUpstreamOutputKeys.has(qishuiAiInputs.titleA)
    ? qishuiAiInputs.titleA : undefined;
  const qishuiAiTitleBSource = qishuiAiInputs.titleB && qishuiUpstreamOutputKeys.has(qishuiAiInputs.titleB)
    ? qishuiAiInputs.titleB : undefined;
  const qishuiHasUnavailableAiSource = qishuiAiInputs.inspiration.length !== qishuiAiInspirationSources.length ||
    qishuiAiInputs.titleA !== qishuiAiTitleASource || qishuiAiInputs.titleB !== qishuiAiTitleBSource;
  const inspirationFields = qishuiEngine?.lyricStyleId ? styleFields : [];
  const hasInspirationSource = !!qishuiAiInspirationSources.length || !!inspirationFields.length;
  const qishuiAiInputValid = QishuiAiSongSchema.safeParse({
    ...aiSong,
    inspiration: aiSong.inspiration.trim() || (hasInspirationSource ? "使用上游返回结果" : ""),
  }).success;
  const composition = workflowLyricComposition(instrumental ? "instrumental" : "vocal", qishuiSetup
    ? { qishuiStudio: { writingMode: qishuiWritingMode, creationMode: qishuiDraft.creationMode, inputs: availableQishuiInputs,
        aiInputs: qishuiAiInputs } }
    : { browserMusic: browser });
  const writesLyrics = composition === "vocal" || composition === "auto";
  const qishuiInputReady = qishuiWritingMode === "ai"
    ? qishuiAiInputValid && (!!qishuiAiTitleASource || !!qishuiDraft.titleA?.trim()) &&
      (!!qishuiAiTitleBSource || !!qishuiDraft.titleB?.trim())
    : studioWithLyrics
    ? qishuiMappedInputsReady && workflowQishuiInputsComplete(availableQishuiInputs, qishuiDraft.creationMode, instrumental)
    : qishuiAdvanced
      ? qishuiDraft.style.trim().length <= qishuiStyleLimit && !!qishuiDraft.style.trim() &&
        !!qishuiDraft.titleA?.trim() && !!qishuiDraft.titleB?.trim() && (instrumental || !!qishuiDraft.lyrics.trim())
      : !!qishuiDraft.inspiration.trim() && !!qishuiDraft.titleA?.trim() && !!qishuiDraft.titleB?.trim();
  const qishuiPublicationReady = qishuiPublicationPlatform === "migu" ? !!qishuiMiguTemplate
    : qishuiPublicationPlatform === "netease" ? !!neteaseStyle && qishuiFanqieArtists.verified
    : qishuiPublicationPlatform === "fanqie" ? !!qishuiFanqieArtist && qishuiFanqieArtists.verified
      : qishuiPublicationPlatform === "qishui" ? !!qishuiTargetStyle : false;
  const qishuiCoverReady = !["migu", "fanqie"].includes(qishuiPublicationPlatform) ||
    (qishuiGeneratesCover ? !!qishuiImageProfile && !!qishuiImageCredential.status?.configured && !!qishuiImageModelId
      : !!qishuiStaticCoverAssetId);
  const validQishui = (!studioWithLyrics || validMode) && title.trim() && completeGraph && !!qishuiAccountId && !!qishuiTargetSongType &&
    (instrumental || qishuiTargetVoice === "male" || qishuiTargetVoice === "female") && qishuiPublicationReady && qishuiPublicationGraphMatches && qishuiReleaseReady &&
    qishuiCoverReady && (qishuiWritingMode === "ai" || qishuiDraft.creationMode !== "professional" || qishuiDraft.style.trim().length <= qishuiStyleLimit) &&
     qishuiInputReady && validCount && (qishuiDraft.publication.platform !== "qishui" || !!qishuiTargetStyle) &&
    (!studioWithLyrics || qishuiPrompt && (useTianyin ? validTianyin : useDoubao ? validDoubao : selected("text", textProfiles)));
  const missingWriter = !!titleOnly && !useTianyin && composition === "vocal";
  const valid = (!neteaseLinked || !!neteaseStyle && publications.length === 1) && !missingWriter && (qishuiStudio ? !!validQishui : !!(title.trim() && completeGraph && !incompatiblePublication && !refreshingMiguSource &&
    fanqieBatch.success && (!fanqieAccountId || savedFanqieBatch || accountBatch) &&
    (localPublication ? completeLocalPublication : completeGeneration && completeBrowserInputs &&
      (!miguLinked || !!miguTemplate && miguLimit !== undefined))));

  const changeNamingSource = (upstream: boolean) => {
    if (upstream === afterWriter || !useTianyin) return;
    // Both nodes still feed the same music fields. Only change which one runs first.
    const swap = (node: string) => node === "lyrics" ? tianyinLyricsNode : node === tianyinLyricsNode ? "lyrics" : node;
    const positions = workflow.positions && Object.fromEntries(
      Object.entries(workflow.positions).map(([key, point]) => [swap(key), point]));
    setWorkflow({ ...workflow, positions, edges: workflow.edges.map(edge => ({ from: swap(edge.from), to: swap(edge.to) })) });
    if (upstream && tianyinSource.kind === "upstream") {
      setTianyinOptions({ ...tianyinOptions, promptSource: styleCategory
        ? { kind: "style", description: true, analysis: true } : { kind: "custom" } });
    }
  };

  const changeWorkflow = (next: PlanWorkflowGraph) => {
    if (JSON.stringify({ nodes: workflow.nodes, edges: workflow.edges }) !== JSON.stringify({ nodes: next.nodes, edges: next.edges })) {
      setProfileOverrides(previous => ({ ...previous,
        ...(workflowProvider(next, "text") !== textProvider ? { text: "" } : {}),
        ...(workflowProvider(next, "music") !== musicProvider ? { music: "" } : {}),
      }));
      const nextProvider = workflowProvider(next, "music");
      const nextUpstream = next.edges.find(link => link.to === "music:" + nextProvider)?.from;
      const lyricNode = (id: string) => id === "lyrics" || id === doubaoLyricsNode || id === tianyinLyricsNode || id.startsWith("text:");
      const oldText = workflow.nodes.find(lyricNode), nextText = next.nodes.find(lyricNode);
      const browserTarget = browserMusicProvider(nextProvider);
      if ((nextUpstream === doubaoLyricsNode || nextUpstream === tianyinLyricsNode) && nextUpstream !== browserUpstream && browserTarget) {
        const inputs: WorkflowBrowserMusic["inputs"] = { title: "title", alternateTitle: "alternateTitle", style: "style" };
        if (!instrumental) inputs.lyrics = "lyrics";
        setBrowserDraft(previous => previous?.provider === browserTarget ? { ...previous, inputs } : { provider: browserTarget, creationMode: "custom", inputs });
      } else if (nextProvider !== musicProvider) setBrowserDraft(undefined);
      else if (nextUpstream !== browserUpstream || oldText !== nextText && !!browserUpstream)
        setBrowserDraft(previous => previous && { ...previous, inputs: {} });
      const nextQishuiUpstream = next.edges.find(edge => edge.to === qishuiStudioNode)?.from;
      if (qishuiUpstream !== nextQishuiUpstream) setQishuiInputs(
        nextQishuiUpstream === doubaoLyricsNode || nextQishuiUpstream === tianyinLyricsNode ? defaultWorkflowQishuiInputs : {});
      if (qishuiUpstream !== nextQishuiUpstream) setQishuiAiInputs(nextQishuiUpstream
        ? defaultWorkflowQishuiAiInputs : { inspiration: [] });
    }
    setWorkflow(next);
    if (tianyinBeforeNaming(next) && !afterWriter) setNamesOnly(true);
    if (!next.nodes.includes("lyrics")) setNamesOnly(false);
    if (isDoubaoLyricWorkflow(next) && !useDoubao) {
      if (!doubaoOptions.accountId && doubaoAccounts.length === 1) setDoubaoOptions({ ...doubaoOptions, accountId: doubaoAccounts[0].id });
      setSelectedNode(doubaoLyricsNode);
      return;
    }
    if (isTianyinLyricWorkflow(next) && !useTianyin) {
      setSelectedNode(tianyinLyricsNode);
      return;
    }
    if (isQishuiStudioWorkflow(next) && !qishuiStudio) {
      // Keep the template selected in the plan header when adding the studio node.
      if (platform === "netease") setQishuiDraft(previous => ({...previous,
        publication: {platform:"netease",accountId:fallbackAccountId,artistId},
      }));
      else if (platform === "fanqie") setQishuiDraft(previous => ({ ...previous,
        publication: { platform: "fanqie", accountId: fallbackAccountId, artistId },
      }));
      else if (platform === "migu") setQishuiDraft(previous => ({ ...previous,
        publication: { platform: "migu", accountId: miguChoice.accountId, templateId: miguChoice.miguTemplateId ?? "" },
      }));
      setQishuiAccountId(previous => previous || qishuiGeneratorAccounts.find(account => account.provider === "miaoxiang")?.id || qishuiGeneratorAccounts[0]?.id || "");
      setSelectedNode(qishuiStudioNode);
      return;
    }
    const nextLocalPlatform = localPublicationPlatform(next);
    if (nextLocalPlatform && nextLocalPlatform !== localPlatform) {
      if (nextLocalPlatform === "migu") setPlatform("migu");
      setSelectedNode(`publish:${nextLocalPlatform}`);
    } else if (!next.nodes.includes(selectedNodeId)) setSelectedNode("");
  };

  const renderProfile = (role: GenerationRole, label: string, available: ApiProfile[]) => {
    const fallback = defaultFor(role, available);
    return <ProfileSelect label={label} value={profileOverrides[role]} profiles={available} fallback={fallback}
      matching={!!fallback && fallback.id !== defaults[role]}
      blocked={platformBlocked}
      onChange={id => setProfileOverrides({ ...profileOverrides, [role]: id })}
    />;
  };
  const changePlatform = (target: PlatformTarget | "") => {
    setPlatform(target);
    if (target === "qishui" && platform !== "qishui") setQishuiAccountId(defaultAccount("qishui"));
    if (target !== "migu") {
      setFallbackAccountId(target ? defaultAccount(target) : "");
      setArtistId("");
    }
  };
  const selectNode = (id: string) => {
    if (id === selectedNodeId) nodeSettings.current?.scrollIntoView({ block: "nearest" });
    else setSelectedNode(id);
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    if (qishuiStudio) {
      const textId = selected("text", textProfiles)?.id;
      onSave({
        id: initial?.id ?? crypto.randomUUID(), title: title.trim(), artistId: "", origin: initial?.origin ?? "plan",
        enabled: false, schedule: initial?.schedule ?? defaultSchedule, catchUp: initial?.catchUp, count,
        songType: qishuiTargetSongType, workflow: { accountId: qishuiAccountId, platform: "qishui", graph: workflow,
          ...(qishuiGraphPublications.length && qishuiPublicationGraphMatches ? { publications: qishuiGraphPublications.map(platform =>
            platform === "migu" ? { platform, accountId: qishuiPublicationAccountId, miguTemplateId: qishuiMiguTemplate?.id ?? "" }
              : platform === "netease" ? { platform, accountId:qishuiPublicationAccountId, neteaseTemplateId:neteaseStyle?.id, neteaseGenerateCover:neteaseTarget?.neteaseGenerateCover }
              : platform === "fanqie" ? { platform, accountId: qishuiPublicationAccountId, ...(fanqieBatch.success ? { fanqieBatch: fanqieBatch.data } : {}) }
                : { platform, accountId: qishuiPublicationAccountId }) } : {}),
          ...(useDoubao && { doubaoLyrics: doubaoOptions }),
          ...(useTianyin && { tianyinLyrics: tianyinConfig }),
          ...(qishuiReleaseLinked && (!qishuiInstrumentalRelease && releaseLink || releaseLyrics) ? { qishuiRelease: {
            ...(!qishuiInstrumentalRelease && releaseLink ? { link: releaseLink } : {}),
            ...(releaseLyrics ? { lyrics: releaseLyrics } : {}),
          } } : {}),
          qishuiStudio: { writingMode: qishuiWritingMode, ...(qishuiWritingMode === "ai" ? { aiSong } : {}),
            ...(qishuiWritingMode === "ai" && inspirationFields.length > 0 && { styleFields: inspirationFields }),
            creationMode: qishuiDraft.creationMode, model: qishuiWritingMode === "classic" ? qishuiDraft.model : undefined,
            exportMode: qishuiDraft.exportMode, masteringStyle: qishuiDraft.masteringStyle,
            publication: qishuiDraft.publication,
            titleA: studioWithLyrics && (qishuiWritingMode === "classic" || qishuiWritingMode === "ai" && qishuiAiTitleASource)
              ? undefined : qishuiDraft.titleA?.trim(),
            titleB: studioWithLyrics && (qishuiWritingMode === "classic" || qishuiWritingMode === "ai" && qishuiAiTitleBSource)
              ? undefined : qishuiDraft.titleB?.trim(),
            songType: qishuiTargetSongType,
            voice: qishuiTargetVoice,
            ...(qishuiCoverReady && qishuiGeneratesCover && qishuiImageProfile && qishuiImageModelId && ["migu", "fanqie"].includes(qishuiPublicationPlatform)
              ? { coverImage: { profileId: qishuiImageProfile.id, expectedRevision: qishuiImageProfile.revision,
                providerId: qishuiImageProfile.providerId as ImageApiProviderId, modelId: qishuiImageModelId } } : {}),
            inspiration: qishuiWritingMode === "ai" || qishuiAdvanced || studioWithLyrics ? "" : qishuiDraft.inspiration,
            style: qishuiWritingMode === "classic" && qishuiAdvanced && !studioWithLyrics ? qishuiDraft.style : "",
            lyrics: qishuiWritingMode === "classic" && qishuiAdvanced && !instrumental && !studioWithLyrics ? qishuiDraft.lyrics : "",
            inputs: qishuiWritingMode === "classic" && studioWithLyrics
              ? Object.fromEntries(qishuiInputFields.map(field => [field, availableQishuiInputs[field]])) : undefined,
            aiInputs: qishuiWritingMode === "ai" && studioWithLyrics ? {
              titleA: qishuiAiTitleASource, titleB: qishuiAiTitleBSource,
              inspiration: qishuiAiInspirationSources,
            } : undefined,
            promptTemplateId: qishuiPublicationPlatform === "qishui" ? undefined : qishuiPromptId ?? undefined,
            styleTemplateId: qishuiTargetStyle?.isDefault ? undefined : qishuiTargetStyle?.id },
          ...lyricSettings, maxRewrites: 0 },
        material: { source: "workflow" }, outputs: { lyrics: studioWithLyrics, cover: false, music: true },
        ...(studioWithLyrics && (textId || useDoubao || useTianyin) ? { routing: { text: useDoubao || useTianyin && !tianyinUsesText ? { source: "default" } : { source: "override", profileId: textId },
          image: { source: "default" }, music: { source: "default" } } } : {}),
        text: { consent: false }, music: { route: "manual", consent: false },
      });
      return;
    }
    if (!fanqieBatch.success) return;
    if (localTarget) {
      const publication = localTarget.platform === "migu" ? {
        platform: localTarget.platform, accountId: localTarget.accountId, miguTemplateId: localTarget.miguTemplateId,
        miguBatchLimit: miguLimit,
        ...(miguDirectory.data && { miguUploadDirectory: miguDirectory.data }),
      } : localTarget.platform === "netease" ? { ...localTarget, neteaseUploadDirectory:neteaseDirectory.data } : { ...localTarget, fanqieBatch: fanqieBatch.data };
      onSave({
        id: initial?.id ?? crypto.randomUUID(), title: title.trim(), artistId: "", origin: initial?.origin ?? "plan",
        enabled: false, schedule: initial?.schedule ?? defaultSchedule, catchUp: initial?.catchUp,
        workflow: { accountId: localTarget.accountId, platform: localTarget.platform, graph: workflow,
          publications: [publication],
          mode: "musician", inspiration: "", maxRewrites: 0 },
        material: { source: "workflow" }, outputs: { lyrics: false, cover: false, music: false },
        text: { consent: false }, music: { route: "manual", consent: false },
      });
      return;
    }
    if (!account) return;
    const route = (profileId: string) => profileId ? { source: "override" as const, profileId } : { source: "default" as const };
    const selection = (role: GenerationRole, profiles: ApiProfile[]) => route(profileOverrides[role] ||
      (defaultFor(role, profiles)?.id === defaults[role] ? "" : defaultFor(role, profiles)?.id ?? ""));
    onSave({
      ...initial,
      artistSnapshot: undefined,
      workflowSnapshot: undefined,
      id: initial?.id ?? crypto.randomUUID(), title: title.trim(), artistId: miguCreation ? "" : artistId, origin: initial?.origin ?? "plan", count,
      enabled: false, schedule: initial?.schedule ?? defaultSchedule,
      songType: instrumental ? "instrumental" : "vocal",
      workflow: { accountId: account.id, ...(platform ? { platform } : {}), graph: workflow,
        ...(useDoubao && { doubaoLyrics: doubaoOptions }),
        ...(useTianyin && { tianyinLyrics: tianyinConfig }),
        ...(browser ? { browserMusic: { ...browser,
          ...(miguTemplate?.instrumental && { inputs: withoutWorkflowLyrics(browser.inputs) }),
          ...(skipsSongCover ? {coverImage:undefined} : imageChoice && { coverImage: { ...imageChoice, profileId: coverProfile?.id ?? imageChoice.profileId } }) } } : {}),
        ...(publishes ? { publications: publications.filter(target => target.accountId).map(target =>
          target.platform === "fanqie" ? { ...target, fanqieBatch: fanqieBatch.data } : target.platform === "migu" ? {
            platform: target.platform, accountId: target.accountId, miguTemplateId: target.miguTemplateId, miguBatchLimit: miguLimit,
          } : target) } : {}),
        ...(downloadTarget && { downloadTarget }),
        ...(miguCreation && miguTemplate && template && {
          miguTemplateRevision: miguTemplate.revision, miguPromptTemplateRevision: template.revision,
        }),
        ...lyricSettings, maxRewrites: 0 },
      material: { source: "workflow" }, outputs: { lyrics: !instrumental, cover: coverEnabled, music: true },
      routing: { text: useDoubao || useTianyin && !tianyinUsesText ? { source: "default" } : selection("text", textProfiles), image: skipsSongCover ? route("") : browser ? route(coverProfile?.id ?? "") : selection("image", imageProfiles),
        music: browser ? { source: "default" } : selection("music", musicProfiles) },
      text: { ...initial?.text, consent: false },
      music: { ...initial?.music, route: browser ? browserMusicProviders[browser.provider].route : "pule",
        profileId: browser ? undefined : music?.id, profileRevision: browser ? undefined : music?.revision,
        modelId: browser ? undefined : music?.modelId ?? undefined,
        consent: false, versionPolicy: initial?.music.versionPolicy ?? "first", creditPolicy: undefined },
      authorization: { text: false, music: false, publish: false },
    });
  };

  const primaryAccounts = miguScope ? downloadAccounts : scopedAccounts;
  const primaryAccount = miguScope ? downloadAccount : scopedAccount;
  const primaryAccountId = miguScope ? miguChoice.accountId : fallbackAccountId;
  const configuration = scopedPlatform === "fanqie" ? "风格模板" : "艺人";
  const artistLabel = scopedPlatform === "fanqie" ? "风格模板" : "艺人信息";
  const artistField = <label>{artistLabel}<select aria-label={artistLabel} required disabled={!!scopedPlatform && !scopedAccount}
    value={artistId} onFocus={() => fanqieSource ? refreshStyles() : void artistLookup.refreshRoster()} onChange={event => {
      const id = event.target.value;
      const chosen = availableArtists.find(row => row.id === id);
      setArtistId(id);
      setSelectedArtistAccountId(chosen?.accountId ?? fallbackAccountId);
    }}>
    <option value="">{scopedPlatform === "fanqie" ? "选择风格模板" : "选择艺人"}</option>
    {availableArtists.map(row => <option key={row.id} value={row.id} disabled={!!artistAccountChanged && row.id === artistId}>{templateLabel(row)}</option>)}
  </select></label>;
  const platformField = <label>发布平台<select aria-label="发布平台"
    value={qishuiSetup ? qishuiPublicationPlatform : miguScope ? "migu" : platform}
    disabled={!qishuiSetup && localPlatform === "migu"}
    title={qishuiSetup ? "选择妙响歌曲的发布目标"
      : localPlatform === "migu" ? "移除咪咕音乐节点后可切换平台" : "发布步骤由工作流程决定"}
    onChange={event => {
      const target = event.target.value as PlatformTarget | "";
      if (qishuiSetup) {
        if (target === "qishui" || target === "migu" || target === "fanqie" || target === "netease") {
          const accountId = defaultAccount(target);
          setQishuiDraft(previous => ({ ...previous, styleTemplateId: undefined, promptTemplateId: undefined, publication: target === "migu"
            ? { platform: "migu", accountId: accountId as any, templateId: "" as any }
            : target === "netease" ? { platform: "netease", accountId:accountId as any, artistId: "" as any }
            : target === "fanqie" ? { platform: "fanqie", accountId: accountId as any, artistId: "" as any }
              : { platform: "qishui", accountId: accountId || undefined } }));
        }
      } else changePlatform(target);
    }}>
    <option value="">未指定</option>
    {publicationPlatforms.filter(({ id }) => !qishuiSetup || ["qishui", "migu", "fanqie", "netease"].includes(id))
      .map(({ id, label }) => <option key={id} value={id} disabled={platformBlocked(id)}>{label}</option>)}
  </select></label>;
  const qishuiPublicationAccountField = <label>发布账号<select aria-label="妙响发布账号" required value={qishuiPublicationAccountId} onChange={event => {
    const accountId = event.target.value;
    setQishuiDraft(previous => ({ ...previous, styleTemplateId: undefined, promptTemplateId: undefined, publication: previous.publication.platform === "migu"
      ? { platform: "migu", accountId: accountId as any, templateId: "" as any }
      : previous.publication.platform === "netease" ? { platform: "netease", accountId:accountId as any, artistId:"" as any }
      : previous.publication.platform === "fanqie" ? { platform: "fanqie", accountId: accountId as any, artistId: "" as any }
        : { platform: "qishui", accountId } }));
  }}>
    <option value="">{qishuiPublicationChoices.length ? "选择发布账号" : "暂无该平台账号"}</option>
    {qishuiPublicationChoices.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
  </select></label>;
  const publication = qishuiDraft.publication;
  const studioTemplateId = publication.platform === "migu" ? publication.templateId
    : "artistId" in publication ? publication.artistId : qishuiTargetStyle?.id ?? "";
  const templateQuery = publication.platform === "migu" ? qishuiMiguTemplates
    : publication.platform === "qishui" ? qishuiTargetStyles : undefined;
  const studioTemplates = publication.platform === "netease" ? neteaseStyles : publication.platform === "fanqie" ? studioArtists
    : templateQuery?.value?.filter(row => ("settings" in row ? row.settings.accountId : row.accountId) === qishuiPublicationAccountId) ?? [];
  const studioTemplateLabel = publication.platform === "fanqie" ? templateLabel : (row: { name: string }) => row.name;
  const currentTemplate = studioTemplates.find(row => row.id === studioTemplateId);
  const qishuiTemplateField = <label>风格模板<select aria-label={`${qishuiPublicationPlatformLabel}风格模板`}
    required title={currentTemplate && studioTemplateLabel(currentTemplate)} value={studioTemplateId}
    disabled={!qishuiPublicationAccountId || templateQuery?.loading || !!templateQuery?.error}
    onFocus={publication.platform === "fanqie" ? refreshStyles : undefined}
    onChange={event => {
      const id = event.currentTarget.value;
      setQishuiDraft(previous => {
        const target = previous.publication;
        return { ...previous, styleTemplateId: undefined, promptTemplateId: undefined,
          publication: target.platform === "migu" ? { ...target, templateId: id }
            : "artistId" in target ? { ...target, artistId: id }
              : { ...target, styleTemplateId: id || undefined } };
      });
    }}>
    <option value="">{templateQuery?.loading ? "正在读取模板…" : "选择风格模板"}</option>
    {studioTemplates.map(row => <option key={row.id} value={row.id}>
      {studioTemplateLabel(row)}
    </option>)}
  </select></label>;
  const countField = <label>歌曲生成次数<input required type="number" min={1} max={planGenerationCountLimit} step={1} value={countValue}
    aria-invalid={!validCount} aria-describedby={validCount ? undefined : "plan-generation-count-error"}
    onChange={event => setCountValue(event.target.value)} /></label>;
  const miguTemplateField = usesMiguDestination && downloadAccount && <MiguTemplateSelect
    query={miguTemplates} value={miguChoice.miguTemplateId ?? ""} onChange={id => {
      setPublicationChoices(previous => ({ ...previous, migu: {
        platform: "migu", accountId: miguChoice.accountId, miguTemplateId: id || undefined,
      } }));
    }} onManage={() => go("platform-accounts", "migu")} />;
  const qishuiAccounts = qishuiSetup ? qishuiGeneratorAccounts : [];

  return <div className="plan-modal-backdrop">
    <section className="plan-editor plan-workflow-editor scroll-panel" role="dialog" aria-modal="true" aria-labelledby="plan-workflow-title"
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && !busy) onClose(); }}>
      <div className="section-title"><h2 id="plan-workflow-title">{initial ? "编辑计划" : "新建计划"}</h2>
        <button type="button" disabled={busy} onClick={onClose}>关闭</button>
      </div>
      <form className="scroll-panel-body" onSubmit={submit}>
        <div className={`plan-workflow-basics${qishuiSetup ? " has-studio-template" : miguScope ? " has-migu-template" : scopedPlatform ? " has-platform" : ""}`}>
          <label>名称<input autoFocus required maxLength={200} value={title} onChange={event => setTitle(event.target.value)} /></label>
          {localPlatform !== "fanqie" && localPlatform !== "netease" && platformField}
          {qishuiSetup ? <>
            {qishuiPublicationAccountField}
            {qishuiTemplateField}
            {countField}
          </> : localPlatform !== "fanqie" && localPlatform !== "netease" && <>
          {(scopedPlatform || miguScope) && <label>发布账号<select aria-label="发布账号" required value={primaryAccountId} onChange={event => {
            const accountId = event.target.value;
            if (miguScope) setPublicationChoices(previous => ({ ...previous, migu: { platform: "migu", accountId } }));
            else { setFallbackAccountId(accountId); setArtistId(""); }
          }}>
            <option value="">{primaryAccounts.length ? "选择账号" : "暂无可用账号"}</option>
            {primaryAccountId && !primaryAccount && <option value={primaryAccountId} disabled>原账号不可用</option>}
            {primaryAccounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>}
          {miguScope ? miguTemplateField : <>{artistField}{countField}</>}
          </>}
        </div>
        {qishuiSetup && <>
          {!qishuiPublicationChoices.length && <button type="button" onClick={() => go("platform-accounts", qishuiPublicationPlatform)}>添加发布账号</button>}
          {qishuiPublicationPlatform === "qishui" && qishuiTargetStyles.loading && <p role="status">正在读取账号风格模版…</p>}
          {qishuiPublicationPlatform === "qishui" && !!qishuiTargetStyles.error && <button type="button" onClick={() => void qishuiTargetStyles.refresh()}>重试读取风格模版</button>}
          {qishuiPublicationPlatform === "qishui" && !qishuiTargetStyles.value?.length && !qishuiTargetStyles.loading && !qishuiTargetStyles.error &&
            <button type="button" onClick={() => go("platform-accounts", "qishui")}>配置汽水账号</button>}
          {qishuiPublicationPlatform === "qishui" && (qishuiDraft.publication.platform === "qishui" && qishuiDraft.publication.styleTemplateId || qishuiDraft.styleTemplateId || qishuiDraft.promptTemplateId) && !qishuiTargetStyle && qishuiTargetStyles.value?.length &&
            <p className="plan-warning" role="status">请选择该账号的风格模版。</p>}
          {qishuiPublicationPlatform === "qishui" && qishuiTargetStyle && <ReadonlyFields values={{
            提示词引擎: qishuiPrompt?.name, 创作类型: instrumental ? "纯音乐" : "带歌词",
            ...(!instrumental && qishuiTargetVoice && { 人声: genderLabels[qishuiTargetVoice] }),
            发行范围: qishuiTargetStyle.settings.region && qishuiRegions[qishuiTargetStyle.settings.region], 音乐人主页: "不关联" }} />}
          {qishuiPublicationPlatform === "migu" && qishuiMiguTemplate && <ReadonlyFields values={{
            提示词引擎: qishuiPrompt?.name,
            语种: qishuiMiguTemplate.language, 曲风流派: qishuiMiguTemplate.genres.join("、"),
            版权授权范围: qishuiMiguTemplate.copyrightScope,
            版权证明: qishuiMiguTemplate.copyrightProofMode,
            创作者声明: qishuiMiguTemplate.creatorDeclaration,
            A名称: qishuiMiguTemplate.aName, B名称: qishuiMiguTemplate.bName,
            创作类型: instrumental ? "纯音乐" : "带歌词", ...(!instrumental && qishuiTargetVoice && { 人声: genderLabels[qishuiTargetVoice] }),
          }} />}
          {qishuiPublicationPlatform === "fanqie" && qishuiFanqieArtist && <ReadonlyFields values={{
            提示词引擎: qishuiPrompt?.name,
            艺人: qishuiFanqieArtist.profile?.singer || qishuiFanqieArtist.name,
            曲风流派: qishuiFanqieArtist.defaults?.genre, 创作类型: instrumental ? "纯音乐" : "带歌词",
            ...(!instrumental && qishuiTargetVoice && { 人声: genderLabels[qishuiTargetVoice] }),
          }} />}
          {(qishuiPromptId || qishuiEngine?.lyricStyleId) && <details>
            <summary>查看风格模版</summary>
            {qishuiPromptQuery.loading && <p role="status">正在读取提示词配置…</p>}
            {qishuiPrompt && <textarea aria-label="提示词内容" readOnly rows={5} value={qishuiPrompt.content} />}
          </details>}
          {!!qishuiPromptQuery.error && <p className="plan-warning" role="status">无法读取该模版的提示词，请重新选择。
            <button type="button" onClick={() => void qishuiPromptQuery.refresh()}>重试</button></p>}
          {studioWithLyrics && qishuiPublicationReady && !qishuiPromptId && !qishuiEngine?.lyricStyleId && <p className="plan-warning" role="status">所选风格模板未配置提示词引擎。</p>}
        </>}
        {miguScope && !downloadAccounts.length && <button type="button" onClick={() => go("platform-accounts", "migu")}>添加发布账号</button>}
        {showGeneration && <>
        {miguCreation && <div className="form-grid plan-workflow-creative-fields">{countField}</div>}
        {!miguCreation && <>
        {!scopedPlatform && artist && !artist.accountId && <label>关联账号<select aria-label="关联账号" required value={fallbackAccountId}
          onChange={event => { setFallbackAccountId(event.target.value); setSelectedArtistAccountId(event.target.value); }}>
          <option value="">选择账号</option>
          {accounts.map(row => <option key={row.id} value={row.id}>{row.name} · {names[row.provider]}</option>)}
        </select></label>}
        {artist && <ReadonlyFields values={{
          ...inherited,
          ...(!scopedPlatform && artist.accountId && account ? { 账号: account.name } : {}),
        }} />}
        {!!artistLookup.error && <p className="plan-warning" role="status">无法核对{artistLabel}。<button type="button"
          onClick={() => void artistLookup.refreshArtist()}>重试</button></p>}
        {artistId && artistLookup.checked && !artist && !artistLookup.error && <p className="plan-warning" role="status">{artistAccountChanged
          ? `原${configuration}已关联到其他账号，请重新选择。` : `原${configuration}已移除，请重新选择。`}</p>}
        {artist?.accountId && !account && <p className="plan-warning" role="status">找不到{configuration}关联的账号。</p>}
        {(!artists.length || !accounts.length || artist?.accountId && !account || scopedPlatform && (!scopedAccounts.length || scopedAccount && !availableArtists.length)) &&
          <button type="button" onClick={() => go("platform-accounts", scopedPlatform || undefined)}>打开账号管理</button>}
        </>}
        {legacyDirectoryUnavailable && <p className="plan-warning" role="status">原目录配置不可用。
          <button type="button" disabled={busy} onClick={() => setSavedDownloadTarget(undefined)}>改用工作流默认目录</button>
        </p>}
        {!usesMiguDestination && !!miguTemplates.error && <button type="button" onClick={() => void miguTemplates.refresh()}>
          重试读取原目录模板
        </button>}
          {miguTemplate && !miguTemplate.lyricStyleId && promptLibrary.loading && <p className="muted" role="status">正在读取提示词引擎…</p>}
          {miguTemplate && !miguTemplate.lyricStyleId && !!promptLibrary.error && <div className="migu-feedback">
            <p className="notice" role="alert">读取提示词引擎失败，请重试。</p>
            <button type="button" onClick={() => void promptLibrary.refresh()}>重试读取引擎</button>
          </div>}
          {miguTemplate && promptLibrary.value && !promptLibrary.error && !template && <div className="migu-feedback">
            <p className="notice" role="alert">模板的提示词引擎已不可用，请更新模板。</p>
            <button type="button" onClick={() => go("platform-accounts", "migu")}>管理风格模板</button>
          </div>}
        {mode === "inspiration" && !workflow.nodes.includes("lyrics") && <fieldset>
          <legend>原计划的创作灵感</legend>
          <label>创作灵感<textarea required maxLength={16_000} value={inspiration}
            onChange={event => setInspiration(event.target.value)} /></label>
          <button type="button" onClick={() => setMode("musician")}>{miguCreation ? "改用风格模板" : "改用" + artistLabel}</button>
        </fieldset>}
        </>}
        <PlanWorkflowCanvas value={workflow} catalog={canvasCatalog} selectedNode={selectedNodeId}
          onSelect={selectNode} onChange={changeWorkflow} authorizeAdd={authorizeAdd} />
        {selectedNode && <fieldset ref={nodeSettings} className="plan-workflow-node-settings">
          <legend>{selectedNode.label}节点配置</legend>
          {selectedNode.id === doubaoLyricsNode && <>
            <ReadonlyFields values={{ 提示词引擎: doubaoEngine?.name }} />
            {!doubaoEngine && !(qishuiSetup ? qishuiPromptQuery.loading : promptLibrary.loading) &&
              <p role="status">请为当前{qishuiSetup ? "风格模版" : miguTemplate || miguCreation || scopedPlatform === "fanqie" ? "风格模板" : "艺人"}关联提示词引擎。</p>}
            <DoubaoLyricFields value={doubaoOptions} accounts={doubaoAccounts} change={setDoubaoOptions} />
            {!doubaoAccounts.length && <button type="button" onClick={() => go("platform-accounts", "doubao_web")}>添加豆包账号</button>}
            <div className="plan-workflow-outputs"><span>返回结果</span>
              {(selectedNode.id === qishuiUpstream ? qishuiUpstreamOutputs
                : lyricOutputs(!writesLyrics).map(([key, label]) => ({ key, label })))
                .map(({ key, label }) => <span className="badge" key={key}>{label}</span>)}
            </div>
          </>}
          {selectedNode.id === tianyinLyricsNode && <>
            <TianyinLyricFields value={tianyinConfig} change={setTianyinOptions} accounts={tianyinAccounts}
              legacyAccount={legacyTianyinAccount} engineName={doubaoEngine?.name} styleCategory={styleCategory} titleOnly={!!titleOnly}
              upstream={tianyinUpstream && titleOf(tianyinUpstream)} instrumental={instrumental} />
            <button type="button" onClick={() => go("platform-accounts", "netease_tianyin")}>管理网易天音账号</button>
            <div className="plan-workflow-outputs"><span>返回结果</span>
              {selectedNode.outputs?.map(({ key, label }) => <span className="badge" key={key}>{label}</span>)}
            </div>
          </>}
          {selectedNode.id !== doubaoLyricsNode && selectedNode.id !== tianyinLyricsNode && (selectedNode.kind === "lyrics" || selectedNode.kind === "text") && <>
            <ReadonlyFields values={qishuiSetup ? { 提示词引擎: qishuiPrompt?.name } : miguCreation ? miguFields ?? { 风格模板: undefined, 提示词引擎: undefined }
              : { [artistLabel]: artist?.name, 提示词引擎: template?.name }} />
            <div className="form-grid plan-workflow-models">
              {selectedNode.id === "lyrics" && !useDoubao && <>
                <label>模式<select aria-label="模式" value={titleOnly ? "title" : mode} onChange={event => {
                  const next = event.target.value;
                  setNamesOnly(next === "title");
                  if (next !== "title") {
                    if (afterWriter) changeNamingSource(false);
                    setMode(next === "inspiration" ? "inspiration" : "musician");
                  }
                }}>
                  <option value="inspiration">灵感模式</option>
                  <option value="musician">按艺人信息</option>
                  <option value="title">只生成歌名</option>
                </select></label>
                {titleOnly ? <>
                  {(afterWriter || tianyinUpstream === "lyrics") && <label>歌名来源<select aria-label="歌名来源"
                    value={titleOnly.source} onChange={event => changeNamingSource(event.target.value === "upstream")}>
                    <option value="upstream">上游节点 · 网易天音歌词</option>
                    <option value="style">{styleCategory ? "风格模板" : "提示词引擎文本"}</option>
                  </select></label>}
                  {!afterWriter && !styleCategory && <p role="status">{doubaoEngine
                    ? "使用提示词引擎正文" : "请为发布账号关联提示词引擎"}</p>}
                </> : mode === "inspiration" && <label>创作灵感<textarea required maxLength={16000} value={inspiration}
                  onChange={event => setInspiration(event.target.value)} /></label>}
                {chooseLyricFields && <fieldset className="plan-qishui-inspiration">
                  <legend>风格模板参考</legend>
                  <span>{styleCategory}</span>
                  <div className="plan-qishui-inspiration-options">
                    {(["description", "analysis"] as const).map(field => <label key={field} className="check">
                      <input type="checkbox" checked={lyricFields.includes(field)} onChange={event => {
                        const checked = event.currentTarget.checked;
                        setLyricFields(previous => checked ? [...previous, field] : previous.filter(key => key !== field));
                      }} />{field === "description" ? "风格描述" : "歌词分析"}
                    </label>)}
                  </div>
                  {!lyricFields.length && <p role="alert">请至少选择一项参考资料。</p>}
                </fieldset>}
                {titleOnly && useTianyin && <p role="status">{afterWriter ? "网易天音 → AI作词" : "AI作词 → 网易天音"}</p>}
                {titleOnly && !useTianyin && composition === "vocal" &&
                  <p role="alert">下游需要歌词，请连接网易天音或调整下游输入。</p>}
              </>}
              {renderProfile("text", selectedNode.kind === "text" ? `${selectedNode.label} 文本 API` : "文本 API", textProfiles)}
            </div>
            {!textProfiles.length && <button type="button" onClick={() => go("accounts", "models")}>配置文本 API</button>}
            <div className="plan-workflow-outputs"><span>返回结果</span>
              {(titleOnly ? [{ key: "title", label: "歌名一" }, { key: "alternateTitle", label: "歌名二" }]
                : selectedNode.id === qishuiUpstream ? qishuiUpstreamOutputs
                : lyricOutputs(!writesLyrics).map(([key, label]) => ({ key, label })))
                .map(({ key, label }) => <span className="badge" key={key}>{label}</span>)}
            </div>
          </>}
          {browser && selectedNode.id === "music:" + browser.provider && <>
            <MusicNodeSettings config={browser} accounts={browserAccounts} instrumental={instrumental} sourceOutputs={browserOutputs}
              upstream={browserUpstream ? titleOf(browserUpstream) : ""} inherited={miguCreation ? miguFields : inherited}
              inheritedLabel={miguCreation || scopedPlatform === "fanqie" ? "风格模板" : "艺人资料"}
              skipImage={skipsSongCover} hasImageProfile={!!coverProfile} onChange={setBrowserDraft} />
            {!browserAccounts.length && <button type="button" onClick={() => go("platform-accounts", browser.provider)}>添加账号</button>}
          </>}
          {selectedNode.planSettings === "qishuiStudio" && <>
            <label>妙响生成账号<select aria-label="妙响生成账号" required value={qishuiAccountId} disabled={busy}
              onChange={event => setQishuiAccountId(event.target.value)}>
              <option value="">{qishuiAccounts.length ? "选择妙响账号" : "暂无妙响配置账号"}</option>
              {legacyQishuiGeneratorAccount && <option value={legacyQishuiGeneratorAccount.id}>{legacyQishuiGeneratorAccount.name} · 旧版汽水兼容账号</option>}
              {qishuiAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select></label>
            <label>写歌模式<select aria-label="妙响写歌模式" value={qishuiWritingMode} onChange={event => setQishuiDraft(previous => ({
              ...previous, writingMode: event.target.value === "ai" ? "ai" : "classic",
              aiSong: previous.aiSong ?? emptyAiSong() }))}>
              <option value="classic">经典创作模式</option><option value="ai">AI 写歌</option>
            </select></label>
            {qishuiWritingMode === "classic" ? <><label>创作模式<select value={qishuiDraft.creationMode} onChange={event => setQishuiDraft({
              ...qishuiDraft, creationMode: event.target.value === "professional" ? "professional" : "inspiration" })}>
              <option value="inspiration">灵感创作</option><option value="professional">专业模式</option>
            </select></label>
            <label>模型选择<select value={qishuiDraft.model ?? ""} onChange={event => setQishuiDraft({
              ...qishuiDraft, model: qishuiModels.find(model => model === event.target.value) })}>
              <option value="">沿用官网选择</option>
              {qishuiModels.map(model => <option key={model}>{model}</option>)}
            </select></label></> : <>
              <label>选择模型<select aria-label="妙响 AI 模型类别" value={aiSong.modelCategory} onChange={event => setAiSong({
                ...aiSong, modelCategory: event.target.value === "music" ? "music" : event.target.value === "video" ? "video" : "auto",
                model: undefined })}>
                <option value="auto">自动</option><option value="music">音乐</option><option value="video">视频</option>
              </select></label>
              {aiSong.modelCategory !== "auto" && <label>模型<select aria-label="妙响 AI 具体模型" value={aiSong.model ?? ""}
                onChange={event => setAiSong({ ...aiSong, model: event.target.value || undefined })}>
                <option value="">选择模型</option>
                {(aiSong.modelCategory === "music" ? qishuiModels : qishuiAiVideoModels).map(model =>
                  <option key={model} value={model}>{model}</option>)}
              </select></label>}
              <details>
                <summary>从素材库增加 · {Object.values(aiSong.materials).filter(value =>
                  Array.isArray(value) ? value.length > 0 : !!value).length || "无"}</summary>
                <fieldset className="plan-workflow-ai-materials" aria-label="从素材库增加">
                  <div className="button-row">
                    <label className="check"><input type="checkbox" checked={!aiSong.materials.referenceImages.length &&
                      !aiSong.materials.audio && !aiSong.materials.characters.length && !aiSong.materials.scenes.length && !aiSong.materials.style}
                      onChange={() => setAiSong({ ...aiSong, materials: { referenceImages: [], characters: [], scenes: [] } })} />无</label>
                    <label className="check"><input type="checkbox" checked={!!aiSong.materials.referenceImages.length}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        referenceImages: event.target.checked ? [""] : [] } })} />参考图</label>
                    <label className="check"><input type="checkbox" checked={!!aiSong.materials.audio}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        audio: event.target.checked ? { path: "", range: "full" } : undefined } })} />音频</label>
                    <label className="check"><input type="checkbox" checked={!!aiSong.materials.characters.length}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        characters: event.target.checked ? [emptyAiNamedMaterial()] : [] } })} />角色</label>
                    <label className="check"><input type="checkbox" checked={!!aiSong.materials.scenes.length}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        scenes: event.target.checked ? [emptyAiNamedMaterial()] : [] } })} />场景</label>
                    <label className="check"><input type="checkbox" checked={!!aiSong.materials.style}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        style: event.target.checked ? emptyAiNamedMaterial() : undefined } })} />风格</label>
                  </div>
                  {!!aiSong.materials.referenceImages.length && <AiSongPathEntries label="参考图" max={30}
                    paths={aiSong.materials.referenceImages} onChange={referenceImages => setAiSong({ ...aiSong,
                      materials: { ...aiSong.materials, referenceImages } })} />}
                  {aiSong.materials.audio && <div className="form-grid">
                    <label>音频地址<input maxLength={32767} value={aiSong.materials.audio.path} placeholder="文件或目录地址"
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        audio: { ...aiSong.materials.audio!, path: event.target.value } } })} /></label>
                    <label>音频选择范围<select aria-label="音频选择范围" value={aiSong.materials.audio.range}
                      onChange={event => setAiSong({ ...aiSong, materials: { ...aiSong.materials,
                        audio: { ...aiSong.materials.audio!, range: event.target.value as NonNullable<QishuiAiSongInput["materials"]["audio"]>["range"] } } })}>
                      <option value="full">全曲</option><option value="highlight1">高光片段 1</option>
                      <option value="highlight2">高光片段 2</option><option value="highlight3">高光片段 3</option>
                    </select></label>
                  </div>}
                  {!!aiSong.materials.characters.length && <AiSongNamedEntries label="角色" max={20}
                    entries={aiSong.materials.characters} onChange={characters => setAiSong({ ...aiSong,
                      materials: { ...aiSong.materials, characters } })} />}
                  {!!aiSong.materials.scenes.length && <AiSongNamedEntries label="场景" max={30}
                    entries={aiSong.materials.scenes} onChange={scenes => setAiSong({ ...aiSong,
                      materials: { ...aiSong.materials, scenes } })} />}
                  {aiSong.materials.style && <AiSongNamedEntries label="风格" max={1}
                    entries={[aiSong.materials.style]} onChange={entries => setAiSong({ ...aiSong,
                      materials: { ...aiSong.materials, style: entries[0] } })} />}
                </fieldset>
              </details>
              <fieldset className="plan-qishui-inspiration">
                <legend>灵感创作</legend>
                <textarea aria-label="妙响 AI 灵感创作" maxLength={50000} rows={6} value={aiSong.inspiration}
                  placeholder={aiSong.materials.audio ? "例如：请参考已添加的音频，创作一首风格相近的歌曲。"
                    : studioWithLyrics ? "例如：请根据下方引用的风格描述和歌词，生成一首歌曲。" : "例如：请创作一首轻柔的民谣。"}
                  required={!hasInspirationSource}
                  onChange={event => setAiSong({ ...aiSong, inspiration: event.target.value })} />
                {qishuiEngine?.lyricStyleId && <div className="plan-qishui-inspiration-options" role="group" aria-label="风格模板参考">
                  <span>{qishuiEngine.lyricStyleId}</span>
                  {(["description", "analysis"] as const).map(field => <label key={field} className="check">
                    <input type="checkbox" checked={inspirationFields.includes(field)} onChange={event => {
                      const checked = event.currentTarget.checked;
                      setStyleFields(previous => checked ? [...previous, field] : previous.filter(key => key !== field));
                    }} />{field === "description" ? "风格描述" : "歌词分析"}
                  </label>)}
                </div>}
                {studioWithLyrics && (qishuiUpstreamOutputs.length ? <details className="plan-qishui-inspiration-sources">
                  <summary>引用上游字段（可多选）{qishuiAiInspirationSources.length > 0 && <span className="muted">
                    {" · "}{qishuiUpstreamOutputs.filter(output => qishuiAiInspirationSources.includes(output.key))
                      .map(output => output.label).join("、")}
                  </span>}</summary>
                  <div className="plan-qishui-inspiration-options" role="group" aria-label={`${titleOf(qishuiUpstream!)}的灵感来源`}>
                    {qishuiUpstreamOutputs.map(output => <label className="check" key={output.key}>
                      <input type="checkbox" checked={qishuiAiInspirationSources.includes(output.key)}
                        onChange={event => {
                          const checked = event.currentTarget.checked;
                          setQishuiAiInputs(previous => ({ ...previous, inspiration: checked
                            ? [...previous.inspiration, output.key] : previous.inspiration.filter(key => key !== output.key) }));
                        }} />{output.label}
                    </label>)}
                  </div>
                </details> : <p className="plan-warning" role="status">所选上游节点没有可引用的字段。</p>)}
              </fieldset>
              {studioWithLyrics && <>
                {qishuiHasUnavailableAiSource && <p className="plan-warning" role="status">
                  此计划引用过已停用的字段。请在保存前核对灵感和歌名来源。
                </p>}
                <div className="form-grid plan-workflow-models">
                  <label>歌名一来源<select aria-label="妙响歌名一上游结果" value={qishuiAiTitleASource ?? ""}
                    onChange={event => setQishuiAiInputs(previous => ({ ...previous, titleA: event.target.value || undefined }))}>
                    <option value="">手动输入</option>
                    {qishuiUpstreamOutputs.map(output => <option key={output.key} value={output.key}>{output.label}</option>)}
                  </select></label>
                  <label>歌名二来源<select aria-label="妙响歌名二上游结果" value={qishuiAiTitleBSource ?? ""}
                    onChange={event => setQishuiAiInputs(previous => ({ ...previous, titleB: event.target.value || undefined }))}>
                    <option value="">手动输入</option>
                    {qishuiUpstreamOutputs.map(output => <option key={output.key} value={output.key}>{output.label}</option>)}
                  </select></label>
                </div>
              </>}
              <div className="form-grid plan-workflow-models">
                {(!studioWithLyrics || !qishuiAiTitleASource) && <label>歌名一<input required maxLength={80} value={qishuiDraft.titleA ?? ""}
                  onChange={event => setQishuiDraft({ ...qishuiDraft, titleA: event.target.value })} /></label>}
                {(!studioWithLyrics || !qishuiAiTitleBSource) && <label>歌名二<input required maxLength={80} value={qishuiDraft.titleB ?? ""}
                  onChange={event => setQishuiDraft({ ...qishuiDraft, titleB: event.target.value })} /></label>}
              </div>
            </>}
            <label>选择模式<select aria-label="妙响导出模式" value={qishuiDraft.exportMode} onChange={event => setQishuiDraft({
              ...qishuiDraft, exportMode: event.target.value === "ai-mastering" ? "ai-mastering" : "mixing-mastering" })}>
              <option value="mixing-mastering">智能混音 &amp; 母带</option><option value="ai-mastering">智能母带</option>
            </select></label>
            <label>母带风格<select aria-label="妙响母带风格" value={qishuiDraft.masteringStyle} onChange={event => setQishuiDraft({
              ...qishuiDraft, masteringStyle: event.target.value as QishuiStudioInput["masteringStyle"] })}>
              <option value="standard">标准</option><option value="powerful">强劲</option><option value="warm">温暖</option>
            </select></label>
            {["migu","fanqie"].includes(qishuiPublicationPlatform) && !qishuiGeneratesCover && !!qishuiPublicationReady &&
              (qishuiStaticCoverAssetId ? <p role="status">使用风格模板中的封面</p>
                : <p role="alert">请先在风格模板中上传封面。</p>)}
            {qishuiPublicationPlatform !== "qishui" && qishuiGeneratesCover && <>
              <label>封面图像服务<select aria-label="妙响封面图像服务" value={imageProviderId ?? ""} onChange={event => {
                const providerId = event.target.value as ImageApiProviderId;
                const providerProfiles = imageCredentialProfiles(profiles, providerId, defaults.image);
                const profile = providerProfiles[0];
                const modelId = imageApiModels(providerId)[0]?.id;
                setQishuiDraft(previous => ({ ...previous, coverImage: profile && modelId
                  ? { profileId: profile.id, expectedRevision: profile.revision, providerId, modelId } : undefined }));
              }}>
                <option value="">选择图像服务</option>
                {imageApiProviders.filter(item => imageProfileOptions.some(profile => profile.providerId === item.id))
                  .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></label>
              <label>图像配置渠道<select aria-label="妙响图像配置渠道" value={qishuiImageProfileId ?? ""} onChange={event => {
                const profile = qishuiImageProfiles.find(item => item.id === event.target.value);
                if (!profile || !imageProviderId) return;
                setQishuiDraft(previous => ({ ...previous, coverImage: { profileId: profile.id,
                  expectedRevision: profile.revision, providerId: imageProviderId, modelId: qishuiImageModelId ?? imageApiModels(imageProviderId)[0]?.id ?? "" } }));
              }}>
                <option value="">选择配置渠道</option>
                {qishuiImageProfiles.map(profile => <option key={profile.id} value={profile.id}
                  disabled={platformBlocked(profile.providerId)}>{profile.label}</option>)}
              </select></label>
              <label>封面图像模型<select aria-label="妙响封面图像模型" value={qishuiImageModelId ?? ""} onChange={event => {
                if (!qishuiImageProfile || !imageProviderId) return;
                setQishuiDraft(previous => ({ ...previous, coverImage: { profileId: qishuiImageProfile.id,
                  expectedRevision: qishuiImageProfile.revision, providerId: imageProviderId, modelId: event.target.value } }));
              }}>
                <option value="">选择图像模型</option>
                {imageApiModels(imageProviderId ?? null).map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select></label>
              {qishuiImageCredential.checking && <p role="status">正在读取图像服务配置…</p>}
              {!qishuiImageCredential.checking && !qishuiImageCredential.status?.configured &&
                <p role="alert">{qishuiImageCredential.error ?? "请先在配置中心保存所选图像服务的 API Key。"}</p>}
            </>}
            {qishuiWritingMode === "classic" && (qishuiUpstream ? <>
              <p className="muted">上游节点 · {titleOf(qishuiUpstream)}</p>
              <div className="form-grid plan-workflow-models">
                {qishuiInputFields.map(field => <label key={field}>{qishuiInputLabels[field]}
                  <select aria-label={qishuiInputLabels[field]} required value={availableQishuiInputs[field] ?? ""} onChange={event => {
                    const source = event.currentTarget.value;
                    setQishuiInputs(previous => ({ ...previous, [field]: source || undefined }));
                  }}>
                    <option value="">选择上游字段</option>
                    {qishuiUpstreamOutputs.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>)}
              </div>
            </> : qishuiAdvanced ? <>
              <label>歌名一<input required maxLength={80} value={qishuiDraft.titleA ?? ""}
                onChange={event => setQishuiDraft({ ...qishuiDraft, titleA: event.target.value })} /></label>
              <label>歌名二<input required maxLength={80} value={qishuiDraft.titleB ?? ""}
                onChange={event => setQishuiDraft({ ...qishuiDraft, titleB: event.target.value })} /></label>
              {!instrumental && <label>歌词<textarea value={qishuiDraft.lyrics} required maxLength={2000}
                onChange={event => setQishuiDraft({ ...qishuiDraft, lyrics: event.target.value })} /></label>}
              <label>风格描述<textarea value={qishuiDraft.style} required maxLength={qishuiStyleLimit}
                onChange={event => setQishuiDraft({ ...qishuiDraft, style: event.target.value })} /></label>
            </> : <>
              <label>灵感<textarea value={qishuiDraft.inspiration} required maxLength={qishuiPromptLimit}
                onChange={event => setQishuiDraft({ ...qishuiDraft, inspiration: event.target.value })} /></label>
              <div className="form-grid plan-workflow-models">
                <label>歌名一<input required maxLength={80} value={qishuiDraft.titleA ?? ""}
                  onChange={event => setQishuiDraft({ ...qishuiDraft, titleA: event.target.value })} /></label>
                <label>歌名二<input required maxLength={80} value={qishuiDraft.titleB ?? ""}
                  onChange={event => setQishuiDraft({ ...qishuiDraft, titleB: event.target.value })} /></label>
              </div>
            </>)}
          </>}
          {selectedNode.kind === "music" && selectedNode.id !== qishuiStudioNode && !browser &&
            renderProfile("music", `${selectedNode.label} 音乐 API`, musicProfiles)}
          {selectedNode.kind === "creation" && !musicProvider && <>
            {renderProfile("music", "音乐生成配置", musicProfiles)}
            {!skipsSongCover && <label className="check"><input type="checkbox" checked={coverEnabled} disabled={coverRequired}
              onChange={event => setCover(event.target.checked)} />{coverRequired ? "生成封面（发布所需）" : "生成封面"}</label>}
            {coverEnabled && renderProfile("image", "封面图片配置", imageProfiles)}
          </>}
          {selectedPublication?.platform === "migu" && <>
            {miguLinked && !miguScope && !qishuiSetup ? <>
              <label>咪咕发布账号<select value={miguChoice.accountId} required onChange={event => {
                const accountId = event.target.value;
                setPublicationChoices(previous => ({ ...previous, migu: { platform: "migu", accountId } }));
              }}>
                <option value="">选择咪咕发布账号</option>
                {downloadAccounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select></label>
              {miguTemplateField}
            </> : <ReadonlyFields values={{ 风格模板: miguTemplate?.name }} />}
            <label>每批上传上限<input type="number" min={1} max={miguBatchLimit} step={1} required
              value={miguBatchLimitValue} disabled={!miguTemplate || busy}
              aria-invalid={miguLimit === undefined}
              aria-describedby={miguLimit === undefined ? "plan-migu-batch-limit-error" : undefined}
              onChange={event => setMiguBatchLimitDraft(event.target.value)} /></label>
            {miguLimit === undefined && <p id="plan-migu-batch-limit-error" className="notice" role="alert">
              每批上传上限须为 1–{miguBatchLimit} 的整数。
            </p>}
            {miguLinked ? <p className="muted">上传目录使用本次生成的素材。</p> : <MiguPlanDirectoryFields key={`${data.mode}:${selectedPublication.accountId}:${selectedPublication.miguTemplateId ?? ""}`}
              selection={miguTemplate && { accountId: miguTemplate.accountId, templateId: miguTemplate.id }}
              value={selectedPublication.miguUploadDirectory ?? ""} busy={busy}
              onChange={path => setPublicationChoices(previous => ({ ...previous, migu: { ...selectedPublication, miguUploadDirectory: path } }))} />}
          </>}
          {selectedNode.id === "publish:qishui" && qishuiStudio && <fieldset>
            <legend>发布传输字段</legend>
            <label>创作模式<select aria-label="汽水发布创作模式" value={qishuiWritingMode}
              onChange={event => {
                const writingMode = event.target.value === "ai" ? "ai" : "classic";
                setQishuiDraft(previous => ({ ...previous, writingMode, aiSong: previous.aiSong ?? emptyAiSong() }));
                setQishuiRelease(previous => ({ ...previous, link: undefined }));
              }}>
              <option value="classic">经典模式</option><option value="ai">AI 写歌</option>
            </select></label>
            <ReadonlyFields values={{
              创作类型: qishuiTargetSongType === "instrumental" ? "纯音乐" : qishuiTargetSongType ? "带歌词" : "未配置",
              ...(qishuiInstrumentalRelease && qishuiWritingMode === "ai" && { 跳转链接: "妙响作曲对话地址" }),
            }} />
            {qishuiReleaseLinked && !qishuiInstrumentalRelease && <label>跳转链接<select value={releaseLinkValue} aria-invalid={!releaseLinkReady}
              onChange={event => {
                const source = qishuiLinkOptions.find(option => releaseLinkKey(option) === event.target.value);
                setQishuiRelease(previous => ({ ...previous, link: source ? { nodeId: source.nodeId, field: source.field } : undefined }));
              }}>
              <option value="">自动使用妙响结果</option>
              {!releaseLinkReady && <option value={releaseLinkValue} disabled>原链接来源不可用</option>}
              {qishuiLinkOptions.map(source => <option key={releaseLinkKey(source)} value={releaseLinkKey(source)}>{source.label}</option>)}
            </select></label>}
            {qishuiReleaseLinked && <label>描述<select aria-label="汽水发布描述来源" value={lyricSourceValue}
              aria-invalid={!releaseLyricsReady} onChange={event => {
                const source = lyricSources.find(option => releaseLinkKey(option) === event.target.value);
                setQishuiRelease(previous => ({ ...previous, lyrics: source ? { nodeId: source.nodeId, field: source.field } : undefined }));
              }}>
              <option value="">选择上游描述</option>
              {!releaseLyricsReady && <option value={lyricSourceValue} disabled>原描述来源不可用</option>}
              {lyricSources.map(source => <option key={releaseLinkKey(source)} value={releaseLinkKey(source)}>{source.label}</option>)}
            </select></label>}
            {!qishuiReleaseLinked && <p className="muted">连接妙响生成节点后可选择上游结果。</p>}
          </fieldset>}
          {selectedPublication && selectedPublication.platform !== "migu" && <>
            {!qishuiSetup && <label>{selectedNode.label}发布账号<select value={selectedPublication.accountId}
              disabled={!localPublication && selectedPublication.platform === platform} onChange={event => {
                setPublicationChoices({ ...publicationChoices,
                  [selectedPublication.platform]: { platform: selectedPublication.platform, accountId: event.target.value },
                });
              }}>
              <option value="">选择账号</option>
              {selectedPublication.accountId && !publicationAccounts(selectedPublication.platform).some(row => row.id === selectedPublication.accountId) &&
                <option value={selectedPublication.accountId}>原账号不可用</option>}
              {publicationAccounts(selectedPublication.platform).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </select></label>}
            {selectedPublication.platform === "netease" && <>
              {!qishuiSetup && <label>风格模板<select aria-label="网易云音乐风格模板" required value={neteaseStyle?.id ?? ""}
                onChange={event => {
                  const value = event.target.value;
                  setPublicationChoices(previous => ({ ...previous, netease: { ...selectedPublication, neteaseTemplateId:value } }));
                }}>
                <option value="">选择风格模板</option>
                {neteaseStyles.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
              </select></label>}
              {neteaseStyle && <p className="muted">专辑 · {neteaseStyle.defaults?.neteaseAlbum?.album}　A/B · {neteaseStyle.defaults?.neteaseAlbum?.aName} / {neteaseStyle.defaults?.neteaseAlbum?.bName}</p>}
              {!neteaseStyles.length && neteaseAccountId && <button type="button" onClick={()=>go("platform-accounts","netease")}>管理网易云风格模板</button>}
              {localPublication ? <><label>歌曲上传地址<input required aria-label="歌曲上传地址" placeholder="本机歌曲目录" maxLength={32767}
                value={selectedPublication.neteaseUploadDirectory ?? ""} onChange={event=>{
                  const value=event.target.value;
                  setPublicationChoices(previous=>({...previous,netease:{...selectedPublication,neteaseUploadDirectory:value}}));
                }} /></label>
                {selectedPublication.neteaseUploadDirectory && !neteaseDirectory.success && <p role="alert">请填写完整的本机目录路径。</p>}</>
                : <p className="muted">仅上传本轮 A/B 目录中的歌曲。生成音乐时跳过单曲封面。</p>}
              {neteaseStyle && !neteaseStyle.defaults?.coverAssetId && <label className="check"><input type="checkbox"
                checked={!!selectedPublication.neteaseGenerateCover} onChange={event=>{
                  const allowed=event.target.checked;
                  setPublicationChoices(previous=>({...previous,netease:{...selectedPublication,neteaseGenerateCover:allowed}}));
                }}/>仅在官网需要新建专辑时允许调用图片模型生成专辑封面（可能计费）</label>}
              <p className="muted">官网协议及签约需本人逐批确认。确认提交成功后清理本批上传文件。</p>
            </>}
            {publicationWorkflowHandler(selectedPublication.platform) === "fanqie" && <>
              {localPublication && <p className="muted">作品来源 · 配置中心的下载目录</p>}
              <FanqieBatchFields value={fanqieBatchDraft} valid={fanqieBatch.success}
                disabled={!fanqieAccountId || (!savedFanqieBatch && !accountBatch)} onChange={changes => {
                  setFanqieBatchDrafts(previous => ({ ...previous, [fanqieAccountId]: { ...previous[fanqieAccountId], ...changes } }));
                }} />
            </>}
            {!qishuiSetup && !publicationAccounts(selectedPublication.platform).length &&
              <button type="button" onClick={() => go("platform-accounts", selectedPublication.platform)}>添加发布账号</button>}
          </>}
        </fieldset>}
        {qishuiStudio && studioWithLyrics && !qishuiInputReady && <p className="plan-warning" role="status">
          请在妙响生成节点选择上游字段。
        </p>}
        {!qishuiReleaseReady && <p className="plan-warning" role="status">请重新选择汽水发布节点中已失效的来源。</p>}
        {(loadError || !miguTemplate && !!promptLibrary.error) && showGeneration &&
          <p className="plan-warning" role="status">读取模型或提示词引擎失败。</p>}
        {error && <p className="plan-error" role="alert">{miguErrorText({ code: error }, error)}</p>}
        {miguCreation && ["MIGU_TEMPLATE_CHANGED", "MIGU_PROMPT_CHANGED", "MIGU_TEMPLATE_REQUIRED", "MIGU_PROMPT_REQUIRED"].includes(error) &&
          <button type="button" disabled={busy || refreshingMiguSource} onClick={() => {
            setRefreshingMiguSource(true);
            void Promise.all([miguTemplates.refresh(), promptLibrary.refresh()]).finally(() => setRefreshingMiguSource(false));
          }}>重新读取模板</button>}
        {incompatiblePublication && <p className="plan-warning" role="status">请移除工作流程中的其他发布平台节点。</p>}
        {!connectedGraph && workflow.nodes.length > 0 && <p className="plan-warning" role="status">
          工作流程连接不完整，请检查节点之间的连线。
        </p>}
        {(showGeneration || qishuiSetup) && !validCount && <p className="plan-error" id="plan-generation-count-error" role="status">
          歌曲生成次数须为 1 到 {planGenerationCountLimit} 的整数。
        </p>}
        <div className="plan-editor-footer">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button className="primary" type="submit" disabled={!valid || busy} aria-busy={busy}>
            {busy ? <LoadingIndicator label="正在保存…" /> : "保存计划"}
          </button>
        </div>
      </form>
    </section>
  </div>;
}
