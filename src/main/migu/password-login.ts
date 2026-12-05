import type { ElementHandle, Frame, Page } from "playwright-core";
import { awaitBeforeAbort } from "../../core/workflow/await-before-abort";
import { miguLoginErrors, miguLoginTerms, type MiguPasswordLogin } from "../../shared/migu-login";
import { miguOrigin, miguPortalUrl } from "../../shared/migu";
import { navigatePlatformPage } from "../browser-navigation";
import { miguPageLoadingSelector, miguPortalLoginMarker, pollMigu } from "./portal-page";

const passportOrigin = new URL(miguLoginTerms.service).origin;
const sourceId = new URL(miguLoginTerms.service).searchParams.get("sourceid");
const iframeSelector = "iframe.migu-auth-dialog__iframe";
const visibleIframe = iframeSelector + ":visible";
const loginButton = ".video-header .video-right-btn";
const readyTimeout = 10_000;
const outcomeTimeout = 12_000;
const stableFor = 350;

type LoginCode = keyof typeof miguLoginErrors;
type Stage = (step: string, detail?: string) => Promise<void>;
type Action = "inspect" | "password-tab" | "account" | "password" | "terms" | "submit" | "outcome";
type FormState = "waiting" | "tab" | "ready" | LoginCode;
type PassportInput = {
  action: Action;
  value?: string;
  expected?: { username: string; password: string };
  creatorOrigin: string;
  passportOrigin: string;
  sourceId: string | null;
  service: string;
  privacy: string;
};

const failure = (code: LoginCode) => Error(code);
export const isMiguCreatorMarker = (marker: string | undefined): marker is string => /^creator:[1-9]\d*$/u.test(marker ?? "");

function stableState() {
  let previous: string | undefined;
  let since = 0;
  return (current: string | undefined) => {
    const now = performance.now();
    if (current !== previous) {
      previous = current;
      since = now;
    }
    return current !== undefined && now - since >= stableFor;
  };
}

async function safeRead<T>(read: () => Promise<T>): Promise<T | undefined> {
  try { return await read(); }
  catch { return undefined; }
}

function officialCreator(page: Page) {
  return !page.isClosed() && URL.canParse(page.url()) && new URL(page.url()).origin === miguOrigin;
}

