import React, { useEffect, useRef, useState } from "react";
import {
  AccountProviderSchema,
  accountProviders,
  accountSupportsTarget,
  type AccountProvider,
  type PlatformAccount,
} from "../../shared/platform-accounts";
import type { MiguCreatorIdentity } from "../../shared/migu-login";
import { platformTargets, type PlatformConfiguration, type PlatformTarget } from "../../shared/platform-config";
import { Badge, names, PageHead, useStudio } from "../context";
import { featureNotOpen, membershipPolicyIssue } from "../membership-policy-view";
import { isRendererQueryCancelled, rendererQueryRpcKey, scheduleRendererQuery } from "../query-scheduler";
import AccountBinding from "../components/AccountBinding";
import ChoiceButtons from "../components/ChoiceButtons";
import LocalArtistCreator, { usesLocalStyleTemplates, type LocalArtist } from "../components/LocalArtistCreator";
import MiguLoginCredentials from "../components/MiguLoginCredentials";
import NeteaseLoginCredentials from "../components/NeteaseLoginCredentials";
import { neteaseLoginMessages } from "../../shared/netease-login";
import { miguErrorText } from "../components/MiguTemplateSelection";
import MiguTemplates from "../components/MiguTemplates";
import QishuiStudioSettings from "../components/QishuiStudioSettings";
import { accountLoginLabels, accountLoginState, accountLoginText, type AccountSessionStatus } from "../account-session";

