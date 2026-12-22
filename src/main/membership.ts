import type { RpcResult } from "../shared/contracts";
import { setTimeout as delay } from "node:timers/promises";
import { MembershipEndpointRateLimited } from "./membership-discovery";
import type { MembershipLoginStore } from "./membership-login-store";
import { MemberReferralSummarySchema, normalizeInvitationCode, type MemberAccount, type MembershipStatus } from "../shared/membership";
import type { MembershipPolicyRequest, MembershipPolicySnapshot } from "../shared/membership-policy";

const capabilityRefreshMs = 25_000;
const maxProofAgeMs = 6_000;
const replacedMessage = "此账号已在另一处登录，请重新登录。";
const signedInMethods: Record<string, readonly [string, "GET" | "POST"]> = {
  packages: ["/v1/member/packages", "GET"],
  orders: ["/v1/member/orders", "GET"],
  wallet: ["/v1/member/wallet", "GET"],
  referralProfile: ["/v1/member/referral-profile", "GET"],
  checkout: ["/v1/member/orders", "POST"],
  orderStatus: ["/v1/member/order-status", "POST"],
  withdraw: ["/v1/member/withdrawals", "POST"],
  withdrawalLink: ["/v1/member/withdrawal-link", "POST"],
  withdrawalStatus: ["/v1/member/withdrawal-status", "POST"],
  cancelWithdrawal: ["/v1/member/withdrawal-cancel", "POST"],
};

class MembershipResponseError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: string) { super(message); }
}

function retryDelay(error: unknown) {
  if (!(error instanceof MembershipResponseError || error instanceof MembershipEndpointRateLimited)) return 400;
  const status = error instanceof MembershipEndpointRateLimited ? 429 : error.status;
  if (status !== 408 && status !== 429 && status < 500) return;
  const header = error.retryAfter;
  if (!header) return status === 429 ? 800 : 400;
  const wait = /^\d+$/u.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(wait) ? Math.max(400, wait) : 800;
}

export function membershipOrigin(value: string): URL | undefined {
  if (!value.trim()) return;
  const url = new URL(value.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw Error("RAINFALL_MEMBERSHIP_URL 必须是 HTTPS 服务域名或本机测试地址。");
  }
  return url;
}

