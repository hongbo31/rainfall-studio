import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { compileFunction } from "node:vm";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { createQaArtifactDirectory } from "../scripts/lib/qa-artifact-directory.mjs";
import { launchHeadlessChromium } from "../scripts/lib/headless-chromium.mjs";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: { resolveDir: project, contents: [
    "export * from './src/main/doubao-browser';", "export * from './src/main/doubao-lyric-runner';",
    "export { PlatformBrowserSessions, accountBrowserDirectory } from './src/main/browser-accounts';",
    "export { listAutomationFailures, automationScreenshotFile } from './src/main/automation-diagnostics';",
  ].join("\n") }, write: false, bundle: true, supported: { "dynamic-import": false }, platform: "node", packages: "external", format: "cjs",
});
const compiled = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require", "__dirname"])(compiled, compiled.exports, createRequire(import.meta.url), project);
const { prepareDoubaoChat, doubaoOrigin, doubaoLoginState, DoubaoLyricRunner, PlatformBrowserSessions, accountBrowserDirectory } = compiled.exports;
const { listAutomationFailures, automationScreenshotFile } = compiled.exports;
const timing = { controlMs: 600, replyMs: 1500, pollMs: 15, settleMs: 40 };
let browser;
before(async () => { browser = await launchHeadlessChromium(chromium); });
after(() => browser?.close());

const html = `
<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body>
<div data-testid="chat-route-layout">
  <aside data-testid="flow_chat_sidebar">
    <button data-testid="sidebar_footer_setting_entry">账号</button>
    <button data-testid="create_conversation_button" onclick="newConversation()">新对话</button>
  </aside>
  <div data-testid="flow_chat_guidance_page">开始对话</div>
  <div id="messages"></div>
  <div data-testid="chat_input">
    <button data-testid="chat_input_action_mode" onclick="model.hidden=!model.hidden">对话</button>
    <button hidden id="model" data-testid="chat_input_action_model" onclick="menu.hidden=!menu.hidden">快速</button>
    <div hidden role="menu" id="menu">
      <button role="menuitem" onclick="setMode('快速')"><div title="快速">快速</div>基础问题</button>
      <button role="menuitem" onclick="setMode('专家')"><div title="专家">专家</div>深度思考</button>
    </div>
    <textarea id="editor" data-testid="chat_input_input" onclick="model.hidden=true; menu.hidden=true"></textarea>
    <button id="send" data-testid="chat_input_send_button" onclick="sendPrompt()">发送</button>
    <button id="stop" data-testid="chat_input_local_break_button" hidden>停止</button>
  </div>
</div>
<script>
  const messages = document.querySelector('#messages'), sent = [];
  const stopButton = document.querySelector('#stop'), sendButton = document.querySelector('#send');
  let scenario = 'normal', newConversations = 0;
  function setMode(mode) { if (scenario !== 'wrong-mode') model.textContent = mode; menu.hidden = true; }
  function newConversation() {
    newConversations++;
    document.querySelector('[data-testid=flow_chat_guidance_page]').hidden = false;
    if (scenario !== 'old-conversation-retained') {
      history.replaceState(null, '', '/chat?fresh=1');
      setTimeout(() => messages.replaceChildren(), 80);
    }
  }
  function row(role, id) {
    const el = document.createElement('div'); el.dataset.testid = role;
    if (scenario !== 'anonymous') el.dataset.messageId = id;
    messages.append(el); return el;
  }
  function sendPrompt() {
    const prompt=editor.value; sent.push({prompt, mode:model.textContent});
    const n=String(sent.length);
    // Rebuild preceding history after the click. A new Element object alone is not evidence of a new response.
    messages.innerHTML = messages.innerHTML;
    if (scenario === 'old-only') return;
    if (scenario === 'reveal-history') {
      for (const message of messages.children) message.hidden = false;
      return;
    }
    row('send_message','user-'+n).textContent=prompt;
    if (scenario === 'reuse-old-reply') {
      messages.append(messages.querySelector('[data-message-id=assistant-1]'));
      return;
    }
    if (scenario === 'reorder-anonymous') {
      messages.append(messages.querySelector('[data-testid=receive_message]'));
      return;
    }
    const answer=row('receive_message','assistant-'+n);
    const think=document.createElement('div'); think.dataset.testid='message_thinking'; think.textContent='推理内容'; answer.append(think);
    const body=document.createElement('div'); body.dataset.testid='message_text_content'; answer.append(body);
    const pre=document.createElement('pre'), code=document.createElement('code'); pre.append(code); body.append(pre);
    code.textContent='{"lyrics":"半句';
    if (scenario === 'mixed-style') {
      body.insertAdjacentHTML('afterbegin','<p>【风格描述】</p><p>低速弦乐</p><p>【歌词】</p>');
      code.textContent='正文标记';
      answer.dataset.streaming='false'; think.remove(); return;
    }
    if (scenario === 'silent-partial') {
      const bar=document.createElement('div'); bar.hidden=true; bar.dataset.testid='message_action_bar';
      answer.append(bar); return;
    }
    if (scenario === 'error') { const error=document.createElement('p'); error.dataset.testid='message-error-fallback'; error.textContent='出错'; answer.append(error); return; }
    stopButton.hidden=false; sendButton.hidden=true;
    if (scenario === 'foreign') { location.href='https://other.invalid/chat'; return; }
    if (scenario === 'never') return;
    if (scenario === 'interrupted') { row('send_message','foreign').textContent='其他问题'; return; }
    setTimeout(() => {
      code.textContent=JSON.stringify({lyrics:'[Verse 1 | 中阮]\\n红~‿',turn:n}); think.remove();
      stopButton.hidden=true; sendButton.hidden=false;
      if (scenario === 'marked') answer.dataset.streaming='false';
    }, 180);
  }
</script></body></html>`;

