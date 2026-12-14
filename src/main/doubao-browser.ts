import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";
import type { DoubaoLyricOptions } from "../shared/doubao-lyrics";
import { platformPageUrls } from "../shared/platform-directory";
import { navigatePlatformPage } from "./browser-navigation";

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
const transcript = '[data-testid="message-list"], #chat-route-main';
const selectors = { user, assistant, content, thinking, stop, failure, finished, history, guidance, transcript };
export type DoubaoChat = { send(prompt: string): Promise<string> };
type Mode = DoubaoLyricOptions["mode"];
type Timings = { controlMs: number; replyMs: number; pollMs: number; settleMs: number };
type TranscriptSnapshot = { count: number; ids: string[]; emptyChat: boolean };

function official(page: Page) {
  if (page.isClosed() || !page.url().startsWith(doubaoOrigin + "/")) throw Error("DOUBAO_SESSION_UNKNOWN");
}

async function challenge(page: Page) {
  return page.getByRole("dialog").filter({ hasText: /安全验证|滑块验证|完成验证/u }).first().isVisible();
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
  const composerMode = page.locator('[data-testid="chat_input"] button,[data-testid="chat_input"] [role="button"]')
    .filter({ hasText: /^(快速|专家)(模式)?$/u });
  const current = model.or(composerMode).filter({ visible: true }).first();
  let nested = false;
  try {
    official(page);
    signal.throwIfAborted();
    if (!await current.isVisible()) { await tool.click({ timeout }); nested = true; }
    await current.waitFor({ timeout });
    if (!name.test((await current.innerText()).trim())) {
      await current.click({ timeout });
      // The official menu item includes an explanatory subtitle and only the title identifies the mode.
      const option = page.locator('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"]').filter({ visible: true });
      const titled = option.filter({ has: page.locator('[title="' + label + '"]') });
      await titled.or(option.filter({ hasText: name })).first().click({ timeout });
      if (!await current.isVisible() && await tool.isVisible()) { await tool.click({ timeout }); nested = true; }
      await current.filter({ hasText: name }).waitFor({ timeout });
    }
    if (nested) await page.locator(composer).filter({ visible: true }).first().click({ timeout });
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
    throw Error("DOUBAO_MODE_UNAVAILABLE");
  }
}

// Read only the active virtualized transcript before submission. The sidebar keeps
// conversation history mounted, so a document-wide message query is not a turn baseline.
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
  // Doubao keeps the conversation sidebar and the active transcript in the same route.
  // Only inspect the virtualized message list when it exists; never treat cached sidebar
  // or hidden messages from another conversation as part of this turn.
  const chat = document.querySelector<HTMLElement>(s.transcript) ?? document;
  const insideMessage = s.user + "," + s.assistant + "," + s.thinking;
  const bareContent = find(chat, s.content).filter(el => !el.closest(insideMessage));
  const candidates = top(find(chat, s.user + "," + s.content)
    .filter(el => el.matches(s.user) || !el.closest(insideMessage)));
  const expected = normalize(prompt);
  const echoes = candidates.filter(el => visible(el) && normalize(textOfUser(el)) === expected);
  const existing = shown(chat, s.history);
  const snapshot: TranscriptSnapshot = {
    count: echoes.length, ids: [...new Set([...existing, ...bareContent.filter(visible)].map(rowId).filter(Boolean))],
    emptyChat: existing.length === 0 && shown(document, s.guidance).length > 0,
  };
  const echo = echoes.at(-1);
  const busy = shown(chat, s.stop).length > 0;
  const empty = { snapshot, busy, matched: false, complete: false, interrupted: false, text: "" };
  if (!before || !echo) return empty;
  const id = rowId(echo);
  if (id ? before.ids.includes(id) : echoes.length <= before.count) return empty;
  if (shown(chat, s.user).some(el => after(echo, el))) return { ...empty, interrupted: true };
  if (shown(chat, s.failure).some(el => after(echo, el))) return { ...empty, interrupted: true };
  const assistantRows = top(shown(chat, s.assistant)).filter(el => after(echo, el));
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

