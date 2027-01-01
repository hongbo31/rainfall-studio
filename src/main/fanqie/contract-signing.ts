import type {Page} from "playwright-core";
import type {ContractSignPhase, ContractSmsSnapshot} from "../../shared/fanqie-downloads";

// Full e-sign automation shared by the standalone contract queue and the
// upload "sign and continue" path. The machine is tick-driven: hosts call
// advance() from their existing timers, so a renderer pause cannot leave a
// long-lived click loop running. SMS codes stay in memory and are never logged.

export type SigningFailureReason =
  | "invalid_code"
  | "expired_code"
  | "send_failed"
  | "no_countdown"
  | "sms_timeout"
  | "sign_control_timeout"
  | "saved_signature_unavailable"
  | "link_not_ready"
  | "receipt_timeout"
  | "retry_exhausted"
  | "scope_changed";

export type SigningMachineState = {
  phase: ContractSignPhase | "done";
  round: 1 | 2;
  attempt: number;
  waitingSms: boolean;
  failure?: SigningFailureReason;
};

export type SigningTiming = {
  countdownCheckMs: number;
  smsPollIntervalMs: number;
  smsMaxPolls: number;
  submitSettleMs: number;
  controlTimeoutMs: number;
  receiptTimeoutMs: number;
  postSignatureDelayMs: number;
  resendClickIntervalMs: number;
  signatureMissingTimeoutMs?: number;
  sendConfirmationTimeoutMs?: number;
  maxSendClicks?: number;
  clockSkewMs: number;
};

export const defaultSigningTiming: SigningTiming = {
  countdownCheckMs: 1_000,
  smsPollIntervalMs: 1_500,
  smsMaxPolls: 40,
  submitSettleMs: 3_000,
  controlTimeoutMs: 45_000,
  receiptTimeoutMs: 45_000,
  postSignatureDelayMs: 800,
  resendClickIntervalMs: 2_000,
  signatureMissingTimeoutMs: 5_000,
  clockSkewMs: 2_000,
};

export const signingFailureIssues: Record<SigningFailureReason, string> = {
  invalid_code: "FANQIE_CONTRACT_CODE_INVALID",
  expired_code: "FANQIE_CONTRACT_CODE_EXPIRED",
  send_failed: "FANQIE_CONTRACT_CODE_SEND_FAILED",
  no_countdown: "FANQIE_CONTRACT_CODE_NO_COUNTDOWN",
  sms_timeout: "FANQIE_CONTRACT_SMS_TIMEOUT",
  sign_control_timeout: "FANQIE_CONTRACT_SIGN_CONTROL_TIMEOUT",
  saved_signature_unavailable: "FANQIE_CONTRACT_SAVED_SIGNATURE_MISSING",
  link_not_ready: "FANQIE_CONTRACT_LINK_NOT_READY",
  receipt_timeout: "FANQIE_CONTRACT_RECEIPT_TIMEOUT",
  retry_exhausted: "FANQIE_CONTRACT_CODE_RETRY_EXHAUSTED",
  scope_changed: "FANQIE_AUTHORIZATION_SCOPE_CHANGED",
};

type DomInspection = {
  secure: boolean;
  securityTitle: boolean;
  willAuthTitle: boolean;
  verificationActive: boolean;
  request: boolean;
  requestCounting: boolean;
  requestDisabled: boolean;
  countdownRemainingSeconds?: number;
  codeInput: boolean;
  codeInputEmpty: boolean;
  confirm: boolean;
  documentTitle: boolean;
  documentReady: boolean;
  linkNotReady: boolean;
  signatureChooser: boolean;
  savedSignature: boolean;
  savedSignatureSelected: boolean;
  pad: boolean;
  signButton: boolean;
  receipt: boolean;
  toast?: "invalid" | "expired" | "send" | "frequency";
};

const TARGET_ATTRIBUTE = "data-rainfall-sign-target";

