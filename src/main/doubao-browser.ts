import { setTimeout as delay } from "node:timers/promises";
import { recoverPlatformLogin } from "./platform-login-recovery";
import type { ElementHandle, Locator, Page } from "playwright-core";
import type { DoubaoLyricOptions } from "../shared/doubao-lyrics";
import { platformPageUrls } from "../shared/platform-directory";
import { navigatePlatformPage } from "./browser-navigation";
import { clickBrowserControl } from "./browser-control";
import { traceBrowserOperation } from "./browser-step-log";

export const doubaoOrigin = new URL(platformPageUrls.doubao_web).origin;
const composer = '[data-testid="chat_input_input"], [data-testid="chat_input"] [contenteditable="true"], textarea[placeholder*="发消息"]';
const guest = '[data-testid="to_login_button"], [data-testid="not_login_about_us"], [role="dialog"] input[autocomplete="one-time-code"]';
const account = '[data-testid="sidebar_footer_setting_entry"], [data-testid="avatar_menu_account_row"], [data-testid="conversation-list-v2-item"]';
const user = '[data-testid="send_message"], [data-message-role="user"], [data-message-author-role="user"], [data-role="user"]';
const assistant = '[data-testid="receive_message"], [data-message-role="assistant"], [data-message-author-role="assistant"], [data-role="assistant"]';
const content = '[data-testid="message_text_content"], [class*="flow-markdown-body"], [class*="markdown-body"]';
const thinking = '[data-testid="message_thinking"], [data-thinking-box], [class*="thinking-content"]';
const stop = '[data-testid="chat_input_local_break_button"], [data-testid="chat_input_stop_button"], button[aria-label*="停止生成"]';
const send = '[data-testid="chat_input_send_button"]';
const failure = '[data-testid="message-error-fallback"], [data-testid="message_uncompliant"]';
const finished = '[data-streaming="false"], [data-status="complete"], [data-status="completed"], [data-message-status="complete"], [data-testid="message_feedback_copy_button"], [data-testid="message_action_bar"]';
const history = user + "," + assistant + ',[data-message-id],[data-msg-id],[data-testid="message_text_content"]';
const guidance = '[data-testid="flow_chat_guidance_page"]';
const emptyChatSettleMs = 120;
const selectors = { user, assistant, content, thinking, stop, failure, finished, history, guidance };
export type DoubaoChat = { send(prompt: string, beforeSubmit?: () => Promise<void>): Promise<string> };
type Mode = DoubaoLyricOptions["mode"];
type Timings = { controlMs: number; replyMs: number; pollMs: number; settleMs: number };
type TranscriptSnapshot = { count: number; ids: string[]; emptyChat: boolean };

function official(page: Page) {
  if (page.isClosed() || !page.url().startsWith(doubaoOrigin + "/")) throw Error("DOUBAO_SESSION_UNKNOWN");
}

async function challenge(page: Page) {
  return page.getByRole("dialog").filter({ hasText: /安全验证|滑块验证|完成验证/u }).first().isVisible();
}

function clickDoubao(page: Page, control: Locator | ElementHandle, signal: AbortSignal, timeout: number) {
  const guard = async () => {
    signal.throwIfAborted();
    official(page);
    if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
  };
  const promotion = page.getByRole("dialog").filter({ visible: true })
    .filter({ has: page.getByText(/^下载电脑版\s*新用户领\s*30\s*天订阅权益$/u) })
    .filter({ has: page.getByRole("button", { name: "立即下载", exact: true }) });
  const close = promotion.getByRole("button", { name: "关闭", exact: true }).filter({ visible: true });
  let dismissed = false;
  return clickBrowserControl(page, control, { timeout, guard: async () => {
    await guard();
    if (dismissed || await promotion.count() !== 1 || await close.count() !== 1) return;
    dismissed = true;
    const closeTimeout = Math.min(timeout, 2000);
    await traceBrowserOperation("click", "doubao-dismiss-desktop-promotion", "promotion-close", closeTimeout,
      () => clickBrowserControl(page, close, { timeout: closeTimeout, guard }));
    await promotion.waitFor({ state: "hidden", timeout: closeTimeout });
  }, searchWithin: page.locator("main:visible") });
}

export async function doubaoLoginState(page: Page): Promise<"valid" | "expired" | "unknown"> {
  if (page.isClosed() || !page.url().startsWith(doubaoOrigin + "/")) return "unknown";
  if (await page.locator(guest).filter({ visible: true }).count() ||
      await page.getByRole("button", { name: /^(登录|立即登录|登录\/注册)$/u }).first().isVisible()) return "expired";
  if (!await page.locator(composer).filter({ visible: true }).count() || await challenge(page)) return "unknown";
  if (await page.locator(account).filter({ visible: true }).count()) return "valid";
  // A fresh signed-in account may have no conversations. Only consult this account's official cookie jar.
  const signedIn = (await page.context().cookies(doubaoOrigin)).some(cookie => /^(sessionid|sessionid_ss)$/u.test(cookie.name));
  return signedIn ? "valid" : "unknown";
}