async function sendTurn(page: Page, mode: Mode, prompt: string, signal: AbortSignal, timing: Timings, firstTurn: boolean) {
  official(page);
  signal.throwIfAborted();
  if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
  const auth = await doubaoLoginState(page);
  if (auth !== "valid") throw Error(auth === "expired" ? "DOUBAO_LOGIN_REQUIRED" : "DOUBAO_SESSION_UNKNOWN");
  await selectMode(page, mode, signal, timing.controlMs);
  if (await page.locator(stop).filter({ visible: true }).count()) throw Error("DOUBAO_ACTIVE_GENERATION");
  if (firstTurn && (!await page.locator(guidance).isVisible() || !(await page.evaluate(({ root, rows }) => {
    const chat = document.querySelector(root);
    if (!chat) return false;
    return !Array.from(chat.querySelectorAll(rows)).some(el => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  }, { root: transcript, rows: history })))) throw Error("DOUBAO_NEW_CHAT_NOT_EMPTY");
  // Use handles for these two actions: a navigation must detach the target rather than retarget a different document.
  const input = await page.locator(composer).filter({ visible: true }).first().elementHandle({ timeout: timing.controlMs });
  try {
    official(page);
    signal.throwIfAborted();
    await input.fill(prompt, { timeout: timing.controlMs });
    const typed = await input.evaluate(el => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement
      ? el.value : el instanceof HTMLElement ? el.innerText : "");
    if (typed.replace(/\r\n?/gu, "\n") !== prompt.replace(/\r\n?/gu, "\n")) throw Error("DOUBAO_PROMPT_INCOMPLETE");
  } finally { await input.dispose().catch(() => undefined); }
  const submit = await page.locator(send).or(page.getByRole("button", { name: /^发送$/u })).filter({ visible: true }).first()
    .elementHandle({ timeout: timing.controlMs });
  let before: TranscriptSnapshot;
  try {
    signal.throwIfAborted();
    official(page);
    before = (await page.evaluate(inspectTurn, { prompt, s: selectors })).snapshot;
    if (firstTurn && !before.emptyChat) throw Error("DOUBAO_NEW_CHAT_NOT_EMPTY");
    signal.throwIfAborted();
    await submit.click({ timeout: timing.controlMs });
  } finally { await submit.dispose().catch(() => undefined); }
  let previous = "", stableSince = 0, observedGeneration = false;
  const deadline = Date.now() + timing.replyMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    official(page);
    if (await challenge(page)) throw Error("DOUBAO_VERIFICATION_REQUIRED");
    if (await page.locator(guest).filter({ visible: true }).count()) throw Error("DOUBAO_LOGIN_REQUIRED");
    const reply = await page.evaluate(inspectTurn, { prompt, s: selectors, before });
    if (reply.interrupted) throw Error("DOUBAO_TURN_INTERRUPTED");
    if (reply.matched && reply.busy) observedGeneration = true;
    const finished = !reply.busy && (reply.complete || observedGeneration && await page.locator(send).first().isVisible());
    if (finished && reply.text.trim()) {
      if (previous !== reply.text) { previous = reply.text; stableSince = Date.now(); }
      else if (Date.now() - stableSince >= timing.settleMs) return reply.text;
    } else { previous = ""; stableSince = 0; }
    await delay(timing.pollMs, undefined, { signal });
  }
  throw Error("DOUBAO_REPLY_TIMEOUT");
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
    if (auth === "expired") throw Error("DOUBAO_LOGIN_REQUIRED");
    if (Date.now() >= deadline) throw Error("DOUBAO_SESSION_UNKNOWN");
    await delay(timing.pollMs, undefined, { signal });
  }
  const guide = page.locator(guidance);
  try {
    // Start from a fresh conversation even if the landing page is already empty.
    await page.getByTestId("create_conversation_button").click({ timeout: timing.controlMs });
    await guide.waitFor({ state: "visible", timeout: timing.controlMs });
    await page.waitForFunction(({ root, rows }) => {
      const chat = document.querySelector(root);
      if (!chat) return false;
      return !Array.from(chat.querySelectorAll(rows)).some(el => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
    }, { root: transcript, rows: history }, { timeout: timing.controlMs });
  } catch {
    signal.throwIfAborted();
    throw Error("DOUBAO_NEW_CHAT_FAILED");
  }
  let firstTurn = true;
  return { send: async prompt => {
    const reply = await sendTurn(page, mode, prompt, signal, timing, firstTurn);
    firstTurn = false;
    return reply;
  } };
}
