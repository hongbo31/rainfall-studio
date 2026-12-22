import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { normalizeInvitationCode } from "../../shared/membership";
import type {
  MemberAccount, MemberReferralProfile, MemberWallet, MembershipLoginFields, MembershipOrder, MembershipPackage,
  MembershipPayment, MembershipStatus, MemberWithdrawal,
} from "../../shared/membership";
import "./membership.css";

type StatusRefresh = () => Promise<void>;
type MembershipPanel = "center" | "profile" | "referral";
const MembershipContext = createContext<{ account: MemberAccount; membershipEnabled: boolean; show: (panel: MembershipPanel) => void } | null>(null);

export function useMembershipEntitlements() {
  return useContext(MembershipContext)?.membershipEnabled === true;
}
export function useMembershipAccount() {
  return useContext(MembershipContext)?.account;
}
const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const money = (amount: number) => currency.format(amount / 100);
const date = (value: string | null) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";
const paymentLabel = { wechat: "微信支付", alipay: "支付宝" };
const stateLabel = {
  trial: "试用中", member: "会员有效", expired: "已到期",
  pending: "待支付", paid: "已完成", closed: "已关闭", refund_pending: "退款核对中", refunded: "已退款",
  reserved: "待扫码", processing: "转账核对中", awaiting_confirmation: "待确认收款", failed: "已取消或失败",
  available: "已结算", reversed: "已冲销",
};

class ClientMembershipError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
async function request<T>(method: string, input: Record<string, unknown> = {}): Promise<T> {
  const response = await window.rainfall.call("membership." + method, input);
  if (!response.ok) throw new ClientMembershipError(response.error.code, response.error.message);
  return response.value;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。";

export function MembershipButton() {
  const membership = useContext(MembershipContext);
  return membership?.membershipEnabled ? <button onClick={() => membership.show("center")}>我的会员</button> : null;
}

export function MembershipAvatar() {
  const membership = useContext(MembershipContext);
  const menu = useRef<HTMLDetailsElement>(null);
  const toggle = useRef<HTMLElement>(null);
  if (!membership) return null;
  const open = (panel: "profile" | "referral") => {
    if (menu.current) menu.current.open = false;
    toggle.current?.focus();
    membership.show(panel);
  };
  return <details className="membership-persona" ref={menu} onKeyDown={event => {
    if (event.key !== "Escape" || !menu.current?.open) return;
    menu.current.open = false;
    toggle.current?.focus();
  }}>
    <summary ref={toggle} aria-label={membership.membershipEnabled ? "会员账号菜单" : "账号菜单"}>
      <span className="membership-persona-mark" aria-hidden="true" />
      <span className="membership-persona-name">{membership.account.username ?? membership.account.phone}</span>
    </summary>
    <div className="membership-persona-menu">
      <button type="button" onClick={() => open("profile")}>个人信息</button>
      {membership.membershipEnabled && <button type="button" onClick={() => open("referral")}>推荐</button>}
    </div>
  </details>;
}

export default function MembershipWorkspace({ children }: React.PropsWithChildren) {
  const [status, setStatus] = useState<MembershipStatus>();
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState<MembershipPanel | null>(null);
  const refreshPending = useRef<Promise<void> | null>(null);
  const refresh = useCallback(() => {
    if (refreshPending.current) return refreshPending.current;
    const pending = request<MembershipStatus>("status").then(next => {
      setStatus(next);
      if (!next.account) setOpen(null);
      setFailure("");
    }).catch(error => setFailure(errorText(error))).finally(() => {
      if (refreshPending.current === pending) refreshPending.current = null;
    });
    refreshPending.current = pending;
    return pending;
  }, []);
  const close = useCallback(() => setOpen(null), []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [refresh]);

  if (!status) return <SignIn failure={failure} refresh={refresh} />;
  if (!status.required) return <>{children}</>;
  if (!status.account) return <SignIn status={status} refresh={refresh} />;
  const visiblePanel = status.membershipEnabled || open === "profile" ? open : null;
  return <MembershipContext.Provider value={{ account: status.account, membershipEnabled: status.membershipEnabled, show: setOpen }}>
    {status.access ? children : <div className="membership-screen">
      <div className="membership-renewal">
        <MembershipAvatar />
        {status.membershipEnabled && status.serviceAvailable ? <Center key={status.account.id} status={status} refresh={refresh} /> :
          <section className="membership-card">
            <h1>账号验证暂不可用</h1>
            <p role="status">正在重新连接账号服务，连接恢复后会自动返回工作台。</p>
            <button type="button" onClick={() => void refresh()}>重试</button>
          </section>}
      </div>
    </div>}
    {visiblePanel && <MembershipDialog key={visiblePanel + ":" + status.account.id} label={visiblePanel === "center" ? "我的会员" : visiblePanel === "profile" ? "个人信息" : "推荐"}
      compact={visiblePanel !== "center"} onClose={close}>
      {visiblePanel === "center" ? <Center status={status} refresh={refresh} close={close} /> :
        <MemberProfile account={status.account} membershipEnabled={status.membershipEnabled} panel={visiblePanel} refresh={refresh} close={close} />}
    </MembershipDialog>}
  </MembershipContext.Provider>;
}

function MembershipDialog({ children, label, compact, onClose }: React.PropsWithChildren<{
  label: string; compact: boolean; onClose: () => void;
}>) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => { node?.close(); };
  }, []);
  return <dialog ref={dialog} aria-label={label} className={compact ? "membership-dialog membership-dialog-compact" : "membership-dialog"} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>{children}</dialog>;
}