// Runs in the official signing page. It only returns structural flags and a
// whitelisted toast category; SMS text and input values never leave the page.
export function inspectSigningDom(): DomInspection {
  const TARGET_ATTRIBUTE = "data-rainfall-sign-target";
  const visible = (element: Element | null | undefined): element is HTMLElement => {
    if (!(element instanceof HTMLElement)) return false;
    const rects = element.getClientRects();
    if (!rects.length) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  };
  for (const node of document.querySelectorAll(`[${TARGET_ATTRIBUTE}]`)) node.removeAttribute(TARGET_ATTRIBUTE);

  const unique = <T extends Element>(nodes: T[]): T | undefined => nodes.length === 1 ? nodes[0] : undefined;
  const text = (element: Element) => (element.textContent ?? "").replace(/\s+/gu, " ").trim();

  // The signer renders the modal title as different tags across releases
  // (span/h2/div/p). Exact normalized text keeps wrapper nodes that also
  // contain the subtitle from matching, so the innermost title wins.
  const headingNodes = [...document.querySelectorAll("span,h1,h2,h3,h4,div,p,[role=heading]")];
  const securityTitle = headingNodes
    .some(element => visible(element) && text(element) === "数据安全验证");
  const willAuthTitle = headingNodes
    .some(element => visible(element) && text(element) === "意愿认证");
  const documentTitle = [...document.querySelectorAll("h1,h2,h3,[role=heading]")]
    .some(element => visible(element) && text(element) === "文件签署");
  const linkNotReadyPattern = /未(?:进入|到达)签约阶段[，,]?\s*签约链接未生成/u;
  const linkNotReady = linkNotReadyPattern.test(document.body?.innerText ?? "") ||
    linkNotReadyPattern.test(new URL(location.href).searchParams.get("text") ?? "");

  const codeInputs = [...document.querySelectorAll<HTMLInputElement>("input")]
    .filter(element => visible(element) && !element.disabled && !element.readOnly &&
      /验证码|数字验证码/u.test(element.placeholder || "") &&
      /^(text|tel|password|number)$/u.test(element.type || "text"));
  const codeInput = unique(codeInputs);
  if (codeInput) codeInput.setAttribute(TARGET_ATTRIBUTE, "code-input");

  // Current letsign releases render the resend countdown as an input suffix
  // (often a sibling text node such as “44s”) and hide the original request
  // control. Search only the small input wrapper, never the whole contract.
  let embeddedCountdownSeconds: number | undefined;
  if (codeInput) {
    let scope: Element | null = codeInput.parentElement;
    for (let depth = 0; scope && depth < 3 && embeddedCountdownSeconds === undefined; depth += 1, scope = scope.parentElement) {
      // innerText excludes <script> source and hidden countdown templates;
      // textContent would otherwise match the fixture/bundle’s "59s" literal.
      const renderedText = scope instanceof HTMLElement ? scope.innerText : text(scope);
      const match = renderedText.replace(/\s+/gu, " ").trim()
        .match(/(?<![\d:])(\d{1,3})\s*(?:s|秒)(?![a-zA-Z])/u);
      if (match) embeddedCountdownSeconds = Number(match[1]);
    }
  }

  const interactive = "button,a,[role=button],span,div,div[class*='btn'],div[class*='button']";
  const requestPattern = /^(?:获取验证码|重新获取(?:验证码)?|重新发送(?:验证码)?|\d+\s*(?:s|秒)(?:后)?(?:重新获取|重新发送)?(?:验证码)?)$/u;
  const requestNodes = [...document.querySelectorAll<HTMLElement>(interactive)]
    .filter(element => visible(element) && requestPattern.test(text(element)) &&
      !element.querySelector("button,a,[role=button]"));
  // Prefer the innermost matching control when nested wrappers share the label.
  const request = requestNodes.find(element => !requestNodes.some(other => other !== element && element.contains(other)));
  const requestLabel = request ? text(request) : "";
  const requestCounting = !!request && (request.matches(":disabled,[aria-disabled=true]") ||
    (/\d/u.test(requestLabel) && !/^(?:获取验证码|重新获取|重新发送)$/u.test(requestLabel)));
  const requestDisabled = !!request && (request.matches(":disabled,[aria-disabled=true]") ||
    request.getAttribute("aria-disabled") === "true");
  const countdownMatch = requestLabel.match(/(\d{1,3})\s*(?:s|秒)/u);
  const requestCountdownSeconds = requestCounting && countdownMatch
    ? Number(countdownMatch[1])
    : undefined;
  const countdownRemainingSeconds = requestCountdownSeconds ?? embeddedCountdownSeconds;
  const countdownVisible = countdownRemainingSeconds !== undefined || requestDisabled;
  if (request) request.setAttribute(TARGET_ATTRIBUTE, "request");

  const confirmPattern = /^(?:确定|确认|验证|提交|确认验证)$/u;
  const enabledControl = (element: HTMLElement) =>
    !(element as HTMLButtonElement).disabled && element.getAttribute("aria-disabled") !== "true";
  // Prefer the exact XPath shape //button[normalize-space()="确定"].
  let confirm: HTMLElement | undefined = [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find(element => visible(element) && enabledControl(element) && text(element) === "确定");
  if (!confirm) {
    const confirmNodes = [...document.querySelectorAll<HTMLElement>("button,[role=button],div,span")]
      .filter(element => visible(element) && enabledControl(element) && confirmPattern.test(text(element)) &&
        !element.querySelector("button,[role=button]"));
    confirm = confirmNodes.find(element =>
      !confirmNodes.some(other => other !== element && element.contains(other)));
  }
  if (confirm) confirm.setAttribute(TARGET_ATTRIBUTE, "confirm");

  const signatureChooser = [...document.querySelectorAll<HTMLElement>("h1,h2,h3,span,div,p,button,[role=tab]")]
    .some(element => visible(element) && text(element).length <= 80 &&
      /选择签署|手写签名/u.test(text(element)));

  const savedLabelPattern = /最近手写签名|最近签名|已保存签名/u;
  const addTilePattern = /添加|新增|新建/u;
  const withinTextPattern = (element: Element | null | undefined, pattern: RegExp, depth = 4) => {
    let node: Element | null | undefined = element;
    for (let i = 0; node && i < depth; i += 1, node = node.parentElement) {
      if (pattern.test(text(node))) return true;
    }
    return false;
  };

  // The real saved signature preview is a clickable div.ds-signature-base.
  // Exclude the neighboring add/new tile even if it contains a same-class
  // preview/canvas; clicking it opens manual drawing.
  const isAddSignatureTile = (element: HTMLElement) => {
    let tile: HTMLElement | null = element;
    for (let depth = 0; tile && depth < 4; depth += 1, tile = tile.parentElement) {
      const tileText = text(tile);
      const tileClass = String(tile.className || "");
      const looksLikeTile = depth === 0 ||
        tile.matches("button,a,[role=button],li,[class*='card'],[class*='item']");
      if (looksLikeTile && addTilePattern.test(tileText) &&
          !savedLabelPattern.test(tileText) &&
          (addTilePattern.test(tileText) || /add|create|new/u.test(tileClass))) {
        return true;
      }
    }
    return addTilePattern.test(text(element)) && !savedLabelPattern.test(text(element));
  };

  const savedLabelNodes = [...document.querySelectorAll<HTMLElement>("span,div,p,small,label")]
    .filter(element => visible(element) && text(element).length <= 80 &&
      savedLabelPattern.test(text(element)));
  const savedLabel = savedLabelNodes.find(element =>
    !savedLabelNodes.some(other => other !== element && element.contains(other)));

  const signatureBases = [...document.querySelectorAll<HTMLElement>("div.ds-signature-base")]
    .filter(visible)
    .filter(element => getComputedStyle(element).pointerEvents !== "none" &&
      !element.closest("[disabled],[aria-disabled='true']"))
    .filter(element => !isAddSignatureTile(element));
  const recentSignatureBases = signatureBases.filter(element =>
    withinTextPattern(element, savedLabelPattern));
  let savedTarget: HTMLElement | undefined =
    recentSignatureBases[recentSignatureBases.length - 1] ?? signatureBases[signatureBases.length - 1];

  // Fallback for page variants that expose the saved card but not the known
  // preview class. Never use this fallback to click an add/new-signature tile.
  if (!savedTarget && savedLabel) {
    const clickableSelector = "button,a,[role=button],[class*='card'],[class*='item'],li";
    let node: HTMLElement | null = savedLabel;
    for (let depth = 0; depth < 5 && node; depth += 1) {
      const candidate: HTMLElement = node;
      const candidateText = text(candidate);
      const rect = candidate.getBoundingClientRect();
      const visual = candidate.querySelector<HTMLElement>(
        "canvas,img,svg,[class*='canvas'],[class*='preview'],[class*='image'],[class*='signature-base']");
      const classHint = /card|item|signature|sign-/iu.test(candidate.className || "");
      const cardSized = rect.width >= 72 && rect.width <= 340 &&
        rect.height >= 96 && rect.height <= 380;
      const isClickable = candidate.matches(clickableSelector);
      const containsSeparateAddTile = depth > 0 && addTilePattern.test(candidateText) &&
        candidate.querySelectorAll("[class*='card'],[class*='item'],li,button,[role=button]").length > 1;
      if (!containsSeparateAddTile && savedLabelPattern.test(candidateText) &&
          ((depth > 0 && cardSized && (visual || classHint)) || isClickable)) {
        const clickable = candidate.matches(clickableSelector)
          ? candidate
          : candidate.closest<HTMLElement>(clickableSelector) ?? candidate;
        if (savedLabel.contains(clickable) || clickable.contains(savedLabel)) {
          savedTarget = clickable;
        }
        break;
      }
      node = candidate.parentElement;
    }
  }

  if (savedTarget) savedTarget.setAttribute(TARGET_ATTRIBUTE, "saved-signature");

  const selectedClassPattern = /(?:^|[\s_-])(?:active|selected|current|checked|chosen)(?:$|[\s_-])/u;
  let savedSignatureSelected = false;
  if (savedTarget) {
    let selectedNode: HTMLElement | null = savedTarget;
    for (let depth = 0; selectedNode && depth < 3; depth += 1, selectedNode = selectedNode.parentElement) {
      if (selectedNode.getAttribute("aria-selected") === "true" ||
          selectedNode.getAttribute("aria-checked") === "true" ||
          selectedClassPattern.test(String(selectedNode.className || ""))) {
        savedSignatureSelected = true;
        break;
      }
    }
  }

  const otherPads = [...document.querySelectorAll<HTMLElement>(
    "[class*='signature-base'],[class*='signaturePad'],canvas")]
    .filter(visible)
    .filter(element => element !== savedTarget && !isAddSignatureTile(element));
  const pad = savedTarget ?? otherPads[0];

  const signNodes = [...new Set([
    ...document.querySelectorAll<HTMLElement>("button,[role=button]"),
  ])].filter(element => visible(element) && text(element) === "签署" &&
    !(element as HTMLButtonElement).disabled && element.getAttribute("aria-disabled") !== "true");
  let signButton: HTMLElement | undefined;
  if (signNodes.length === 1) signButton = signNodes[0];
  else if (pad) {
    signButton = signNodes.find(button => pad.parentElement?.contains(button) ||
      button.closest("form,dialog,[class*='signature'],[class*='contract']") ===
        pad.closest("form,dialog,[class*='signature'],[class*='contract']"));
  }
  if (!signButton && signNodes.length) signButton = signNodes[signNodes.length - 1];
  if (signButton) signButton.setAttribute(TARGET_ATTRIBUTE, "sign");

  const receiptImage = [...document.querySelectorAll("img")]
    .find(image => visible(image) && image.alt === "电子牵 | 签文件就用电子牵");
  let receipt = false;
  if (receiptImage) {
    let container: Element | null = receiptImage;
    for (let depth = 0; depth < 5 && container; depth++) {
      container = container.parentElement;
      if (container && [...container.querySelectorAll("p,span,div,h1,h2,h3")]
        .some(node => visible(node) && text(node) === "牵起理想合作")) {
        receipt = true;
        break;
      }
    }
  }

  let toast: DomInspection["toast"];
  const feedbackNodes = [...document.querySelectorAll<HTMLElement>(
    "[role=alert],.ant-message-notice,.ant-message,.arco-message,.arco-message-wrapper,.semi-toast,.semi-toast-content,[class*='message-content'],[class*='toast-content']," +
    "[class*='error'],[class*='error-msg'],[class*='errmsg'],[id*='toast' i],[id*='error' i]")]
    .filter(visible)
    // Prefer the smallest matching node so static form copy does not dominate.
    .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));
  // Only a whitelisted category is returned; page text never leaves as-is.
  const feedback = feedbackNodes.map(text).join("\n");
  if (/验证码已过期|验证码失效/u.test(feedback)) toast = "expired";
  else if (/请输入正确的\s*6\s*位验证码|验证码错误|验证码不正确|验证码无效/u.test(feedback)) toast = "invalid";
  else if (/获取验证码失败|发送验证码失败|验证码发送失败|发送失败|获取失败/u.test(feedback)) toast = "send";
  else if (/频繁|稍后再试|请求过多|次数过多/u.test(feedback)) toast = "frequency";

  const documentReady = documentTitle || signatureChooser || !!savedTarget || !!signButton;
  const verificationActive = securityTitle || willAuthTitle ||
    (!!codeInput && (!!request || !!confirm));

  return {
    secure: location.protocol === "https:",
    securityTitle,
    willAuthTitle,
    verificationActive,
    documentTitle,
    documentReady,
    linkNotReady,
    request: !!request,
    requestCounting: countdownVisible,
    requestDisabled,
    countdownRemainingSeconds,
    codeInput: !!codeInput,
    codeInputEmpty: codeInput ? codeInput.value.length === 0 : true,
    confirm: !!confirm && confirm.getAttribute(TARGET_ATTRIBUTE) === "confirm",
    signatureChooser,
    savedSignature: !!savedTarget,
    savedSignatureSelected,
    pad: !!pad,
    signButton: !!signButton,
    receipt,
    toast,
  };
}