function AccountDetails({ account, artists, status, onStatus, onEdited }: {
  account: PlatformAccount;
  artists: LocalArtist[];
  status?: AccountSessionStatus;
  onStatus: (status?: AccountSessionStatus) => void;
  onEdited: () => void;
}) {
  const { data, runtime, call, membershipPolicy } = useStudio();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [identityArtist, setIdentityArtist] = useState("");
  const [accountName, setAccountName] = useState<string>();
  const [dailyLimit, setDailyLimit] = useState("");
  const [loginCredentialsOpen, setLoginCredentialsOpen] = useState(false);
  const [miguIdentity, setMiguIdentity] = useState<MiguCreatorIdentity | null>();
  const credentialsButton = useRef<HTMLButtonElement>(null);
  const scoped = { accountId: account.id };
  const fanqie = account.provider === "fanqie";
  const migu = account.provider === "migu";
  const qishui = account.provider === "qishui";
  const netease = account.provider === "netease";
  const tianyin = account.provider === "netease_tianyin";
  const production = data.mode === "production";
  const miguProduction = migu && production && !runtime.offlineAcceptance;
  const neteaseProduction = (netease || tianyin) && production && !runtime.offlineAcceptance;
  const CredentialsDialog = migu ? MiguLoginCredentials : NeteaseLoginCredentials;
  const supportedTargets = platformTargets.filter((target) => accountSupportsTarget(account.provider, target));
  const configurations: PlatformConfiguration[] = data.platformConfigurations ?? [];

  const act = async (run: () => Promise<unknown>, success?: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await run();
      if (success) setMessage(success);
    } catch (error) {
      setError(error instanceof Error ? error.message : "操作未完成");
    } finally {
      setBusy(false);
    }
  };
  const open = () =>
    act(async () => {
      if (migu) setMiguIdentity(undefined);
      const next = await call("accountSession.open", scoped, { refreshSnapshot: false });
      onStatus(next);
    });
  const rename = () => act(async () => {
    await call("account.save", { id: account.id, provider: account.provider,
      dailyLimit: Number(dailyLimit), name: accountName?.trim() }, { refreshSnapshot: true });
    onEdited();
    setAccountName(undefined);
  }, "账号已更新");
  const checkPublishingSession = () => act(async () => {
    setMiguIdentity(undefined);
    try {
      onStatus(await call("accountSession.status", scoped, { refreshSnapshot: false }));
      if (miguProduction) {
        setMiguIdentity(await call("migu.identity.read", scoped, { refreshSnapshot: false }));
      }
    } catch (cause) {
      if (!miguProduction) throw cause;
      throw Error(miguErrorText(cause, "无法读取官网达人 ID，请重试。"));
    }
  });
  const confirmMiguIdentity = (creatorId: string) => act(async () => {
    try {
      setMiguIdentity(await call("migu.identity.confirm", { ...scoped, creatorId }, { refreshSnapshot: false }));
    } catch (cause) {
      setMiguIdentity(undefined);
      throw Error(miguErrorText(cause, "无法确认官网达人 ID，请重新核对发布后台。"));
    }
  });
  const sync = () =>
    act(async () => {
      const result = await window.rainfall.fanqieCatalog("syncProfile", scoped);
      if (!result.ok) {
        onStatus(undefined);
        throw Error(result.error.message);
      }
      onStatus({ ...result.value, opened: result.value.connected });
    }, "官网资料已同步");
  const toggleDefaultAccount = (target: PlatformTarget, config?: PlatformConfiguration) =>
    act(
      () => call("platformConfig.setAccount", {
        target,
        accountId: config?.accountId === account.id ? null : account.id,
        expectedRevision: config?.revision ?? 0,
      }, { refreshSnapshot: true }),
      "默认发布账号已更新",
    );
  const profile = status?.profile;
  const identity =
    artists.find((artist) => artist.id === identityArtist) ?? artists[0];
  return (
      <section className="panel" aria-label="账号会话">
        <div className="section-title">
          <h2>{account.name}</h2>
          <Badge>{accountLoginText(status)}</Badge>
        </div>
        <div className="account-actions">
          <button
            type="button"
            className="primary"
            disabled={!production || busy || (tianyin && runtime.offlineAcceptance)}
            onClick={() => void open()}
          >
            {status?.loginRecoveryPending ? "打开任务登录窗口" : tianyin ? "打开网易天音" : "打开专属登录窗口"}
          </button>
          <button type="button" disabled={busy} aria-expanded={accountName !== undefined} onClick={() => {
            setAccountName(account.name);
            setDailyLimit(String(account.dailyLimit ?? 3));
          }}>编辑账号</button>
          {(miguProduction || neteaseProduction) && <button type="button" ref={credentialsButton} aria-haspopup="dialog" disabled={busy}
            onClick={() => setLoginCredentialsOpen(true)}>账号密码</button>}
          {fanqie && (
            <button
              type="button"
              disabled={!production || busy}
              onClick={() => void sync()}
            >
              同步官网资料
            </button>
          )}
          {(qishui || migu || netease || tianyin) && <button type="button" disabled={!production || busy}
            onClick={() => void checkPublishingSession()}>{netease || tianyin ? "刷新登录状态" : "核对发布后台"}</button>}
        </div>
        {accountName !== undefined && <form className="account-rename" onSubmit={event => {
          event.preventDefault();
          if (accountName.trim()) void rename();
        }}>
          <label>账号备注<input value={accountName} required maxLength={100}
            onChange={event => setAccountName(event.target.value)} /></label>
          <label>每日限额<input type="number" required min={0} max={10000} step={1}
            value={dailyLimit} onChange={event => setDailyLimit(event.target.value)} /></label>
          <button type="submit" disabled={busy || !accountName.trim()}>保存修改</button>
          <button type="button" disabled={busy} onClick={() => setAccountName(undefined)}>取消</button>
        </form>}
        {neteaseProduction && status?.loginIssue && <p className="notice" role="status">{neteaseLoginMessages[status.loginIssue]}</p>}
        {(miguProduction || neteaseProduction) && loginCredentialsOpen && <CredentialsDialog accountId={account.id} accountName={account.name}
          onClose={() => {
            setLoginCredentialsOpen(false);
            credentialsButton.current?.focus();
          }} />}
        {miguProduction && miguIdentity === null && <p role="status">未能读取官网达人 ID。</p>}
        {miguProduction && miguIdentity && <div className="migu-feedback">
          {miguIdentity.maskedAccount && <p>官网账号 <code>{miguIdentity.maskedAccount}</code></p>}
          <p>官网达人 ID <code>{miguIdentity.creatorId}</code></p>
          {miguIdentity.confirmed ? <p role="status">官网账号已核对</p>
            : <button type="button" disabled={busy} onClick={() => void confirmMiguIdentity(miguIdentity.creatorId)}>确认绑定</button>}
        </div>}
        {!!supportedTargets.length && (
          <fieldset className="artist-links" disabled={busy}>
            <legend>默认发布账号</legend>
            <div className="choice-buttons">
              {supportedTargets.map((target) => {
                const config = configurations.find((item) => item.target === target);
                return (
                  <button
                    key={target}
                    type="button"
                    className="choice-button"
                    aria-label={names[target] + "默认账号"}
                    aria-pressed={config?.accountId === account.id}
                    disabled={!!membershipPolicyIssue(membershipPolicy, "platforms", target)}
                    onClick={() => void toggleDefaultAccount(target, config)}
                  >
                    {names[target]}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        {profile && (
          <>
            <p className="muted">
              账号 {profile.maskedAccount} · {profile.artists.length}{" "}
              位官网音乐人
            </p>
            <div className="account-roster" aria-label="官网音乐人">
              {profile.artists.map((artist) => (
                <span key={artist.artistId}>{artist.name}</span>
              ))}
            </div>
          </>
        )}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        {account.provider === "tme" && identity && (
          <details>
            <summary>腾讯官网身份核对</summary>
            {artists.length > 1 && (
              <ChoiceButtons
                label="核对音乐人"
                value={identity.id}
                choices={artists.map((artist) => ({
                  value: artist.id,
                  label: artist.name,
                }))}
                onChange={setIdentityArtist}
              />
            )}
            <AccountBinding
              key={identity.id}
              accountId={account.id}
              artistId={identity.id}
            />
          </details>
        )}
      </section>
  );
}

export default function PlatformAccounts({
  initialProvider,
}: {
  initialProvider?: string;
}) {
  const { data, call, membershipPolicy } = useStudio();
  const [provider, setProvider] = useState<AccountProvider>(
    () => AccountProviderSchema.safeParse(initialProvider).data ?? "fanqie",
  );
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const creationRequest = useRef<string>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<PlatformAccount>();
  const [sessions, setSessions] = useState<Record<string, AccountSessionStatus | undefined>>({});
  const sessionReads = useRef(new Map<string, number>());
  const accounts: PlatformAccount[] = data.accounts.filter(
    (account: PlatformAccount) => account.provider === provider,
  );
  const visible = accounts.filter((account) =>
    account.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const selected =
    visible.find((account) => account.id === selectedId) ?? visible[0];
  const artists: LocalArtist[] = data.accountLocalArtists ?? [];
  const accountArtists = selected ? artists.filter(artist => artist.accountId === selected.id) : [];
  const unassignedArtists = artists.filter(artist => !artist.accountId);
  const accountIds = accounts.map(account => account.id).join(",");
  const production = data.mode === "production";
  const quota = membershipPolicy?.policy?.accounts[provider];
  const permissionIssue = membershipPolicyIssue(membershipPolicy, "accounts", provider) ??
    membershipPolicyIssue(membershipPolicy, "platforms", provider);
  const accountIssue = permissionIssue === featureNotOpen ? "该平台的账号管理暂未开放" : permissionIssue;
  const creationIssue = accountIssue ?? (quota?.remainingAccounts === 0 && !creationRequest.current
    ? "已达到平台账号数量上限" : undefined);
  const setSession = (accountId: string, status?: AccountSessionStatus) => {
    sessionReads.current.set(accountId, (sessionReads.current.get(accountId) ?? 0) + 1);
    setSessions(current => ({ ...current, [accountId]: status }));
  };
  useEffect(() => {
    if (!production || !accountIds || accountIssue) return;
    const ids = accountIds.split(",");
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      await Promise.all(ids.map(async accountId => {
        const read = sessionReads.current.get(accountId);
        const input = { accountId };
        const result = await scheduleRendererQuery(rendererQueryRpcKey(data.mode, "accountSession.status", input),
          () => window.rainfall.call("accountSession.status", input), true).promise.catch(error =>
            isRendererQueryCancelled(error) ? null : undefined);
        if (result === null) return;
        if (active && sessionReads.current.get(accountId) === read) {
          setSessions(current => ({ ...current, [accountId]: result?.ok ? result.value : undefined }));
        }
      }));
      if (active) timer = setTimeout(check, 3_000);
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [production, accountIds, accountIssue]);
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || !name.trim() || creationIssue) return;
    setSaving(true);
    setError("");
    try {
      const account = await call("account.save", {
        provider,
        name: name.trim(),
        dailyLimit: 3,
        requestId: creationRequest.current ??= crypto.randomUUID(),
      }, { refreshSnapshot: true });
      setSelectedId(account.id);
      setSearch("");
      setName("");
      setAdding(false);
      creationRequest.current = undefined;
    } catch (error) {
      setError(error instanceof Error ? error.message : "保存未完成");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (account: PlatformAccount) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await call("account.delete", { accountId: account.id, confirmed: true }, { refreshSnapshot: true });
      setSession(account.id, undefined);
      setDeleting(undefined);
      if (selectedId === account.id) setSelectedId("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "删除账号未完成");
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <PageHead title="账号管理" />
      <div className="platform-account-filters">
        <label>
          平台
          <select
            aria-label="账号平台"
            value={provider}
            disabled={saving}
            onChange={(event) => {
              setProvider(AccountProviderSchema.parse(event.target.value));
              creationRequest.current = undefined;
              setSelectedId("");
              setSearch("");
              setError("");
            }}
          >
            {accountProviders.map((value) => (
              <option key={value} value={value}>{names[value]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="platform-account-grid">
        <section
          className="panel platform-account-list"
          aria-label="平台账号列表"
        >
          <div className="section-title platform-account-list-heading">
            <h2>平台账号</h2>
            <button type="button" className="primary" disabled={saving || (!adding && !!creationIssue)}
              title={creationIssue} aria-expanded={adding} onClick={() => {
              setError("");
              creationRequest.current = undefined;
              setAdding(value => !value);
            }}>{adding ? "取消添加" : "＋ 添加账号"}</button>
          </div>
          <span className="muted platform-account-count">{quota
            ? `本机 ${accounts.length} 个 · 全部设备已用 ${quota.usedAccounts}/${quota.maxAccounts} · 可新增 ${quota.remainingAccounts}`
            : `${accounts.length} 个账号`}</span>
          {creationIssue && <p role="status" className="muted">{creationIssue}</p>}
          {adding && <form className="account-rename" onSubmit={event => void create(event)}>
            <label>{names[provider]}账号备注
              <input aria-label="新账号备注" placeholder="例如：个人发行" value={name} required maxLength={100}
                onChange={event => setName(event.target.value)} />
            </label>
            <button type="submit" disabled={saving || !name.trim() || !!creationIssue}>保存账号</button>
            {error && !deleting && <p role="alert">{error}</p>}
          </form>}
          {accounts.length >= 5 && (
            <input
              className="account-search"
              aria-label="搜索账号"
              placeholder="搜索账号"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          )}
          {visible.length ? (
            <ul className="platform-account-rows" aria-label="当前账号">
              {visible.map(account => {
                const status = production ? sessions[account.id] : undefined;
                const login = accountLoginState(status, account.authStatus);
                const loginLabel = login === "unknown" && status?.opened === false ? "专属窗口未打开" : accountLoginLabels[login];
                return <li key={account.id}>
                  <button type="button" className="choice-button" aria-pressed={account.id === selected?.id}
                    aria-description={loginLabel} onClick={() => setSelectedId(account.id)}>
                    <span className="account-login-dot" data-state={login} title={loginLabel} aria-hidden="true" />
                    <span className="platform-account-name" title={account.name}>{account.name}</span>
                  </button>
                  <button type="button" aria-label={`删除账号 ${account.name}`} disabled={saving} onClick={() => {
                    setError("");
                    setDeleting(account);
                  }}>删除</button>
                </li>;
              })}
            </ul>
          ) : (
            <p className="muted">{search ? "没有匹配的账号" : "暂无账号"}</p>
          )}
        </section>
        <div className="platform-account-content">
          {selected && (accountIssue ? <section className="panel" aria-label="账号详情">
            <h2>{selected.name}</h2><p className="muted">{accountIssue}</p>
          </section> : <React.Fragment key={data.mode + ":" + selected.id}>
            <AccountDetails key={selected.id} account={selected} artists={accountArtists} status={production ? sessions[selected.id] : undefined}
              onStatus={status => setSession(selected.id, status)} onEdited={() => {
                setSelectedId(selected.id);
                setSearch("");
              }} />
            {selected.provider === "migu" ? <MiguTemplates accountId={selected.id} /> :
              selected.provider === "qishui"
                ? <QishuiStudioSettings accountId={selected.id} /> : !["miaoxiang", "suno_cn", "yourmusic", "doubao_web", "netease_tianyin"].includes(selected.provider) && (
              <LocalArtistCreator account={selected} artists={accountArtists} unassigned={unassignedArtists} />
            )}
          </React.Fragment>)}
        </div>
      </div>
      {deleting && <div className="plan-modal-backdrop">
        <section className="plan-confirm" role="dialog" aria-modal="true" aria-label="删除平台账号" onKeyDown={event => {
          if (event.key === "Escape" && !saving) setDeleting(undefined);
        }}>
          <h2>删除平台账号</h2>
          <p>删除「{deleting.name}」？{!["migu", "yourmusic", "miaoxiang", "doubao_web", "netease_tianyin"].includes(deleting.provider) &&
            (usesLocalStyleTemplates(deleting.provider) ? "关联风格模板将转为未关联。" : "关联艺人将转为未关联。")}</p>
          {error && <p role="alert">{error}</p>}
          <div className="plan-editor-footer">
            <button type="button" autoFocus disabled={saving} onClick={() => { setDeleting(undefined); setError(""); }}>取消</button>
            <button type="button" disabled={saving} onClick={() => void remove(deleting)}>确认删除</button>
          </div>
        </section>
      </div>}
    </>
  );
}