const pendingSignInStatus: MembershipStatus = {
  required: true, membershipEnabled: false, serviceAvailable: false, account: null, access: false,
  passwordSignIn: false, wechatSignIn: false, paymentChannels: [],
};

function SignIn({ status: confirmedStatus, failure, refresh }: {
  status?: MembershipStatus; failure?: string; refresh: StatusRefresh;
}) {
  const status = confirmedStatus ?? pendingSignInStatus;
  const [stage, setStage] = useState<"initial" | "waiting" | "bind-phone">("initial");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [bindPassword, setBindPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [code, setCode] = useState("");
  const [invite, setInvite] = useState(() => normalizeInvitationCode(new URLSearchParams(window.location.search).get("invite")) ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const submitting = useRef(false);
  const loginEdited = useRef(false);
  const passwordFilled = useRef(false);
  const inviteEdited = useRef(false);
  const remaining = Math.max(0, Math.ceil((retryAt - now) / 1000));
  const run = async (operation: () => Promise<void>) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage("");
    try { await operation(); }
    catch (error) {
      setMessage(errorText(error));
      if (error instanceof ClientMembershipError && error.code === "WECHAT_ATTEMPT_EXPIRED") setStage("initial");
    }
    finally { submitting.current = false; setBusy(false); }
  };
  const start = () => void run(async () => {
    await request("startWechat");
    setCode("");
    setBindPassword("");
    setRetryAt(0);
    setStage("waiting");
  });
  const returnToPassword = () => {
    setBindPassword("");
    setMessage("");
    setStage("initial");
  };
  const invitationInput = <label>邀请码<input value={invite} autoComplete="off" autoCapitalize="characters" maxLength={8}
    spellCheck={false} placeholder="留空归到根账号" onChange={event => {
      inviteEdited.current = true;
      setInvite(event.target.value);
    }} /></label>;
  useEffect(() => {
    if (!status.passwordSignIn) return;
    let active = true;
    void request<MembershipLoginFields | null>("rememberedLogin").then(saved => {
      if (!active || loginEdited.current || !saved) return;
      setUsername(saved.username);
      setPassword(saved.password);
      passwordFilled.current = true;
    }).catch(() => undefined);
    return () => { active = false; };
  }, [status.passwordSignIn]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("invite")) {
      url.searchParams.delete("invite");
      window.history.replaceState(window.history.state, "", url);
    }
    let cancelled = false;
    async function readInvite() {
      if (cancelled || inviteEdited.current) return;
      const pending = await request<{ inviteCode: string | null }>("invite").catch(() => null);
      if (cancelled || inviteEdited.current || !pending?.inviteCode) return;
      const value = normalizeInvitationCode(pending.inviteCode);
      if (value) setInvite(value);
    }
    void readInvite();
    const timer = setInterval(() => void readInvite(), 2200);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (stage !== "waiting") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (submitting.current) return;
        const value = await request<{ stage: "waiting" | "bind-phone" | "signed-in" }>("pollWechat");
        if (cancelled) return;
        if (value.stage === "signed-in") await refresh();
        else if (value.stage === "bind-phone") setStage("bind-phone");
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ClientMembershipError && error.code === "LOGIN_BUSY") return;
        setMessage(errorText(error));
        setStage("initial");
      } finally { if (!cancelled) timer = setTimeout(() => void poll(), 2200); }
    }
    timer = setTimeout(() => void poll(), 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [stage, refresh]);
  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= retryAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);

  return <div className="membership-screen">
    <section className="membership-card membership-signin">
      <div className="membership-brand"><span aria-hidden="true">◒</span>Rainfall Studio</div>
      <h1>{stage === "bind-phone" ? "绑定手机号" : "登录工作台"}</h1>
      {status.signInNotice && <p className="membership-notice" role="status">{status.signInNotice}</p>}
      {!confirmedStatus && !failure && <p role="status">正在连接账号服务…</p>}
      {(failure || confirmedStatus && !status.serviceAvailable) && <div className="membership-row">
        <span role="status">{failure || "账号服务暂不可用"}</span><button onClick={() => void refresh()}>重试</button>
      </div>}
      {stage === "bind-phone" ? <form className="membership-stack" onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          const inviteCode = invite.trim() ? normalizeInvitationCode(invite) : undefined;
          if (invite.trim() && !inviteCode) throw Error("请输入 8 位字母或数字组成的邀请码。");
          await request("bindPhone", { phone, code, password: bindPassword, inviteCode: inviteCode ?? "" });
          setBindPassword("");
          await refresh();
        });
      }}>
        <label>手机号<input type="tel" autoComplete="tel" required value={phone} onChange={event => setPhone(event.target.value)} /></label>
        <div className="membership-row membership-sms">
          <label>短信验证码<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
            required value={code} onChange={event => setCode(event.target.value)} /></label>
          <button type="button" disabled={busy || remaining > 0 || !phone} onClick={() => void run(async () => {
            const value = await request<{ retryAfterSeconds: number }>("sendSms", { phone });
            const time = Date.now();
            setNow(time);
            setRetryAt(time + value.retryAfterSeconds * 1000);
          })}>{remaining ? remaining + " 秒后重发" : "获取验证码"}</button>
        </div>
        <label>设置密码<input type="password" autoComplete="new-password" minLength={10} required value={bindPassword}
          aria-describedby="membership-password-hint" onChange={event => setBindPassword(event.target.value)} /></label>
        <small id="membership-password-hint">至少 10 个字符。</small>
        {invitationInput}
        <button className="primary" disabled={busy}>注册并登录</button>
        <button type="button" disabled={busy || !status.wechatSignIn} onClick={start}>重新扫码</button>
        {status.passwordSignIn && <button type="button" disabled={busy} onClick={returnToPassword}>返回账号密码登录</button>}
      </form> : (!confirmedStatus || status.passwordSignIn) && stage === "initial" ? <form
        className="membership-stack" onSubmit={event => {
          event.preventDefault();
          if (!status.serviceAvailable || !status.passwordSignIn) return;
          void run(async () => {
            await request("password", { username, password, remember });
            setPassword("");
            await refresh();
          });
        }}>
        <label>账号名或手机号
          <input autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32}
            value={username} onChange={event => {
              loginEdited.current = true;
              setUsername(event.target.value);
              if (passwordFilled.current) {
                passwordFilled.current = false;
                setPassword("");
              }
            }} />
        </label>
        <label>密码
          <input type="password" autoComplete="current-password" required
            value={password} onChange={event => {
              loginEdited.current = true;
              passwordFilled.current = false;
              setPassword(event.target.value);
            }} />
        </label>
        <label className="membership-remember">
          <input type="checkbox" checked={remember} disabled={busy} onChange={event => {
            loginEdited.current = true;
            setRemember(event.target.checked);
            if (!event.target.checked) void request("forgetRememberedLogin").catch(() => undefined);
          }} />
          记住账号密码
        </label>
        <button className="primary" disabled={busy || !status.serviceAvailable}>登录</button>
        {status.wechatSignIn && <button type="button" disabled={busy} onClick={start}>微信扫码登录</button>}
      </form> : <div className="membership-stack">
        {stage === "waiting" ? <>
          <p role="status">请在打开的微信页面扫码。</p>
          <button className="primary" disabled={busy} onClick={() => void run(async () => { await request("openWechat"); })}>重新打开微信扫码页</button>
          <button disabled={busy || !status.wechatSignIn} onClick={start}>重新扫码</button>
          {status.passwordSignIn && <button disabled={busy} onClick={returnToPassword}>返回账号密码登录</button>}
        </> : <>
          <button className="primary" disabled={busy || !status.wechatSignIn} onClick={start}>微信扫码登录</button>
          {status.serviceAvailable && !status.wechatSignIn && <p role="status">微信扫码登录暂未开通。</p>}
        </>}
      </div>}
      {message && <p className="membership-error" role="alert">{message}</p>}
    </section>
  </div>;
}