async function withPage(testContext, setup = "", url = doubaoOrigin + "/chat?channel=YR6cn") {
  const context = await browser.newContext({ serviceWorkers: "block" });
  testContext.after(() => context.close());
  // All navigation and subresources are fulfilled in-memory, including the nonofficial redirect fixture.
  await context.route("**/*", route => route.fulfill({ status: 200, contentType: "text/html", body: html.replace("</body>", "<script>" + setup + "</script></body>") }));
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

test("guest and unhydrated anonymous chat shells cannot send, a challenge is reported separately", async t => {
  const guest = await withPage(t, "document.querySelector('aside').innerHTML='<button data-testid=to_login_button>登录</button>';");
  assert.equal(await doubaoLoginState(guest), "expired");
  await assert.rejects(prepareDoubaoChat(guest, "fast", new AbortController().signal, timing), /DOUBAO_LOGIN_REQUIRED/);
  const unknown = await withPage(t, "document.querySelector('aside').replaceChildren();");
  assert.equal(await doubaoLoginState(unknown), "unknown");
  const challenged = await withPage(t, "document.body.insertAdjacentHTML('afterbegin','<div role=dialog>安全验证</div>');");
  await assert.rejects(prepareDoubaoChat(challenged, "expert", new AbortController().signal, timing), /DOUBAO_VERIFICATION_REQUIRED/);
  const other = await withPage(t, "", "https://other.invalid/chat");
  assert.equal(await doubaoLoginState(other), "unknown");
});

test("both requested modes are verified and each turn returns only its complete answer with punctuation", async t => {
  for (const [mode, expected] of [["fast","快速"], ["expert","专家"]]) {
    const page = await withPage(t, "window.beforeMode=[]; document.querySelector('[data-testid=chat_input_action_mode]').addEventListener('click', () => beforeMode.push(editor.value));");
    const chat = await prepareDoubaoChat(page, mode, new AbortController().signal, timing);
    assert.equal(await page.evaluate(() => new URL(performance.getEntriesByType("navigation")[0].name).searchParams.get("channel")), "YR6cn");
    for (const turn of ["1", "2"]) {
      const result = JSON.parse(await chat.send("相同提示\n专家 · 快速"));
      assert.deepEqual(result, { lyrics: "[Verse 1 | 中阮]\n红~‿", turn });
    }
    assert.deepEqual(await page.evaluate(() => sent.map(x => x.mode)), [expected, expected]);
    assert.ok(await page.evaluate(() => beforeMode.length > 0 && beforeMode.every(value => value.includes("相同提示"))));
  }
});

test("a delayed desktop promotion can redraw before closing and does not block a new conversation", async t => {
  const page = await withPage(t, `
    let promotionsClosed = 0;
    const newChat = document.querySelector('[data-testid=create_conversation_button]');
    newChat.disabled = true;
    let promo;
    function renderPromotion() {
      const replacement = document.createElement('div');
      replacement.setAttribute('role', 'dialog');
      replacement.setAttribute('aria-modal', 'true');
      replacement.style.cssText = 'position:fixed;inset:0;background:white;z-index:10';
      replacement.innerHTML = '<h2>下载电脑版 新用户领 30 天订阅权益</h2>' +
        '<button aria-label="关闭"></button><button>立即下载</button>';
      replacement.querySelector('[aria-label=关闭]').onclick = () => {
        promotionsClosed++;
        replacement.remove();
        newChat.disabled = false;
      };
      if (promo) promo.replaceWith(replacement); else document.body.append(replacement);
      promo = replacement;
    }
    setTimeout(() => { renderPromotion(); renderPromotion(); }, 40);
  `);
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, controlMs: 3000 });
  assert.equal(JSON.parse(await chat.send("模拟作词")).turn, "1");
  assert.deepEqual(await page.evaluate(() => [promotionsClosed, newConversations, sent.length]), [1, 1, 1]);
});