async function selectMode(page: Page, mode: Mode, signal: AbortSignal, timeout: number) {
  const label = mode === "expert" ? "专家" : "快速";
  const name = new RegExp("^" + label + "(?:模式)?$");
  const tool = page.getByTestId("chat_input_action_mode");
  const model = page.getByTestId("chat_input_action_model");
  const inlineMode = page.locator('[data-testid="chat_input"] button,[data-testid="chat_input"] [role="button"]')
    .filter({ hasText: /^(快速|专家)(模式)?$/u });
  const current = model.or(inlineMode).filter({ visible: true }).first();
  let nested = false;
  try {
    official(page);
    signal.throwIfAborted();
    if (!await current.isVisible()) { await traceBrowserOperation("click", "doubao-open-mode", "mode-selector", timeout,
      () => clickDoubao(page, tool, signal, timeout)); nested = true; }
    await traceBrowserOperation("wait", "doubao-mode-ready", "mode-value", timeout, () => current.waitFor({ timeout }));
    if (!name.test((await current.innerText()).trim())) {
      await traceBrowserOperation("click", "doubao-open-mode-options", "mode-value", timeout,
        () => clickDoubao(page, current, signal, timeout));
      const option = page.locator('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"]').filter({ visible: true });
      const titled = option.filter({ has: page.locator('[title="' + label + '"]') });
      const accessible = titled.or(option.filter({ hasText: name })).first();
      if (await accessible.count()) await traceBrowserOperation("click", "doubao-select-mode", "mode-option", timeout,
        () => clickDoubao(page, accessible, signal, timeout));
      else {
        // Doubao's model popover is not consistently exposed with menu/listbox roles.
        // The current value differs here, so the last visible exact label is its menu option.
        const visibleLabels = page.getByText(label, { exact: true }).filter({ visible: true });
        await traceBrowserOperation("click", "doubao-select-mode", "mode-option", timeout,
          () => clickDoubao(page, visibleLabels.last(), signal, timeout));
      }
      if (!await current.isVisible() && await tool.isVisible()) { await traceBrowserOperation("click", "doubao-reopen-mode", "mode-selector", timeout,
        () => clickDoubao(page, tool, signal, timeout)); nested = true; }
      await traceBrowserOperation("wait", "doubao-mode-selected", "mode-value", timeout,
        () => current.filter({ hasText: name }).waitFor({ timeout }));
    }
    if (nested) await traceBrowserOperation("click", "doubao-close-mode-options", "chat-composer", timeout,
      () => clickDoubao(page, page.locator(composer).filter({ visible: true }).first(), signal, timeout));
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
    throw Error("DOUBAO_MODE_UNAVAILABLE");
  }
}