function PasswordForm({ busy, passwordSet, save }: {
  busy: boolean; passwordSet?: boolean; save: (input: Record<string, unknown>, form: HTMLFormElement) => void;
}) {
  return <form className="membership-stack membership-password" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    save(Object.fromEntries(new FormData(form)), form);
  }}>
    {passwordSet !== false && <label>{passwordSet ? "当前密码" : "当前密码（首次设置可留空）"}
      <input name="currentPassword" type="password" required={passwordSet} autoComplete="current-password" />
    </label>}
    <label>新密码<input name="password" type="password" minLength={10} required autoComplete="new-password" /></label>
    <button className="primary" disabled={busy}>保存密码</button>
  </form>;
}

function MemberProfile({ account, membershipEnabled, panel, refresh, close }: {
  account: MemberAccount; membershipEnabled: boolean; panel: "profile" | "referral"; refresh: StatusRefresh; close: () => void;
}) {
  const [profile, setProfile] = useState<MemberReferralProfile>();
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const saving = useRef(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!membershipEnabled) return;
    let active = true;
    void request<MemberReferralProfile>("referralProfile").then(value => {
      if (active) setProfile(value);
    }, error => {
      if (active) setLoadError(errorText(error));
    });
    return () => { active = false; };
  }, [membershipEnabled, retry]);
  const savePassword = async (input: Record<string, unknown>, form: HTMLFormElement) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await request("changePassword", input);
      form.reset();
      setProfile(current => current && { ...current, passwordSet: true });
      setFeedback({ text: "账户密码已保存。" });
    } catch (error) {
      setFeedback({ text: errorText(error), error: true });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const copy = async (input: HTMLInputElement | null, label: string) => {
    if (!input) return;
    try {
      await navigator.clipboard.writeText(input.value);
      setFeedback({ text: label + "已复制。" });
    } catch {
      input.focus();
      input.select();
      setFeedback({ text: "已选中" + label + "，可按 Ctrl+C 复制。" });
    }
  };
  return <section className="membership-center membership-profile">
    <div className="membership-row membership-heading">
      <h1>{panel === "profile" ? "个人信息" : "推荐"}</h1>
      <button type="button" onClick={close}>关闭</button>
    </div>
    {membershipEnabled && !profile && (loadError ? <div className="membership-row">
      <p role="alert" className="membership-error">{loadError}</p>
      <button type="button" onClick={() => { setLoadError(""); setRetry(value => value + 1); }}>重试</button>
    </div> : <p role="status">正在读取账号资料…</p>)}
    {(profile || !membershipEnabled) && panel === "profile" && <>
      <dl className="membership-profile-facts">
        {account.username && <div><dt>账号名</dt><dd>{account.username}</dd></div>}
        {account.phone && <div><dt>手机号</dt><dd>{account.phone}</dd></div>}
        {profile && <>
          <div><dt>登录方式</dt><dd>{profile.loginMethod === "password" ? "账号密码" : "微信扫码"}</dd></div>
          <div><dt>我的邀请码</dt><dd>{profile.inviteCode}</dd></div>
          {profile.inviterCode && <div><dt>上级邀请码</dt><dd>{profile.inviterCode}</dd></div>}
        </>}
      </dl>
      <h2>账户密码</h2>
      <PasswordForm busy={busy} passwordSet={profile?.passwordSet} save={(input, form) => void savePassword(input, form)} />
      {!membershipEnabled && <button type="button" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await request("logout"); close(); await refresh(); }
        catch (error) { setFeedback({ text: errorText(error), error: true }); }
        finally { setBusy(false); }
      }}>退出登录</button>}
    </>}
    {profile && panel === "referral" && <div className="membership-stack">
      <div className="membership-row membership-invite">
        <label>我的邀请码<input ref={codeInput} readOnly value={profile.inviteCode} /></label>
        <button type="button" onClick={() => void copy(codeInput.current, "邀请码")}>复制邀请码</button>
      </div>
      <div className="membership-row membership-invite">
        <label>推荐链接<input ref={linkInput} readOnly value={profile.inviteUrl} /></label>
        <button type="button" onClick={() => void copy(linkInput.current, "推荐链接")}>复制推荐链接</button>
      </div>
    </div>}
    {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "membership-error" : "membership-notice"}>{feedback.text}</p>}
  </section>;
}