test("virtualized union rows can evict older answers while the current reply is arriving", async t => {
  const page = await withPage(t, `
    scenario = 'anonymous';
    const append = row;
    row = (role, id) => {
      const el = append(role, id);
      const wrap = document.createElement('div');
      wrap.dataset.testid = 'union_message';
      wrap.dataset.targetId = 'same-chat';
      el.dataset.readingRowId = id;
      el.replaceWith(wrap);
      wrap.append(el);
      while (messages.children.length > 4) messages.firstElementChild.remove();
      return el;
    };
  `);
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  for (let index = 1; index <= 7; index++) {
    const reply = await chat.send(index % 2 ? "优化" : "评分");
    assert.equal(JSON.parse(reply).turn, String(index));
  }
  assert.equal(await page.evaluate(() => sent.length), 7);
});

test("rendered Markdown headings still require the complete current prompt", async t => {
  const page = await withPage(t, "const submit = sendPrompt; sendPrompt = () => { submit(); messages.querySelector('[data-testid=send_message]').textContent = editor.value.slice(4); };");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  assert.equal(JSON.parse(await chat.send("### 命名规则\n风格描述：低速")).turn, "1");
  assert.equal(await page.evaluate(() => sent.length), 1);
});

test("a formatted prompt preserves every numbered instruction and table value", async t => {
  const page = await withPage(t, `
    const submit = sendPrompt;
    sendPrompt = () => {
      submit();
      const bubble = [...messages.querySelectorAll('[data-testid=send_message]')].at(-1);
      bubble.innerHTML = '<div data-testid="message_text_content"><h2>规则</h2>' +
        '<ol><li><strong>核对</strong>分数</li><li>核对轮数</li></ol>' +
        '<table><tr><th>阈值</th></tr><tr><td>90</td></tr></table>' +
        '<ol start="3"><li>结束</li></ol></div>';
    };
  `);
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  const prompt = "## 规则\n1. **核对**分数\n2. 核对轮数\n\n| 阈值 |\n| --- |\n| 90 |\n\n3. 结束";
  assert.equal(JSON.parse(await chat.send(prompt)).turn, "1");
  assert.equal(await page.locator("ol li").first().textContent(), "核对分数");
  for (const other of [prompt.replace("90", "91"), prompt.replace("3.", "4."), prompt + "\n额外要求"]) {
    await assert.rejects(chat.send(other), /DOUBAO_REPLY_TIMEOUT/);
  }
  assert.equal(await page.evaluate(() => sent.length), 4);
});