// Read existing rows before submission, including hidden history the page may reveal afterward.
function inspectTurn({ prompt, s, before }: { prompt: string; s: typeof selectors; before?: TranscriptSnapshot }) {
  const visible = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const top = (elements: HTMLElement[]) => elements.filter(el => !elements.some(other => other !== el && other.contains(el)));
  const find = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const shown = (root: ParentNode, selector: string) => find(root, selector).filter(visible);
  const after = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && !a.contains(b);
  const normalize = (value: string) => value.replace(/\s+/gu, " ").trim();
  const rowId = (el: HTMLElement) => {
    const row = el.closest("[data-message-id],[data-msg-id],[data-item-key]");
    return row?.getAttribute("data-message-id") || row?.getAttribute("data-msg-id") || row?.getAttribute("data-item-key") || "";
  };
  const textWithBreaks = (el: HTMLElement, remove?: string) => {
    const copy = el.cloneNode(true) as HTMLElement;
    if (remove) copy.querySelectorAll(remove).forEach(node => node.remove());
    copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    copy.querySelectorAll("p,div,li,pre").forEach(node => node.append("\n"));
    return copy.textContent ?? "";
  };
  const textOfUser = (el: HTMLElement) => {
    const body = el.querySelector<HTMLElement>(s.content) ?? el;
    return visible(body) ? body.innerText : textWithBreaks(body);
  };
  const insideMessage = s.user + "," + s.assistant + "," + s.thinking;
  const bareContent = find(document, s.content).filter(el => !el.closest(insideMessage));
  const candidates = top(find(document, s.user + "," + s.content)
    .filter(el => el.matches(s.user) || !el.closest(insideMessage)));
  const expected = normalize(prompt);
  const echoes = candidates.filter(el => normalize(textOfUser(el)) === expected);
  const existing = find(document, s.history);
  const snapshot: TranscriptSnapshot = {
    count: echoes.length, ids: [...new Set([...existing, ...bareContent].map(rowId).filter(Boolean))],
    emptyChat: existing.length === 0 && shown(document, s.guidance).length > 0,
  };
  const echo = echoes.filter(visible).at(-1);
  const busy = shown(document, s.stop).length > 0;
  const empty = { snapshot, busy, matched: false, complete: false, interrupted: false, text: "" };
  if (!before || !echo) return empty;
  const id = rowId(echo);
  if (id ? before.ids.includes(id) : echoes.length <= before.count) return empty;
  if (shown(document, s.user).some(el => after(echo, el))) return { ...empty, interrupted: true };
  if (shown(document, s.failure).some(el => after(echo, el))) return { ...empty, interrupted: true };
  const assistantRows = top(shown(document, s.assistant)).filter(el => after(echo, el));
  const roots = (assistantRows.length ? assistantRows : top(bareContent.filter(visible)).filter(el => after(echo, el)))
    .filter(el => !before.ids.includes(rowId(el)));
  if (!roots.length) return { ...empty, matched: true };
  const textParts: string[] = [];
  for (const row of roots) {
    const blocks = top(shown(row, s.content).filter(el => !el.closest(s.thinking)));
    if (row.matches(s.content)) blocks.unshift(row);
    if (!blocks.length && !row.querySelector(s.thinking)) blocks.push(row);
    for (const block of blocks) {
      const code = shown(block, "pre code");
      if (code.length === 1) { textParts.push(code[0].textContent ?? ""); continue; }
      const controls = s.thinking + ",button,[role=button],[data-testid=message_action_bar]";
      textParts.push(block.querySelector(controls) ? textWithBreaks(block, controls) : block.innerText);
    }
  }
  const pending = '[data-streaming="true"],[aria-busy="true"],[data-testid="message_loading"]';
  const streaming = roots.some(el => el.closest(pending) || shown(el, pending).length > 0);
  const terminal = roots.some(el => {
    // Some releases mount the message action bar beside the Markdown body, initially hidden.
    const row = el.closest("[data-message-id],[data-msg-id]") ?? el;
    return el.matches(s.finished) || row.matches(s.finished) || shown(row, s.finished).length > 0;
  });
  return { snapshot, busy: busy || streaming, matched: true, complete: terminal,
    interrupted: false, text: textParts.filter(Boolean).join("\n") };
}

async function sendTurn(page: Page, mode: Mode, prompt: string, signal: AbortSignal, timing: Timings, firstTurn: boolean, beforeSubmit?: () => Promise<void>) {
  official(page);
  signal.throwIfAborted();
  if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
  const auth = await doubaoLoginState(page);
  if (auth !== "valid") throw Error(auth === "expired" ? "DOUBAO_LOGIN_REQUIRED" : "DOUBAO_SESSION_UNKNOWN");
  if (await page.locator(stop).filter({ visible: true }).count()) throw Error("DOUBAO_REPLY_INTERRUPTED");
  if (firstTurn && (!await page.locator(guidance).isVisible() || await page.locator(history).count()))
    throw Error("DOUBAO_REPLY_INTERRUPTED");
  // Use handles for these two actions: a navigation must detach the target rather than retarget a different document.
  const input = await page.locator(composer).filter({ visible: true }).first().elementHandle({ timeout: timing.controlMs });
  try {
    official(page);
    signal.throwIfAborted();
    await traceBrowserOperation("fill", "doubao-fill-prompt", "chat-composer", timing.controlMs,
      () => input.fill(prompt, { timeout: timing.controlMs }));
    const typed = await input.evaluate(el => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement
      ? el.value : el instanceof HTMLElement ? el.innerText : "");
    if (typed.replace(/\r\n?/gu, "\n") !== prompt.replace(/\r\n?/gu, "\n")) throw Error("DOUBAO_PROMPT_INCOMPLETE");
  } finally { await input.dispose().catch(() => undefined); }
  await selectMode(page, mode, signal, timing.controlMs);
  official(page);
  signal.throwIfAborted();
  const confirmed = await page.locator(composer).filter({ visible: true }).first().evaluate(el =>
    el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : el instanceof HTMLElement ? el.innerText : "");
  if (confirmed.replace(/\r\n?/gu, "\n") !== prompt.replace(/\r\n?/gu, "\n")) throw Error("DOUBAO_PROMPT_INCOMPLETE");
  const submit = await page.locator(send).or(page.getByRole("button", { name: /^发送$/u })).filter({ visible: true }).first()
    .elementHandle({ timeout: timing.controlMs });
  let before: TranscriptSnapshot;
  try {
    signal.throwIfAborted();
    official(page);
    before = (await page.evaluate(inspectTurn, { prompt, s: selectors })).snapshot;
    if (firstTurn && !before.emptyChat) throw Error("DOUBAO_REPLY_INTERRUPTED");
    await beforeSubmit?.();
    signal.throwIfAborted();
    official(page);
    await traceBrowserOperation("click", "doubao-send-prompt", "send-button", timing.controlMs,
      () => clickDoubao(page, submit, signal, timing.controlMs));
  } finally { await submit.dispose().catch(() => undefined); }
  return traceBrowserOperation("wait", "doubao-wait-reply", "assistant-message", timing.replyMs, async () => {
  let previous = "", stableSince = 0, observedGeneration = false;
  let conversation: string | undefined;
  const deadline = Date.now() + timing.replyMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    official(page);
    if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
    if (await page.locator(guest).filter({ visible: true }).count()) {
      if (!conversation) throw Error("DOUBAO_LOGIN_REQUIRED");
      await recoverPlatformLogin(page, { code: "DOUBAO_LOGIN_REQUIRED", guard: () => signal.throwIfAborted(),
        returnUrl: conversation, authenticated: async candidate => await doubaoLoginState(candidate) === "valid" });
    }
    const reply = await page.evaluate(inspectTurn, { prompt, s: selectors, before });
    if (reply.interrupted) throw Error("DOUBAO_REPLY_INTERRUPTED");
    if (reply.matched && reply.busy) observedGeneration = true;
    if (reply.matched && /^\/chat\/[^/]+\/?$/u.test(new URL(page.url()).pathname)) conversation = page.url();
    const finished = !reply.busy && (reply.complete || observedGeneration && await page.locator(send).first().isVisible());
    if (finished && reply.text.trim()) {
      if (previous !== reply.text) { previous = reply.text; stableSince = Date.now(); }
      else if (Date.now() - stableSince >= timing.settleMs) return reply.text;
    } else { previous = ""; stableSince = 0; }
    await delay(timing.pollMs, undefined, { signal });
  }
  throw Error("DOUBAO_REPLY_TIMEOUT");
  });
}