export function createMembershipAccess(endpoint: string, {
  openExternal, getDeviceId, loginStore, fetcher = fetch, now = () => performance.now(), membershipEnabled = true, resolveEndpoint,
  wait = delay,
}: {
  openExternal(url: string): Promise<unknown>;
  getDeviceId(): Promise<string>;
  loginStore?: MembershipLoginStore;
  fetcher?: typeof fetch;
  membershipEnabled?: boolean;
  now?: () => number;
  resolveEndpoint?: () => Promise<URL>;
  wait?: (milliseconds: number) => Promise<void>;
}) {
  const origin = membershipOrigin(endpoint);
  const entitlementsEnabled = Boolean(origin) && membershipEnabled;
  let session: string | undefined;
  let account: MemberAccount | undefined;
  let verifiedUntil = 0;
  let capabilities: Pick<MembershipStatus, "passwordSignIn" | "wechatSignIn" | "paymentChannels"> = {
    passwordSignIn: false, wechatSignIn: false, paymentChannels: [],
  };
  let serviceAvailable = true;
  let verificationCooldown = 0;
  let attempt: { attemptId: string; pollToken: string; authorizeUrl: string; expiresAt: string } | undefined;
  let invitation: string | null = null;
  let capabilityCheck: Promise<void> | undefined;
  let capabilityCheckedAt = 0;
  let revision = 0;
  let signInBusy = false;
  let replaced = false;
  let rotatingKey: string | undefined;
  let accountCheck: { generation: number; key: string; pending: Promise<boolean> } | undefined;
  let deviceId: string | undefined;
  const checkoutLinks = new Map<string, string>();
  let policyRequest: { generation: number; pending: Promise<MembershipPolicySnapshot | null> } | undefined;
  let expiryDeadline = 0;

  function canUse() {
    return !origin || Boolean(session && account && verifiedUntil > now() && (!entitlementsEnabled || expiryDeadline > now()));
  }
  function denied(): RpcResult {
    return { ok: false, error: replaced
      ? { code: "SESSION_REPLACED", message: replacedMessage }
      : session && !serviceAvailable ? { code: "MEMBERSHIP_SERVICE_UNAVAILABLE", message: "账号验证暂时中断，恢复连接后会自动重试。" }
      : entitlementsEnabled ? { code: "MEMBERSHIP_REQUIRED", message: "请登录并开通会员或试用后继续。" }
        : { code: "SIGN_IN_REQUIRED", message: "请先登录工作台。" } };
  }
  function clearSession(wasReplaced = false) {
    revision++;
    replaced = wasReplaced;
    session = undefined;
    account = undefined;
    attempt = undefined;
    verifiedUntil = 0;
    expiryDeadline = 0;
    checkoutLinks.clear();
  }
  async function request(path: string, payload?: unknown, key?: string) {
    if (!origin) throw Error("MEMBERSHIP_SERVICE_NOT_SET");
    const response = await fetcher(new URL(path, resolveEndpoint ? await resolveEndpoint() : origin), {
      method: payload === undefined ? "GET" : "POST",
      headers: { ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key ? { Authorization: "Bearer " + key } : {}) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      redirect: "error", signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      const value = await response.json().catch(() => null);
      throw new MembershipResponseError(response.status, typeof value?.code === "string" ? value.code : "MEMBERSHIP_REQUEST_FAILED",
        typeof value?.message === "string" ? value.message : "账号服务请求失败。", response.headers.get("Retry-After") ?? undefined);
    }
    return response.json();
  }
  async function verifyRead(path: "/v1/account" | "/v1/status", generation: number, key?: string) {
    if (now() < verificationCooldown) throw Error("MEMBERSHIP_VERIFICATION_COOLDOWN");
    for (let attempt = 0; ; attempt++) {
      if (revision !== generation) throw Error("MEMBERSHIP_SESSION_CHANGED");
      try { return await request(path, undefined, key); }
      catch (error) {
        const interval = retryDelay(error);
        if (interval === undefined || revision !== generation) throw error;
        if (attempt || interval > 2_000) {
          verificationCooldown = now() + Math.min(interval, 60_000);
          throw error;
        }
        await wait(interval);
      }
    }
  }
  function applyAccount(value: MemberAccount) {
    const time = now();
    verifiedUntil = time + maxProofAgeMs;
    const remaining = value.expiresAt && value.state !== "expired" ? Date.parse(value.expiresAt) - Date.parse(value.serverTime) : 0;
    expiryDeadline = time + Math.max(0, Number(remaining));
    account = value;
    serviceAvailable = true;
  }
  function signedIn(value: { token: string; account: MemberAccount }) {
    if (!/^[a-f\d]{64}$/i.test(value.token)) throw Error("MEMBERSHIP_TOKEN_INVALID");
    revision++;
    replaced = false;
    session = value.token;
    attempt = undefined;
    invitation = null;
    checkoutLinks.clear();
    applyAccount(value.account);
  }
  async function refresh() {
    const key = session;
    if (!key || rotatingKey === key) return false;
    const generation = revision;
    if (accountCheck?.generation === generation && accountCheck.key === key) return accountCheck.pending;
    const pending = checkAccount(key, generation).finally(() => {
      if (accountCheck?.pending === pending) accountCheck = undefined;
    });
    accountCheck = { generation, key, pending };
    return pending;
  }

  async function checkAccount(key: string, generation: number) {
    try {
      const value = await verifyRead("/v1/account", generation, key);
      if (revision !== generation) return false;
      if (!account || typeof value?.id !== "string" || value.id !== account.id || !["trial", "member", "expired"].includes(value?.state) ||
          typeof value?.serverTime !== "string" || !Number.isFinite(Date.parse(value.serverTime))) {
        throw Error("MEMBERSHIP_ACCOUNT_RESPONSE_INVALID");
      }
      applyAccount(value);
      return true;
    } catch (error) {
      if (revision !== generation) return false;
      if (error instanceof MembershipResponseError && error.status === 401 &&
          ["SESSION_REPLACED", "SIGN_IN_REQUIRED"].includes(error.code)) {
        if (error.code === "SESSION_REPLACED" || rotatingKey !== key) clearSession(error.code === "SESSION_REPLACED");
      } else {
        verifiedUntil = 0;
        serviceAvailable = false;
      }
      return false;
    }
  }
  async function authorizeWorkspace() {
    return !origin || (await refresh() && canUse());
  }
  async function readPolicy() {
    const key = session;
    if (!entitlementsEnabled || !key) return null;
    const generation = revision;
    if (policyRequest?.generation === generation) return policyRequest.pending;
    const pending = request("/v1/member/capabilities", undefined, key).then(value => {
      if (revision !== generation || value.protocolVersion !== 1 || !Number.isSafeInteger(value.policyRevision) ||
        !value.modules || !value.platforms || !value.accounts) return null;
      return value as MembershipPolicySnapshot;
    }).catch(() => null);
    policyRequest = { generation, pending };
    try { return await pending; }
    finally { if (policyRequest?.pending === pending) policyRequest = undefined; }
  }

  async function policyAction(path: string, input: object, memberId = account?.id): Promise<RpcResult> {
    const key = session;
    if (!entitlementsEnabled || !key || !memberId || memberId !== account?.id) return denied();
    const generation = revision;
    try {
      const value = await request("/v1/member/" + path, input, key);
      return revision === generation ? { ok: true, value } : denied();
    } catch (error) {
      if (error instanceof MembershipResponseError) {
        if (revision === generation && error.status === 401) clearSession(error.code === "SESSION_REPLACED");
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      return { ok: false, error: { code: "POLICY_UNAVAILABLE", message: "暂时无法校验开放权限" } };
    }
  }
  async function deviceForSignIn() {
    if (deviceId) return deviceId;
    try {
      deviceId = await getDeviceId();
      return deviceId;
    } catch {
      throw new MembershipResponseError(503, "DEVICE_ID_UNAVAILABLE", "无法读取设备号，请检查本机用户目录的权限。");
    }
  }
  async function loadCapabilities() {
    if (capabilityCheck) return capabilityCheck;
    if (capabilityCheckedAt && now() - capabilityCheckedAt < capabilityRefreshMs) return;
    const generation = revision;
    const pending = verifyRead("/v1/status", generation).then(value => {
      if (revision !== generation) return;
      capabilities = {
        passwordSignIn: value.passwordSignIn === true,
        wechatSignIn: value.wechatSignIn === true,
        paymentChannels: entitlementsEnabled && Array.isArray(value.paymentChannels)
          ? value.paymentChannels.filter((channel: unknown) => channel === "wechat" || channel === "alipay")
          : [],
      };
      capabilityCheckedAt = now();
      serviceAvailable = true;
    }).catch(() => { if (revision === generation) serviceAvailable = false; });
    capabilityCheck = pending;
    try { await pending; }
    finally { if (capabilityCheck === pending) capabilityCheck = undefined; }
  }
  async function status() {
    if (origin) {
      if (session) await refresh();
      else await loadCapabilities();
    }
    return {
      required: Boolean(origin), membershipEnabled: entitlementsEnabled, serviceAvailable, account: account ?? null, access: canUse(),
      signInNotice: replaced ? replacedMessage : undefined, ...capabilities,
    } satisfies MembershipStatus;
  }
  function trustedExternalAddress(url: string, purpose: "wechat" | "alipay") {
    let target: URL;
    try { target = new URL(url); }
    catch { throw new MembershipResponseError(502, "MEMBERSHIP_NAVIGATION_REJECTED", "授权页面地址无效，请重试。"); }
    const allowed = purpose === "wechat"
      ? target.hostname === "open.weixin.qq.com" && target.pathname === "/connect/qrconnect"
      : target.hostname === "openapi.alipay.com" && target.pathname === "/gateway.do";
    if (!allowed || target.protocol !== "https:" || target.username || target.password || target.port) {
      throw new MembershipResponseError(502, "MEMBERSHIP_NAVIGATION_REJECTED", "授权页面地址无效，请重试。");
    }
    return target.href;
  }
  async function handle(method: string, input: unknown): Promise<RpcResult> {
    const generation = revision;
    try {
      if (method === "status") return { ok: true, value: await status() };
      if (method === "capabilities") return { ok: true, value: { required: entitlementsEnabled, policy: await readPolicy() } };
      if (!origin) return denied();
      if (method === "rememberedLogin") {
        const value = !session && !signInBusy ? await loginStore?.read(origin.origin) : null;
        return { ok: true, value: revision === generation && !session ? value ?? null : null };
      }
      if (method === "forgetRememberedLogin") {
        await loginStore?.forget(origin.origin);
        return { ok: true, value: null };
      }
      if (method === "invite") return { ok: true, value: { inviteCode: invitation } };
      const payload = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
      if (method === "logout") {
        const key = session;
        clearSession();
        if (key) await request("/v1/auth/logout", {}, key).catch(() => undefined);
        return { ok: true, value: null };
      }
      if (["password", "startWechat", "openWechat", "pollWechat", "sendSms", "bindPhone"].includes(method)) {
        if (session) return { ok: false, error: { code: "ALREADY_SIGNED_IN", message: "请先退出当前账号。" } };
        if (signInBusy) return { ok: false, error: { code: "LOGIN_BUSY", message: "登录请求处理中。" } };
        signInBusy = true;
        try {
          if (method === "password") {
            await loadCapabilities();
            if (!capabilities.passwordSignIn) {
              throw new MembershipResponseError(503, "PASSWORD_SIGN_IN_UNAVAILABLE", "账号密码登录暂不可用。");
            }
            const result = await request("/v1/auth/password", {
              username: payload.username, password: payload.password, deviceId: await deviceForSignIn(),
            });
            if (revision === generation) {
              signedIn(result);
              if (payload.remember === false) await loginStore?.forget(origin.origin);
              else if (payload.remember === true && account) {
                await loginStore?.remember(origin.origin, account.id, payload.username, payload.password);
              }
            }
            return { ok: true, value: null };
          }
          if (method === "startWechat") {
            const result = await request("/v1/auth/wechat/start", { deviceId: await deviceForSignIn() });
            if (revision !== generation) return { ok: true, value: null };
            const authorizeUrl = trustedExternalAddress(result.authorizeUrl, "wechat");
            await openExternal(authorizeUrl);
            if (revision === generation) attempt = { attemptId: result.attemptId, pollToken: result.pollToken, authorizeUrl, expiresAt: result.expiresAt };
            return { ok: true, value: { expiresAt: result.expiresAt } };
          }
          if (!attempt) throw new MembershipResponseError(409, "WECHAT_ATTEMPT_EXPIRED", "请重新扫码。");
          if (method === "openWechat") {
            await openExternal(attempt.authorizeUrl);
            return { ok: true, value: { expiresAt: attempt.expiresAt } };
          }
          const proof = { attemptId: attempt.attemptId, pollToken: attempt.pollToken };
          if (method === "sendSms") {
            return { ok: true, value: await request("/v1/auth/wechat/sms", { ...proof, phone: payload.phone }) };
          }
          const result = method === "pollWechat"
            ? await request("/v1/auth/wechat/poll", proof)
            : await request("/v1/auth/wechat/bind", {
              ...proof, phone: payload.phone, code: payload.code, inviteCode: payload.inviteCode, password: payload.password,
            });
          if (result.stage === "signed-in" && revision === generation) signedIn(result);
          return { ok: true, value: { stage: result.stage } };
        } finally { signInBusy = false; }
      }
      const key = session;
      if (!key) return denied();
      if (method === "referralSummary") {
        const value = await request("/v1/member/referral-summary", undefined, key);
        if (revision !== generation) return denied();
        return { ok: true, value: MemberReferralSummarySchema.parse(value) };
      }
      if (!entitlementsEnabled && (method === "openAlipay" || Object.hasOwn(signedInMethods, method)))
        return { ok: false, error: { code: "MEMBERSHIP_PAUSED", message: "会员功能暂未开放。" } };
      if (method === "openAlipay") {
        if (!await refresh()) return denied();
        const url = typeof payload.id === "string" ? checkoutLinks.get(payload.id) : undefined;
        if (!url) throw new MembershipResponseError(400, "CHECKOUT_LINK_MISSING", "请重新选择支付宝付款。");
        await openExternal(trustedExternalAddress(url, "alipay"));
        return { ok: true, value: null };
      }
      if (method === "changePassword") {
        if (rotatingKey === key) return { ok: false, error: { code: "LOGIN_BUSY", message: "密码修改处理中。" } };
        rotatingKey = key;
        try {
          const result = await request("/v1/auth/change-password", { password: payload.password, currentPassword: payload.currentPassword }, key);
          if (revision !== generation) return denied();
          if (!/^[a-f\d]{64}$/i.test(result.token)) throw Error("MEMBERSHIP_TOKEN_INVALID");
          session = result.token;
          revision++;
          if (account) await loginStore?.changePassword(origin.origin, account.id, payload.password);
          return { ok: true, value: null };
        } finally {
          if (rotatingKey === key) rotatingKey = undefined;
        }
      }
      if (!Object.hasOwn(signedInMethods, method)) return denied();
      const [path, verb] = signedInMethods[method];
      const value = await request(path, verb === "GET" ? undefined : payload, key);
      if (revision !== generation) return denied();
      if ((method === "checkout" || method === "orderStatus") && value.provider === "alipay" && typeof value.checkoutUrl === "string") {
        checkoutLinks.set(value.id, value.checkoutUrl);
        value.checkoutUrl = null;
      }
      if (method === "orderStatus" && value.status === "paid") await refresh();
      return { ok: true, value };
    } catch (error) {
      if (error instanceof MembershipResponseError) {
        if (revision === generation && ["WECHAT_ATTEMPT_EXPIRED", "WECHAT_AUTH_FAILED"].includes(error.code)) attempt = undefined;
        if (revision === generation && error.status === 401 &&
          (error.code === "SESSION_REPLACED" || (error.code === "SIGN_IN_REQUIRED" && !rotatingKey))) {
          clearSession(error.code === "SESSION_REPLACED");
        }
        return { ok: false, error: { code: error.code, message: error.message } };
      }
      return { ok: false, error: { code: "MEMBERSHIP_SERVICE_UNAVAILABLE", message: "暂时无法连接账号服务，请重试。" } };
    }
  }
  return {
    required: Boolean(origin), entitlementsEnabled, canUse, authorizeWorkspace, denied, handle, readPolicy,
    acceptInvitation(value: string) {
      const code = normalizeInvitationCode(value);
      if (origin && !session && code) invitation = code;
    },
    tokenForOrigin: (target: URL) => target.origin === origin?.origin && canUse() ? session : undefined,
    memberId: () => account?.id,
    checkOperation: (input: MembershipPolicyRequest) => policyAction("operation-check", input),
    accountSlot: (action: "reserve" | "confirm" | "release", input: object, memberId: string) =>
      policyAction("account-slots/" + action, input, memberId),
  };
}