export class ContractSigningMachine {
  phase: ContractSignPhase | "done" = "first_code";
  round: 1 | 2 = 1;
  attempt = 1;
  waitingSms = false;
  failure?: SigningFailureReason;

  private phaseAt: number;
  private lastUrl?: string;
  private missingSavedSince?: number;
  private baseline = new Set<string>();
  private readonly usedCodes = new Set<string>();
  private armedAt?: number;
  private attachedToActiveCountdown = false;
  private countdownChecked = false;
  private polls = 0;
  private lastPollAt = 0;
  private submittedAt?: number;
  private savedSignatureSelectedAt?: number;
  private lastSignatureCardClickAt?: number;
  private signatureCardClicks = 0;
  private lastSignClickAt?: number;
  private signClicks = 0;
  private resendPending = false;
  private sendClicks = 0;
  private lastSendClickAt?: number;
  private stopped = false;
  private busy = false;

  constructor(
    private readonly page: Page,
    private readonly readSms: () => ContractSmsSnapshot | undefined,
    private readonly timing: SigningTiming = defaultSigningTiming,
    private readonly now: () => number = Date.now,
  ) {
    this.phaseAt = now();
    this.captureBaseline();
  }

  stop() {
    this.stopped = true;
    this.waitingSms = false;
  }

