import React, { useEffect, useRef, useState } from "react";
import CredentialInput from './CredentialInput';
import {credentialFailureText} from '../../shared/credential-errors';
import { httpsConnectionFailureMessage } from "../../shared/https-failure";
import { useStudio } from "../context";
import HelpHint from "./HelpHint";
import ImageCredentialSettings from "./ImageCredentialSettings";
import PlatformAutomationPanel from "./PlatformAutomationPanel";
import TextConfiguration from "./TextConfiguration";
import {
  apiProviders,
  canStoreApiCredential,
  textApiModelCatalogs,
  textProviderBaseUrls,
  type ApiProfile,
  type CredentialStatus,
  type ApiConnectionCheck,
  type TextPricing,
} from "../../shared/api-profiles";

const statusNames = {
  absent: "未保存 Key",
  stored_unverified: "已保存 · 未验证",
  unavailable: "安全存储不可用",
};
const connectionNames: Record<ApiConnectionCheck["state"], string> = {
  connected: "认证连接成功 · 生成权限与费用未核验",
  unauthorized: "认证失败 · 请核对 Key",
  forbidden: "请求被拒绝 · 权限未核验",
  credits_required: "平台返回额度不足 · 未创建任务",
  rate_limited: "平台限流 · 未自动重试",
  unavailable: "未能完成连接 · 请稍后手动重试",
  invalid_response: "响应不符合已核验合同 · 连接状态未知",
};