test("a send button replaced on hover submits exactly once", async t => {
  const page = await withPage(t, "sendButton.addEventListener('mouseenter', () => sendButton.replaceWith(sendButton.cloneNode(true)), {once:true});");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, controlMs: 2200 });
  await chat.send("重绘测试");
  assert.equal(await page.evaluate(() => sent.length), 1);
});

test("the chat input test id can wrap a ProseMirror editor", async t => {
  const page = await withPage(t, `
    const wrap = document.createElement('div');
    wrap.dataset.testid = 'chat_input_input';
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    editable.className = 'tiptap ProseMirror';
    editable.style.whiteSpace = 'pre-wrap';
    wrap.append(editable);
    editor.replaceWith(wrap);
    window.editor = editable;
    editable.addEventListener('input', () => {
      if (!editable.textContent.includes('第二行')) return;
      editable.innerHTML = '<p>第一行</p><p><br class="ProseMirror-trailingBreak"></p><p>第二行</p>';
    });
    Object.defineProperty(editable, 'value', { get: () => [...editable.children].map(p => p.textContent).join(String.fromCharCode(10)) });
  `);
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  await chat.send("第一行\n\n第二行");
  assert.deepEqual(await page.evaluate(() => sent.map(entry => entry.prompt)), ["第一行\n\n第二行"]);
});

test("an option click without actual mode change sends nothing", async t => {
  const page = await withPage(t, "scenario='wrong-mode'; document.querySelector('#messages').textContent='专家';");
  const chat = await prepareDoubaoChat(page, "expert", new AbortController().signal, timing);
  await assert.rejects(chat.send("模式校验"), /DOUBAO_MODE_UNAVAILABLE/);
  assert.equal(await page.evaluate(() => sent.length), 0);
});

test("a truncated engine or exclusion list is detected before submission", async t => {
  const page = await withPage(t, "document.querySelector('textarea').oninput=e=>{ e.target.value=e.target.value.slice(0,12); };");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  const exclusions = Array.from({ length: 500 }, (_, i) => "曲目" + i).join("、");
  await assert.rejects(chat.send("完整引擎\n借鉴蓝本需要排除的歌名：" + exclusions), /DOUBAO_PROMPT_INCOMPLETE/);
  assert.equal(await page.evaluate(() => sent.length), 0);
});

test("a hidden duplicate and a renamed sidebar entry still open exactly one new chat", async t => {
  for (const setup of [
    "button.removeAttribute('data-testid'); button.outerHTML='<div data-testid=create_conversation_button>' + button.outerHTML + '</div>';",
    "button.before(button.cloneNode(true)); button.previousElementSibling.hidden=true;",
    "button.removeAttribute('data-testid'); button.textContent='开启新对话';",
  ]) {
    const page = await withPage(t, "const button=document.querySelector('[data-testid=create_conversation_button]');" + setup +
      "row('receive_message','old').textContent='旧回复';");
    const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
    assert.equal(JSON.parse(await chat.send("入口测试")).turn, "1");
    assert.deepEqual(await page.evaluate(() => [newConversations, sent.length]), [1, 1]);
  }
});

test("a fresh landing page without a usable sidebar entry must be settled and checked again before sending", async t => {
  const page = await withPage(t, "document.querySelector('aside').hidden=true;");
  await page.context().addCookies([{ name: "sessionid", value: "fixture", url: doubaoOrigin }]);
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, controlMs: 1200 });
  assert.equal(JSON.parse(await chat.send("空白页测试")).turn, "1");
  assert.deepEqual(await page.evaluate(() => [newConversations, sent.length]), [0, 1]);
});