function QR({ value, label }: { value: string; label: string }) {
  const src = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    return qr.createDataURL(5, 20);
  }, [value]);
  return <img className="membership-qr" src={src} alt={label} />;
}

function Center({ status, refresh, close }: { status: MembershipStatus; refresh: StatusRefresh; close?: () => void }) {
  const account = status.account!;
  const [tab, setTab] = useState<"plans" | "wallet" | "password">("plans");
  const [packages, setPackages] = useState<MembershipPackage[]>([]);
  const [orders, setOrders] = useState<MembershipOrder[]>([]);
  const [wallet, setWallet] = useState<MemberWallet>();
  const [provider, setProvider] = useState<MembershipPayment>(status.paymentChannels[0] ?? "wechat");
  const [currentOrder, setCurrentOrder] = useState<MembershipOrder>();
  const [transfer, setTransfer] = useState<{ row: MemberWithdrawal; url: string }>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const pending = useRef(false);
  const requests = useRef(new Map<string, string>());
  const inviteInput = useRef<HTMLInputElement>(null);
  const fetchTables = useCallback(async () => {
    const [plans, records, ledger] = await Promise.all([
      request<MembershipPackage[]>("packages"), request<MembershipOrder[]>("orders"), request<MemberWallet>("wallet"),
    ]);
    setPackages(plans);
    setOrders(records);
    setWallet(ledger);
  }, []);
  useEffect(() => {
    void fetchTables().catch(error => setFeedback({ text: errorText(error), error: true }));
  }, [fetchTables, account.id]);
  const run = async (operation: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback(undefined);
    try { await operation(); }
    catch (error) { setFeedback({ text: errorText(error), error: true }); }
    finally { pending.current = false; setBusy(false); }
  };
  const stableRequest = (key: string) => {
    const existing = requests.current.get(key);
    if (existing) return existing;
    const id = crypto.randomUUID();
    requests.current.set(key, id);
    return id;
  };
  const checkout = (pkg: MembershipPackage) => void run(async () => {
    const key = "checkout:" + provider + ":" + pkg.code;
    const order = await request<MembershipOrder>("checkout", { provider, packageCode: pkg.code, requestId: stableRequest(key) });
    requests.current.delete(key);
    setCurrentOrder(order);
    if (order.provider === "alipay" && order.status === "pending") await request("openAlipay", { id: order.id });
    await fetchTables();
  });
  const checkOrder = useCallback(async (id: string) => {
    const updated = await request<MembershipOrder>("orderStatus", { id });
    setCurrentOrder(current => current?.id === id ? updated : current);
    setOrders(current => current.map(order => order.id === id ? updated : order));
    if (updated.status !== "pending") await refresh();
  }, [refresh]);
  const activeOrder = currentOrder?.status === "pending" ? currentOrder.id : undefined;
  useEffect(() => {
    if (!activeOrder) return;
    const timer = setInterval(() => { if (!pending.current) void checkOrder(activeOrder).catch(() => undefined); }, 10_000);
    return () => clearInterval(timer);
  }, [activeOrder, checkOrder]);
  const openTransfer = async (row: MemberWithdrawal) => {
    const value = await request<{ url: string }>("withdrawalLink", { id: row.id });
    setTransfer({ row, url: value.url });
  };

  return <section className="membership-center">
    <div className="membership-row membership-heading">
      <div><h1>我的会员</h1><p>{account.username ?? account.phone} · {stateLabel[account.state]} · 到期 {date(account.expiresAt)}</p></div>
      <div className="membership-row">
        <button onClick={() => void run(async () => { await request("logout"); close?.(); await refresh(); })} disabled={busy}>退出登录</button>
        {close && <button onClick={close}>关闭</button>}
      </div>
    </div>
    {!status.serviceAvailable && <p role="status">账号服务暂不可用。<button onClick={() => void refresh()}>重试</button></p>}
    <div className="membership-tabs" aria-label="会员中心">
      <button aria-pressed={tab === "plans"} onClick={() => setTab("plans")}>套餐与订单</button>
      <button aria-pressed={tab === "wallet"} onClick={() => setTab("wallet")}>佣金与提现</button>
      <button aria-pressed={tab === "password"} onClick={() => setTab("password")}>账户密码</button>
    </div>
    {feedback && <p className={feedback.error ? "membership-error" : "membership-notice"} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
    {tab === "plans" && <>
      {status.paymentChannels.length ? <label className="membership-channel">支付方式
        <select value={provider} onChange={event => setProvider(event.target.value as MembershipPayment)}>
          {status.paymentChannels.map(channel => <option key={channel} value={channel}>{paymentLabel[channel]}</option>)}
        </select>
      </label> : <p role="status">支付渠道暂未开通。</p>}
      <div className="membership-packages">
        {packages.map(pkg => <article key={pkg.code}>
          <h2>{pkg.label}</h2><strong>{money(pkg.amountFen)}</strong><small>{pkg.months} 个月</small>
          <button className="primary" disabled={busy || !status.paymentChannels.includes(provider)} onClick={() => checkout(pkg)}>购买</button>
        </article>)}
      </div>
      {currentOrder?.status === "pending" && <section className="membership-result">
        <h2>{currentOrder.label} · {money(currentOrder.amountFen)}</h2>
        {currentOrder.provider === "wechat" && currentOrder.checkoutUrl && <>
          <QR value={currentOrder.checkoutUrl} label="微信支付二维码" /><p>请使用微信扫一扫付款。</p>
        </>}
        <div className="membership-row">
          {currentOrder.provider === "alipay" && <button disabled={busy} onClick={() => void run(async () => {
            await request("openAlipay", { id: currentOrder.id });
          })}>打开支付宝收银台</button>}
          <button disabled={busy} onClick={() => void run(() => checkOrder(currentOrder.id))}>查询支付结果</button>
        </div>
      </section>}
      <h2>会员订单</h2>
      {orders.length ? <ul className="membership-records">
        {orders.map(order => <li key={order.id}>
          <span>{order.label} · {paymentLabel[order.provider]}<small>{date(order.createdAt)}</small></span>
          <span>{money(order.amountFen)}</span><span>{stateLabel[order.status]}</span>
          {order.status === "pending" && <button disabled={busy} onClick={() => {
            setCurrentOrder(order);
            void run(() => checkOrder(order.id));
          }}>查看</button>}
        </li>)}
      </ul> : <p>暂无订单。</p>}
    </>}
    {tab === "wallet" && wallet && <>
      <div className="membership-balances">
        <div><small>可提现</small><strong>{money(wallet.availableFen)}</strong></div>
        <div><small>待结算</small><strong>{money(wallet.pendingFen)}</strong></div>
        {wallet.adjustmentFen > 0 && <div><small>退款待冲抵</small><strong>{money(wallet.adjustmentFen)}</strong></div>}
      </div>
      <div className="membership-row membership-invite">
        <label>邀请链接<input ref={inviteInput} readOnly value={wallet.inviteUrl} /></label>
        <button onClick={() => void run(async () => {
          try {
            await navigator.clipboard.writeText(wallet.inviteUrl);
            setFeedback({ text: "邀请链接已复制。" });
          } catch {
            inviteInput.current?.focus();
            inviteInput.current?.select();
            setFeedback({ text: "已选中邀请链接，可按 Ctrl+C 复制。" });
          }
        })}>复制</button>
      </div>
      {wallet.withdrawalAvailable ? <form className="membership-row" onSubmit={event => {
        event.preventDefault();
        const fen = Math.round(Number(new FormData(event.currentTarget).get("amount")) * 100);
        void run(async () => {
          const key = "withdraw:" + fen;
          const row = await request<MemberWithdrawal>("withdraw", { amountFen: fen, requestId: stableRequest(key) });
          requests.current.delete(key);
          await fetchTables();
          await openTransfer(row);
        });
      }}>
        <label>提现金额（元）<input name="amount" type="number" min={wallet.minFen / 100} max={wallet.maxFen / 100} step=".01" required /></label>
        <button className="primary" disabled={busy || wallet.availableFen < wallet.minFen}>提现到微信</button>
      </form> : <p>微信提现暂不可用。</p>}
      {transfer && <section className="membership-result">
        <h2>微信收款 · {money(transfer.row.amountFen)}</h2>
        <QR value={transfer.url} label="微信收款二维码" />
        <p>请使用绑定账号的微信扫码并确认收款。</p>
      </section>}
      <h2>提现记录</h2>
      {wallet.withdrawals.length ? <ul className="membership-records">{wallet.withdrawals.map(row => <li key={row.id}>
        <span>{money(row.amountFen)}<small>{date(row.updatedAt)}</small></span><span>{stateLabel[row.status]}</span>
        {["reserved", "processing", "awaiting_confirmation"].includes(row.status) && <>
          <button disabled={busy || !wallet.withdrawalAvailable} onClick={() => void run(() => openTransfer(row))}>查看收款码</button>
          <button disabled={busy} onClick={() => void run(async () => {
            const value = await request<MemberWithdrawal>("withdrawalStatus", { id: row.id });
            if (value.status === "paid" || value.status === "failed") setTransfer(undefined);
            await fetchTables();
          })}>查询</button>
        </>}
        {row.status === "reserved" && <button disabled={busy} onClick={() => void run(async () => {
          await request("cancelWithdrawal", { id: row.id });
          setTransfer(undefined);
          await fetchTables();
        })}>取消申请</button>}
      </li>)}</ul> : <p>暂无提现记录。</p>}
      <h2>佣金明细</h2>
      {wallet.commissions.length ? <ul className="membership-records">{wallet.commissions.map(row => <li key={row.orderId}>
        <span>订单 {row.orderId.slice(-8)}<small>{stateLabel[row.status]} · {date(row.availableAt)}</small></span>
        <span>{money(row.amountFen)}</span>
      </li>)}</ul> : <p>暂无佣金记录。</p>}
    </>}
    {tab === "password" && <PasswordForm busy={busy} save={(input, form) => void run(async () => {
      await request("changePassword", input);
      form.reset();
      setFeedback({ text: "账户密码已保存。" });
    })} />}
  </section>;
}
