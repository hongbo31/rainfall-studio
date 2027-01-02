import type { ElementHandle, Locator, Page } from "playwright-core";
import { puleOrigin, type PuleSessionState } from "../shared/pule-browser";

const signInLabel = /^登录\s*[·•]\s*更多$/u;
const signedInLabel = /^.+\s*[·•]\s*更多$/u;
const accountControl = (page: Page) =>
  page.locator('aside button[aria-haspopup="dialog"][aria-label$="更多"]').filter({ visible: true });
const exitPromptRefreshAttempts = new WeakSet<Page>();

export const puleSignInControl = (page: Page) =>
  accountControl(page).and(page.getByRole("button", { name: signInLabel }));

export const puleSignInDialog = (page: Page) => page.getByRole("dialog").filter({
  has: page.getByRole("heading", { name: "继续你的音乐创作", exact: true }),
  visible: true,
});

/** Wait for the official page load event and a rendered document before automation inspects it. */
export async function waitForPulePageLoad(page: Page, guard: () => void | Promise<void> = () => undefined,
  timeout = 60_000) {
  await guard();
  if (page.isClosed()) throw Error("PULE_WINDOW_CLOSED");
  const deadline = Date.now() + timeout;
  try {
    await page.waitForLoadState("load", { timeout });
    await page.waitForFunction(() => document.readyState === "complete" &&
      !!document.body?.firstElementChild && !!document.body.textContent?.trim(), undefined,
    { timeout: Math.max(1, deadline - Date.now()) });
  } catch (error) {
    await guard();
    if (page.isClosed()) throw Error("PULE_WINDOW_CLOSED");
    if (error instanceof Error && error.name === "TimeoutError")
      throw Error("PULE_PAGE_LOAD_TIMEOUT", { cause: error });
    throw error;
  }
  await guard();
}

/** Refresh once when the known login-points exit prompt blocks session validation. */
export async function refreshPulePageForExitPrompt(page: Page, guard: () => void | Promise<void>, timeout = 60_000,
  trace?: (event: { event: "popup_scan"; outcome: "started" | "passed" | "retry" | "failed";
    code: string; popupKind: "leave_prompt" }) => void | Promise<void>) {
  if (page.isClosed() || new URL(page.url()).origin !== puleOrigin || exitPromptRefreshAttempts.has(page)) return false;
  const textMarker = page.getByText(/你真的要离开吗/u).filter({ visible: true });
  const imageMarker = page.locator('img[alt="新用户登录即送积分"]').filter({ visible: true });
  if (!await textMarker.count() && !await imageMarker.count()) return false;

  exitPromptRefreshAttempts.add(page);
  await guard();
  await trace?.({ event: "popup_scan", outcome: "started", code: "PULE_EXIT_PROMPT_REFRESH_STARTED",
    popupKind: "leave_prompt" });
  try {
    await page.reload({ waitUntil: "load", timeout });
    await waitForPulePageLoad(page, guard, timeout);
    const shellReady = await page.waitForFunction(expectedOrigin => location.origin !== expectedOrigin ||
      /^\/(?:login|auth|signin)(?:\/|$)/u.test(location.pathname) ||
      [...document.querySelectorAll('aside button[aria-haspopup="dialog"][aria-label$="更多"]')]
        .some(button => /^.+\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "") ||
          /^登录\s*[·•]\s*更多$/u.test(button.getAttribute("aria-label") ?? "")),
    puleOrigin, { timeout: Math.min(timeout, 12_000) }).then(() => true, () => false);
    if (!shellReady) throw Error("PULE_SESSION_UNVERIFIED");
  } catch (error) {
    await trace?.({ event: "popup_scan", outcome: "failed", code: "PULE_EXIT_PROMPT_REFRESH_FAILED",
      popupKind: "leave_prompt" });
    if (error instanceof Error && error.message === "PULE_PAGE_LOAD_TIMEOUT") throw error;
    throw Error("PULE_EXIT_PROMPT_REFRESH_FAILED", { cause: error });
  }
  const stillVisible = await textMarker.count() > 0 || await imageMarker.count() > 0;
  await trace?.({ event: "popup_scan", outcome: stillVisible ? "retry" : "passed",
    code: stillVisible ? "PULE_EXIT_PROMPT_STILL_VISIBLE" : "PULE_EXIT_PROMPT_REFRESHED",
    popupKind: "leave_prompt" });
  return true;
}