  state(): SigningMachineState {
    return {phase: this.phase, round: this.round, attempt: this.attempt,
      waitingSms: this.waitingSms, failure: this.failure};
  }

  private captureBaseline() {
    const snapshot = this.readSms();
    this.baseline = new Set([
      ...(snapshot?.codes ?? []).map(entry => entry.code),
      ...this.usedCodes,
    ]);
  }

  // The baseline immediately before a send/resend click is authoritative for
  // machine-initiated requests: anything already in the inbox is historical.
  private captureRequestBaseline() {
    this.captureBaseline();
  }

  private fail(reason: SigningFailureReason) {
    this.failure = reason;
    this.waitingSms = false;
    this.phase = "receipt";
  }

  private beginRound(round: 1 | 2, now: number) {
    this.round = round;
    this.attempt = 1;
    this.phase = round === 1 ? "first_code" : "second_code";
    this.phaseAt = now;
    this.submittedAt = undefined;
    this.armedAt = undefined;
    this.attachedToActiveCountdown = false;
    this.countdownChecked = false;
    this.polls = 0;
    this.lastPollAt = 0;
    this.waitingSms = false;
    this.resendPending = false;
    this.sendClicks = 0;
    this.lastSendClickAt = undefined;
    this.captureBaseline();
  }

  private resetForResend(now: number) {
    this.attempt += 1;
    this.armedAt = undefined;
    this.attachedToActiveCountdown = false;
    this.submittedAt = undefined;
    this.countdownChecked = false;
    this.polls = 0;
    this.lastPollAt = 0;
    this.waitingSms = false;
    this.resendPending = true;
    this.sendClicks = 0;
    this.lastSendClickAt = undefined;
    this.phaseAt = now;
  }

