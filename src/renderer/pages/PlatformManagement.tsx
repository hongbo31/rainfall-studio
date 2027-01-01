import React, { useState } from "react";
import { imageApiModels, textProviderBaseUrls, type ApiProfile } from "../../shared/api-profiles";
import { accountSupportsTarget, type PlatformAccount } from "../../shared/platform-accounts";
import type { PlatformConfiguration, PlatformTarget } from "../../shared/platform-config";
import { publicationWorkflowHandler, workflowCategoryLabels, workflowNodesCatalog, type WorkflowNodeDefinition } from "../../shared/platform-directory";
import { qishuiStudioNode } from "../../shared/plan-workflow-graph";
import { imageApiProviders, type ImageApiProvider } from "../../shared/platform-image";
import { Badge, names, PageHead, useStudio } from "../context";
import { featureNotOpen, membershipPolicyIssue } from "../membership-policy-view";
import { usePublicationPlatforms } from "../use-publication-platforms";
import ApiSettings from "../components/ApiSettings";
import ImageGenerationDialog from "../components/ImageGenerationDialog";
import PlatformAutomationPanel from "../components/PlatformAutomationPanel";
import AutomationStepLogHistory from "../components/AutomationStepLogHistory";
import PlatformCardHeader, { usePlatformPage } from "../components/PlatformCardHeader";
import PuleBrowserGeneration from "../components/PuleBrowserGeneration";
import PublicationAutomationDialog from "../components/PublicationAutomationDialog";
import QishuiStudioAutomation from "../components/QishuiStudioAutomation";
import TextAutomationDialog from "../components/TextAutomationDialog";
import { DoubaoLyricCard } from "../components/DoubaoLyricAutomation";
import TianyinLyricCard from "../components/TianyinLyricAutomation";
import "../platform-management.css";

const musicAutomationCards = new Map<string, React.ComponentType<{ node: WorkflowNodeDefinition; accounts: PlatformAccount[] }>>([
  ["yourmusic", PuleBrowserGeneration],
  ["miaoxiang", MiaoxiangGenerationCard],
]);
const sunoChinaNode: WorkflowNodeDefinition = {
  id: "music:suno_cn", label: names.suno_cn, kind: "music", available: true,
};
const miaoxiangNode = workflowNodesCatalog.find(node => node.id === qishuiStudioNode)!;