/** Close passive, dismissible overlays before reading the account state. */
export async function dismissPuleStartupPopups(page: Page, guard: () => void | Promise<void>, timeout = 15_000,
  closeSignInDialog = false,
  trace?: (event: { event: "popup_scan" | "popup_closed";
    outcome: "started" | "passed" | "not_found" | "retry" | "failed" | "skipped"; matchCount?: number;
    interaction?: "pointer" | "dom_click"; code?: string;
    popupKind?: "sign_in" | "leave_prompt" | "announcement" | "generic";
    popupVisibility?: "visible" | "display_none" | "visibility_hidden" | "transparent" | "zero_size" | "inert";
    popupAriaHidden?: boolean; popupPointerEvents?: "auto" | "none" | "other";
    bodyPointerEvents?: "auto" | "none" | "other"; popupZIndex?: number; popupCloseCount?: number;
    popupHitTarget?: "close_button" | "same_dialog" | "other_dialog" | "backdrop" | "other" | "none";
    popupAttempt?: number }) => void | Promise<void>) {
  const visible = (locator: Locator) => locator.filter({ visible: true });
  // Include common non-ARIA modal wrappers and the site's activity carousel,
  // whose dismiss control is inside an ordinary section rather than a dialog.
  // Every non-dialog target below is still restricted to this exact section.
  const dialogs = page.locator([
    '[role="dialog"]', '[role="alertdialog"]', 'dialog[open]', '[aria-modal="true"]',
    'section[aria-label="创作指南与活动"]',
    '[class~="modal"]', '[class*="-modal"]', '[class*="modal-"]',
    '[class~="dialog"]', '[class*="-dialog"]', '[class*="dialog-"]',
    '[class~="popup"]', '[class*="-popup"]', '[class*="popup-"]',
    '[class~="overlay"]', '[class*="-overlay"]', '[class*="overlay-"]',
    '.ant-modal-wrap', '.ant-modal', '.el-overlay', '.el-dialog',
  ].join(','));
  const closeName = /^(?:close|dismiss|关闭|知道了|×|✕|x)$/iu;
  const deferName = /^(?:稍后|暂不|以后再说|下次再说|not now|later)$/iu;
  // getByRole deliberately omits controls in aria-hidden Radix layers. Keep a
  // DOM locator so visually rendered, known promotional dialogs can be closed
  // after Radix marks them aria-hidden; display-hidden and inert layers stay out.
  const popupCloseButton = async (scope: Page | Locator = page) => {
    const explicitClose = visible(
      scope.locator('button[aria-label="关闭"],button[title="关闭"],button[aria-label="Close"],button[title="Close"],button[aria-label="Dismiss"]')
        .or(scope.locator("button").filter({ hasText: closeName })),
    );
    // Prefer a real close control. “稍后” is also present on announcement
    // dialogs that already have an X button, so treating both as close controls
    // made the safe unique-button check reject the whole announcement.
    if (await explicitClose.count() > 0) return explicitClose;
    return visible(scope.locator("button").filter({ hasText: deferName }));
  };
  const preparePointerClose = async (button: ElementHandle, allowAriaHidden = false) => button.evaluate((element, allowAriaHidden) => {
    if (!(element instanceof HTMLButtonElement) || !element.isConnected || element.disabled ||
      element.getAttribute("aria-disabled") === "true") return null;
    const label = (element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent ?? "").trim();
    if (!/^(?:close|dismiss|关闭|知道了|×|✕|x|稍后|暂不|以后再说|下次再说|not now|later)$/iu.test(label)) return null;
    let current: Element | null = element;
    while (current) {
      const style = getComputedStyle(current);
      if ((!allowAriaHidden && current.matches('[aria-hidden="true"]')) || current.matches("[inert]") ||
        style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return null;
      current = current.parentElement;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const oldValue = element.style.getPropertyValue("pointer-events");
    const oldPriority = element.style.getPropertyPriority("pointer-events");
    // Radix can leave a visible lower dialog with pointer-events:none while it
    // is aria-hidden. Temporarily enable only its explicit close button; never
    // unlock body or a backdrop, which could route the click to an unsafe CTA.
    element.style.setProperty("pointer-events", "auto", "important");
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit !== element && !element.contains(hit)) {
      if (oldValue) element.style.setProperty("pointer-events", oldValue, oldPriority);
      else element.style.removeProperty("pointer-events");
      return null;
    }
    return { x, y, oldValue, oldPriority };
  }, allowAriaHidden).catch(() => null);
  const restorePointerClose = async (button: ElementHandle, previous: { oldValue: string; oldPriority: string }) =>
    button.evaluate((element, saved) => {
      if (!(element instanceof HTMLElement) || !element.isConnected) return;
      if (saved.oldValue) element.style.setProperty("pointer-events", saved.oldValue, saved.oldPriority);
      else element.style.removeProperty("pointer-events");
    }, previous).catch(() => undefined);
  const dispatchPopupCloseByDom = async (button: ElementHandle, allowAriaHidden = false) => button.evaluate((element, allowAriaHidden) => {
    if (!(element instanceof HTMLButtonElement) || !element.isConnected || element.disabled ||
      element.getAttribute("aria-disabled") === "true") return false;
    const label = (element.getAttribute("aria-label") ?? element.getAttribute("title") ?? element.textContent ?? "").trim();
    if (!/^(?:close|dismiss|关闭|知道了|×|✕|x|稍后|暂不|以后再说|下次再说|not now|later)$/iu.test(label)) return false;
    let current: Element | null = element;
    while (current) {
      const style = getComputedStyle(current);
      if ((!allowAriaHidden && current.matches('[aria-hidden="true"]')) || current.matches("[inert]") ||
        style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      current = current.parentElement;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= innerWidth || rect.top >= innerHeight) return false;
    // Click only the already-validated close/defer button. This bypasses an
    // unrelated hit-test overlay without changing the backdrop or page-wide lock.
    element.click();
    return true;
  }, allowAriaHidden).catch(() => false);
  const protectedContent = /(?:用户协议|隐私政策|服务条款|授权|同意|确认支付|立即支付|购买|续费|开通会员|生成歌曲|提交生成|发布歌曲|删除作品|永久删除|退出登录|下载\s*WAV|下载文件|音频处理失败|重试|sign\s*in|log\s*in|terms|privacy|payment|purchase|subscribe|publish|delete)/iu;
  const knownPopup = (dialog: Locator) => dialog.filter({
    has: page.getByText(/(?:HappyWan 上线|谱乐\s*AI\s*上线\s*Nano Banana 3|你真的要离开吗|登录领取积分|新用户登录即送积分|氛围 MV 大升级)/u),
  });
  const holidayPopup = (dialog: Locator) => dialog
    .and(page.locator('[role="dialog"], dialog[open], [aria-modal="true"]'))
    .filter({ has: page.getByText(/^(?:圣诞邀请函|圣诞音乐盲盒)$/u, { exact: true }) })
    .filter({ has: page.getByText(/^(?:看看怎么玩|活动规则)$/u) })
    .filter({ has: page.getByText("去创作", { exact: true }) });
  // On /create the invitation label shares its element with the event dates.
  const createInvite = (dialog: Locator) => dialog
    .and(page.locator('[role="dialog"]'))
    .filter({ has: page.locator("header").filter({ hasText: /^圣诞邀请函/u })
      .filter({ has: page.locator("h2").and(page.getByText("写首歌，拆个盲盒", { exact: true })) }) })
    .filter({ has: page.getByText("看看怎么玩", { exact: true }) })
    .filter({ has: page.getByText("继续创作", { exact: true }) })
    .filter({ hasNotText: protectedContent })
    .filter({ hasNotText: /(?:登录|签约|支付|充值|下载|提交|发布)/u })
    .filter({ hasNot: page.locator('input, textarea, select, [contenteditable="true"], [role="checkbox"]') });
  const isActivityCarousel = (dialog: Locator) => dialog.evaluateAll(elements =>
    elements.some(element => element.matches('section[aria-label="创作指南与活动"]')));
  const isKnownPopup = async (dialog: Locator) =>
    await isActivityCarousel(dialog) || await knownPopup(dialog).count() > 0 || await holidayPopup(dialog).count() > 0 ||
    await createInvite(dialog).count() > 0 ||
    await dialog.locator('img[alt="新用户登录即送积分"]').count() > 0;
  type PopupKind = "sign_in" | "leave_prompt" | "announcement" | "generic";
  type PopupVisibility = "visible" | "display_none" | "visibility_hidden" | "transparent" | "zero_size" | "inert";
  type PopupPointerMode = "auto" | "none" | "other";
  // A dialog may auto-dismiss between enumeration and inspection. Read only present elements.
  const popupState = (dialog: Locator) => dialog.evaluateAll(([element]) => {
    if (!element) return;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const hiddenBy = element.closest('[aria-hidden="true"]');
    const inert = !!element.closest("[inert]");
    const visibility: PopupVisibility = style.display === "none" ? "display_none" :
      style.visibility === "hidden" ? "visibility_hidden" : Number(style.opacity) === 0 ? "transparent" :
      rect.width === 0 || rect.height === 0 ? "zero_size" : inert ? "inert" : "visible";
    const content = `${element.textContent ?? ""} ${element.querySelector('img[alt]')?.getAttribute("alt") ?? ""}`;
    const activityCarousel = element.matches('section[aria-label="创作指南与活动"]');
    const kind: PopupKind = /继续你的音乐创作/u.test(content) ? "sign_in" :
      /(?:登录领取积分|新用户登录即送积分|你真的要离开吗)/u.test(content) ? "leave_prompt" :
      activityCarousel || /(?:HappyWan|Nano Banana|氛围 MV 大升级|圣诞邀请函|圣诞音乐盲盒)/iu.test(content) ? "announcement" : "generic";
    const zIndex = Number.parseInt(style.zIndex, 10);
    const pointerMode = (value: string): PopupPointerMode => value === "none" ? "none" : value === "auto" ? "auto" : "other";
    return { kind, visibility, ariaHidden: !!hiddenBy, pointerEvents: pointerMode(style.pointerEvents),
      bodyPointerEvents: pointerMode(getComputedStyle(document.body).pointerEvents),
      zIndex: Math.max(-100_000, Math.min(1_000_000, Number.isFinite(zIndex) ? zIndex : 0)) };
  });
  const knownPopupAncestors = async () => {
    const indexes = await page.locator("body").evaluate(body => {
      const all = [...document.querySelectorAll("body *")];
      const found = new Set<number>();
      const knownText = /(?:HappyWan 上线|谱乐\s*AI\s*上线\s*Nano Banana 3|你真的要离开吗|登录领取积分|新用户登录即送积分|氛围 MV 大升级)/u;
      const nodes = all.filter(node => node.matches('img[alt="新用户登录即送积分"]') ||
        node.childElementCount === 0 && knownText.test(node.textContent ?? ""));
      for (const node of nodes) {
        let current: Element | null = node;
        while (current && current !== document.body) {
          const style = getComputedStyle(current);
          const rect = current.getBoundingClientRect();
          const zIndex = Number.parseInt(style.zIndex, 10);
          const overlayClass = /(?:^|[\s_-])(?:overlay|backdrop|mask)(?:$|[\s_-])/iu.test(
            typeof current.className === "string" ? current.className : "");
          const fullScreen = rect.width >= innerWidth * 0.6 && rect.height >= innerHeight * 0.6;
          const positioned = (style.position === "fixed" || style.position === "absolute") &&
            (Number.isFinite(zIndex) && zIndex >= 10 || overlayClass || fullScreen);
          if (positioned) {
            const index = all.indexOf(current);
            if (index >= 0 && !current.matches('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]'))
              found.add(index);
            break;
          }
          current = current.parentElement;
        }
      }
      return [...found];
    });
    return indexes.map(index => page.locator("body *").nth(index));
  };
  const passivePopup = async (dialog: Locator) => {
    if (await dialog.locator('input, textarea, select, [contenteditable="true"], [role="textbox"]').count()) return false;
    const text = await dialog.evaluateAll(([element]) =>
      (element instanceof HTMLElement ? element.innerText : element?.textContent ?? "").trim());
    if (!text || protectedContent.test(text)) return false;
    const closeCount = await (await popupCloseButton(dialog)).count();
    if (closeCount !== 1) return false;
    // Only treat a dialog as a generic popup when it offers no affirmative or destructive action.
    const labels = await visible(dialog.locator("button")).evaluateAll(buttons => buttons.map(button =>
      (button.getAttribute("aria-label") ?? button.getAttribute("title") ?? button.textContent ?? "").trim()));
    return labels.every(label => !!label && !/(?:确认|确定|继续|接受|同意|登录|提交|生成|发布|删除|购买|支付|重试|再试|confirm|continue|accept|submit|generate|publish|delete|buy|pay|retry|try again)/iu.test(label));
  };
  const getActivePopups = async () => {
    type PopupCandidate = { popup: Locator; knownPopup: boolean; zIndex: number; hitOrder: number;
      popupKind: PopupKind; popupVisibility: PopupVisibility; popupAriaHidden: boolean;
      popupPointerEvents: PopupPointerMode; bodyPointerEvents: PopupPointerMode;
      popupCloseCount: number; popupHitTarget: "close_button" | "same_dialog" | "other_dialog" | "backdrop" | "other" | "none" };
    const active: PopupCandidate[] = [];
    const candidates = Array.from({ length: await dialogs.count() }, (_, index) => dialogs.nth(index));
    candidates.push(...await knownPopupAncestors());
    for (const dialog of candidates) {
      const state = await popupState(dialog);
      if (!state) continue;
      const candidateContainer = await dialog.evaluateAll(([element]) => {
        if (!element) return false;
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (element.matches('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"], section[aria-label="创作指南与活动"]')) return true;
        const className = typeof element.className === "string" ? element.className : "";
        const modalName = /(?:^|[\s_-])(?:modal|dialog|popup|overlay)(?:$|[\s_-])/iu.test(className);
        const knownPrompt = /(?:HappyWan 上线|谱乐\s*AI\s*上线\s*Nano Banana 3|你真的要离开吗|登录领取积分|新用户登录即送积分|氛围 MV 大升级)/u.test(element.textContent ?? "") ||
          !!element.querySelector('img[alt="新用户登录即送积分"]');
        if (!modalName && !knownPrompt) return false;
        const position = style.position;
        const zIndex = Number.parseInt(style.zIndex, 10);
        const fullScreen = rect.width >= innerWidth * 0.6 && rect.height >= innerHeight * 0.6;
        const viewportOverlay = position === "fixed" && rect.width >= innerWidth * 0.6 && rect.height >= innerHeight * 0.6;
        return viewportOverlay || ((position === "fixed" || position === "absolute") &&
          (Number.isFinite(zIndex) && zIndex >= 10 || fullScreen));
      });
      if (!candidateContainer) continue;
      const known = await isKnownPopup(dialog);
      const isLogin = closeSignInDialog && state.kind === "sign_in";
      const details = { popupKind: state.kind, popupVisibility: state.visibility,
        popupAriaHidden: state.ariaHidden, popupPointerEvents: state.pointerEvents,
        bodyPointerEvents: state.bodyPointerEvents, popupZIndex: state.zIndex } as const;
      if (state.visibility !== "visible") {
        if (known || isLogin) await trace?.({ event: "popup_scan", outcome: "skipped", matchCount: 0,
          code: "PULE_POPUP_NOT_VISIBLE", ...details });
        continue;
      }
      if (!isLogin && !known && !await passivePopup(dialog)) {
        if (state.kind !== "generic") await trace?.({ event: "popup_scan", outcome: "skipped", matchCount: 0,
          code: "PULE_POPUP_NOT_SAFE_TO_DISMISS", ...details });
        continue;
      }
      const close = await popupCloseButton(dialog);
      const closeCount = await close.count();
      if (closeCount !== 1) {
        await trace?.({ event: "popup_scan", outcome: "not_found", matchCount: closeCount,
          code: "PULE_POPUP_CLOSE_CONTROL_NOT_UNIQUE", popupCloseCount: closeCount, ...details });
        continue;
      }
      // Radix can leave a known promotional dialog visually rendered while marking
      // it aria-hidden. Also, its modal stack sets pointer-events:none on body. Neither
      // state blocks an explicit DOM click on that dialog's own safe close button.
      const stacking = await close.evaluateAll((elements, allowAriaHidden) => {
        const [element] = elements;
        if (elements.length !== 1 || !element) return;
        const rect = element.getBoundingClientRect();
        // The activity strip stays mounted below the editor after an invitation closes.
        // It is not a blocking layer until its close control enters the viewport.
        if (element.closest('section[aria-label="创作指南与活动"]') &&
            (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight)) return;
        const stack = document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const hitOrder = stack.findIndex(node => node === element || element.contains(node));
        const style = getComputedStyle(element);
        const value = Number.parseInt(getComputedStyle(element).zIndex, 10);
        let current: Element | null = element;
        let eligible = true;
        while (current) {
          const currentStyle = getComputedStyle(current);
          if ((!allowAriaHidden && current.matches('[aria-hidden="true"]')) || current.matches("[inert]") ||
            currentStyle.display === "none" || currentStyle.visibility === "hidden" || Number(currentStyle.opacity) === 0) {
            eligible = false;
            break;
          }
          current = current.parentElement;
        }
        const visible = eligible && style.display !== "none" && style.visibility !== "hidden" &&
          Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
        const blocker = stack[0];
        const blockerControl = blocker?.closest("button, a, input, textarea, select, [role=button]");
        const blockerDialog = blocker?.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]');
        const targetDialog = element.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]');
        const blockerStyle = blocker ? getComputedStyle(blocker) : undefined;
        const blockerRect = blocker?.getBoundingClientRect();
        const backdrop = !!blocker && (!!blockerStyle && (/(?:backdrop|overlay|mask)/iu.test(
          typeof blocker.className === "string" ? blocker.className : "") ||
          blockerStyle.position === "fixed" && !!blockerRect && blockerRect.width >= innerWidth * 0.6 &&
          blockerRect.height >= innerHeight * 0.6));
        const blockedByControl = !!blockerControl && blockerControl !== element && !element.contains(blockerControl);
        const blockedByAnotherDialog = !!blockerDialog && blockerDialog !== targetDialog;
        const hitTarget: "close_button" | "same_dialog" | "other_dialog" | "backdrop" | "other" | "none" = !blocker ? "none" : blocker === element || element.contains(blocker) ? "close_button" :
          blockerDialog === targetDialog ? "same_dialog" : blockerDialog ? "other_dialog" : backdrop ? "backdrop" : "other";
        // Known, visually exposed promotional dialogs may be aria-hidden when
        // Radix has stacked another portal over them. Their actual z-index and
        // rendered visibility determine order; body pointer-events locks are not
        // evidence that a DOM click cannot be dispatched.
        const canClickThrough = visible && (allowAriaHidden || !blockedByControl && !blockedByAnotherDialog);
        return { zIndex: Number.isFinite(value) ? value : 0,
          hitOrder: !visible ? Number.MAX_SAFE_INTEGER : hitOrder === 0 ? 0 : canClickThrough ? 1 : Number.MAX_SAFE_INTEGER,
          hitTarget };
      }, known);
      if (!stacking) continue;
      const popupDetails = { ...details, popupCloseCount: closeCount, popupHitTarget: stacking.hitTarget };
      if (stacking.hitOrder === Number.MAX_SAFE_INTEGER) {
        await trace?.({ event: "popup_scan", outcome: "skipped", matchCount: 1,
          code: "PULE_POPUP_BLOCKED_BY_HIT_TEST", ...popupDetails });
        continue;
      }
      const candidate = { popup: dialog, knownPopup: known, zIndex: Math.max(stacking.zIndex, state.zIndex),
        hitOrder: stacking.hitOrder, ...popupDetails } as const;
      active.push(candidate);
      await trace?.({ event: "popup_scan", outcome: "passed", matchCount: 1,
        code: "PULE_POPUP_CANDIDATE_READY", ...popupDetails });
    }
    return active;
  };
  let dismissed = false;
  let emptyScans = 0;
  let blockedScans = 0;
  scan: for (let attempt = 0; attempt < 20; attempt++) {
    const active = await getActivePopups();
    if (!active.length) {
      if (emptyScans++ === 0) {
        await trace?.({ event: "popup_scan", outcome: "not_found", matchCount: 0,
          code: "PULE_POPUP_NO_ACTIONABLE_LAYER" });
        await page.waitForTimeout(300);
        continue;
      }
      return dismissed;
    }
    emptyScans = 0;
    // Radix can render the exit prompt above the announcement while leaving
    // the announcement as the only pointer-active dialog. Close the button
    // actually exposed to hit testing first, then rescan the newly active layer.
    active.sort((a, b) => a.hitOrder - b.hitOrder || b.zIndex - a.zIndex);
    const selected = active[0]!;
    const popup = selected.popup;
    const popupDetails = { popupKind: selected.popupKind, popupVisibility: selected.popupVisibility,
      popupAriaHidden: selected.popupAriaHidden, popupPointerEvents: selected.popupPointerEvents,
      bodyPointerEvents: selected.bodyPointerEvents, popupZIndex: selected.zIndex,
      popupCloseCount: selected.popupCloseCount, popupHitTarget: selected.popupHitTarget } as const;
    await guard();
    const close = await popupCloseButton(popup);
    // Take a stable reference without waiting for a disappearing control to reappear.
    const controls = await close.elementHandles();
    if (!controls.length) continue;
    if (controls.length !== 1) {
      await Promise.all(controls.map(control => control.dispose()));
      await trace?.({ event: "popup_closed", outcome: "failed", matchCount: controls.length,
        code: "PULE_POPUP_CLOSE_CONTROL_CHANGED", ...popupDetails, popupCloseCount: controls.length });
      throw Error("PULE_POPUP_CLOSE_UNAVAILABLE");
    }
    const [closeHandle] = controls;
    let clicked = false;
    let dismissedPopup = false;
    let interaction: "pointer" | "dom_click" = "pointer";
    for (let clickAttempt = 0; clickAttempt < 3; clickAttempt++) {
      await guard();
      let alreadyHidden: boolean;
      try {
        alreadyHidden = await closeHandle.evaluate((element, allowAriaHidden) => {
          if (!(element instanceof HTMLButtonElement) || !element.isConnected) return true;
          let current: Element | null = element;
          while (current) {
            const style = getComputedStyle(current);
            if ((!allowAriaHidden && current.matches('[aria-hidden="true"]')) || current.matches("[inert]") ||
              style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return true;
            current = current.parentElement;
          }
          const rect = element.getBoundingClientRect();
          return rect.width === 0 || rect.height === 0;
        }, selected.knownPopup);
      } catch {
        await trace?.({ event: "popup_closed", outcome: "failed", matchCount: 1,
          code: "PULE_POPUP_STATE_READ_FAILED", popupAttempt: clickAttempt + 1, ...popupDetails });
        throw Error("PULE_POPUP_STATE_READ_FAILED");
      }
      if (alreadyHidden) {
        dismissedPopup = true;
        await trace?.({ event: "popup_closed", outcome: "passed", matchCount: 0,
          code: "PULE_POPUP_ALREADY_HIDDEN", popupAttempt: clickAttempt + 1, ...popupDetails });
        break;
      }
      await trace?.({ event: "popup_closed", outcome: "started", matchCount: 1,
        interaction, code: "PULE_POPUP_PAGE_ACTIVATION_STARTED", popupAttempt: clickAttempt + 1, ...popupDetails });
      try {
        await page.bringToFront();
      } catch (error) {
        await trace?.({ event: "popup_closed", outcome: "failed", matchCount: 1,
          interaction, code: "PULE_POPUP_PAGE_ACTIVATION_FAILED", popupAttempt: clickAttempt + 1, ...popupDetails });
        throw Error("PULE_POPUP_PAGE_ACTIVATION_FAILED", { cause: error });
      }
      await guard();
      // A retry can turn into a WAV download while we are activating the page.
      // Revalidate the current layer before touching its persistent close control.
      if (!selected.knownPopup && selected.popupKind === "generic" && !await passivePopup(popup)) {
        await closeHandle.dispose();
        continue scan;
      }
      const pointerTarget = await preparePointerClose(closeHandle, selected.knownPopup);
      if (!pointerTarget) {
        interaction = "dom_click";
        clicked = await dispatchPopupCloseByDom(closeHandle, selected.knownPopup);
        if (!clicked) {
          await closeHandle.dispose().catch(() => undefined);
          const retry = ++blockedScans < 3 && attempt < 19;
          await trace?.({ event: "popup_closed", outcome: retry ? "retry" : "failed", matchCount: 1,
            interaction, code: "PULE_POPUP_POINTER_TARGET_BLOCKED", popupAttempt: clickAttempt + 1, ...popupDetails });
          if (retry) {
            await page.waitForTimeout(250);
            continue scan;
          }
          throw Error("PULE_POPUP_POINTER_TARGET_BLOCKED");
        }
        await trace?.({ event: "popup_closed", outcome: "started", matchCount: 1,
          interaction, code: "PULE_POPUP_DOM_CLICK_DISPATCHED", popupAttempt: clickAttempt + 1, ...popupDetails });
      } else try {
        interaction = "pointer";
        await page.mouse.move(pointerTarget.x, pointerTarget.y);
        await page.mouse.click(pointerTarget.x, pointerTarget.y);
        clicked = true;
        await trace?.({ event: "popup_closed", outcome: "started", matchCount: 1,
          interaction, code: "PULE_POPUP_POINTER_CLICK_DISPATCHED", popupAttempt: clickAttempt + 1, ...popupDetails });
      } catch (error) {
        await restorePointerClose(closeHandle, pointerTarget);
        if (clickAttempt === 2) await trace?.({ event: "popup_closed", outcome: "failed", matchCount: 1,
          interaction, code: "PULE_POPUP_POINTER_CLICK_FAILED", popupAttempt: clickAttempt + 1, ...popupDetails });
        if (clickAttempt < 2) {
          await page.waitForTimeout(250);
          continue;
        }
        throw Error("PULE_POPUP_POINTER_CLICK_FAILED", { cause: error });
      }
      if (!clicked) {
        if (clickAttempt === 2) await trace?.({ event: "popup_closed", outcome: "failed", matchCount: 0,
          code: "PULE_POPUP_CLOSE_CLICK_FAILED", popupAttempt: clickAttempt + 1, ...popupDetails });
        if (clickAttempt < 2) {
          await page.waitForTimeout(250);
          continue;
        }
        break;
      }
      try {
        await closeHandle.waitForElementState("hidden", { timeout: Math.min(timeout, 2_500) });
        if (pointerTarget) await restorePointerClose(closeHandle, pointerTarget);
        dismissedPopup = true;
        await trace?.({ event: "popup_closed", outcome: "passed", matchCount: 1, interaction,
          code: "PULE_POPUP_DISMISSED", popupAttempt: clickAttempt + 1, ...popupDetails });
        break;
      } catch {
        if (pointerTarget) await restorePointerClose(closeHandle, pointerTarget);
        await trace?.({ event: "popup_closed", outcome: "retry", matchCount: 1, interaction,
          code: "PULE_POPUP_STILL_VISIBLE", popupAttempt: clickAttempt + 1, ...popupDetails });
        if (clickAttempt < 2) await page.waitForTimeout(250);
      }
    }
    await closeHandle.dispose().catch(() => {});
    if (!dismissedPopup) {
      if (!clicked) throw Error("PULE_POPUP_CLOSE_CLICK_FAILED");
      await trace?.({ event: "popup_closed", outcome: "failed", matchCount: 1, interaction,
        code: "PULE_POPUP_CLOSE_TIMEOUT", popupAttempt: 3, ...popupDetails });
      throw Error("PULE_POPUP_CLOSE_TIMEOUT");
    }
    blockedScans = 0;
    dismissed = true;
  }
  if ((await getActivePopups()).length) throw Error("PULE_POPUP_DISMISS_LIMIT");
  return dismissed;
}

export async function inspectPuleSession(page: Page): Promise<PuleSessionState> {
  if (page.isClosed()) return "closed";
  try {
    const url = new URL(page.url());
    if (url.origin !== puleOrigin) return "unverified";
    if (/^\/(?:login|auth|signin)(?:\/|$)/u.test(url.pathname)) return "login_required";

    // The official account control remains in the DOM behind other dialogs.
    const labels = await accountControl(page).evaluateAll(buttons =>
      buttons.map(button => button.getAttribute("aria-label") ?? ""));
    if (page.url() !== url.href) return "unverified";
    // Responsive layouts can expose more than one account control at once.
    // A single authenticated marker is sufficient even when duplicates exist.
    if (labels.some(label => signedInLabel.test(label) && !signInLabel.test(label))) return "signed_in";
    if (labels.length > 0 && labels.every(label => signInLabel.test(label))) return "login_required";
    return await puleSignInDialog(page).count() && page.url() === url.href ? "login_required" : "unverified";
  } catch {
    return page.isClosed() ? "closed" : "unverified";
  }
}
