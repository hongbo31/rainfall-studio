import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { imageApiModels, supportsImageApiModel } from "../../shared/api-profiles";
import { artistSongType } from "../../shared/local-artist";
import { publicationPlatforms, type PlatformTarget } from "../../shared/platform-config";
import { QishuiProjectUrlSchema, qishuiAiVideoModels, qishuiInstrumentalStyleSuffix, qishuiModels, qishuiPromptLimit, qishuiRegions, qishuiReleaseLyricsLimit, qishuiStudioCreationErrors, qishuiStudioStepLabels as steps, qishuiStudioWarningMessage, type QishuiReleaseFailure, type QishuiStudioInput, type QishuiStudioRun,
  type QishuiStudioReleaseSource, type QishuiStudioSettings } from "../../shared/qishui";
import type { MiguTemplate } from "../../shared/migu";
import type { SavedPrompt } from "../../shared/prompt-library";
import { accountSupportsTarget } from "../../shared/platform-accounts";
import { imageApiProviders, imageCredentialProfiles, platformImageFailure } from "../../shared/platform-image";
import { localMusicians, useStudio, useStudioRequest } from "../context";
import { useCenterQuery } from "../use-center-query";
import { useMiguTemplates } from "./MiguTemplateSelection";
import { useQishuiStyles } from "../use-qishui-styles";
import type { LocalArtist } from "./LocalArtistCreator";
import { useImageCredential } from "../image-credential";
import { downloadArchiveErrors } from "../../shared/download-archive";
import { AutomationStageScreenshot } from "./AutomationScreenshotButton";

const errors: Record<string, string> = {
  ...qishuiStudioCreationErrors,
  ...downloadArchiveErrors,
  QISHUI_PROJECT_ALREADY_SUBMITTED: "该工程已有提交审核记录或提交结果待核对，请在官网查看。",
  QISHUI_STUDIO_SETTINGS_REQUIRED: "请先在账号管理保存汽水创作与发行设置。",
  QISHUI_STUDIO_MODEL_UNAVAILABLE: "未能在汽水官网选中指定模型，请核对官网模型选项。",
  QISHUI_STUDIO_BUSY: "该账号已有汽水创作正在执行。",
  QISHUI_STYLE_TOO_LONG: "风格描述过长，请精简后重试。",
  QISHUI_GENERATION_AMBIGUOUS: "生成已提交，无法唯一确认本次候选歌曲，请在官网核对。",
  QISHUI_GENERATION_TIMEOUT: "等待两首候选歌曲超时，请查看官网作品记录。",
  QISHUI_CANDIDATE_UNAVAILABLE: "请在官网「我的资产」中找到本次歌曲，打开「发行全曲」。",
  QISHUI_RELEASE_ENTRY_UNAVAILABLE: "本次歌曲的「发行全曲」按钮暂不可操作，请查看官网窗口。",
  QISHUI_RELEASE_PAGE_UNVERIFIED: "未能确认本次歌曲的官方发行页，请查看官网窗口。",
  QISHUI_RELEASE_PUBLISH_UNAVAILABLE: "发行页的发布按钮暂不可操作，请查看官网窗口。",
  QISHUI_GENERATION_RECEIPT_UNKNOWN: "生成结果待核对，请查看官网作品记录。",
  QISHUI_RELEASE_SONG_MISMATCH: "发行页歌名与本次候选不符，流程已暂停。",
  QISHUI_RELEASE_PREFILLED_AUDIO_INVALID: "官网标记预填的完整版音频校验失败，请查看官网窗口或失败截图。",
  QISHUI_RELEASE_PREFILLED_SONG_INVALID: "官网标记预填歌曲信息校验失败，请查看官网窗口或失败截图。",
  QISHUI_AUTHORIZATION_DIALOG_TIMEOUT: "点击发布歌曲后，90 秒内未收到可核对的歌曲授权确认，请查看官网窗口或失败截图。",
  QISHUI_RELEASE_SETTINGS_UNAVAILABLE: "发布设置尚未展开，且找不到可点击的设置入口，请查看官网窗口或截图。",
  QISHUI_RELEASE_SETTINGS_PANEL_UNVERIFIED: "已点击发布设置，但发行范围控件未显示，请查看官网窗口或截图。",
  QISHUI_AUTHORIZATION_CHANGED: "官网授权内容已发生变化，请打开官网窗口核对。",
  QISHUI_AUTHORIZATION_UNVERIFIED: "未能核对官网协议勾选框或授权发布按钮，请查看官网窗口。",
  QISHUI_EXPORT_ARCHIVE_UNAVAILABLE: "没有可用的发布归档配置，请检查发布账号、模板和下载目录。",
  QISHUI_EXPORT_RENAME_UNAVAILABLE: "没有找到可重命名的音轨。",
  QISHUI_EXPORT_BUTTON_UNAVAILABLE: "没有找到导出按钮。",
  QISHUI_EXPORT_DIALOG_UNAVAILABLE: "导出设置窗口没有打开。",
  QISHUI_EXPORT_MODE_UNAVAILABLE: "导出窗口中没有找到所选导出模式。",
  QISHUI_EXPORT_MODE_UNVERIFIED: "汽水没有确认所选导出模式。",
  QISHUI_EXPORT_STYLE_UNAVAILABLE: "导出窗口中没有找到所选母带风格。",
  QISHUI_EXPORT_STYLE_UNVERIFIED: "汽水没有确认所选母带风格。",
  QISHUI_EXPORT_PREPARATION_TIMEOUT: "多次确认导出后，汽水仍未结束准备；已自动重试 3 次。",
  QISHUI_EXPORT_REPLY_TIMEOUT: "汽水多次未返回导出成功消息；已自动重试 3 次。",
  QISHUI_EXPORT_PREPARATION_NOT_STARTED: "已点击导出，但官网仍未显示进度或成功回执；请核对结果。",
  QISHUI_EXPORT_CLICK_NOT_ACCEPTED: "导出按钮点击后未见提交请求或页面变化，请检查汽水窗口。",
  QISHUI_EXPORT_CARD_UNAVAILABLE: "汽水多次返回导出消息但未出现下载卡片；已自动重试 3 次。",
  QISHUI_EXPORT_FAILED_CARD: "汽水明确返回“导出失败，请重试”。",
  QISHUI_EXPORT_DOWNLOAD_UNAVAILABLE: "没有找到导出作品的下载按钮。",
  QISHUI_EXPORT_CANDIDATE_TIMEOUT: "没有找到本次生成的候选歌曲。",
  QISHUI_EXPORT_LYRICS_UNAVAILABLE: "汽水资产中没有找到本首歌词，未继续导出；请检查歌曲详情后再重试。",
  QISHUI_EXPORT_RECEIPT_UNKNOWN: "导出时执行中断，请在官网核对本次导出记录，避免重复提交。",
  QISHUI_EXPORT_DOWNLOAD_TIMEOUT: "候选歌曲下载超过 15 分钟，请检查汽水窗口。",
  QISHUI_EXPORT_RETURN_TO_CREATE_FAILED: "第一首已下载，但返回汽水创作页失败；第二首尚未开始导出。",
  QISHUI_EXPORT_SECOND_CANDIDATE_UNAVAILABLE: "已返回汽水创作页，但没有重新加载出第二首候选歌曲；第二首尚未导出。",
  QISHUI_EXPORT_ARCHIVE_FIRST_FAILED: "两首候选的下载流程已完成，但第一首保存到本地发布目录失败。",
  QISHUI_EXPORT_ARCHIVE_SECOND_FAILED: "两首候选的下载流程已完成，但第二首保存到本地发布目录失败。",
  QISHUI_EXPORT_CHECKPOINT_FAILED: "歌曲和歌词已保存，但执行记录同步未完成；请刷新计划详情核对状态。",
  DOWNLOAD_ROOT_REQUIRED: "两首候选已下载，但未设置本地下载目录。",
  DOWNLOAD_ROOT_INVALID: "两首候选已下载，但本地下载目录无效。",
  DOWNLOAD_ROOT_UNAVAILABLE: "两首候选已下载，但找不到本地下载目录。",
  DOWNLOAD_WRITE_FAILED: "两首候选已下载，但写入本地发布目录失败。",
  DOWNLOAD_FILE_CONFLICT: "两首候选已下载，但本地存在同名不同内容文件。",
  DOWNLOAD_ARCHIVE_CHANGED: "两首候选已下载，但归档期间下载配置或作品材料发生变化。",
  DOWNLOAD_ARTIST_REQUIRED: "两首候选已下载，但缺少番茄艺人归档配置。",
  IMAGE_ARTIST_PLATFORM_MISMATCH: "两首候选已下载，但艺人与发布账号不匹配。",
  DOWNLOAD_SOURCE_INVALID: "汽水导出的音频文件无效或超出 250 MB。",
};