  private resetSignatureActions() {
    this.savedSignatureSelectedAt = undefined;
    this.lastSignatureCardClickAt = undefined;
    this.signatureCardClicks = 0;
    this.lastSignClickAt = undefined;
    this.signClicks = 0;
    this.missingSavedSince = undefined;
  }

  private enterDocument(now: number) {
    this.phase = "sign_document";
    this.phaseAt = now;
    this.submittedAt = undefined;
    this.waitingSms = false;
    this.resetSignatureActions();
  }

  private pickCode(now: number): string | undefined {
    const snapshot = this.readSms();
    if (!snapshot) return undefined;
    const armedAt = this.armedAt ?? this.phaseAt;
    return snapshot.codes
      .filter(entry => /^\d{6}$/u.test(entry.code))
      // When attaching to a countdown the user already started, an SMS that
      // arrived after that inferred send can be accepted even if automation
      // attached after receipt. Consumed/filled codes are never reused.
      .filter(entry => !this.usedCodes.has(entry.code))
      .filter(entry => !this.baseline.has(entry.code) || this.attachedToActiveCountdown)
      .filter(entry => entry.receivedAt >= armedAt - this.timing.clockSkewMs &&
        entry.receivedAt <= now + 5_000)
      .sort((a, b) => b.receivedAt - a.receivedAt)[0]?.code;
  }