test("a blocked new-chat control can only fall back to a verified, blank landing page", async t => {
  const page = await withPage(t, "document.querySelector('[data-testid=create_conversation_button]').style.pointerEvents='none';");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, controlMs: 950 });
  assert.equal(JSON.parse(await chat.send("入口不可点击")).turn, "1");
  assert.deepEqual(await page.evaluate(() => [newConversations, sent.length]), [0, 1]);
});

test("an unavailable new-chat control never dispatches into a saved conversation or an unready page", async t => {
  for (const [setup, reason] of [
    ["row('send_message','old').textContent='旧消息';", /DOUBAO_NEW_CHAT_NOT_EMPTY/],
    ["history.replaceState(null, '', '/chat/old');", /DOUBAO_NEW_CHAT_FAILED/],
    ["document.querySelector('[data-testid=flow_chat_guidance_page]').remove();", /DOUBAO_NEW_CHAT_FAILED/],
  ]) {
    const page = await withPage(t, "document.querySelector('[data-testid=create_conversation_button]').remove();" + setup);
    await assert.rejects(prepareDoubaoChat(page, "fast", new AbortController().signal, timing), reason);
    assert.deepEqual(await page.evaluate(() => [sent.length, editor.value]), [0, ""]);
  }
});

test("new work waits for hidden history to detach, even with the new-chat guidance already visible", async t => {
  const page = await withPage(t, "const old=row('send_message','old'); old.hidden=true; old.textContent='旧主题';");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  assert.equal(new URL(page.url()).searchParams.get("fresh"), "1");
  assert.deepEqual(await page.evaluate(() => [newConversations, messages.children.length]), [1, 0]);
  assert.equal(JSON.parse(await chat.send("新主题")).turn, "1");
  assert.deepEqual(await page.evaluate(() => sent.map(value => value.prompt)), ["新主题"]);
});

test("a new chat that retains history or reloads it before sending receives no prompt", async t => {
  const retained = await withPage(t, "scenario='old-conversation-retained'; row('receive_message','old').textContent='旧结果';");
  await assert.rejects(prepareDoubaoChat(retained, "fast", new AbortController().signal, timing), /DOUBAO_NEW_CHAT_NOT_EMPTY/);
  assert.equal(await retained.evaluate(() => sent.length), 0);

  const lateHistory = await withPage(t);
  const chat = await prepareDoubaoChat(lateHistory, "fast", new AbortController().signal, timing);
  await lateHistory.evaluate(() => row("send_message", "old").textContent = "旧主题");
  await assert.rejects(chat.send("新主题"), /DOUBAO_NEW_CHAT_NOT_EMPTY/);
  assert.deepEqual(await lateHistory.evaluate(() => [sent.length, editor.value]), [0, ""]);
});

test("re-rendered history, stalled partial answers and later user messages are never accepted", async t => {
  for (const [scenario, reason] of [["old-only",/DOUBAO_REPLY_TIMEOUT/],["silent-partial",/DOUBAO_REPLY_TIMEOUT/],
    ["interrupted",/DOUBAO_REPLY_INTERRUPTED/],["error",/DOUBAO_REPLY_INTERRUPTED/]]) {
    const page = await withPage(t, "scenario='marked';");
    const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, replyMs: 700 });
    assert.equal(JSON.parse(await chat.send("歌")).turn, "1");
    await page.evaluate(value => { scenario = value; }, scenario);
    await assert.rejects(chat.send("歌"), reason);
    assert.equal(await page.evaluate(() => sent.length), 2);
  }
});

test("hidden matching prompts, including rows with no stable identity, cannot establish a new reply", async t => {
  for (const priorMode of ["marked", "anonymous"]) {
    const page = await withPage(t, "scenario='" + priorMode + "';");
    const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, replyMs: 700 });
    assert.equal(JSON.parse(await chat.send("相同的\n提示词")).turn, "1");
    await page.evaluate(() => {
      scenario = "reveal-history";
      const [user, assistant] = messages.children;
      user.innerHTML = "相同的<br>提示词";
      assistant.dataset.streaming = "false";
      user.hidden = assistant.hidden = true;
    });
    await assert.rejects(chat.send("相同的\n提示词"), /DOUBAO_REPLY_TIMEOUT/);
    assert.equal(await page.evaluate(() => messages.children.length), 2);
  }
});