type AiMaterialKind = "referenceImages" | "audio" | "characters" | "scenes" | "style";
type NamedAiMaterial = { path: string; name: string; description: string };
const aiMusicModels = qishuiModels;
const emptyNamedMaterial = (): NamedAiMaterial => ({ path: "", name: "", description: "" });

function AiPathEntries({ label, paths, max, onChange }: {
  label: string; paths: string[]; max: number; onChange: (paths: string[]) => void;
}) {
  return <fieldset className="qishui-studio-fields" aria-label={label}>
    <legend>{label} · 最多 {max} 项</legend>
    {paths.map((path, index) => <div className="qishui-studio-options" key={index}>
      <label>{label}地址 {index + 1}<input value={path} maxLength={32767} placeholder="文件或目录地址"
        onChange={event => onChange(paths.map((item, at) => at === index ? event.target.value : item))} /></label>
      <button type="button" disabled={paths.length === 1} onClick={() => onChange(paths.filter((_, at) => at !== index))}>删除{label} {index + 1}</button>
    </div>)}
    <button type="button" disabled={paths.length >= max} onClick={() => onChange([...paths, ""])}>添加{label}</button>
  </fieldset>;
}

function AiNamedEntries({ label, entries, max, onChange }: {
  label: string; entries: NamedAiMaterial[]; max: number; onChange: (entries: NamedAiMaterial[]) => void;
}) {
  const update = (index: number, field: keyof NamedAiMaterial, value: string) =>
    onChange(entries.map((entry, at) => at === index ? { ...entry, [field]: value } : entry));
  return <fieldset className="qishui-studio-fields" aria-label={label}>
    <legend>{label} · 最多 {max} 项</legend>
    {entries.map((entry, index) => <div className="qishui-studio-fields" key={index}>
      <label>{label}地址 {index + 1}<input value={entry.path} maxLength={32767} placeholder="文件或目录地址"
        onChange={event => update(index, "path", event.target.value)} /></label>
      <label>{label}名称 {index + 1}<input value={entry.name} maxLength={100}
        onChange={event => update(index, "name", event.target.value)} /></label>
      <label>{label}描述 {index + 1}<textarea value={entry.description} maxLength={2000} rows={2}
        onChange={event => update(index, "description", event.target.value)} /></label>
      {max > 1 && <button type="button" disabled={entries.length === 1}
        onClick={() => onChange(entries.filter((_, at) => at !== index))}>删除{label} {index + 1}</button>}
    </div>)}
    {max > 1 && <button type="button" disabled={entries.length >= max}
      onClick={() => onChange([...entries, emptyNamedMaterial()])}>添加{label}</button>}
  </fieldset>;
}