  private async clickTarget(target: string) {
    await this.page.locator(`[${TARGET_ATTRIBUTE}="${target}"]`).first()
      .click({timeout: 5_000});
  }

  async advance(): Promise<SigningMachineState> {
    if (this.stopped || this.failure || this.phase === "done" || this.busy) return this.state();
    if (this.page.isClosed()) {
      this.fail("scope_changed");
      return this.state();
    }
    this.busy = true;
    try {
      const info = await this.page.evaluate(inspectSigningDom).catch(() => undefined);
      const now = this.now();
      if (!info || !info.secure) {
        if (now - this.phaseAt > this.timing.controlTimeoutMs) this.fail("scope_changed");
        return this.state();
      }
      if (this.lastUrl !== this.page.url()) {
        this.lastUrl = this.page.url();
        this.phaseAt = now;
        this.missingSavedSince = undefined;
        if (this.phase === "sign_document") this.resetSignatureActions();
      }
      if (info.linkNotReady) {
        this.fail("link_not_ready");
        return this.state();
      }
      this.reconcileVisibleStage(info, now);
      if (this.failure) return this.state();
      if (this.phase === "sign_document") await this.tickDocument(info, now);
      else if (this.phase === "receipt") await this.tickReceipt(info, now);
      else await this.tickCode(info, now);
    } finally {
      this.busy = false;
    }
    return this.state();
  }

  private reconcileVisibleStage(info: DomInspection, now: number) {
    if (this.phase !== "first_code" || this.submittedAt !== undefined) return;
    const codeInteractive = info.codeInput || info.request || info.confirm;
    const documentInteractive = info.savedSignature || info.signButton;
    // Actionable verification controls win over residual document labels;
    // a fully loaded document wins over the initial SMS wait when no code
    // control is present (the official direct-to-signature branch).
    if (!codeInteractive && (documentInteractive || info.documentReady)) {
      this.enterDocument(now);
    }
  }