function PublicationPlatformCard({ node, platform, accounts, configuration }: {
  node: WorkflowNodeDefinition;
  platform: PlatformTarget;
  accounts: PlatformAccount[];
  configuration?: PlatformConfiguration;
}) {
  const { call, go, notify, refresh } = useStudio();
  const [saving, setSaving] = useState(false);
  const [debugging, setDebugging] = useState(false);
  const [error, setError] = useState("");
  const accountId = configuration?.accountId ?? "";
  const defaultAccount = accounts.find(account => account.id === accountId);
  const openingAccount = defaultAccount ?? (!accountId && accounts.length === 1 ? accounts[0] : undefined);
  const page = usePlatformPage(platform, openingAccount, accountId || accounts.length ? "请先选择可用的默认发布账号。" : undefined);
  const accountProvider = defaultAccount?.provider ?? accounts[0]?.provider ?? platform;
  const title = node.label;
  const titleId = "platform-management-" + platform;
  const supportedStatus = platform === "migu" ? "支持目录发布" : platform === "netease" ? "支持普通专辑发布"
    : publicationWorkflowHandler(platform) === "qishui" ? "支持歌曲发行" : "支持工作流发布";

  const saveDefault = async (next: string) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await call("platformConfig.setAccount", {
        target: platform,
        accountId: next || null,
        expectedRevision: configuration?.revision ?? 0,
      }, { refreshSnapshot: true });
      notify("默认发布账号已保存");
    } catch (cause) {
      if ((cause as { code?: string } | null)?.code === "REVISION_CONFLICT") {
        await refresh().catch(() => undefined);
        setError("默认账号已更新，请重新选择。");
      } else {
        setError("默认账号保存失败，请重试。");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="panel platform-management-card" aria-labelledby={titleId}>
      <PlatformCardHeader id={titleId} title={title} page={page} openDisabled={saving}
        status={platform === "migu" || platform === "netease" || node.available ? supportedStatus : node.reason ?? "暂不支持工作流发布"}>
        <button type="button" className="primary" aria-haspopup="dialog" disabled={saving}
          onClick={() => setDebugging(true)}>执行</button>
      </PlatformCardHeader>
      <label>默认发布账号
        <select aria-label={title + "默认发布账号"} value={accountId}
          disabled={saving || (!accounts.length && !accountId)} onChange={event => void saveDefault(event.target.value)}>
          <option value="">{accounts.length ? "未设置" : "暂无账号"}</option>
          {accountId && !defaultAccount && <option value={accountId} disabled>原默认账号不可用</option>}
          {accounts.map(account => (
            <option key={account.id} value={account.id}>
              {account.name}{account.provider !== platform ? " · " + names[account.provider] : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="row actions">
        <button type="button" onClick={() => go("platform-accounts", accountProvider)}>管理账号</button>
      </div>
      {error && <p role="alert" className="notice">{error}</p>}
      {debugging && <PublicationAutomationDialog node={node} platform={platform} accounts={accounts}
        defaultAccountId={configuration?.accountId} onClose={() => setDebugging(false)} />}
    </article>
  );
}

function MiaoxiangGenerationCard({ node, accounts }: { node: WorkflowNodeDefinition; accounts: PlatformAccount[] }) {
  const { go } = useStudio();
  const [accountId, setAccountId] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const account = accounts.find(row => row.id === accountId) ?? (accounts.length === 1 ? accounts[0] : undefined);
  const page = usePlatformPage("miaoxiang", account, accounts.length > 1 && !account ? "请选择妙响账号。" : undefined);
  const titleId = "platform-management-miaoxiang";
  return <article className="panel platform-management-card" aria-labelledby={titleId}>
    <PlatformCardHeader id={titleId} title={node.label} page={page} status="支持歌曲生成">
      <button type="button" className="primary" aria-haspopup="dialog" disabled={!account || page.opening || busy}
        onClick={() => setPanelOpen(true)}>执行</button>
    </PlatformCardHeader>
    <label>妙响账号<select aria-label="妙响账号" value={account?.id ?? ""} disabled={!accounts.length || busy}
      onChange={event => setAccountId(event.target.value)}>
      <option value="">{accounts.length ? "选择账号" : "暂无账号"}</option>
      {accounts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>
    <div className="row actions"><button type="button" onClick={() => go("platform-accounts", "miaoxiang")}>管理账号</button></div>
    {panelOpen && account && <PlatformAutomationPanel title="妙响 · 生成歌曲" closeDisabled={busy}
      onClose={() => setPanelOpen(false)}>
      <QishuiStudioAutomation key={account.id} accountId={account.id} mode="generate" onBusy={setBusy} />
    </PlatformAutomationPanel>}
  </article>;
}

function ProviderCard({ node, accounts = [], profiles = [], defaultProfileId }: {
  node: WorkflowNodeDefinition;
  accounts?: PlatformAccount[];
  profiles?: ApiProfile[];
  defaultProfileId?: string | null;
}) {
  const { data, runtime, go } = useStudio();
  const [accountId, setAccountId] = useState("");
  const [debugging, setDebugging] = useState(false);
  const [executionNote, setExecutionNote] = useState("");
  const provider = node.id.slice(node.kind.length + 1);
  const account = accounts.find(item => item.id === accountId) ?? (accounts.length === 1 ? accounts[0] : undefined);
  const page = usePlatformPage(provider, account, accounts.length > 1 ? "请选择要核对的账号。" : undefined);
  const text = node.kind === "text";
  const supportedStatus = text ? "支持工作流调用" : "支持工作流生成";
  const supported = node.available && text && Object.hasOwn(textProviderBaseUrls, provider);
  const execute = () => {
    if (supported && data.mode === "production" && !runtime.offlineAcceptance) {
      setDebugging(true);
      return;
    }
    setExecutionNote(supported ? "请在真实本地库执行模型测试。" : "自动化暂未接入");
  };
  const titleId = "platform-management-" + node.id;
  return (
    <article className="panel platform-management-card" aria-labelledby={titleId}>
      <PlatformCardHeader id={titleId} title={node.label} page={page}
        status={node.available ? supportedStatus : node.reason ?? "暂未接入"}>
        <button type="button" className="primary" aria-haspopup={supported ? "dialog" : undefined} onClick={execute}>执行</button>
      </PlatformCardHeader>
      {!text && (accounts.length > 0 || provider === "suno") && <>
        {!!accounts.length && <label>{node.label} 账号
          <select aria-label={node.label + " 账号"} value={account?.id ?? ""} disabled={page.opening}
            onChange={event => setAccountId(event.target.value)}>
            <option value="">选择账号</option>
            {accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <div className="row actions">
          <button type="button" onClick={() => go("platform-accounts", provider)}>管理账号</button>
        </div>
      </>}
      {executionNote && <small className="muted" role="status">{executionNote}</small>}
      {debugging && <TextAutomationDialog title={node.label} defaultProfileId={defaultProfileId}
        profiles={profiles.filter(profile => profile.kind === "text" && profile.providerId === provider)}
        onClose={() => setDebugging(false)} />}
    </article>
  );
}

function ImageProviderCard({ provider }: { provider: ImageApiProvider }) {
  const page = usePlatformPage(provider.id);
  const titleId = `platform-management-${provider.id}`;
  const [open, setOpen] = useState(false);
  return <article className="panel platform-management-card" aria-labelledby={titleId}>
    <PlatformCardHeader id={titleId} title={provider.name} page={page}>
      <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setOpen(true)}>账号信息</button>
    </PlatformCardHeader>
    <ul className="platform-model-options" aria-label="图像型号">
      {imageApiModels(provider.id).map(model => <li key={model.id}>{model.label}</li>)}
    </ul>
    {open && <ImageGenerationDialog provider={provider} onClose={() => setOpen(false)} />}
  </article>;
}

export default function PlatformManagement() {
  const { data, go, membershipPolicy, notify } = useStudio();
  const publicationPlatforms = usePublicationPlatforms();
  const [settings, setSettings] = useState<"text" | "image">();
  const [stepLogsOpen, setStepLogsOpen] = useState(false);
  const accounts: PlatformAccount[] = data.accounts ?? [];
  const configurations: PlatformConfiguration[] = data.platformConfigurations ?? [];
  const nodes: readonly WorkflowNodeDefinition[] = data.platformWorkflow?.nodes ?? workflowNodesCatalog;
  const textNodes = nodes.filter(node => node.kind === "text");
  const profiles: ApiProfile[] = data.platformWorkflow?.profiles ?? [];
  const defaults = data.platformWorkflow?.defaults;
  const textDefault = profiles.find(profile => profile.kind === "text" && profile.id === defaults?.text);
  const imageDefault = profiles.find(profile => profile.kind === "image" && profile.id === defaults?.image);
  const platformCard = (key: string, title: string, content: React.ReactNode) => {
    const issue = membershipPolicyIssue(membershipPolicy, "platforms", key);
    const titleId = "platform-management-" + key;
    return <React.Fragment key={key}>{issue
      ? <article className="panel platform-management-card" aria-labelledby={titleId}>
        <div className="platform-management-card-header">
          <h3 id={titleId}>{title}</h3>
          <div className="platform-management-card-actions">
            <button type="button" aria-label={`打开 ${title} 页面`} onClick={() => notify(issue)}>打开页面</button>
          </div>
          <div className="platform-management-card-status"><Badge>{issue === featureNotOpen ? "未开放" : issue}</Badge></div>
        </div>
      </article>
      : content}</React.Fragment>;
  };

  return (
    <div className="platform-management">
      <PageHead title="平台管理" action={<div className="row actions">
        <button type="button" onClick={() => setStepLogsOpen(true)}>执行步骤日志</button>
        <button type="button" onClick={() => go("accounts", "automation")}>浏览器自动化</button>
      </div>} />
      <section aria-labelledby="publication-platforms-title">
        <h2 id="publication-platforms-title">{workflowCategoryLabels.publish}</h2>
        <div className="platform-management-grid">
          {publicationPlatforms.map(({ id: platform, node }) => platformCard(platform, node.label,
            <PublicationPlatformCard node={node} platform={platform}
              accounts={accounts.filter(account => accountSupportsTarget(account.provider, platform))}
              configuration={configurations.find(config => config.target === platform)} />))}
        </div>
      </section>
      <section aria-labelledby="music-platforms-title">
        <h2 id="music-platforms-title">{workflowCategoryLabels.music}</h2>
        <div className="platform-management-grid">
          {nodes.filter(node => node.kind === "music" &&
            ![sunoChinaNode.id, qishuiStudioNode].includes(node.id)).map(node => {
            const provider = node.id.slice("music:".length);
            const Card = musicAutomationCards.get(provider) ?? ProviderCard;
            return platformCard(provider, node.label,
              <Card node={node} accounts={accounts.filter(account => account.provider === provider)} />);
          })}
          {platformCard("miaoxiang", miaoxiangNode.label,
            <MiaoxiangGenerationCard node={miaoxiangNode} accounts={accounts.filter(account => account.provider === "miaoxiang")} />)}
          {platformCard("suno_cn", sunoChinaNode.label,
            <PuleBrowserGeneration node={sunoChinaNode} accounts={accounts.filter(account => account.provider === "suno_cn")} provider="suno_cn" />)}
        </div>
      </section>
      <section aria-labelledby="lyric-platforms-title">
        <h2 id="lyric-platforms-title">作词</h2>
        <div className="platform-management-grid">
          {platformCard("doubao_web", "豆包网页版", <DoubaoLyricCard accounts={accounts.filter(account => account.provider === "doubao_web")} />)}
          {platformCard("netease_tianyin", "网易天音", <TianyinLyricCard accounts={accounts.filter(account => account.provider === "netease_tianyin")} />)}
        </div>
      </section>
      <section aria-labelledby="text-platforms-title">
        <div className="section-title platform-management-section-title">
          <div><h2 id="text-platforms-title">{workflowCategoryLabels.text}</h2>
            {textDefault && <small className="muted">默认 · {textDefault.label}{textDefault.modelId && ` · ${textDefault.modelId}`}</small>}
          </div>
          {textNodes.some(node => node.available) &&
            <button type="button" aria-haspopup="dialog" onClick={() => setSettings("text")}>配置模型 API</button>}
        </div>
        <div className="platform-management-grid">
          {textNodes.map(node => platformCard(node.id.slice("text:".length), node.label,
            <ProviderCard node={node} profiles={profiles} defaultProfileId={defaults?.text} />))}
        </div>
      </section>
      <section aria-labelledby="image-platforms-title">
        <div className="section-title platform-management-section-title">
          <div><h2 id="image-platforms-title">图像模型</h2>
            {imageDefault && <small className="muted">默认 · {imageDefault.label}{imageDefault.modelId && ` · ${imageDefault.modelId}`}</small>}
          </div>
          <button type="button" aria-haspopup="dialog" onClick={() => setSettings("image")}>配置图像模型</button>
        </div>
        <div className="platform-management-grid">
          {imageApiProviders.map(provider => platformCard(provider.id, provider.name, <ImageProviderCard provider={provider} />))}
        </div>
      </section>
      {settings && <PlatformAutomationPanel title={settings === "text" ? "配置文本模型" : "配置图像模型"}
        className="platform-model-settings" onClose={() => setSettings(undefined)}>
        <ApiSettings key={settings} scope={settings} />
      </PlatformAutomationPanel>}
      {stepLogsOpen && <PlatformAutomationPanel title="执行步骤日志" onClose={() => setStepLogsOpen(false)}>
        <AutomationStepLogHistory />
      </PlatformAutomationPanel>}
    </div>
  );
}