export default function QishuiStudioAutomation({ accountId: fixedAccountId, mode = "generate", requestScope,
  releaseAccountId, onReleaseAccountChange, savedFailure, showFailureScreenshot = true, onBusy }: {
  accountId?: string;
  mode?: "generate" | "release";
  requestScope?: string;
  releaseAccountId?: string;
  onReleaseAccountChange?: (accountId: string) => void;
  savedFailure?: Pick<QishuiStudioRun, "step" | "reason" | "title" | "screenshotId" | "screenshotReason">;
  showFailureScreenshot?: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const request = useStudioRequest();
  const { data, go } = useStudio();
  const accountChoices = ((data.accounts ?? []) as Array<{ id: string; provider: string; name: string }>)
    .filter(account => account.provider === "miaoxiang");
  const [selectedAccountId, setSelectedAccountId] = useState<string>();
  const accountId = fixedAccountId ?? (selectedAccountId === "" ? "" :
    accountChoices.find(account => account.id === selectedAccountId)?.id ?? accountChoices[0]?.id ?? "");
  const [publicationPlatform, setPublicationPlatform] = useState<PlatformTarget | "">("");
  const publicationAccounts = ((data.accounts ?? []) as Array<{ id: string; provider: string; name: string }>)
    .filter(account => publicationPlatform && accountSupportsTarget(account.provider, publicationPlatform));
  const [publicationAccountChoice, setPublicationAccountChoice] = useState("");
  const publicationAccountId = publicationAccounts.some(account => account.id === publicationAccountChoice)
    ? publicationAccountChoice : publicationAccounts[0]?.id ?? "";
  const miguTemplates = useMiguTemplates(publicationPlatform === "migu" ? publicationAccountId : undefined);
  const qishuiStyles = useQishuiStyles(publicationPlatform === "qishui" ? publicationAccountId : undefined);
  const artists: LocalArtist[] = localMusicians(data).filter(artist => artist.accountId === publicationAccountId);
  const [templateChoice, setTemplateChoice] = useState("");
  const miguTemplate = (miguTemplates.value ?? []).find((template: MiguTemplate) => template.id === templateChoice);
  const qishuiStyle = (qishuiStyles.value ?? []).find(template => template.id === templateChoice);
  const fanqieArtist = artists.find(artist => artist.id === templateChoice);
  const fanqieCover = fanqieArtist?.defaults as { generateCover?: boolean; coverAssetId?: string } | undefined;
  const generatesCover = publicationPlatform === "migu" ? miguTemplate?.generateCover !== false
    : publicationPlatform === "fanqie" ? fanqieCover?.generateCover !== false : false;
  const staticCoverAssetId = publicationPlatform === "migu" ? miguTemplate?.coverAssetId : fanqieCover?.coverAssetId;
  const targetSongType = publicationPlatform === "migu" && miguTemplate
    ? miguTemplate.instrumental ? "instrumental" : "vocal"
    : publicationPlatform === "qishui" ? qishuiStyle?.settings.songType
      : publicationPlatform === "fanqie" && fanqieArtist ? artistSongType(fanqieArtist.defaults) : undefined;
  const targetVoice = publicationPlatform === "qishui" ? qishuiStyle?.settings.voice
    : publicationPlatform === "fanqie" ? (fanqieArtist?.defaults?.voice === "male" || fanqieArtist?.defaults?.voice === "female"
        ? fanqieArtist.defaults.voice : fanqieArtist?.profile?.gender === "male" || fanqieArtist?.profile?.gender === "female"
          ? fanqieArtist.profile.gender : undefined)
      : publicationPlatform === "migu" && miguTemplate
        ? miguTemplate.gender
        : undefined;
  const templateSource = miguTemplate ?? qishuiStyle?.settings ?? fanqieArtist;
  const templatePromptId = templateSource?.promptTemplateId;
  const imageProfiles = data.platformWorkflow?.profiles ?? [];
  const defaultImageProfile = imageProfiles.find((profile: any) => profile.kind === "image" && profile.id === data.platformWorkflow?.defaults?.image);
  const configuredImageProvider = imageApiProviders.find(provider => imageProfiles.some((profile: any) => profile.kind === "image" && profile.providerId === provider.id));
  const [imageProviderChoice, setImageProviderChoice] = useState("");
  const imageProviderId = (imageProviderChoice || defaultImageProfile?.providerId || configuredImageProvider?.id || imageApiProviders[0].id) as typeof imageApiProviders[number]["id"];
  const imageChannelChoices = imageCredentialProfiles(imageProfiles, imageProviderId,
    defaultImageProfile?.providerId === imageProviderId ? defaultImageProfile.id : undefined);
  const [imageChannelChoice, setImageChannelChoice] = useState("");
  const imageChannelId = imageChannelChoices.some(profile => profile.id === imageChannelChoice)
    ? imageChannelChoice : imageChannelChoices[0]?.id ?? "";
  const imageCredential = useImageCredential(imageProviderId, false, imageChannelId || undefined);
  const imageModels = imageApiModels(imageProviderId);
  const [imageModelChoice, setImageModelChoice] = useState("");
  const imageModelId = supportsImageApiModel(imageProviderId, imageModelChoice) ? imageModelChoice
    : supportsImageApiModel(imageProviderId, imageCredential.profile?.modelId) ? imageCredential.profile!.modelId : imageModels[0]?.id ?? "";
  const [coverState, setCoverState] = useState<{ key: string; label: string }>();
  const coverStarted = useRef(new Set<string>());
  const coverOptionsByRequest = useRef(new Map<string, { titles: { A: string; B: string }; target: { platform: "migu"; accountId: string; templateId: string } | { platform: "fanqie"; accountId: string; artistId: string };
    image: { profileId: string; expectedRevision: number; providerId: typeof imageApiProviders[number]["id"]; modelId: string }; prompt: string }>());
  const readTemplatePrompt = useCallback((): Promise<SavedPrompt | null> => templatePromptId
    ? request("promptLibrary.get", { id: templatePromptId }) : Promise.resolve(null), [request, templatePromptId]);
  const templatePrompt = useCenterQuery(templatePromptId ? readTemplatePrompt : null,
    { key: `miaoxiang-template-prompt:${data.mode}:${templatePromptId ?? ""}`, interval: 0 });
  const promptId = useId();
  const [writingMode, setWritingMode] = useState<"classic" | "ai">("classic");
  const [aiModelCategory, setAiModelCategory] = useState<"auto" | "music" | "video">("auto");
  const [aiModel, setAiModel] = useState("");
  const [aiInspiration, setAiInspiration] = useState("");
  const [aiMaterials, setAiMaterials] = useState<AiMaterialKind[]>([]);
  const [aiReferenceImages, setAiReferenceImages] = useState([""]);
  const [aiAudioPath, setAiAudioPath] = useState("");
  const [aiAudioRange, setAiAudioRange] = useState<"full" | "highlight1" | "highlight2" | "highlight3">("full");
  const [aiCharacters, setAiCharacters] = useState<NamedAiMaterial[]>([emptyNamedMaterial()]);
  const [aiScenes, setAiScenes] = useState<NamedAiMaterial[]>([emptyNamedMaterial()]);
  const [aiStyle, setAiStyle] = useState<NamedAiMaterial>(emptyNamedMaterial());
  const [creationMode, setCreationMode] = useState<QishuiStudioInput["creationMode"]>("inspiration");
  const [model, setModel] = useState("");
  const [inspiration, setInspiration] = useState("");
  const [style, setStyle] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [titleA, setTitleA] = useState("");
  const [titleB, setTitleB] = useState("");
  const [exportMode, setExportMode] = useState<QishuiStudioInput["exportMode"]>("mixing-mastering");
  const [masteringStyle, setMasteringStyle] = useState<QishuiStudioInput["masteringStyle"]>("standard");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState<string>();
  const [selectedRequestId, setSelectedRequestId] = useState("");
  const [projectExecutionId, setProjectExecutionId] = useState<string>();
  const [projectDraft, setProjectDraft] = useState<string>();
  const [failureHistoryOpen, setFailureHistoryOpen] = useState(false);
  const [recalledConversation, setRecalledConversation] = useState<{ requestId: string; url: string; title?: string }>();
  const flight = useRef(false);
  const [confirmedRun, setConfirmedRun] = useState<string>();
  const statusRequestId = requestScope || projectExecutionId || selectedRequestId;
  const settingsAccountId = mode === "release" ? releaseAccountId : accountId;
  const readSettings = useCallback((): Promise<QishuiStudioSettings | null> =>
    request("qishui.studio.settings", { accountId: settingsAccountId }), [request, settingsAccountId]);
  const readStatus = useCallback((): Promise<QishuiStudioRun | null> => request("qishui.studio.status",
    { accountId, ...(statusRequestId ? { requestId: statusRequestId } : {}) }),
    [request, accountId, statusRequestId]);
  const readGenerated = useCallback((): Promise<QishuiStudioReleaseSource[]> => request("qishui.studio.generated.list", { accountId }), [request, accountId]);
  const readFailures = useCallback((): Promise<QishuiReleaseFailure[]> => request("qishui.studio.releaseFailures", {}), [request]);
  const settingsQuery = useCenterQuery(requestScope || !settingsAccountId ? null : readSettings,
    { key: `qishui-execution-settings:${data.mode}:${settingsAccountId ?? ""}`, interval: 0 });
  const progress = useCenterQuery(accountId ? readStatus : null,
    { key: `qishui-run:${data.mode}:${accountId}:${statusRequestId}`, interval: 1800 });
  const generated = useCenterQuery(mode === "release" && writingMode === "ai" && accountId ? readGenerated : null,
    { key: `qishui-generated:${data.mode}:${accountId}`, interval: 5000 });
  const failures = useCenterQuery(mode === "release" && failureHistoryOpen ? readFailures : null,
    { key: `qishui-release-failures:${data.mode}`, interval: 8000 });
  const settings = settingsQuery.value;
  const candidate = progress.value;
  const savedRun: QishuiStudioRun | undefined = requestScope && savedFailure ? {
    ...savedFailure, requestId: requestScope, state: "unknown",
  } : undefined;
  const scopedRun = !statusRequestId || candidate?.requestId === statusRequestId ? candidate : undefined;
  const genericCheckpoint = scopedRun?.state === "unknown" &&
    (scopedRun.reason === "QISHUI_GENERATION_RECEIPT_UNKNOWN" || scopedRun.reason === "QISHUI_EXPORT_RECEIPT_UNKNOWN");
  const run = savedRun && (!scopedRun || genericCheckpoint) ? savedRun : scopedRun;
  const active = run?.state === "running" || run?.state === "authorization" ||
    !!projectExecutionId && !run && progress.loading;
  const releaseSources = (generated.value ?? []).filter(source => source.writingMode === "ai");
  const projectField = projectDraft ?? run?.projectUrl ?? "";
  const projectUrl = QishuiProjectUrlSchema.safeParse(projectField.trim()).data;
  const invalidProject = !!projectField.trim() && !projectUrl;
  const conversation = writingMode === "ai" && selectedRequestId
    ? recalledConversation?.requestId === selectedRequestId ? recalledConversation.url
      : releaseSources.find(source => source.requestId === selectedRequestId)?.conversationUrl
    : undefined;
  const classicInstrumentalReady = run?.state === "completed" && run.step === "classic-instrumental-ready";
  const canReleaseCandidate = writingMode === "classic" && !!run?.candidateId &&
    (run.state === "candidate_ready" || classicInstrumentalReady);
  const releaseLyrics = lyrics.trim() ? { releaseLyrics: lyrics } : {};
  const pure = targetSongType === "instrumental";
  const advanced = creationMode === "professional";
  const styleLimit = pure ? qishuiPromptLimit - qishuiInstrumentalStyleSuffix.length : qishuiPromptLimit;
  const prompt = advanced ? style : inspiration;
  const promptLimit = advanced ? styleLimit : qishuiPromptLimit;
  const setPrompt = advanced ? setStyle : setInspiration;
  const isSupportedPlatform = ["migu", "fanqie", "qishui"].includes(publicationPlatform);
  const platformTemplateReady = publicationPlatform === "migu" ? !!miguTemplate
    : publicationPlatform === "qishui" ? !!qishuiStyle : publicationPlatform === "fanqie" ? !!fanqieArtist : false;
  const voiceReady = pure || targetVoice === "male" || targetVoice === "female";
  const settingsReady = publicationPlatform === "qishui" ? !!qishuiStyle : !!targetSongType;
  const aiMaterialReady = (!aiMaterials.includes("referenceImages") || aiReferenceImages.every(path => !!path.trim())) &&
    (!aiMaterials.includes("audio") || !!aiAudioPath.trim()) &&
    (!aiMaterials.includes("characters") || aiCharacters.every(entry => !!entry.path.trim() && !!entry.name.trim())) &&
    (!aiMaterials.includes("scenes") || aiScenes.every(entry => !!entry.path.trim() && !!entry.name.trim())) &&
    (!aiMaterials.includes("style") || !!aiStyle.path.trim() && !!aiStyle.name.trim());
  const aiReady = !!aiInspiration.trim() && aiInspiration.length <= 50000 &&
    (aiModelCategory === "auto" || !!aiModel) && aiMaterialReady;
  const coverReady = !["migu", "fanqie"].includes(publicationPlatform) ||
    (generatesCover ? !!imageCredential.profile && !!imageCredential.status?.configured && !!imageModelId
      : !!staticCoverAssetId);
  const canStart = mode === "generate" && settingsReady && isSupportedPlatform && !!publicationAccountId && platformTemplateReady &&
    voiceReady && !!targetSongType && !!titleA.trim() && !!titleB.trim() &&
    (writingMode === "ai" ? aiReady : !!style.trim() && style.trim().length <= styleLimit &&
      (pure || creationMode === "inspiration" || !!lyrics.trim())) &&
    coverReady &&
    !settingsQuery.error && !progress.error && !progress.loading && !active && !busy;
  const invoke = async (perform: () => Promise<unknown>) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await perform();
    } catch (cause) {
      const code = (cause as { code?: string })?.code;
      setError((code && errors[code]) || "操作未完成，请核对汽水窗口后重试。");
    } finally {
      flight.current = false;
      setBusy(false);
      onBusy(false);
    }
  };
  const start = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canStart) return;
    void invoke(async () => {
      const id = requestId ?? crypto.randomUUID();
      setRequestId(id);
      setConfirmedRun(undefined);
      const coverPromptStyle = (writingMode === "ai" ? aiInspiration.trim() : style.trim()).slice(0, 600);
      if (generatesCover && publicationPlatform === "migu" && miguTemplate && imageCredential.profile && imageModelId) {
        coverOptionsByRequest.current.set(id, { titles: { A: titleA.trim(), B: titleB.trim() }, target: { platform: "migu", accountId: publicationAccountId, templateId: miguTemplate.id },
          image: { profileId: imageCredential.profile.id, expectedRevision: imageCredential.profile.revision,
            providerId: imageProviderId, modelId: imageModelId },
          prompt: `生成适合咪咕音乐发布的正方形封面。风格：${coverPromptStyle}。画面不要文字、标志或水印。` });
      } else if (generatesCover && publicationPlatform === "fanqie" && fanqieArtist && imageCredential.profile && imageModelId) {
        coverOptionsByRequest.current.set(id, { titles: { A: titleA.trim(), B: titleB.trim() }, target: { platform: "fanqie", accountId: publicationAccountId, artistId: fanqieArtist.id },
          image: { profileId: imageCredential.profile.id, expectedRevision: imageCredential.profile.revision,
            providerId: imageProviderId, modelId: imageModelId },
          prompt: `生成适合番茄音乐发布的正方形封面。风格：${coverPromptStyle}。画面不要文字、标志或水印。` });
      }
      await request("qishui.studio.start", {
        accountId, requestId: id, writingMode, creationMode,
        ...(writingMode === "classic" && model ? { model } : {}),
        ...(writingMode === "ai" ? { aiSong: {
          modelCategory: aiModelCategory, ...(aiModelCategory === "auto" ? {} : { model: aiModel }),
          inspiration: aiInspiration.trim(),
          materials: {
            referenceImages: aiMaterials.includes("referenceImages") ? aiReferenceImages.map(path => path.trim()) : [],
            ...(aiMaterials.includes("audio") ? { audio: { path: aiAudioPath.trim(), range: aiAudioRange } } : {}),
            characters: aiMaterials.includes("characters") ? aiCharacters.map(entry => ({ path: entry.path.trim(), name: entry.name.trim(),
              ...(entry.description.trim() ? { description: entry.description.trim() } : {}) })) : [],
            scenes: aiMaterials.includes("scenes") ? aiScenes.map(entry => ({ path: entry.path.trim(), name: entry.name.trim(),
              ...(entry.description.trim() ? { description: entry.description.trim() } : {}) })) : [],
            ...(aiMaterials.includes("style") ? { style: { path: aiStyle.path.trim(), name: aiStyle.name.trim(),
              ...(aiStyle.description.trim() ? { description: aiStyle.description.trim() } : {}) } } : {}),
          },
        } } : {}),
        exportMode, masteringStyle,
        publication: publicationPlatform === "migu" && miguTemplate
          ? { platform: "migu", accountId: publicationAccountId, templateId: miguTemplate.id }
          : publicationPlatform === "fanqie" && fanqieArtist
            ? { platform: "fanqie", accountId: publicationAccountId, artistId: fanqieArtist.id }
            : { platform: "qishui", accountId: publicationAccountId, styleTemplateId: qishuiStyle?.id },
        titleA: titleA.trim(), titleB: titleB.trim(),
        ...(targetSongType ? { songType: targetSongType } : {}), ...(targetVoice ? { voice: targetVoice } : {}),
        inspiration: writingMode === "ai" || advanced ? "" : ["风格描述：" + style.trim(), inspiration.trim()]
          .filter(Boolean).join("\n\n"),
        style: writingMode === "classic" && advanced ? style.trim() : "",
        lyrics: writingMode === "classic" && advanced && !pure ? lyrics : "",
      });
      setRequestId(undefined);
      await progress.refresh();
    });
  };
  const fillPrompt = () => void invoke(async () => {
    if (!templatePromptId) return;
    const saved: SavedPrompt = await request("promptLibrary.get", { id: templatePromptId });
    if (saved.content.length > promptLimit) {
      setError(`提示词超过当前输入上限（${promptLimit} 字），请填写精简后的内容。`);
      return;
    }
    setPrompt(saved.content);
  });
  const runCommand = (method: string, extra = {}) => {
    if (!run) return;
    void invoke(async () => {
      await request(method, { accountId, requestId: run.requestId, ...extra });
      setConfirmedRun(undefined);
      await progress.refresh();
    });
  };
  const executeRelease = (confirmAuthorization = false) => {
    if (!accountId || !releaseAccountId || invalidProject || busy || active) return;
    const authorization = confirmAuthorization ? { confirmAuthorization: true as const } : {};
    if (projectUrl) {
      void invoke(async () => {
        const started: QishuiStudioRun = await request("qishui.studio.releaseProject", {
          accountId, publicationAccountId: releaseAccountId, projectUrl, writingMode, ...releaseLyrics, ...authorization,
        });
        setSelectedRequestId("");
        setConfirmedRun(undefined);
        setProjectExecutionId(started?.requestId);
        if (!started?.requestId) await progress.refresh();
      });
    } else if (conversation && selectedRequestId) {
      void invoke(async () => {
        await request("qishui.studio.releaseConversation", {
          accountId, requestId: selectedRequestId, publicationAccountId: releaseAccountId, conversationUrl: conversation,
          ...releaseLyrics, ...authorization,
        });
        setConfirmedRun(undefined);
        await progress.refresh();
      });
    } else if (canReleaseCandidate) {
      runCommand("qishui.studio.releaseCandidate", classicInstrumentalReady
        ? { publicationAccountId: releaseAccountId, ...releaseLyrics, ...authorization } : releaseLyrics);
    }
  };
  const fillReleaseFailure = (failure: QishuiReleaseFailure) => {
    const sourceAccount = accountChoices.find(account => account.id === failure.accountId);
    setSelectedAccountId(sourceAccount?.id ?? "");
    onReleaseAccountChange?.(failure.publicationAccountId ?? "");
    setWritingMode(failure.writingMode);
    setProjectDraft(failure.projectUrl ?? "");
    setLyrics(failure.releaseLyrics ?? "");
    setProjectExecutionId(undefined);
    setSelectedRequestId(!failure.projectUrl && failure.conversationUrl && sourceAccount ? failure.requestId : "");
    setRecalledConversation(!failure.projectUrl && failure.conversationUrl && sourceAccount
      ? { requestId: failure.requestId, url: failure.conversationUrl, title: failure.title } : undefined);
    setError(sourceAccount ? "" : "原妙响账号不可用，请选择当前可用账号。");
  };

  useEffect(() => {
    if (mode !== "generate" || !candidate || !["candidate_ready", "completed"].includes(candidate.state)) return;
    const options = coverOptionsByRequest.current.get(candidate.requestId);
    if (!options) return;
    const key = `${accountId}:${candidate.requestId}`;
    const pending = (["A", "B"] as const).filter(variant => !coverStarted.current.has(`${key}:${variant}`));
    if (!pending.length) return;
    for (const variant of pending) coverStarted.current.add(`${key}:${variant}`);
    setCoverState({ key, label: "正在为两首歌曲生成并归档封面…" });
    void Promise.all(pending.map(async variant => {
      const title = options.titles[variant];
      const result: any = await request("qishui.studio.cover.generate", { accountId, requestId: candidate.requestId,
        target: options.target, title, variant, image: options.image, prompt: `为歌曲《${title}》${options.prompt}` });
      if (!result?.ok) throw Error(result?.error?.code ?? "IMAGE_OPERATION_FAILED");
    })).then(() => setCoverState({ key, label: "两首歌曲的封面已保存到发布目录。" }))
      .catch(error => {
        const code = error instanceof Error ? error.message : "";
        const failure = platformImageFailure(error);
        setCoverState({ key, label: `封面生成失败：${errors[code] ?? failure.message}` });
      });
  }, [mode, candidate?.requestId, candidate?.state, accountId, request]);

  return <section className="qishui-studio" aria-label={mode === "generate" ? "妙响生成歌曲" : "汽水发行歌曲"}>
    {!fixedAccountId && <label>妙响账号<select aria-label="妙响账号" value={accountId}
      disabled={busy || active} onChange={event => {
        setSelectedAccountId(event.target.value);
        setRequestId(undefined);
        setSelectedRequestId("");
        setProjectExecutionId(undefined);
        setRecalledConversation(undefined);
      }}>
      <option value="">{accountChoices.length ? "选择妙响账号" : "暂无妙响账号"}</option>
      {accountChoices.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
    </select></label>}
    {mode === "release" && <label>创作模式<select aria-label="汽水发行写歌模式" value={writingMode} disabled={busy || active}
      onChange={event => {
        setWritingMode(event.target.value === "ai" ? "ai" : "classic");
        setSelectedRequestId("");
        setProjectExecutionId(undefined);
      }}>
      <option value="classic">经典创作模式</option>
      <option value="ai">AI 写歌</option>
    </select></label>}
    {mode === "release" && (classicInstrumentalReady || settings) && <p>创作类型 · {
      classicInstrumentalReady || settings?.songType === "instrumental" ? "纯音乐" : "带歌词"}</p>}
    {mode === "release" && accountId && writingMode === "ai" && <>
      <label>跳转链接<select aria-label="跳转链接" value={selectedRequestId} disabled={busy || active || generated.loading}
        onChange={event => {
          setProjectExecutionId(undefined);
          setSelectedRequestId(event.target.value);
          setProjectDraft(event.target.value ? "" : undefined);
        }}>
        <option value="">选择上游作曲对话</option>
        {releaseSources.map(item => <option key={item.requestId} value={item.requestId}>
          《{item.title}》 · {item.conversationUrl}
        </option>)}
        {recalledConversation && !releaseSources.some(item => item.requestId === recalledConversation.requestId) &&
          <option value={recalledConversation.requestId}>{recalledConversation.title || "历史作曲对话"} · {recalledConversation.url}</option>}
      </select></label>
      {!!generated.error && <button type="button" onClick={() => void generated.refresh()}>重试读取跳转链接</button>}
    </>}
    {mode === "release" && <>
      <label>描述<textarea rows={4} maxLength={qishuiReleaseLyricsLimit} value={lyrics}
        disabled={busy || active} onChange={event => setLyrics(event.target.value)} /></label>
      <label>汽水工程跳转链接<input value={projectField} disabled={busy || active} aria-invalid={invalidProject}
        onChange={event => {
          setProjectDraft(event.target.value);
          setProjectExecutionId(undefined);
        }} /></label>
      {invalidProject && <p role="alert">请输入汽水音乐的工程跳转链接。</p>}
      <div className="button-row">
        {(projectUrl || conversation || canReleaseCandidate && classicInstrumentalReady) && <button type="button" className="primary"
          disabled={busy || active || !accountId || !releaseAccountId || invalidProject}
          onClick={() => executeRelease(true)}>同意授权并执行</button>}
        <button type="button" className={projectUrl || conversation ? undefined : "primary"}
          disabled={busy || active || !accountId || !releaseAccountId || invalidProject ||
            !(projectUrl || conversation || canReleaseCandidate)} onClick={() => executeRelease()}>执行</button>
      </div>
      <details className="qishui-studio-run" onToggle={event => setFailureHistoryOpen(event.currentTarget.open)}>
        <summary>历史失败记录</summary>
        <button type="button" onClick={() => void failures.refresh()} disabled={failures.loading}>刷新记录</button>
        {failures.loading && <p role="status">正在读取失败记录…</p>}
        {!!failures.error && <p role="alert">失败记录读取未完成，请刷新。</p>}
        {!failures.loading && !failures.error && !failures.value?.length && <p>暂无失败记录</p>}
        {!!failures.value?.length && <ul className="automation-step-log-list">
          {failures.value.map(failure => <li key={`${failure.requestId}:${failure.at}`}>
            <p>{failure.title || "汽水发行"} · {new Date(failure.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</p>
            <p>{steps[failure.step] ?? failure.step} · {errors[failure.reason] ?? failure.reason}</p>
            <div className="button-row">
              <button type="button" disabled={busy || active} onClick={() => fillReleaseFailure(failure)}>填入参数</button>
              <AutomationStageScreenshot stage={{ state: "failed" }} result={failure} />
            </div>
          </li>)}
        </ul>}
      </details>
    </>}
    {mode === "release" && !accountId && <button type="button" onClick={() => go("platform-accounts", "miaoxiang")}>去配置妙响账号</button>}
    {settingsQuery.loading && <p role="status">正在读取汽水设置…</p>}
    {!!settingsQuery.error && <button type="button" onClick={() => void settingsQuery.refresh()}>重试读取设置</button>}
    {settingsQuery.value === null && mode === "generate" && !!accountId && !publicationPlatform && <p role="status">请选择发布平台和配置；汽水发行还需要账号发行设置。</p>}
    {!requestScope && mode === "generate" && accountId && <form onSubmit={start}>
      <fieldset className="qishui-studio-fields" aria-label="创作参数" disabled={busy || active}>
        <fieldset className="qishui-studio-options" aria-label="发布平台配置">
          <legend>发布平台与模板</legend>
          <label>发布平台<select aria-label="发布平台" value={publicationPlatform} onChange={event => {
            const next = event.target.value as PlatformTarget | "";
            setPublicationPlatform(next);
            setPublicationAccountChoice("");
            setTemplateChoice("");
          }}>
            <option value="">选择发布平台</option>
            {publicationPlatforms.map(platform => <option key={platform.id} value={platform.id}
              disabled={!['migu', 'fanqie', 'qishui'].includes(platform.id)}>
              {platform.label}{['migu', 'fanqie', 'qishui'].includes(platform.id) ? "" : " · 待维护"}
            </option>)}
          </select></label>
          <label>发布账号<select aria-label="发布账号" value={publicationAccountId} disabled={!publicationPlatform}
            onChange={event => { setPublicationAccountChoice(event.target.value); setTemplateChoice(""); }}>
            <option value="">{!publicationPlatform ? "请先选择发布平台" : publicationAccounts.length ? "选择发布账号" : "暂无该平台账号"}</option>
            {publicationAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select></label>
          {publicationPlatform === "migu" && publicationAccountId && <label>咪咕风格模板<select aria-label="咪咕风格模板"
            value={miguTemplate?.id ?? ""} disabled={miguTemplates.loading || !!miguTemplates.error}
            onChange={event => setTemplateChoice(event.target.value)}>
            <option value="">{miguTemplates.loading ? "正在读取模板…" : "选择风格模板"}</option>
            {(miguTemplates.value ?? []).map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select></label>}
          {publicationPlatform === "qishui" && publicationAccountId && <label>汽水风格模板<select aria-label="汽水风格模板"
            value={qishuiStyle?.id ?? ""} disabled={qishuiStyles.loading || !!qishuiStyles.error}
            onChange={event => setTemplateChoice(event.target.value)}>
            <option value="">{qishuiStyles.loading ? "正在读取模板…" : "选择风格模板"}</option>
            {(qishuiStyles.value ?? []).map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select></label>}
          {publicationPlatform === "fanqie" && publicationAccountId && <label>番茄风格模板<select aria-label="番茄风格模板"
            value={fanqieArtist?.id ?? ""} onChange={event => setTemplateChoice(event.target.value)}>
            <option value="">{artists.length ? "选择风格模板" : "该账号暂无风格模板"}</option>
            {artists.map(artist => <option key={artist.id} value={artist.id}>{artist.profile?.singer || artist.name}</option>)}
          </select></label>}
          {["migu", "fanqie"].includes(publicationPlatform) && !generatesCover && !!platformTemplateReady &&
            (staticCoverAssetId ? <p role="status">使用风格模板中的封面</p>
              : <p role="alert">请先在风格模板中上传封面。</p>)}
          {["migu", "fanqie"].includes(publicationPlatform) && generatesCover && <>
            <label>封面图像服务<select aria-label="封面图像服务" value={imageProviderId} onChange={event => {
              setImageProviderChoice(event.target.value); setImageChannelChoice(""); setImageModelChoice("");
            }}>
              {imageApiProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
            </select></label>
            <label>图像配置渠道<select aria-label="图像配置渠道" value={imageChannelId} onChange={event => {
              setImageChannelChoice(event.target.value); setImageModelChoice("");
            }}>
              <option value="">{imageChannelChoices.length ? "选择配置渠道" : "该服务暂无已配置渠道"}</option>
              {imageChannelChoices.map(profile => <option key={profile.id} value={profile.id}>{profile.label}</option>)}
            </select></label>
            <label>封面图像模型<select aria-label="封面图像模型" value={imageModelId} onChange={event => setImageModelChoice(event.target.value)}>
              {imageModels.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select></label>
            {imageCredential.checking && <p role="status">正在读取图像服务配置…</p>}
            {!imageCredential.checking && !imageCredential.status?.configured && <p role="alert">
              {imageCredential.error ?? "请先在配置中心保存所选图像服务的 API Key。"}
            </p>}
          </>}
          {publicationPlatform === "migu" && !!miguTemplates.error && <p role="alert">读取咪咕风格模板失败，请重试或检查账号配置。</p>}
          {publicationPlatform === "qishui" && !!qishuiStyles.error && <p role="alert">读取汽水风格模板失败，请重试或检查账号配置。</p>}
          {publicationPlatform === "migu" && !!miguTemplates.error && <button type="button" onClick={() => void miguTemplates.refresh()}>重试读取咪咕风格模板</button>}
          {publicationPlatform === "qishui" && !!qishuiStyles.error && <button type="button" onClick={() => void qishuiStyles.refresh()}>重试读取汽水模板</button>}
        </fieldset>
        {!!platformTemplateReady && <details className="qishui-studio-template" open>
          <summary>已选配置内容</summary>
          {miguTemplate && <dl>
            <dt>提示词引擎</dt><dd>{templateSource?.lyricStyleId ?? templatePrompt.value?.name ?? "正在读取提示词…"}</dd>
            <dt>语种 / 曲风</dt><dd>{miguTemplate.language} · {miguTemplate.genres.join("、")}</dd>
            <dt>创作类型</dt><dd>{miguTemplate.instrumental ? "纯音乐" : "带歌词"}</dd>
            <dt>A / B 名称</dt><dd>{miguTemplate.aName} / {miguTemplate.bName}</dd>
          </dl>}
          {qishuiStyle && <dl>
            <dt>提示词引擎</dt><dd>{templateSource?.lyricStyleId ?? templatePrompt.value?.name ?? "正在读取提示词…"}</dd>
            <dt>创作类型 / 声线</dt><dd>{qishuiStyle.settings.songType === "instrumental" ? "纯音乐" : "带歌词"} · {qishuiStyle.settings.voice === "male" ? "男声" : "女声"}</dd>
            <dt>发行范围</dt><dd>{qishuiRegions[qishuiStyle.settings.region]}</dd>
          </dl>}
          {fanqieArtist && <dl>
            <dt>艺人 / 声线</dt><dd>{fanqieArtist.profile?.singer || fanqieArtist.name} · {targetVoice === "male" ? "男声" : targetVoice === "female" ? "女声" : "未配置"}</dd>
            {templateSource?.lyricStyleId && <><dt>风格模块</dt><dd>{templateSource.lyricStyleId}</dd></>}
            <dt>曲风 / 创作类型</dt><dd>{fanqieArtist.defaults?.genre || "未配置"} · {targetSongType === "instrumental" ? "纯音乐" : "带歌词"}</dd>
          </dl>}
          {templatePrompt.value?.content && <pre>{templatePrompt.value.content}</pre>}
          {!!templatePrompt.error && <button type="button" onClick={() => void templatePrompt.refresh()}>重试读取提示词内容</button>}
        </details>}
        <label>写歌模式<select aria-label="写歌模式" value={writingMode}
          onChange={event => setWritingMode(event.target.value === "ai" ? "ai" : "classic")}>
          <option value="classic">经典创作模式</option><option value="ai">AI 写歌</option>
        </select></label>
        {writingMode === "classic" ? <div className="qishui-studio-options">
          <label>创作模式<select aria-label="创作模式" value={creationMode} onChange={event =>
            setCreationMode(event.target.value === "professional" ? "professional" : "inspiration")}>
            <option value="inspiration">灵感创作</option><option value="professional">专业模式</option>
          </select></label>
          <label>模型选择<select aria-label="模型选择" value={model} onChange={event => setModel(event.target.value)}>
            <option value="">沿用官网选择</option>
            {qishuiModels.map(name => <option key={name} value={name}>{name}</option>)}
          </select></label>
        </div> : <>
          <div className="qishui-studio-options">
            <label>选择模型<select aria-label="AI 模型类别" value={aiModelCategory} onChange={event => {
              setAiModelCategory(event.target.value === "music" ? "music" : event.target.value === "video" ? "video" : "auto");
              setAiModel("");
            }}>
              <option value="auto">自动</option><option value="music">音乐</option><option value="video">视频</option>
            </select></label>
            {aiModelCategory !== "auto" && <label>模型<select aria-label="AI 具体模型" value={aiModel}
              onChange={event => setAiModel(event.target.value)}>
              <option value="">选择模型</option>
              {(aiModelCategory === "music" ? aiMusicModels : qishuiAiVideoModels).map(name =>
                <option key={name} value={name}>{name === "modelName-aATc2D" ? "Seedance 2.5" : name}</option>)}
            </select></label>}
          </div>
          <details>
            <summary>从素材库增加 · {aiMaterials.length ? `已选 ${aiMaterials.length} 项` : "无"}</summary>
            <fieldset className="qishui-studio-fields" aria-label="从素材库增加">
            <div className="button-row">
              <label className="check"><input type="checkbox" checked={!aiMaterials.length}
                onChange={() => setAiMaterials([])} />无</label>
              {([ ["referenceImages", "参考图"], ["audio", "音频"], ["characters", "角色"],
                ["scenes", "场景"], ["style", "风格"] ] as const).map(([kind, label]) =>
                <label className="check" key={kind}><input type="checkbox" checked={aiMaterials.includes(kind)}
                  onChange={event => setAiMaterials(current => event.target.checked ? [...current, kind]
                    : current.filter(item => item !== kind))} />{label}</label>)}
            </div>
            {aiMaterials.includes("referenceImages") && <AiPathEntries label="参考图" paths={aiReferenceImages}
              max={30} onChange={setAiReferenceImages} />}
            {aiMaterials.includes("audio") && <div className="qishui-studio-options">
              <label>音频地址<input maxLength={32767} value={aiAudioPath} placeholder="文件或目录地址"
                onChange={event => setAiAudioPath(event.target.value)} /></label>
              <label>音频选择范围<select aria-label="音频选择范围" value={aiAudioRange}
                onChange={event => setAiAudioRange(event.target.value as typeof aiAudioRange)}>
                <option value="full">全曲</option><option value="highlight1">高光片段 1</option>
                <option value="highlight2">高光片段 2</option><option value="highlight3">高光片段 3</option>
              </select></label>
            </div>}
            {aiMaterials.includes("characters") && <AiNamedEntries label="角色" entries={aiCharacters}
              max={20} onChange={setAiCharacters} />}
            {aiMaterials.includes("scenes") && <AiNamedEntries label="场景" entries={aiScenes}
              max={30} onChange={setAiScenes} />}
            {aiMaterials.includes("style") && <AiNamedEntries label="风格" entries={[aiStyle]}
              max={1} onChange={entries => setAiStyle(entries[0] ?? emptyNamedMaterial())} />}
            </fieldset>
          </details>
          <label>灵感创作<textarea aria-label="灵感创作" maxLength={50000} rows={6} value={aiInspiration}
            onChange={event => setAiInspiration(event.target.value)} /></label>
        </>}
        <div className="qishui-studio-options">
          <label>选择模式<select aria-label="选择模式" value={exportMode} onChange={event =>
            setExportMode(event.target.value === "ai-mastering" ? "ai-mastering" : "mixing-mastering")}>
            <option value="mixing-mastering">智能混音 &amp; 母带</option>
            <option value="ai-mastering">智能母带</option>
          </select></label>
          <label>母带风格<select aria-label="母带风格" value={masteringStyle} onChange={event =>
            setMasteringStyle(event.target.value as QishuiStudioInput["masteringStyle"])}>
            <option value="standard">标准</option><option value="powerful">强劲</option><option value="warm">温暖</option>
          </select></label>
        </div>
        <div className="qishui-studio-options">
          <label>歌名一<input required maxLength={80} value={titleA} onChange={event => setTitleA(event.target.value)} /></label>
          <label>歌名二<input required maxLength={80} value={titleB} onChange={event => setTitleB(event.target.value)} /></label>
        </div>
        {writingMode === "classic" && <><label className="check"><input type="checkbox" checked={pure} disabled />纯音乐</label>
        {advanced && !pure && <label>歌词<textarea required maxLength={2000} rows={5} value={lyrics}
          onChange={event => setLyrics(event.target.value)} /></label>}
        <div>
          <div className="qishui-studio-prompt-heading">
            <label htmlFor={promptId}>风格描述</label>
            {templatePromptId && <button type="button" onClick={fillPrompt} disabled={!!style}>载入已选配置提示词</button>}
          </div>
          <textarea id={promptId} required maxLength={styleLimit} rows={4} value={style}
            onChange={event => setStyle(event.target.value)} />
        </div>
        {creationMode === "inspiration" && <div>
          <div className="qishui-studio-prompt-heading">
            <label>灵感</label>
            {templatePromptId && <button type="button" onClick={fillPrompt} disabled={!!inspiration}>载入已选配置提示词</button>}
          </div>
          <textarea required maxLength={qishuiPromptLimit} rows={4} value={inspiration}
            onChange={event => setInspiration(event.target.value)} />
        </div>}</>}
        <div className="qishui-studio-footer button-row">
          <p className="muted">{pure ? "纯音乐" : "带歌词"}
            {!pure && (targetVoice === "male" ? " · 男声" : targetVoice === "female" ? " · 女声" : " · 请先在平台账号配置性别")} · {publicationPlatforms.find(row => row.id === publicationPlatform)?.label}</p>
          <button type="submit" className="primary" disabled={!canStart}>开始生成</button>
        </div>
        {publicationPlatform === "qishui" && !settings && <p role="status">汽水发布需要先在账号管理配置妙响账号的发行设置。</p>}
        {publicationPlatform === "qishui" && !settings && <button type="button" onClick={() => go("platform-accounts", "miaoxiang")}>去配置妙响账号发行设置</button>}
      </fieldset>
    </form>}
    {!!progress.error && <button type="button" onClick={() => void progress.refresh()}>重试读取执行状态</button>}
    {requestScope && !run && !progress.error && <p role="status">
      {progress.loading ? "正在读取汽水执行…" : "本次官网窗口不可用，请核对执行记录。"}
    </p>}
    {run && <section className="qishui-studio-run" aria-label="本次执行">
      <p role="status">{run.title && `《${run.title}》 · `}
        {run.state === "candidate_ready" ? "歌曲已生成 · 等待汽水发行模块继续"
          : run.reason === "QISHUI_CANDIDATE_UNAVAILABLE" ? "已生成 · 未打开全曲发行"
          : run.reason === "QISHUI_EXPORT_RENAME_UNVERIFIED" ? "候选已生成 · 本首尚未导出"
          : run.state === "stopped" ? "已停止后续操作" : run.state === "failed" ? "执行失败"
          : run.state === "unknown" ? "结果待核对"
            : requestScope && run.state === "authorization" && !run.releaseUrl ? "本次执行停在旧版授权步骤" : steps[run.step]}</p>
      {run.warnings?.length ? <p role="status">{qishuiStudioWarningMessage(run.warnings)}</p> : null}
      {mode !== "release" && run.releaseUrl && <label>汽水发布跳转链接<input readOnly value={run.releaseUrl} onFocus={event => event.currentTarget.select()} /></label>}
      {mode !== "release" && run.projectUrl && <label>汽水工程跳转链接<input readOnly value={run.projectUrl} onFocus={event => event.currentTarget.select()} /></label>}
      {run.conversationUrl && <label>汽水作曲对话地址<input readOnly value={run.conversationUrl}
        onFocus={event => event.currentTarget.select()} /></label>}
      {run.reason && <p role="alert">{!["QISHUI_CANDIDATE_UNAVAILABLE", "QISHUI_EXPORT_EDITOR_TIMEOUT",
        "QISHUI_EXPORT_RENAME_UNVERIFIED", "QISHUI_CLASSIC_ORIGINAL_PAIR_UNVERIFIED"].includes(run.reason) && `${steps[run.step]} · `}
        {errors[run.reason] ?? `官网操作失败（${run.reason}），请查看对应窗口。`}</p>}
      {coverState?.key === `${accountId}:${run.requestId}` && mode === "generate" && <p role="status">{coverState.label}</p>}
      {(!requestScope && mode === "release" || !!requestScope && !!(run.releaseUrl || run.conversationUrl)) &&
        run.state === "authorization" && run.terms && <section aria-label="歌曲授权确认">
        <details open><summary>{run.title ? `《${run.title}》授权条款` : "本次歌曲授权条款"}</summary><p>{run.terms}</p></details>
        <label className="check"><input type="checkbox" checked={confirmedRun === run.requestId} disabled={busy}
          onChange={event => setConfirmedRun(event.target.checked ? run.requestId : undefined)} />我已核对本次授权协议，同意授权并提交审核。</label>
        <button type="button" className="primary" disabled={busy || confirmedRun !== run.requestId}
          onClick={() => runCommand("qishui.studio.authorize", { confirmed: true })}>同意授权并发布</button>
      </section>}
      <div className="button-row">
        <button type="button" disabled={busy} onClick={() => runCommand("qishui.studio.openRun")}>查看官网窗口</button>
        {!requestScope && active && !["submitting-release", "waiting-review"].includes(run.step) &&
          <button type="button" disabled={busy} onClick={() => runCommand("qishui.studio.stop")}>停止后续操作</button>}
        {showFailureScreenshot && <AutomationStageScreenshot stage={run} result={run} />}
      </div>
    </section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