test("mixed Markdown keeps the style and labels outside a single code block", async t => {
  const page = await withPage(t, "scenario='mixed-style';");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, timing);
  const answer = await chat.send("混排测试");
  assert.deepEqual(answer.split(/\s+/u).filter(Boolean), ["【风格描述】", "低速弦乐", "【歌词】", "正文标记"]);
});

test("an anonymous preceding answer moved after the new echo cannot become the latest reply", async t => {
  const page = await withPage(t, "scenario='anonymous';");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, replyMs: 800 });
  assert.equal(JSON.parse(await chat.send("上一轮")).turn, "1");
  await page.evaluate(() => {
    scenario = "reorder-anonymous";
    messages.lastElementChild.dataset.streaming = "false";
  });
  await assert.rejects(chat.send("本轮"), /DOUBAO_REPLY_TIMEOUT/);
  assert.deepEqual(await page.evaluate(() => sent.map(item => item.prompt)), ["上一轮", "本轮"]);
});

test("a known old answer placed after a fresh user echo cannot become the response", async t => {
  const page = await withPage(t, "scenario='marked';");
  const chat = await prepareDoubaoChat(page, "fast", new AbortController().signal, { ...timing, replyMs: 700 });
  assert.equal(JSON.parse(await chat.send("旧主题")).turn, "1");
  await page.evaluate(() => { scenario = "reuse-old-reply"; });
  await assert.rejects(chat.send("新主题"), /DOUBAO_REPLY_TIMEOUT/);
  assert.equal(await page.evaluate(() => messages.lastElementChild.dataset.messageId), "assistant-1");
});

test("cancellation during streaming interrupts the conversation without re-sending", async t => {
  const page = await withPage(t, "scenario='never';");
  const controller = new AbortController();
  const chat = await prepareDoubaoChat(page, "fast", controller.signal, timing);
  const reply = chat.send("歌曲");
  const assertion = assert.rejects(reply, error => error.name === "AbortError");
  await page.getByTestId("chat_input_local_break_button").waitFor({ timeout: 2400 });
  controller.abort();
  await assertion;
  assert.equal(await page.evaluate(() => sent.length), 1);
});

test("a session uses the global display mode and protects each account's profile while it is in use", async t => {
  const root = path.join(tmpdir(), "doubao-fixture-" + randomUUID()), starts = [];
  const mode = ["background", "visible"];
  const launch = async (profile, provider, headless = false) => {
    starts.push({ profile, provider, headless });
    // Record the requested mode, always use the same truly headless fixture browser.
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", route => route.fulfill({ contentType: "text/html", body: html }));
    await context.newPage();
    return context;
  };
  const accounts = new PlatformBrowserSessions(root, launch, undefined, () => mode[0]);
  t.after(() => accounts.close());
  const accountA = randomUUID(), accountB = randomUUID(), signal = new AbortController().signal;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const first = accounts.withDoubaoChat(accountA, "fast", signal, () => {
    entered.resolve(); return release.promise;
  });
  await entered.promise;
  try {
    assert.equal((await accounts.doubaoStatus(accountA)).loginState, "valid");
    assert.equal((await accounts.doubaoStatus(accountB)).loginState, "unknown");
    await assert.rejects(accounts.withDoubaoChat(accountA, "expert", signal, () => "wrong run"), /DOUBAO_ACCOUNT_BUSY/);
    await assert.rejects(accounts.open({ id: accountA, provider: "doubao_web" }, doubaoOrigin + "/chat", () => {}), /DOUBAO_ACCOUNT_BUSY/);
    mode.shift();
    assert.equal(await accounts.withDoubaoChat(accountB, "fast", signal, () => "other account"), "other account");
    assert.deepEqual(starts, [
      { provider: "doubao_web", headless: true, profile: accountBrowserDirectory(root, accountA) },
      { provider: "doubao_web", headless: false, profile: accountBrowserDirectory(root, accountB) },
    ]);
  } finally {
    release.resolve("done"); await first;
  }
  assert.equal((await accounts.doubaoStatus(accountA)).opened, false);
});