  private async tickReceipt(info: DomInspection, now: number) {
    if (info.receipt) {
      this.phase = "done";
      this.waitingSms = false;
      return;
    }
    if (info.verificationActive) {
      this.beginRound(2, now);
      return;
    }
    if (now - this.phaseAt > this.timing.receiptTimeoutMs) this.fail("receipt_timeout");
  }

  private async tickDocument(info: DomInspection, now: number) {
    if (info.receipt) {
      this.phase = "done";
      return;
    }
    if (info.verificationActive) {
      this.beginRound(2, now);
      return;
    }
    if (!info.savedSignature) {
      const looksLikeDocument = info.documentTitle || info.signatureChooser;
      if (looksLikeDocument) {
        // Allow the chooser/preview to finish rendering before declaring that
        // the account has no reusable signature.
        this.missingSavedSince ??= now;
        const missingTimeout = this.timing.signatureMissingTimeoutMs ?? 5_000;
        if (now - this.missingSavedSince >= missingTimeout) {
          this.fail("saved_signature_unavailable");
        }
      } else if (now - this.phaseAt > this.timing.controlTimeoutMs) {
        this.fail("sign_control_timeout");
      }
      return;
    }
    this.missingSavedSince = undefined;

    if (now - this.phaseAt > this.timing.controlTimeoutMs) {
      this.fail("sign_control_timeout");
      return;
    }

    if (this.lastSignatureCardClickAt === undefined) {
      // Select the saved tile itself. Never click the add/new canvas tile.
      await this.clickTarget("saved-signature").catch(() => undefined);
      this.signatureCardClicks += 1;
      this.lastSignatureCardClickAt = now;
      this.savedSignatureSelectedAt = now;
      return;
    }

    const canClickSign = this.savedSignatureSelectedAt !== undefined &&
      now - this.savedSignatureSelectedAt >= this.timing.postSignatureDelayMs &&
      info.signButton && this.signClicks < 3 &&
      (this.lastSignClickAt === undefined ||
        now - this.lastSignClickAt >= this.timing.resendClickIntervalMs);
    if (canClickSign) {
      await this.clickTarget("sign").catch(() => undefined);
      this.signClicks += 1;
      this.lastSignClickAt = now;
      return;
    }

    const canRetrySavedCard = !info.savedSignatureSelected &&
      this.signatureCardClicks < 3 &&
      now - this.lastSignatureCardClickAt >= this.timing.resendClickIntervalMs;
    if (!info.signButton && canRetrySavedCard) {
      await this.clickTarget("saved-signature").catch(() => undefined);
      this.signatureCardClicks += 1;
      this.lastSignatureCardClickAt = now;
      this.savedSignatureSelectedAt = now;
    }
  }