export async function prepareDoubaoChat(page: Page, mode: Mode, signal: AbortSignal, options: Partial<Timings> = {}): Promise<DoubaoChat> {
  const timing = { controlMs: 10_000, replyMs: (mode === "expert" ? 10 : 5) * 60_000, pollMs: 250, settleMs: 450, ...options };
  signal.throwIfAborted();
  await navigatePlatformPage(page, platformPageUrls.doubao_web, 30_000, { platform: "ACCOUNT", origin: doubaoOrigin, guard: () => signal.throwIfAborted() });
  const deadline = Date.now() + timing.controlMs;
  while (true) {
    official(page);
    signal.throwIfAborted();
    if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
    const auth = await doubaoLoginState(page);
    if (auth === "valid") break;
    if (auth === "expired") {
      await recoverPlatformLogin(page, { code: "DOUBAO_LOGIN_REQUIRED", guard: () => signal.throwIfAborted(),
        returnUrl: platformPageUrls.doubao_web, authenticated: async candidate => await doubaoLoginState(candidate) === "valid" });
      break;
    }
    if (Date.now() >= deadline) throw Error("DOUBAO_SESSION_UNKNOWN");
    await delay(timing.pollMs, undefined, { signal });
  }
  const guide = page.locator(guidance);
  try {
    // Always start from a dedicated, empty conversation, even if the landing page
    // happened to show an already-empty chat.
    await traceBrowserOperation("click", "doubao-new-chat", "create-conversation-button", timing.controlMs,
      () => clickDoubao(page, page.getByTestId("create_conversation_button"), signal, timing.controlMs));
    await traceBrowserOperation("wait", "doubao-chat-ready", "chat-guidance", timing.controlMs,
      () => guide.waitFor({ state: "visible", timeout: timing.controlMs }));
    await traceBrowserOperation("wait", "doubao-clear-history", "chat-history", timing.controlMs, async () => {
      const deadline = performance.now() + timing.controlMs;
      let emptySince: number | undefined;
      do {
        signal.throwIfAborted();
        official(page);
        if (await guide.isVisible() && await page.locator(history).count() === 0) {
          emptySince ??= performance.now();
          if (performance.now() - emptySince >= emptyChatSettleMs) return;
        } else emptySince = undefined;
        await delay(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())), undefined, { signal });
      } while (performance.now() < deadline);
      throw Error("DOUBAO_REPLY_INTERRUPTED");
    });
  } catch {
    signal.throwIfAborted();
    throw Error("DOUBAO_REPLY_INTERRUPTED");
  }
  let firstTurn = true;
  return { send: async (prompt, beforeSubmit) => {
    const reply = await sendTurn(page, mode, prompt, signal, timing, firstTurn, beforeSubmit);
    firstTurn = false;
    return reply;
  } };
}