test("a claimed turn or a broken worker transport waits for the next heartbeat without opening a browser loop", async () => {
  for (const unavailable of [false, true]) {
    let opens = 0, reads = 0;
    const ticket = { requestId: "waiting", accountId: "first", mode: "fast" };
    const runner = new DoubaoLyricRunner({
      available: () => true, generation: () => 1,
      rpc: async method => {
        if (method.endsWith(".ready")) { reads++; return { ok: true, value: [ticket] }; }
        if (unavailable) throw Error("worker unavailable");
        return { ok: true, value: null };
      },
      withChat: async (_account, _mode, _signal, run) => {
        opens++;
        await run({ send: () => { throw Error("a claimed turn should never be sent again"); } });
      },
    });
    await runner.pump(); await sleep(30);
    assert.equal(opens, 1); assert.equal(reads, 1);
    runner.close();
  }
});

test("豆包在专用页面关闭前保存异常和作答失败，天音按执行 ID 记录页面", async t => {
  const root = createQaArtifactDirectory("lyric-browser-evidence-");
  const sessions = new PlatformBrowserSessions(root, async () => {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    return context;
  }, undefined, () => "background");
  t.after(() => sessions.close());
  const account = randomUUID(), signal = new AbortController().signal;
  const [chat, reply, writer] = [randomUUID(), randomUUID(), randomUUID()];
  const owner = { runId: randomUUID(), attemptId: "plan:lyric:1" };
  await assert.rejects(sessions.withDoubaoChat(account, "fast", signal, async () => {
    throw Error("DOUBAO_REPLY_TIMEOUT");
  }, chat), /DOUBAO_REPLY_TIMEOUT/u);
  assert.equal((await sessions.doubaoStatus(account)).opened, false);
  await sessions.withDoubaoChat(account, "fast", signal, async (_chat, reportFailure) => {
    await reportFailure("DOUBAO_REPLY_INVALID");
  }, reply, owner);
  await assert.rejects(sessions.withTianyinPage({ id: randomUUID(), provider: "netease_tianyin" }, () => {}, async page => {
    await page.goto("https://music.163.com/st/tianyin/ai-lyric");
    await page.evaluate(() => {
      const form = document.createElement("main");
      form.style.cssText = "position:fixed;inset:0;background:red";
      form.innerHTML = '<textarea>private fixture prompt</textarea><div role="alert">fixture error 582316</div>';
      document.body.append(form);
    });
    throw Error("TIANYIN_RETRY_EXHAUSTED");
  }, { requestId: writer, owner, closeAfterSuccess: true }), /TIANYIN_RETRY_EXHAUSTED/u);
  assert.equal((await listAutomationFailures(root, owner.runId)).length, 2);
  for (const [runId, platform, code] of [[chat, "doubao_web", "DOUBAO_REPLY_TIMEOUT"],
    [owner.runId, "doubao_web", "DOUBAO_REPLY_INVALID"], [owner.runId, "tianyin", "TIANYIN_RETRY_EXHAUSTED"]]) {
    const rows = await listAutomationFailures(root, runId, Date.now(), platform);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].attemptId, runId === chat ? undefined : owner.attemptId);
    assert.equal(rows[0].platform, platform);
    assert.equal(rows[0].code, code);
    assert.ok(rows[0].hasScreenshot, rows[0].screenshotReason);
    const file = await automationScreenshotFile(root, rows[0].id);
    assert.match(file, /\.png$/u);
    const bytes = await readFile(file);
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.doesNotMatch(JSON.stringify(rows), /582316|private fixture/u);
    if (platform === "tianyin") {
      const image = createRequire(import.meta.url)("sharp")(bytes);
      const center = await image.extract({ left: 400, top: 400, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      assert.notDeepEqual([...center], [255, 0, 0], "redacted layout must not include raw studio pixels");
    }
  }
});
