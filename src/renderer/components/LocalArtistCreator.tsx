import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { imageApiModels, manualCoverPrices, paidCoverModelId } from "../../shared/api-profiles";
import {
  artistSongType, baseArtistDefaults, type ArtistMusicType, type ArtistProfile, type ArtistSongAttribute,
  type SecondSinger, type SongType,
} from "../../shared/local-artist";
import { COVER_RESOLUTION_MIN, COVER_RESOLUTION_MAX, coverResolutionInputSchema } from "../../shared/cover-handoff";
import { fanqieArtistAvatarType, type FanqieArtistCreationResult } from "../../shared/fanqie-artist";
import type { AccountProvider, PlatformAccount } from "../../shared/platform-accounts";
import { imageApiProviders, platformImageFailure, type ImageSelection } from "../../shared/platform-image";
import type { PromptSummary } from "../../shared/prompt-library";
import type { ArtistDefaults } from "../../shared/schemas";
import { defaultNeteaseTemplate, neteaseCoverMinEdge, neteaseCoverHint, neteaseOptions, neteaseTemplateSchema, type NeteaseTemplate } from "../../shared/netease-album";
import NeteaseTemplates from "./NeteaseTemplates";
import { useStudio } from "../context";
import { useCenterQuery } from "../use-center-query";
import { useImageCredential } from "../image-credential";
import ArtistProfileFields, { formatCoverResolution, profileDraft, readProfile } from "./ArtistProfileFields";
import LyricStyleSourceSelect from "./LyricStyleSourceSelect";
import { fanqieStyleName } from "../fanqie-style-name";
import { PublicationCoverName, PublicationCoverPicker, uploadPublicationCover } from "./PublicationCoverPicker";

export type LocalArtist = {
  id: string;
  name: string;
  revision: number;
  accountId?: string;
  defaults?: ArtistDefaults;
  musicType?: ArtistMusicType;
  songAttribute?: ArtistSongAttribute;
  originalSinger?: string | null;
  originalWorkId?: string | null;
  isAiWork?: boolean;
  hasCopyrightProof?: boolean;
  profile?: ArtistProfile;
  secondSinger?: SecondSinger;
  promptTemplateId?: string | null;
  lyricStyleId?: string | null;
};

const fanqieCoverResolution = 1440;
const avatarModelGroups = imageApiProviders.map(provider => ({ ...provider, models: imageApiModels(provider.id) }));

type Editor = "new" | "link" | LocalArtist;