  private async tickCode(info: DomInspection, now: number) {
    const timeout = this.timing;
    if (info.receipt) {
      this.phase = this.round === 1 ? "sign_document" : "receipt";
      this.phaseAt = now;
      this.submittedAt = undefined;
      return;
    }

    if (this.submittedAt !== undefined) {
      if (info.verificationActive) {
        if (now - this.submittedAt < timeout.submitSettleMs) return;
        if (this.attempt >= 3) {
          this.fail("retry_exhausted");
          return;
        }
        this.resetForResend(now);
      } else if (now - this.submittedAt >= timeout.submitSettleMs) {
        if (this.round === 1) {
          this.enterDocument(now);
        } else {
          this.phase = "receipt";
          this.phaseAt = now;
          this.submittedAt = undefined;
        }
        this.waitingSms = false;
      }
      return;
    }

    if (!info.verificationActive) {
      if (now - this.phaseAt > timeout.controlTimeoutMs) this.fail("sign_control_timeout");
      return;
    }

    if (this.armedAt === undefined) {
      if (info.request && !info.requestDisabled && !info.requestCounting) {
        this.captureRequestBaseline();
        try {
          await this.clickTarget("request");
        } catch {
          // Playwright already waited for actionability; leave the phase timer
          // to produce the explicit control timeout instead of arming a send.
          return;
        }
        this.armedAt = now;
        this.lastSendClickAt = now;
        this.sendClicks = 1;
        this.attachedToActiveCountdown = false;
        this.countdownChecked = false;
        this.polls = 0;
        this.lastPollAt = 0;
        this.resendPending = false;
        this.waitingSms = true;
      } else if (!this.resendPending && (info.requestCounting || info.requestDisabled)) {
        // Attach to a countdown the user (or a previous tick) already started.
        // Most signing controls use a 60s resend window; infer elapsed time so a code
        // received just before automation attached is not rejected as historical.
        const remaining = info.countdownRemainingSeconds;
        const elapsedMs = remaining === undefined || remaining > 60
          ? 0
          : Math.max(0, 60 - remaining) * 1_000;
        this.armedAt = now - elapsedMs;
        this.lastSendClickAt = now;
        this.sendClicks = Math.max(1, this.sendClicks);
        this.attachedToActiveCountdown = true;
        this.countdownChecked = true;
      } else if (!info.request && !info.requestCounting &&
          now - this.phaseAt > timeout.controlTimeoutMs) {
        this.fail("sign_control_timeout");
      }
      return;
    }

    if (!this.countdownChecked) {
      if (info.requestCounting || info.requestDisabled) {
        this.countdownChecked = true;
      } else if (info.toast === "send" || info.toast === "frequency") {
        this.fail("send_failed");
        return;
      } else {
        const confirmationTimeout = timeout.sendConfirmationTimeoutMs ?? 5_000;
        const maxSendClicks = timeout.maxSendClicks ?? 3;
        const canClickAgain = info.request && !info.requestDisabled && !info.requestCounting &&
          this.sendClicks < maxSendClicks &&
          (this.lastSendClickAt === undefined ||
            now - this.lastSendClickAt >= timeout.resendClickIntervalMs);
        if (now - this.armedAt >= confirmationTimeout && canClickAgain) {
          this.captureRequestBaseline();
          try {
            await this.clickTarget("request");
          } catch {
            return;
          }
          this.armedAt = now;
          this.lastSendClickAt = now;
          this.sendClicks += 1;
          this.polls = 0;
          this.lastPollAt = 0;
          return;
        }
        if (this.sendClicks >= maxSendClicks &&
            now - this.armedAt >= timeout.resendClickIntervalMs &&
            now - this.phaseAt >= timeout.controlTimeoutMs) {
          this.fail("no_countdown");
          return;
        }
      }
    }

    // SMS polling is not gated on recognizing the visual countdown. A delayed
    // renderer/DOM update must not discard a code that has already arrived.
    if (now - this.lastPollAt < timeout.smsPollIntervalMs) return;
    this.lastPollAt = now;
    this.polls += 1;
    const code = this.pickCode(now);
    if (code) {
      if (info.codeInput && info.codeInputEmpty && info.confirm) {
        try {
          await this.page.locator(`[${TARGET_ATTRIBUTE}="code-input"]`).first()
            .fill(code, {timeout: 5_000});
          await this.clickTarget("confirm");
        } catch {
          return;
        }
        this.usedCodes.add(code);
        this.submittedAt = now;
        this.waitingSms = false;
      } else if (now - this.armedAt > timeout.controlTimeoutMs) {
        this.fail("sign_control_timeout");
      }
      return;
    }
    if (this.polls >= timeout.smsMaxPolls) this.fail("sms_timeout");
  }
}

// In-memory renderer push inbox. One desktop automation account at a time,
// matching the single active signing window enforced by the brokers.
export class ContractSmsInbox {
  private snapshot?: ContractSmsSnapshot;
  update(snapshot: ContractSmsSnapshot) {
    this.snapshot = snapshot;
  }
  latest(): ContractSmsSnapshot | undefined {
    return this.snapshot;
  }
}