function ProfileCard({
  profile,
  refresh,
  simulation,
}: {
  profile: ApiProfile;
  refresh: () => Promise<void>;
  simulation: boolean;
}) {
  const [label, setLabel] = useState(profile.label);
  const [modelId,setModelId]=useState(profile.modelId??'');
  const [secret, setSecret] = useState("");
  useEffect(()=>setSecret(''),[profile.id,profile.revision,simulation]);
  const [status, setStatus] = useState<CredentialStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<ApiConnectionCheck | null>(null);
  const { call } = useStudio();
  const provider = apiProviders.find((p) => p.id === profile.providerId)!;
  const eligible = canStoreApiCredential(profile);
  useEffect(() => {
    if(!eligible)return;
    let active = true;
    void window.rainfall
      .apiCredentialStatus({ profileId: profile.id })
      .then((r) => {
        if (active) {
          if (r.ok) setStatus(r.value);
          else setError(credentialFailureText(r.error.code));
        }
      })
      .catch(() => {
        if (active) setError("无法读取凭据状态，请稍后重试。");
      });
    return () => {
      active = false;
    };
  }, [profile.id, profile.revision, simulation]);
  useEffect(() => {
    setLabel(profile.label);
    setModelId(profile.modelId ?? "");
    setConnection(null);
  }, [profile.id, profile.label, profile.revision, simulation]);

  const action = async (kind: "save" | "clear" | "label" | "model") => {
    setBusy(true);
    setError("");
    setConnection(null);
    try {
      if (kind === "label" || kind === "model") {
        const { revision, ...metadata } = profile;
        await call("apiProfile.save", {
          profile: { ...metadata, label, ...(kind === "model" ? { modelId: modelId.trim() || null } : {}) },
          expectedRevision: revision,
        });
        await refresh();
      } else {
        const identity = {
          profileId: profile.id,
          expectedRevision: profile.revision,
        };
        const inputSecret = secret;
        setSecret("");
        const result =
          kind === "save"
            ? await window.rainfall.writeApiCredential({
                ...identity,
                secret: inputSecret,
              })
            : await window.rainfall.clearApiCredential(identity);
        if (!result.ok) throw Error(result.error.code);
        setStatus(result.value);
      }
    } catch (e) {
      setError(credentialFailureText(e));
    } finally {
      setBusy(false);
    }
  };
  const checkConnection = async () => {
    setBusy(true);
    setError("");
    setConnection(null);
    try {
      const r = await window.rainfall.checkApiConnection({
        profileId: profile.id,
        expectedRevision: profile.revision,
      });
      if (!r.ok) throw Error(r.error.code);
      setConnection(r.value);
    } catch (e) {
      setError(credentialFailureText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article
      className="api-profile"
      data-testid="api-profile-card"
      data-profile-id={profile.id}
      aria-label={profile.label}
    >
      <div className="api-profile-heading">
        <div>
          <span className="api-eyebrow">{provider.name} / 本机配置</span>
          <h3>{profile.label}</h3>
        </div>
        <span
          className={
            "api-status " +
            (status?.state === "stored_unverified" ? "stored" : "")
          }
        >
          {simulation
            ? "模拟工作区 · Key 已禁用"
            : status
              ? statusNames[status.state]
              : "正在读取状态…"}
        </span>
      </div>
      <div className="api-profile-fields">
        <label>
          配置显示名称
          <input
            aria-label="配置显示名称"
            value={label}
            maxLength={100}
            disabled={busy}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <button
          disabled={busy || !label.trim() || label.trim() === profile.label}
          onClick={() => void action("label")}
        >
          保存配置名称
        </button>
      </div>
      {profile.kind==='music'&&<div className="api-profile-fields"><label>底层音乐模型 ID<input aria-label="底层音乐模型 ID" value={modelId} maxLength={200} disabled={busy} onChange={e=>setModelId(e.target.value)} placeholder="填写渠道实际支持的模型 ID"/></label><button disabled={busy||!modelId.trim()} onClick={()=>void action('model')}>保存音乐模型</button><p className="muted">渠道：{provider.name}。模型可用性、价格和生成授权仍需核实；配置默认值不触发请求。</p></div>}
      {eligible && !simulation ? (
        <>
          <div className="api-profile-fields api-secret-row">
            <CredentialInput value={secret} onChange={setSecret} disabled={busy} configured={!!status?.configured} initialVisible={profile.providerId==='yourmusic'} />
            <div className="api-actions">
              <button
                className="primary"
                disabled={busy || !secret}
                onClick={() => void action("save")}
              >
                {busy ? "处理中…" : "保存 Key"}
              </button>
              <button
                disabled={busy || !status?.configured}
                onClick={() => void action("clear")}
              >
                清除 Key
              </button>
            </div>
          </div>
          <HelpHint label="凭据存储说明">
            保存后清空输入框。Key 使用 Windows 安全存储加密，不进入备份。保存
            Key 不会联网或创建音乐任务。
          </HelpHint>
          {profile.providerId === "yourmusic" && (
            <div className="api-connection-check">
              <button
                disabled={busy || !status?.configured}
                onClick={() => void checkConnection()}
              >
                检查连接（只读）
              </button>
              <HelpHint label="连接检查说明">
                仅查询一页生成历史并丢弃作品内容。官方说明查询不扣积分；不会启用生成或自动重试。
              </HelpHint>
              {connection && (
                <p role="status" data-testid="api-connection-result">
                  {connectionNames[connection.state]} · HTTP{" "}
                  {connection.httpStatus ?? "未知"}
                  <br />
                  {connection.failureCode && (
                    <>
                      {httpsConnectionFailureMessage(connection.failureCode) ?? connection.failureCode}
                      <br />
                    </>
                  )}
                  检查时间：{connection.checkedAt} · 来源：谱乐 API 历史查询
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <HelpHint label="凭据录入说明">
          {simulation
            ? "模拟工作区不读取或保存真实 Key"
            : "接口与模型配置完成后，再开放凭据录入。"}
        </HelpHint>
      )}
        {status?.failureCode && <p role="status">{credentialFailureText(status.failureCode)}</p>}
        {error && (
        <p role="alert" className="api-error">
          {error}
        </p>
      )}
      <div className="api-profile-foot">
        <span>执行按任务授权与适配器能力检查</span>
        <span>余额 / 权限：未核验</span>
        <HelpHint label="配置版本说明">配置版本 {profile.revision}</HelpHint>
      </div>
    </article>
  );
}

type TextEditorTarget = { providerId: ApiProfile["providerId"]; profile?: ApiProfile };

function TextApiProfileDialog({ target, simulation, onSaved, onClose }: {
  target: TextEditorTarget;
  simulation: boolean;
  onSaved: (profile: ApiProfile) => void;
  onClose: () => void;
}) {
  const { call } = useStudio();
  const provider = target.providerId === "deepseek" || target.providerId === "doubao" ? target.providerId : undefined;
  const catalog = provider ? textApiModelCatalogs[provider] : undefined;
  const catalogModel = (profile?: ApiProfile) => catalog?.models.find(model => model.id === profile?.modelId)?.id ??
    catalog?.models.find(model => profile?.textPricing?.responseModelIds.includes(model.id))?.id ?? "";
  const [saved, setSaved] = useState(target.profile);
  const [label, setLabel] = useState(target.profile?.label ?? "");
  const [officialModel, setOfficialModel] = useState(target.profile ? catalogModel(target.profile) : catalog?.models[0].id ?? "");
  const [modelId, setModelId] = useState(target.profile ? target.profile.modelId ?? "" : officialModel);
  const [secret, setSecret] = useState("");
  const [configured, setConfigured] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [pending, setPending] = useState<"save" | "check" | null>(null);
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<ApiConnectionCheck | null>(null);
  const mounted = useRef(true);
  const credentialsEnabled = !!provider && !simulation;
  const modelRequired = !!provider && (!saved || !!saved.modelId);
  const id = target.profile?.id;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!id || !credentialsEnabled) return;
    let active = true;
    void window.rainfall.apiCredentialStatus({ profileId: id }).then(result => {
      if (!active) return;
      if (result.ok) {
        const status: CredentialStatus = result.value;
        setConfigured(status.configured);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [id, credentialsEnabled]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (pending || !label.trim() || (modelRequired && !modelId.trim())) return;
    const dialog = event.currentTarget.closest("dialog");
    setPending("save");
    setError("");
    setConnection(null);
    let writingKey = false;
    try {
      const nextModel = modelId.trim() || null;
      const preset = catalog?.models.find(model => model.id === officialModel);
      let pricing: TextPricing | null = null;
      if (saved?.textPricing && saved.modelId === nextModel && catalogModel(saved) === officialModel) {
        pricing = saved.textPricing;
      } else if (catalog && preset && nextModel) {
        pricing = {
          currency: provider === "doubao" ? "CNY" : "USD",
          modelId: nextModel,
          inputMicrosPerMillionTokens: Math.round(preset.inputPrice * 1_000_000),
          outputMicrosPerMillionTokens: Math.round(preset.outputPrice * 1_000_000),
          source: catalog.source,
          version: catalog.version,
          responseModelIds: [preset.id],
        };
      }
      let profile = saved;
      if (!profile || profile.label !== label.trim() || profile.modelId !== nextModel ||
          pricing !== (profile.textPricing ?? null)) {
        profile = await call("apiProfile.save", {
          profile: { id: saved?.id ?? crypto.randomUUID(), kind: "text", providerId: target.providerId,
            label: label.trim(), modelId: nextModel, textPricing: pricing, executionEnabled: false },
          expectedRevision: saved?.revision ?? null,
        }, { refreshSnapshot: false }) as ApiProfile;
        if (!mounted.current) return;
        setSaved(profile);
        onSaved(profile);
      }
      if (credentialsEnabled && (secret.trim() || clearKey)) {
        writingKey = true;
        const identity = { profileId: profile.id, expectedRevision: profile.revision };
        const result = secret.trim()
          ? await window.rainfall.writeApiCredential({ ...identity, secret: secret.trim() })
          : await window.rainfall.clearApiCredential(identity);
        if (!result.ok) throw Error(result.error.code);
      }
      if (mounted.current) dialog?.close();
    } catch (cause) {
      setError((writingKey ? "配置已保存。 " : "") + credentialFailureText(cause));
    } finally {
      setPending(null);
    }
  }

  async function checkConnection() {
    if (!saved || !configured || pending) return;
    setPending("check");
    setError("");
    setConnection(null);
    try {
      const result = await window.rainfall.checkApiConnection({ profileId: saved.id, expectedRevision: saved.revision });
      if (!result.ok) throw Error(result.error.code);
      setConnection(result.value);
    } catch (cause) {
      setError(credentialFailureText(cause));
    } finally {
      setPending(null);
    }
  }

  return <PlatformAutomationPanel title={target.profile ? "编辑 API 配置" : "新增 API 配置"}
    className="text-api-profile-dialog" closeDisabled={!!pending} onClose={onClose}>
    <form className="text-api-profile-form" onSubmit={save}>
      <label>配置显示名称<input autoFocus required maxLength={100} value={label} disabled={!!pending}
        onChange={event => setLabel(event.target.value)} /></label>
      <label>官方模型<select aria-label="官方模型" value={officialModel} disabled={!!pending || !catalog} onChange={event => {
        setOfficialModel(event.target.value);
        setModelId(event.target.value);
      }}>
        <option value="" disabled>{catalog ? "请选择官方模型" : "此渠道无官方模型目录"}</option>
        {catalog?.models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
      </select></label>
      <label>模型 ID / 推理接入点 ID<input value={modelId} maxLength={200} required={modelRequired} disabled={!!pending}
        onChange={event => {
          const value = event.target.value;
          setModelId(value);
          const known = catalog?.models.find(model => model.id === value.trim());
          if (known) setOfficialModel(known.id);
        }} /></label>
      <label>官方 baseURL<input value={provider ? textProviderBaseUrls[provider] : ""} readOnly /></label>
      <CredentialInput value={secret} configured={configured} disabled={!!pending || !credentialsEnabled}
        onChange={value => { setSecret(value); setClearKey(false); }} />
      {connection && <p role="status" data-testid="api-connection-result">
        {connectionNames[connection.state]} · HTTP {connection.httpStatus ?? "未知"}
        {connection.failureCode && <> · {httpsConnectionFailureMessage(connection.failureCode) ?? connection.failureCode}</>}
      </p>}
      {error && <p role="alert" className="api-error">{error}</p>}
      <div className="button-row text-api-profile-actions">
        {configured && credentialsEnabled && !secret.trim() && <>
          {provider === "deepseek" && !clearKey && <button type="button" disabled={!!pending}
            onClick={() => void checkConnection()}>检查连接（只读）</button>}
          <button type="button" disabled={!!pending} onClick={() => setClearKey(value => !value)}>
            {clearKey ? "撤销清除 Key" : "清除 Key"}
          </button>
        </>}
        <button type="submit" className="primary" disabled={!!pending || !label.trim() || (modelRequired && !modelId.trim())}>
          {pending === "save" ? "保存中…" : "保存"}
        </button>
      </div>
    </form>
  </PlatformAutomationPanel>;
}

const groups = [
  { id: "text", label: "歌词与提示词", hint: "AI作词和计划中心共用这里的文本模型、计价和 API Key。" },
  { id: "image", label: "封面图片", hint: "" },
  { id: "music", label: "音乐生成", hint: "生成渠道与底层音乐模型分别配置，执行前检查真实可用性。" },
] as const;

export default function ApiSettings({ scope }: {
  compact?: boolean;
  scope?: "text" | "image";
} = {}) {
  const { data, runtime, call, refresh: refreshSnapshot } = useStudio();
  const [profiles, setProfiles] = useState<ApiProfile[]>([]);
  const [role, setRole] = useState<ApiProfile["kind"]>(scope ?? "text");
  const [providerId, setProviderId] = useState<ApiProfile["providerId"]>(() => apiProviders.find(provider => provider.kind === role)!.id);
  const [label, setLabel] = useState("");
  const [textEditor, setTextEditor] = useState<TextEditorTarget>();
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [defaults, setDefaults] = useState<{ revision: number; roles: Record<ApiProfile["kind"], string | null> } | null>(null);
  const simulation = data.mode === "simulation" || runtime.mode === "simulation";
  const refresh = async () => {
    const [profiles, defaults] = await Promise.all([call("apiProfile.list"), call("generationConfig.read")]);
    setProfiles(profiles);
    setDefaults(defaults);
  };
  useEffect(() => {
    if (role !== "image") void refresh().catch(error => setError(error.code ?? error.message));
    setTextEditor(undefined);
  }, [data.mode, runtime.mode, role]);

  const openTextEditor = (trigger: HTMLButtonElement, target: TextEditorTarget) => {
    editorTrigger.current = trigger;
    setTextEditor(target);
  };
  const closeTextEditor = () => {
    setTextEditor(undefined);
    editorTrigger.current?.focus();
  };
  const saveTextProfile = (profile: ApiProfile) => {
    setProfiles(previous => previous.some(entry => entry.id === profile.id)
      ? previous.map(entry => entry.id === profile.id ? profile : entry)
      : [...previous, profile]);
    void refreshSnapshot().catch(() => undefined);
  };

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try { await fn(); await refresh(); }
    catch (error: any) { setError(error.code ?? error.message); }
    finally { setBusy(false); }
  };
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    void act(async () => {
      await call("apiProfile.save", { profile: { id: crypto.randomUUID(), kind: role, providerId, label: label.trim(),
        modelId: null, executionEnabled: false }, expectedRevision: null });
      setLabel("");
    });
  };
  const visible = profiles.filter(profile => profile.kind === role);
  const group = groups.find(group => group.id === role)!;
  const providers = apiProviders.filter(provider => provider.kind === role);
  const defaultProfileId = defaults?.roles[role] ?? "";

  return <><section className={scope ? "api-settings" : "panel api-settings"} aria-label="生成 API 配置">
    {!scope && <>
      <div className="section-title"><h2>{role === "image" ? "封面图片 API" : "生成 API 配置"}</h2>
        {role !== "image" && <span className="api-status">配置不触发生成</span>}</div>
      <div className="button-row" role="tablist" aria-label="生成类型">{groups.map(group => <button
        key={group.id} role="tab" aria-selected={role === group.id} className={role === group.id ? "primary" : ""}
        onClick={() => {
          setRole(group.id);
          setProviderId(apiProviders.find(provider => provider.kind === group.id)!.id);
          setLabel("");
          setError("");
        }}>{group.label}</button>)}</div>
      {group.hint && <p className="muted">{group.hint}</p>}
    </>}
    {role === "image" ? <ImageCredentialSettings /> : <>
    <label>默认{group.label}<select aria-label={"默认" + group.label} disabled={busy || !defaults}
      value={defaultProfileId} onChange={event => {
        if (!defaults) return;
        const profileId = event.target.value || null;
        void act(() => call("generationConfig.save", { role, profileId, expectedRevision: defaults.revision }));
      }}>
      <option value="">未配置 · 执行前需处理</option>
      {visible.map(profile => <option key={profile.id} value={profile.id}>
        {role === "text" ? profile.label :
          `${profile.label} · ${providers.find(provider => provider.id === profile.providerId)?.name} · ${profile.modelId ?? "模型待配置"}`}
      </option>)}
    </select></label>
    {!scope && <p className="muted">三类默认值彼此独立。已创建任务保留配置快照，默认值变化后，旧计划需编辑并重新核对授权。</p>}
    <form className={role === "text" ? "api-create text-api-create" : "api-create"}
      onSubmit={role === "text" ? event => event.preventDefault() : create}>
      <label>提供商 / 渠道<select aria-label="API 平台" disabled={busy} value={providerId} onChange={event =>
        setProviderId(event.target.value as ApiProfile["providerId"])}>
        {providers.map(provider => <option key={provider.id} value={provider.id}>
          {provider.name}{!provider.credentialInput ? " · 外部导入 / 待接入" : ""}
        </option>)}
      </select></label>
      {role === "text" ? <button className="primary" type="button" disabled={busy} aria-haspopup="dialog"
        onClick={event => openTextEditor(event.currentTarget, { providerId })}>添加 API 配置</button> : <>
        <label>配置名称<input aria-label="配置名称" value={label} disabled={busy} maxLength={100}
          onChange={event => setLabel(event.target.value)} placeholder="例如：个人创作默认配置" /></label>
        <button className="primary" disabled={busy || !label.trim()} type="submit">添加 API 配置</button>
      </>}
    </form>
    {simulation && <p className="notice">模拟工作区不读取或保存真实 Key</p>}
    {error && <p role="alert" className="api-error">{error}</p>}
    <div className="api-profiles">{visible.map(profile => role === "text"
      ? <article className="api-profile text-api-profile-row" key={profile.id} data-testid="api-profile-card"
          data-profile-id={profile.id} aria-label={profile.label}>
          <h3>{profile.label}</h3>
          <button type="button" aria-label={`编辑 ${profile.label}`} aria-haspopup="dialog"
            onClick={event => openTextEditor(event.currentTarget, { providerId: profile.providerId, profile })}>编辑</button>
        </article>
      : <ProfileCard key={profile.id} profile={profile} refresh={refresh} simulation={simulation} />)}</div>
    {!visible.length && <p className="api-empty">尚无{group.label}配置，先选择提供商或导入方式。</p>}
    </>}
  </section>
  {role === "text" && textEditor && <TextApiProfileDialog target={textEditor} simulation={simulation}
    onSaved={saveTextProfile} onClose={closeTextEditor} />}
  {!scope && role === "text" && <TextConfiguration profiles={visible} />}
  </>;
}