function FanqieArtistCreationDialog({ artist, accountName, onCancel, onConfirm }: {
  artist: LocalArtist; accountName: string; onCancel: () => void; onConfirm: (image: ImageSelection) => void;
}) {
  const titleId = useId();
  const [modelId, setModelId] = useState("");
  const provider = avatarModelGroups.find(group => group.models.some(model => model.id === modelId));
  const { profile, status, checking, error, disabled } = useImageCredential(provider?.id);
  const avatarType = fanqieArtistAvatarType(artist);
  const image = provider && profile && status?.configured && !disabled
    ? { profileId: profile.id, expectedRevision: profile.revision, providerId: provider.id, modelId } : undefined;
  const price = paidCoverModelId(modelId);

  return <div className="plan-modal-backdrop">
    <section className="plan-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId}
      onKeyDown={event => { if (event.key === "Escape") onCancel(); }}>
      <h2 id={titleId}>番茄艺人创建</h2>
      <p>{accountName}</p>
      <p>A 版 · {artist.profile?.singer || "未填写歌手"}</p>
      {artist.secondSinger && <p>B 版 · {artist.secondSinger.name}</p>}
      <p>头像类型 · <strong>{avatarType === "landscape" ? "风景头像" : avatarType === "male" ? "男性头像" : "女性头像"}</strong></p>
      <label>图像模型
        <select aria-label="图像模型" value={modelId} onChange={event => setModelId(event.target.value)}>
          <option value="">选择图像模型</option>
          {avatarModelGroups.map(group => <optgroup key={group.id} label={group.name}>
            {group.models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
          </optgroup>)}
        </select>
      </label>
      {provider && !image && <p className="muted" role="status">{disabled ? "请在真实本地库创建艺人。"
        : checking ? "正在读取 API Key 状态…"
        : error ?? (status?.failureCode ? platformImageFailure(status.failureCode).message
          : "请在配置中心保存该提供商的 API Key。")}</p>}
      <p className="muted">
        {price ? `缺失艺人的头像生成费用 ${manualCoverPrices[price]}。`
          : provider?.id === "openai_image" ? "缺失艺人的头像生成使用 OpenAI API 额度。" : "缺失艺人的头像按所选模型计费。"}
        番茄艺人资料提交后无法修改。
      </p>
      <div className="plan-editor-footer">
        <button type="button" autoFocus onClick={onCancel}>取消</button>
        <button type="button" className="primary" disabled={!artist.profile?.singer || !image}
          onClick={() => { if (image) onConfirm(image); }}>确认创建</button>
      </div>
    </section>
  </div>;
}

export function usesLocalStyleTemplates(provider: AccountProvider) {
  return provider === "fanqie" || provider === "netease";
}

export default function LocalArtistCreator({ account, artists, unassigned }: {
  account: PlatformAccount; artists: LocalArtist[]; unassigned: LocalArtist[];
}) {
  const { data, call, notify } = useStudio();
  const fanqie = account.provider === "fanqie";
  const styleTemplates = usesLocalStyleTemplates(account.provider);
  const entity = styleTemplates ? "风格模板" : "艺人";
  const configuration = styleTemplates ? entity : "艺人信息";
  const loadPrompts = useCallback((): Promise<PromptSummary[]> => call("promptLibrary.list"), [call]);
  const hasLinkedPrompts = artists.some(artist => artist.promptTemplateId) || unassigned.some(artist => artist.promptTemplateId);
  const prompts = useCenterQuery(fanqie && hasLinkedPrompts ? loadPrompts : null, { key: "fanqie-style-prompts:" + data.mode, interval: 0 });
  const displayName = (artist: LocalArtist) => fanqie
    ? fanqieStyleName(artist, prompts.value, prompts.error) : artist.name;
  const drawerId = useId();
  const drawer = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const copyRequest = useRef<{ id: string; revision: number; requestId: string } | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LocalArtist | null>(null);
  const [creationTarget, setCreationTarget] = useState<LocalArtist | null>(null);
  const [creating, setCreating] = useState(false);
  const [creationResult, setCreationResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editingId = typeof editor === "object" ? editor?.id : undefined;
  const pendingDelete = artists.some(artist => artist.id === deleteTarget?.id) ? deleteTarget : null;
  const listLocked = !!editor || !!pendingDelete || !!creationTarget || busy;

  useEffect(() => {
    if (editor) drawer.current?.querySelector("button")?.focus({ preventScroll: true });
    else {
      opener.current?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [editor]);

  const openEditor = (next: Editor, trigger: HTMLButtonElement) => {
    opener.current = trigger;
    setError("");
    setEditor(next);
  };

  const mutate = async (action: () => Promise<void>, fallback: string, reportError = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setCreationResult("");
    try {
      await action();
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      setError(code === "REVISION_CONFLICT" ? configuration + "已有更新，请核对后重试。"
        : code === "ARTIST_ACCOUNT_MISMATCH" ? `该${entity}已关联其他账号。`
        : code === "NETEASE_TEMPLATE_NAME_DUPLICATE" ? "该账号已有同名风格模板，请先修改模板名称。"
        : reportError && error instanceof Error ? error.message : fallback);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const copy = (artist: LocalArtist) => mutate(async () => {
    if (copyRequest.current?.id !== artist.id || copyRequest.current.revision !== artist.revision) {
      copyRequest.current = { id: artist.id, revision: artist.revision, requestId: crypto.randomUUID() };
    }
    const saved = await call("accountLocalArtist.copy", {
      id: artist.id, expected: artist.revision, accountId: account.id, requestId: copyRequest.current.requestId,
    }, { refreshSnapshot: true });
    copyRequest.current = null;
    notify("已复制 " + saved.name);
  }, `复制${entity}失败，请重试。`);

  const createOnFanqie = async (artist: LocalArtist, avatarImage: ImageSelection) => {
    setCreationTarget(null);
    setCreating(true);
    try {
      await mutate(async () => {
        const result: FanqieArtistCreationResult = await call("fanqie.artistCreate", {
          accountId: account.id, artistId: artist.id, expectedRevision: artist.revision, confirmed: true, avatarImage,
        });
        setCreationResult(result.artists.map(row => row.version + " 版" +
          (row.status === "created" ? "已创建" : "已存在")).join(" · "));
      }, "番茄艺人创建未完成，请查看专属窗口。", true);
    } finally {
      setCreating(false);
    }
  };

  const assign = (artist: LocalArtist) => mutate(async () => {
    await call("accountLocalArtist.assign", { id: artist.id, expected: artist.revision, accountId: account.id }, { refreshSnapshot: true });
    setEditor(null);
    notify("已关联 " + artist.name);
  }, `关联${entity}失败，请重试。`);

  const remove = async (artist: LocalArtist) => {
    await mutate(async () => {
      await call("accountLocalArtist.delete", { id: artist.id, expected: artist.revision, confirmed: true }, { refreshSnapshot: true });
      notify("已删除 " + artist.name);
    }, `删除${entity}失败，请重试。`);
    setDeleteTarget(null);
  };

  const artistManagement = <>
      <div className="section-title">
        <h2>{configuration}</h2>
        <div className="account-actions">
          {!!unassigned.length && <button type="button" disabled={listLocked}
            aria-expanded={editor === "link"} aria-controls={editor === "link" ? drawerId : undefined}
            onClick={event => openEditor("link", event.currentTarget)}>关联已有{entity}</button>}
          <button type="button" disabled={listLocked}
            aria-expanded={editor === "new"} aria-controls={editor === "new" ? drawerId : undefined}
            onClick={event => openEditor("new", event.currentTarget)}>＋ 新增{entity}</button>
        </div>
      </div>
      {editor !== "link" && error && <p role="alert">{error}</p>}
      {(creating || creationResult) && <p role="status">{creating ? "正在查重并创建番茄艺人…" : creationResult}</p>}
      {artists.length ? (
        <ul className="local-artist-list">
          {artists.map(artist => (
            <li className="row" key={artist.id}>
              <PublicationCoverName name={displayName(artist)} assetId={artist.defaults?.coverAssetId}>
                {account.provider === "netease" && <small>{artist.defaults?.neteaseAlbum?.album ?? "请编辑并补全专辑信息"}</small>}
                {artist.secondSinger && <small>A 版 {artist.profile?.singer} · B 版 {artist.secondSinger.name}</small>}
              </PublicationCoverName>
              {pendingDelete?.id === artist.id ? (
                <div className="button-row" role="group" aria-label={`删除 ${artist.name}`}>
                  <span>确认删除？</span>
                  <button type="button" disabled={busy} onClick={() => void remove(pendingDelete)}>确认删除</button>
                  <button type="button" disabled={busy} onClick={() => setDeleteTarget(null)}>取消</button>
                </div>
              ) : (
                <div className="button-row">
                  <button type="button" disabled={listLocked} aria-label={`复制 ${artist.name}`} onClick={() => void copy(artist)}>复制</button>
                  {account.provider === "fanqie" && <button type="button" disabled={listLocked || data.mode !== "production"}
                    aria-label={`艺人创建 ${artist.name}`} onClick={() => {
                      setError("");
                      setCreationResult("");
                      setCreationTarget(artist);
                    }}>艺人创建</button>}
                  <button type="button" disabled={listLocked} aria-label={`编辑 ${artist.name}`}
                    aria-expanded={editingId === artist.id} aria-controls={editingId === artist.id ? drawerId : undefined}
                    onClick={event => openEditor(artist, event.currentTarget)}>编辑</button>
                  <button type="button" disabled={listLocked} aria-label={`删除 ${artist.name}`} onClick={() => { setError(""); setDeleteTarget(artist); }}>删除</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted">此账号暂无{entity}</p>}
  </>;

  return (
    <>
    <section className="panel local-artist-creator" aria-label={configuration}>{artistManagement}</section>
    {creationTarget && <FanqieArtistCreationDialog artist={creationTarget} accountName={account.name}
      onCancel={() => setCreationTarget(null)} onConfirm={image => void createOnFanqie(creationTarget, image)} />}
    {editor && <section className="artist-editor-drawer" id={drawerId} ref={drawer} tabIndex={-1} aria-label={entity + "编辑"}>
      {editor === "link" ? (
        <div onKeyDown={event => {
          if (event.key === "Escape" && !inFlight.current) setEditor(null);
        }}>
          <div className="artist-editor-heading">
            <h3>关联已有{entity} · {account.name}</h3>
            <button type="button" disabled={busy} onClick={() => setEditor(null)}>关闭</button>
          </div>
          <ul className="local-artist-list">
            {unassigned.map(artist => <li className="row" key={artist.id}>
              <PublicationCoverName name={displayName(artist)} assetId={artist.defaults?.coverAssetId} />
              <button type="button" aria-label={`关联 ${artist.name}`} disabled={busy} onClick={() => void assign(artist)}>关联</button>
            </li>)}
          </ul>
          {error && <p role="alert">{error}</p>}
        </div>
      ) : (
        <LocalArtistForm provider={account.provider} accountId={account.id} accountName={account.name}
          artist={editor === "new" ? undefined : editor} previous={editor === "new" ? artists.at(-1) : undefined}
          onClose={() => setEditor(null)} />
      )}
    </section>}
    </>
  );
}

function albumDraft(artist?: LocalArtist): NeteaseTemplate {
  if (artist?.defaults?.neteaseAlbum) return { ...defaultNeteaseTemplate, ...artist.defaults.neteaseAlbum };
  const tags = artist?.defaults?.genre?.split(/[、,，]/u).map(tag => tag.trim());
  return {
    ...defaultNeteaseTemplate,
    name: artist?.name ?? "",
    description: artist?.defaults?.genre ?? "",
    language: artistSongType(artist?.defaults) === "instrumental" ? "纯音乐" : defaultNeteaseTemplate.language,
    genres: neteaseOptions.genres.filter(tag => tags?.includes(tag)).slice(0, 2),
    songType: artist?.musicType === "cover" ? "翻唱" : "原创",
    ai: artist?.isAiWork === false ? "否" : "是",
    authorization: artist?.profile?.contractMode === "exclusive" ? "独家授权3年" : defaultNeteaseTemplate.authorization,
  };
}

export function LocalArtistForm({ provider, accountId, accountName, artist, previous, onClose }: {
  provider: AccountProvider; accountId?: string; accountName?: string; artist?: LocalArtist; previous?: LocalArtist; onClose: () => void;
}) {
  const { call, notify } = useStudio();
  const fanqie = provider === "fanqie";
  const styleTemplates = usesLocalStyleTemplates(provider);
  const entity = styleTemplates ? "风格模板" : "艺人";
  const configuration = styleTemplates ? entity : "艺人信息";
  const inFlight = useRef(false);
  const [defaults, setDefaults] = useState<ArtistDefaults>(() => ({ ...baseArtistDefaults, genre: "", ...artist?.defaults }));
  const [album, setAlbum] = useState(() => provider === "netease" ? albumDraft(artist) : undefined);
  const [coverResolutionText, setCoverResolutionText] = useState(() => formatCoverResolution(
    artist ? artist.defaults?.coverResolution : provider === "fanqie" ? fanqieCoverResolution : undefined,
  ));
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [songType, setSongType] = useState(() => artistSongType(artist?.defaults));
  const [musicType, setMusicType] = useState<ArtistMusicType>(artist?.musicType ?? "original");
  const [songAttribute, setSongAttribute] = useState<ArtistSongAttribute | "">(artist?.songAttribute ?? "");
  const [originalSinger, setOriginalSinger] = useState(artist?.originalSinger ?? "");
  const [originalWorkId, setOriginalWorkId] = useState(artist?.originalWorkId ?? "");
  const [isAiWork, setIsAiWork] = useState(artist?.isAiWork);
  const [hasCopyrightProof, setHasCopyrightProof] = useState(artist?.hasCopyrightProof);
  const [profile, setProfile] = useState(() => profileDraft(artist?.profile, artist?.secondSinger));
  const [source, setSource] = useState({ promptTemplateId: artist?.promptTemplateId ?? null, lyricStyleId: artist?.lyricStyleId ?? null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const copyPrevious = () => {
    if (!previous) return;
    setDefaults({ ...baseArtistDefaults, genre: "", ...previous.defaults });
    if (album) setAlbum({ ...albumDraft(previous), name: "" });
    setCoverResolutionText(formatCoverResolution(previous.defaults?.coverResolution));
    setCoverFile(null);
    setSongType(artistSongType(previous.defaults));
    setMusicType(previous.musicType ?? "original");
    setSongAttribute(previous.songAttribute ?? "");
    setOriginalSinger(previous.originalSinger ?? "");
    setOriginalWorkId(previous.originalWorkId ?? "");
    setIsAiWork(previous.isAiWork);
    setHasCopyrightProof(previous.hasCopyrightProof);
    setProfile(profileDraft(previous.profile, previous.secondSinger));
    setSource({ promptTemplateId: previous.promptTemplateId ?? null, lyricStyleId: previous.lyricStyleId ?? null });
    setError("");
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    const template = album && neteaseTemplateSchema.safeParse(album);
    if (template && !template.success) {
      const issue = template.error.issues[0];
      const key = String(issue.path[0]);
      const messages: Record<string, string> = {
        name: "模板名称须为可用的目录名，最多 30 字。",
        aName: "A名称须为可用的目录名，最多 55 字。",
        bName: neteaseTemplateSchema.shape.bName.safeParse(album?.bName).success ? issue.message : "B名称须为可用的目录名，最多 55 字。",
        aiTool: "请选择 AI 工具，选择其他时需填写名称。",
        otherAiTool: "请填写其他 AI 工具名称。",
        genres: "请选择 1–2 个曲风标签。",
      };
      setError(messages[key] ?? "请检查专辑信息和风格描述。");
      return;
    }
    const parsed = readProfile(album ? {
      ...profile, contractMode: album.authorization === "非独家歌曲授权" ? "non_exclusive" : "exclusive",
    } : profile, !!album);
    if (!parsed.success) {
      setError(album ? "请检查署名、音色和权重设置。" : "请填写词作者、曲作者、所配置的歌手和签约模式。");
      return;
    }
    const coverResolution = coverResolutionInputSchema.safeParse(coverResolutionText);
    if (album && (!coverResolution.success || coverResolution.data !== undefined && coverResolution.data < neteaseCoverMinEdge)) {
      setError(neteaseCoverHint + `支持的最大边长为 ${COVER_RESOLUTION_MAX} 像素。`);
      return;
    }
    if (!coverResolution.success) {
      setError(`请输入方形封面的分辨率，边长须为 ${COVER_RESOLUTION_MIN}–${COVER_RESOLUTION_MAX} 像素。`);
      return;
    }
    if (album && coverFile && !coverResolutionText) {
      setError("无法确认封面尺寸，请等待预览加载或重新选择有效的静态图片。");
      return;
    }
    if ((coverFile || provider === "fanqie" && defaults.generateCover === false) && coverResolution.data === undefined) {
      setError("使用静态封面时，请先填写封面分辨率。");
      return;
    }
    if (provider === "fanqie" && defaults.generateCover === false && !coverFile && !defaults.coverAssetId) {
      setError("请选择与封面分辨率一致的静态封面。");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const instrumental = album ? album.language === "纯音乐" : songType === "instrumental";
    const voice = instrumental ? "instrumental" : defaults.voice === "instrumental"
      ? (parsed.data.gender === "male" ? "male" : baseArtistDefaults.voice) : defaults.voice;
    const { secondSinger, ...credits } = parsed.data;
    try {
      const coverAssetId = coverFile
        ? await uploadPublicationCover(call, coverFile, coverResolution.data!) : defaults.coverAssetId;
      const saved = await call("accountLocalArtist.save", {
        ...(artist ? { id: artist.id, expected: artist.revision } : {}),
        ...(accountId ? { accountId } : {}),
        defaults: { ...defaults, genre: defaults.genre.trim(), voice, coverResolution: coverResolution.data, coverAssetId,
          ...(template && { neteaseAlbum: template.data, genre: template.data.genres.join("、") }),
          ...(provider === "fanqie" ? { generateCover: defaults.generateCover ?? true } : {}) },
        musicType: album ? (album.songType === "翻唱" ? "cover" : "original") : musicType,
        songAttribute: songAttribute || undefined,
        ...(provider === "fanqie" ? {
          originalSinger: musicType === "cover" ? originalSinger.trim() || null : null,
          originalWorkId: songAttribute === "multi_version" ? originalWorkId.trim() || null : null,
        } : {}),
        isAiWork: album ? album.ai === "是" : isAiWork,
        hasCopyrightProof,
        profile: credits, secondSinger,
        promptTemplateId: source.promptTemplateId,
        ...(source.lyricStyleId || artist?.lyricStyleId ? { lyricStyleId: source.lyricStyleId } : {}),
      }, { refreshSnapshot: true });
      onClose();
      notify((artist ? "已保存 " : "已新增 ") + saved.name);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const messages: Record<string, string> = {
        ARTIST_PROMPT_NOT_FOUND: "所选提示词已删除，请重新选择或取消关联。",
        ARTIST_ACCOUNT_MISMATCH: `该${entity}已关联其他账号。`,
        NETEASE_ALBUM_COVER_RESOLUTION: neteaseCoverHint,
        NETEASE_TEMPLATE_NAME_DUPLICATE: "该账号已有同名风格模板，请修改模板名称。",
        REVISION_CONFLICT: configuration + "已有更新，请重新打开后再编辑。",
        PUBLICATION_COVER_REQUIRED: "请选择静态封面后再保存。",
        PUBLICATION_COVER_RESOLUTION: "静态封面的尺寸须与封面分辨率一致。",
        PUBLICATION_COVER_INVALID: "封面图片无法读取，请选择有效的静态图片。",
        PUBLICATION_COVER_ANIMATED: "请选择静态图片，不能使用动图。",
        PUBLICATION_COVER_SIZE: "封面文件不能超过 20 MB。",
        NOT_FOUND: `该${entity}已删除。`,
      };
      setError(messages[code ?? ""] ?? (error instanceof Error ? error.message : configuration + "保存失败，请重试。"));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const title = artist ? `编辑${configuration} · ${artist.name}` : "新增" + configuration;
  return (
    <form className="local-artist-form" aria-label={title} onSubmit={event => void save(event)} onKeyDown={event => {
      if (event.key === "Escape" && !inFlight.current) onClose();
    }}>
      <div className="artist-editor-heading">
        <div><h3>{title}</h3>{accountName && <small className="muted">{accountName}</small>}</div>
        <button type="button" disabled={saving} onClick={onClose}>关闭</button>
      </div>
      <PublicationCoverPicker file={coverFile} assetId={defaults.coverAssetId} disabled={saving}
        hint={album ? neteaseCoverHint : undefined}
        onChange={file => {
          setCoverFile(file);
          if (album) setCoverResolutionText("");
          setError("");
        }}
        onSize={album ? (width, height) => {
          setCoverResolutionText(`${width} × ${height}`);
          if (width !== height || width < neteaseCoverMinEdge) setError(neteaseCoverHint);
          else if (width > COVER_RESOLUTION_MAX) setError(`封面边长不能超过 ${COVER_RESOLUTION_MAX} 像素。`);
        } : undefined}
        onRemove={() => {
          setCoverFile(null);
          if (album) setCoverResolutionText("");
          setDefaults(old => ({ ...old, coverAssetId: undefined, ...(fanqie && { generateCover: true }) }));
          setError("");
        }} />
      {previous && <button type="button" disabled={saving} onClick={copyPrevious}>{styleTemplates ? "复制上一个风格模板" : "复制上一位艺人"}</button>}
      <fieldset disabled={saving} className="form-grid artist-profile-fields">
        <div className="artist-prompt-field"><LyricStyleSourceSelect value={source} onChange={setSource} /></div>
        <label>创作类型<select value={album ? album.language === "纯音乐" ? "instrumental" : "vocal" : songType}
          onChange={event => {
            const type = event.target.value as SongType;
            if (album) setAlbum({ ...album, language: type === "instrumental" ? "纯音乐" : defaultNeteaseTemplate.language });
            else setSongType(type);
          }}>
          <option value="vocal">带歌词</option>
          <option value="instrumental">纯音乐</option>
        </select></label>
        {album ? <NeteaseTemplates value={album} onChange={setAlbum} /> : <>
        <label>音乐类型<select value={musicType} onChange={event => setMusicType(event.target.value as ArtistMusicType)}>
          <option value="original">原创</option>
          <option value="cover">翻唱</option>
        </select></label>
        {provider === "fanqie" && musicType === "cover" && <label>原唱
          <input maxLength={40} value={originalSinger} onChange={event => setOriginalSinger(event.target.value)} />
        </label>}
        <label>歌曲属性<select value={songAttribute} onChange={event => setSongAttribute(event.target.value as ArtistSongAttribute)}>
          <option value="" disabled>请选择</option>
          <option value="original">原版歌曲</option>
          <option value="multi_version">多版本歌曲</option>
        </select></label>
        {provider === "fanqie" && songAttribute === "multi_version" && <label>关联原作品 ID
          <input inputMode="numeric" pattern="[1-9][0-9]{4,24}" maxLength={25} value={originalWorkId}
            onChange={event => setOriginalWorkId(event.target.value)} />
        </label>}
        <label>是否为 AI 作品<select value={isAiWork === undefined ? "" : String(isAiWork)}
          onChange={event => setIsAiWork(event.target.value === "true")}>
          <option value="" disabled>请选择</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select></label>
        <label>
          风格
          <input maxLength={200} value={defaults.genre} onChange={(event) => {
            const genre = event.target.value;
            setDefaults((old) => ({ ...old, genre }));
          }} />
        </label>
        </>}
        <label>
          封面分辨率
          <input readOnly={!!album && !!(coverFile || defaults.coverAssetId)} placeholder={provider === "fanqie" ? `例如 ${formatCoverResolution(fanqieCoverResolution)}` : album ? `至少 ${neteaseCoverMinEdge} × ${neteaseCoverMinEdge}` : "例如 2048 × 2048"}
            value={coverResolutionText} onChange={event => {
              setCoverResolutionText(event.target.value);
              setDefaults(old => ({ ...old, coverAssetId: undefined }));
            }} />
        </label>
        {provider === "fanqie" && <label>是否生成封面<select value={String(defaults.generateCover ?? true)} onChange={event =>
            setDefaults(old => ({ ...old, generateCover: event.target.value === "true" }))}>
            <option value="true">是</option><option value="false">否</option>
          </select></label>}
        <ArtistProfileFields value={profile} onChange={setProfile} required={!album} netease={!!album} showContract={!album} />
        {album && <small className="muted">署名选填。留空时沿用官网当前设置。</small>}
        {!album && <label>版权证明<select value={hasCopyrightProof === undefined ? "" : String(hasCopyrightProof)}
          onChange={event => setHasCopyrightProof(event.target.value === "true")}>
          <option value="" disabled>请选择</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select></label>}
      </fieldset>
      <div className="button-row">
        <button type="submit" className="primary" disabled={saving}>{saving ? "正在保存…" : "保存" + configuration}</button>
        <button type="button" disabled={saving} onClick={onClose}>取消</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