async function creatorState(page: Page) {
  if (!officialCreator(page)) return;
  const view = await safeRead(() => page.evaluate(({ origin, iframeSelector, loginButton, loadingSelector }) => {
    if (window !== window.top || window.location.origin !== origin) return;
    const shown = (element: Element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const iframes = [...document.querySelectorAll(iframeSelector)].filter(shown).length;
    const buttons = [...document.querySelectorAll(loginButton)].filter(element =>
      shown(element) && /^登录\s*[/／]\s*注册$/u.test(element.textContent?.trim() ?? "")).length;
    const loading = [...document.querySelectorAll(loadingSelector)].some(shown);
    return { iframes, buttons, loading };
  }, { origin: miguOrigin, iframeSelector, loginButton, loadingSelector: miguPageLoadingSelector }));
  if (!view) return;
  if (view.loading) return { state: "loading" as const };
  const marker = await safeRead(() => miguPortalLoginMarker(page));
  if (marker) return { state: "identity" as const, marker: view.iframes === 0 && view.buttons === 0 ? marker : undefined };
  if (view.iframes === 1) return { state: "iframe" as const };
  if (view.iframes === 0 && view.buttons === 1) return { state: "button" as const };
}

async function openPassport(page: Page) {
  const opened = await safeRead(() => page.evaluate(({ origin, iframeSelector, loginButton }) => {
    if (window !== window.top || window.location.origin !== origin) return false;
    const shown = (element: Element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    if ([...document.querySelectorAll(iframeSelector + ", .video-header .video-login-head [role=button], .el-loading-mask")].some(shown)) return false;
    const buttons = [...document.querySelectorAll<HTMLElement>(loginButton)].filter(element =>
      shown(element) && /^登录\s*[/／]\s*注册$/u.test(element.textContent?.trim() ?? "") && !element.matches(":disabled,[aria-disabled=true]"));
    if (buttons.length !== 1) return false;
    const { x, y, width, height } = buttons[0].getBoundingClientRect();
    if (!buttons[0].contains(document.elementFromPoint(x + width / 2, y + height / 2))) return false;
    buttons[0].click();
    return true;
  }, { origin: miguOrigin, iframeSelector, loginButton }));
  if (!opened) throw failure("MIGU_LOGIN_UNVERIFIED");
}

function passportPage(root: SVGElement | HTMLElement, input: PassportInput): FormState {
  const { action, value, expected, creatorOrigin, passportOrigin, sourceId, service, privacy } = input;
  const url = new URL(window.location.href);
  if (!root.isConnected || root !== document.documentElement || window === window.top ||
    window.location.ancestorOrigins.length !== 1 || window.location.ancestorOrigins[0] !== creatorOrigin ||
    url.origin !== passportOrigin) return "MIGU_LOGIN_FORM_UNVERIFIED";

  const shown = (element: Element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const visible = <T extends HTMLElement>(scope: ParentNode, selector: string) =>
    [...scope.querySelectorAll<T>(selector)].filter(shown);
  const canAct = (element: HTMLElement) => {
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  };
  const alerts = visible(document, ".J_LoginTipMark, [role=alert], [role=dialog], .form-tip, .protocol-privacy")
    .map(element => element.textContent ?? "");
  if (alerts.some(text => /(?:协议|政策|条款).{0,12}(?:更新|变更|修订)|(?:更新|变更|修订).{0,12}(?:协议|政策|条款)/u.test(text))) {
    return "MIGU_LOGIN_TERMS_REQUIRED";
  }
  if (visible(document, "#J_ReVerfy, #J_ReVoice, #J_BindPhone, #J_ImgCodePsd, .J_ValidPsdForm [name=captcha]").length ||
    alerts.some(text => /安全验证|安全风险|滑动验证|完成验证|图形验证码|手机绑定/u.test(text))) {
    return "MIGU_LOGIN_CHALLENGE_REQUIRED";
  }
  if (action === "outcome") {
    return alerts.some(text => /(?:账号|帐号|密码|用户名).{0,15}(?:错误|不正确|有误|不存在)|(?:登录失败|密码不匹配)/u.test(text))
      ? "MIGU_LOGIN_REJECTED" : "waiting";
  }
  if (url.pathname !== "/login" || url.username || url.password || url.hash) return "MIGU_LOGIN_FORM_UNVERIFIED";
  const sources = [...url.searchParams].filter(([name]) => name.toLowerCase() === "sourceid");
  if (!sourceId || sources.length !== 1 || sources[0][1] !== sourceId) return "MIGU_LOGIN_TERMS_REQUIRED";

  const forms = visible<HTMLFormElement>(document, "form.J_ValidPsdForm");
  if (forms.length > 1) return "MIGU_LOGIN_FORM_UNVERIFIED";
  const form = forms[0];
  if (!form) {
    const tabs = visible(document, ".form-tab.J_Tabs .accountLg").filter(tab =>
      tab.textContent?.trim() === "密码登录" && !tab.matches(":disabled,[aria-disabled=true]"));
    if (tabs.length > 1) return "MIGU_LOGIN_FORM_UNVERIFIED";
    if (tabs.length === 0) return "waiting";
    if (action === "password-tab") {
      if (!canAct(tabs[0])) return "MIGU_LOGIN_FORM_UNVERIFIED";
      tabs[0].click();
    }
    return "tab";
  }

  const account = visible<HTMLInputElement>(form, 'input#J_AccountPsd[type=text][placeholder="手机号/邮箱/用户名"]:enabled:not([readonly])');
  const password = visible<HTMLInputElement>(form, 'input#J_PasswordPsd[type=password][placeholder="密码"]:enabled:not([readonly])');
  const submit = visible<HTMLInputElement>(form, 'input.login-submit[type=submit][value="登录"]:enabled');
  if ([account, password, submit].some(elements => elements.length > 1) ||
    form.action !== passportOrigin + "/authn" || form.method !== "post" ||
    (form.target && form.target !== "_self") ||
    form.querySelectorAll('input[type=hidden][name=sourceID]').length !== 1 ||
    form.querySelector<HTMLInputElement>('input[type=hidden][name=sourceID]')?.value !== sourceId) {
    return "MIGU_LOGIN_FORM_UNVERIFIED";
  }
  if (!account[0] || !password[0] || !submit[0]) return "waiting";
  if (submit[0].hasAttribute("formaction") || submit[0].hasAttribute("formmethod") || submit[0].hasAttribute("formtarget")) {
    return "MIGU_LOGIN_FORM_UNVERIFIED";
  }

  const protocols = visible(form, ".protocol");
  if (protocols.length !== 1 || !protocols[0].matches(".protocol-privacy")) return "MIGU_LOGIN_TERMS_REQUIRED";
  const protocol = protocols[0];
  const checkboxes = form.querySelectorAll<HTMLInputElement>('input[type=checkbox]:enabled');
  const links = [...protocol.querySelectorAll("a")];
  // The official form renders its hidden terms checkbox as q.checkbox.
  const proxies = visible(protocol, ".checkbox").filter(element => element !== checkboxes[0]);
  if (checkboxes.length !== 1 || !checkboxes[0].matches(".J_mobileIsReadPrivacy") || !protocol.contains(checkboxes[0]) ||
    links.length !== 2 || links.some(link => !shown(link)) ||
    links[0].href !== service || !/^《?咪咕用户服务协议》?$/u.test(links[0].textContent?.trim() ?? "") ||
    links[1].href !== privacy || !/^《?咪咕隐私政策》?$/u.test(links[1].textContent?.trim() ?? "") ||
    proxies.length > 1 || (proxies[0] && !proxies[0].matches("q,span,i,div,label,button[type=button]")) ||
    (proxies.length === 0 && !shown(checkboxes[0]))) return "MIGU_LOGIN_TERMS_REQUIRED";

  if (action === "account" || action === "password") {
    const field = action === "account" ? account[0] : password[0];
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setValue || value === undefined || !canAct(field)) return "MIGU_LOGIN_FORM_UNVERIFIED";
    setValue.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (action === "terms" && !checkboxes[0].checked) {
    const control = proxies[0] ?? checkboxes[0];
    if (!canAct(control)) return "MIGU_LOGIN_TERMS_REQUIRED";
    control.click();
  }
  if (action === "submit") {
    if (!checkboxes[0].checked) return "MIGU_LOGIN_TERMS_REQUIRED";
    if (!expected || account[0].value !== expected.username || password[0].value !== expected.password || !canAct(submit[0])) {
      return "MIGU_LOGIN_FORM_UNVERIFIED";
    }
    submit[0].click();
  }
  return "ready";
}

type Passport = { frame: Frame; root: ElementHandle<HTMLElement | SVGElement> };

async function withPassportFrame<T>(page: Page, use: (frame: Frame) => Promise<T>): Promise<T | undefined> {
  if (!officialCreator(page)) throw failure("MIGU_LOGIN_FORM_UNVERIFIED");
  const frames = await page.locator(visibleIframe).elementHandles();
  try {
    if (frames.length > 1) throw failure("MIGU_LOGIN_FORM_UNVERIFIED");
    if (!frames[0] || !await frames[0].evaluate(element =>
      element instanceof HTMLIFrameElement && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return;
    const frame = await frames[0].contentFrame();
    if (!frame || frame.url() === "about:blank" || !frame.url()) return;
    if (frame.parentFrame() !== page.mainFrame() || !URL.canParse(frame.url()) || new URL(frame.url()).origin !== passportOrigin) {
      throw failure("MIGU_LOGIN_FORM_UNVERIFIED");
    }
    return await use(frame);
  } finally {
    await Promise.allSettled(frames.map(frame => frame.dispose()));
  }
}

function locatePassport(page: Page) {
  return withPassportFrame(page, async frame => {
    if (new URL(frame.url()).pathname !== "/login") throw failure("MIGU_LOGIN_FORM_UNVERIFIED");
    const root = await safeRead(() => frame.locator("html").elementHandle({ timeout: 400 }));
    if (root) return { frame, root };
  });
}

async function inspectPassport(
  page: Page, passport: Passport, signal: AbortSignal | undefined, action: Action,
  values?: Pick<PassportInput, "value" | "expected">,
): Promise<FormState> {
  return await withPassportFrame(page, async frame => {
    if (frame !== passport.frame || frame.isDetached()) return "MIGU_LOGIN_FORM_UNVERIFIED";
    signal?.throwIfAborted();
    const state = await safeRead(() => passport.root.evaluate(passportPage, {
      action, ...values, creatorOrigin: miguOrigin, passportOrigin, sourceId, ...miguLoginTerms,
    }));
    signal?.throwIfAborted();
    // The submit click can destroy the document before returning. Continue only through outcome verification.
    return state ?? (action === "submit" ? "ready" : "MIGU_LOGIN_FORM_UNVERIFIED");
  }) ?? "MIGU_LOGIN_FORM_UNVERIFIED";
}

function requireForm(state: FormState, expected: "ready" | "tab") {
  if (state === expected) return;
  throw failure(Object.hasOwn(miguLoginErrors, state) ? state as LoginCode : "MIGU_LOGIN_FORM_UNVERIFIED");
}

async function credentialStep<T>(signal: AbortSignal | undefined, start: () => Promise<T>): Promise<T> {
  try { return await (signal ? awaitBeforeAbort(signal, start) : start()); }
  catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && Object.hasOwn(miguLoginErrors, error.message)) throw Error(error.message);
    throw failure("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
  }
}

async function verifyOutcome(page: Page, signal: AbortSignal | undefined) {
  let sawIdentity = false;
  const stable = stableState();
  const marker = await pollMigu(signal, outcomeTimeout, async () => {
    const state = await creatorState(page);
    const creator = state?.state === "identity" ? state.marker : undefined;
    sawIdentity ||= state?.state === "identity";
    if (stable(creator) && isMiguCreatorMarker(creator)) return creator;

    const reply = await safeRead(() => withPassportFrame(page, frame => frame.locator("html").evaluate(passportPage, {
      action: "outcome", creatorOrigin: miguOrigin, passportOrigin, sourceId, ...miguLoginTerms,
    } satisfies PassportInput, { timeout: 400 })));
    if (reply === "MIGU_LOGIN_REJECTED" || reply === "MIGU_LOGIN_CHALLENGE_REQUIRED" || reply === "MIGU_LOGIN_TERMS_REQUIRED") {
      throw failure(reply);
    }
  });
  if (!marker) throw failure(sawIdentity ? "MIGU_IDENTITY_UNVERIFIED" : "MIGU_LOGIN_OUTCOME_UNKNOWN");
  return marker;
}

async function waitForInitialCreatorState(page: Page, signal: AbortSignal | undefined) {
  let sawIdentity = false;
  const stable = stableState();
  const candidate = await pollMigu(signal, readyTimeout, async () => {
    const state = await creatorState(page);
    sawIdentity ||= state?.state === "identity";
    const candidate = state?.state === "identity" ? state.marker : sawIdentity ? undefined : state?.state;
    if (stable(candidate) && (isMiguCreatorMarker(candidate) || candidate === "button" || candidate === "iframe")) return candidate;
  });
  return { candidate, sawIdentity };
}

export async function resolveMiguPasswordLogin(
  page: Page, passwordLogin: MiguPasswordLogin, signal: AbortSignal | undefined, stage: Stage,
): Promise<{ marker: string; check?: () => Promise<void> }> {
  const first = await waitForInitialCreatorState(page, signal);
  let initial = first.candidate;
  if (!initial && first.sawIdentity && officialCreator(page)) {
    await stage("checking-login", "creator-id-reload");
    const guard = () => {
      signal?.throwIfAborted();
      if (!officialCreator(page)) throw failure("MIGU_IDENTITY_UNVERIFIED");
    };
    guard();
    try {
      const timeout = 20_000;
      const response = page.url() === miguPortalUrl ? null : await navigatePlatformPage(page, miguPortalUrl, timeout, {
        platform: "ACCOUNT", origin: miguOrigin, guard,
      });
      guard();
      if (!response && page.url() === miguPortalUrl) await page.reload({ waitUntil: "domcontentloaded", timeout });
      guard();
    } catch {
      guard();
      throw failure("MIGU_IDENTITY_LOADING_TIMEOUT");
    }
    initial = (await waitForInitialCreatorState(page, signal)).candidate;
  }
  if (!initial) throw failure(first.sawIdentity ? "MIGU_IDENTITY_UNVERIFIED" : "MIGU_LOGIN_UNVERIFIED");
  if (isMiguCreatorMarker(initial)) return { marker: initial };

  await stage("logging-in");
  signal?.throwIfAborted();
  if (initial === "button") await openPassport(page);
  const passport = await pollMigu(signal, readyTimeout, () => locatePassport(page).catch(error => {
    signal?.throwIfAborted();
    if (error instanceof Error && Object.hasOwn(miguLoginErrors, error.message)) throw error;
    return undefined;
  }));
  if (!passport) throw failure("MIGU_LOGIN_FORM_UNVERIFIED");

  let check: () => Promise<void>;
  try {
    const stableForm = stableState();
    let selectedPasswordTab = false;
    const ready = await pollMigu(signal, readyTimeout, async () => {
      const state = await inspectPassport(page, passport, signal, "inspect");
      signal?.throwIfAborted();
      if (state === "tab" && !selectedPasswordTab) {
        requireForm(await inspectPassport(page, passport, signal, "password-tab"), "tab");
        selectedPasswordTab = true;
      } else if (state !== "tab" && state !== "waiting") {
        requireForm(state, "ready");
      }
      if (stableForm(state === "ready" ? state : undefined)) return true;
    });
    if (!ready) throw failure("MIGU_LOGIN_FORM_UNVERIFIED");

    const { username, password, check: recheckCredential } = await credentialStep(signal, passwordLogin);
    check = () => credentialStep(signal, recheckCredential);
    const act = async (action: Action, values?: Pick<PassportInput, "value" | "expected">) => {
      await check();
      signal?.throwIfAborted();
      requireForm(await inspectPassport(page, passport, signal, action, values), "ready");
      signal?.throwIfAborted();
    };
    await act("account", { value: username });
    await act("password", { value: password });
    await act("terms");
    await act("submit", { expected: { username, password } });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof Error && Object.hasOwn(miguLoginErrors, error.message)) throw error;
    throw failure("MIGU_LOGIN_FORM_UNVERIFIED");
  } finally {
    await passport.root.dispose().catch(() => {});
  }

  await stage("waiting-login");
  const marker = await verifyOutcome(page, signal);
  await check();
  return { marker, check };
}

export async function verifyMiguCreator(page: Page, marker: string, signal: AbortSignal | undefined) {
  signal?.throwIfAborted();
  if (!isMiguCreatorMarker(marker)) throw failure("MIGU_IDENTITY_UNVERIFIED");
  let waitingForId = false;
  const result = await pollMigu(signal, readyTimeout, async () => {
    if (!officialCreator(page)) throw failure("MIGU_IDENTITY_UNVERIFIED");
    const state = await creatorState(page);
    if (state?.state === "button" || state?.state === "iframe") throw failure("MIGU_IDENTITY_UNVERIFIED");
    if (state?.state !== "identity") return;
    if (!isMiguCreatorMarker(state.marker)) {
      waitingForId = true;
      return;
    }
    return state.marker;
  });
  signal?.throwIfAborted();
  if (!result) throw failure(waitingForId ? "MIGU_IDENTITY_UNVERIFIED" : "MIGU_IDENTITY_LOADING_TIMEOUT");
  if (result !== marker) throw failure("MIGU_IDENTITY_UNVERIFIED");
}

export function readMiguMaskedAccount(page: Page) {
  return safeRead(() => page.evaluate(origin => {
    if (window !== window.top || window.location.origin !== origin) return;
    const accounts = [...document.querySelectorAll(".video-header .video-login-head [role=button]")]
      .filter(element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    if (accounts.length !== 1) return;
    const initial = Array.from(accounts[0].textContent?.trim() ?? "")[0];
    return initial ? initial + "**" : undefined;
  }, miguOrigin));
}
