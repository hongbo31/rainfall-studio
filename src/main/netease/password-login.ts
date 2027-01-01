import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, Frame, Locator, Page } from "playwright-core";
import { neteaseLoginMessages, neteaseLoginUrl, neteaseTerms } from "../../shared/netease-login";
import { navigatePlatformPage } from "../browser-navigation";
import type { NeteaseAccount, NeteaseLoginCredentials } from "./login-credentials";
import { inspectNeteaseSession } from "./session";
import { neteaseVerification } from "./security-verification";

const origin = new URL(neteaseLoginUrl).origin;
const unknown = "TIANYIN_LOGIN_UNKNOWN";
const allowedFrames = new Set([origin, "https://dl.reg.163.com"]);
const visible = (control: Locator) => control.filter({ visible: true });
const mobileMode = (page: Page) => visible(page.locator("a,button,[role=button]").filter({ hasText: /^手机号登录\s*[/／]\s*注册$/u }));
const loginEntry = (page: Page) => visible(page.locator("a.link, #topLogin, header a, .m-top a").filter({ hasText: /^\s*登录\s*$/u }));
const otherModes = (page: Page) => visible(page.getByText("选择其他登录模式", { exact: true }));

function official(page: Page, frame: Frame = page.mainFrame()) {
  if (!page.url().startsWith(origin + "/") || !allowedFrames.has(new URL(frame.url()).origin) ||
      frame !== page.mainFrame() && frame.parentFrame() !== page.mainFrame()) throw Error(unknown);
}

async function signedIn(page: Page) {
  return page.url().startsWith(origin + "/") && (await inspectNeteaseSession(page.context())).loggedIn &&
    !await loginEntry(page).count() && !await otherModes(page).count() && !await mobileMode(page).count() &&
    !await page.locator('input[type="password"]:visible').count();
}

async function loginForm(page: Page, read: () => { phone: string; password: string }, guard: () => void) {
  const deadline = Date.now() + 25_000;
  const check = async () => {
    guard();
    official(page);
    const challenge = await neteaseVerification(page);
    if (challenge) throw Error(challenge);
    for (const frame of page.frames()) {
      if (!allowedFrames.has(new URL(frame.url()).origin)) continue;
      if (await frame.getByText(/密码错误|密码不正确|账号或密码有误|手机号或密码错误|登录次数过多/u)
        .filter({ visible: true }).first().isVisible()) throw Error("TIANYIN_LOGIN_REJECTED");
    }
  };
  const click = async (item: Locator) => {
    await check();
    await item.click({ timeout: 3500 });
  };
  let opened = false, chose = false, mobile = false, passwordMode = false, submitted = false;
  while (Date.now() < deadline) {
    await check();
    if (await signedIn(page)) return;
    if (!submitted) {
      const forms = page.frames().filter(frame => allowedFrames.has(new URL(frame.url()).origin) &&
        (frame === page.mainFrame() || frame.parentFrame() === page.mainFrame()));
      let form: Frame | undefined;
      for (const frame of forms) {
        if (frame !== page.mainFrame() && !await (await frame.frameElement()).isVisible()) continue;
        if (await frame.locator('input[type=password]:visible').count() ||
            await visible(frame.getByText("密码登录", { exact: true })).count()) {
          if (form) throw Error(unknown);
          form = frame;
        }
      }
      if (form) {
        const password = form.locator('input[type=password]:visible');
        const fields = password.locator('xpath=ancestor::*[.//input[@type="tel" or @name="phone" or contains(@placeholder,"手机号")] and ' +
          './/*[self::button or self::a or @role="button"][translate(normalize-space(.)," \u00a0","")="登录"]][1]');
        const phone = fields.locator('input:is([type=tel],[name=phone],[placeholder*="手机号"]):visible');
        const submit = visible(fields.locator("button, a, [role=button]").filter({ hasText: /^\s*登\s*录\s*$/u }));
        if (!await password.count() && !passwordMode) {
          await click(visible(form.getByText("密码登录", { exact: true })));
          passwordMode = true;
        } else if (await phone.count() === 1 && await password.count() === 1 && await submit.count() === 1) {
          await check();
          official(page, form);
          const values = read();
          await phone.fill(values.phone, { timeout: 3000 });
          await check();
          official(page, form);
          read();
          await password.fill(values.password, { timeout: 3000 });
          await check();
          official(page, form);
          if ((await phone.inputValue({ timeout: 1500 })).replace(/\s/gu, "") !== values.phone ||
              await password.inputValue({ timeout: 1500 }) !== values.password) throw Error(unknown);
          read();
          official(page, form);
          submitted = true;
          await submit.click({ timeout: 3500 });
        }
      } else if (!mobile && await mobileMode(page).count() === 1) {
        const terms = page.locator("input#j-official-terms[type=checkbox]");
        if (await terms.count() !== 1) throw Error("TIANYIN_LOGIN_TERMS");
        const links = await terms.locator("..").locator("a").evaluateAll(nodes => nodes.map(node => node.getAttribute("href")));
        const expected = Object.values(neteaseTerms);
        if (links.length !== expected.length || !expected.every(url => links.includes(url))) throw Error("TIANYIN_LOGIN_TERMS");
        if (!await terms.isChecked()) {
          await check();
          read();
          const label = page.locator('label[for="j-official-terms"]:visible');
          if (await label.count() === 1) await click(label);
          else await terms.check({ timeout: 3000 });
        }
        if (!await terms.isChecked()) throw Error("TIANYIN_LOGIN_TERMS");
        await click(mobileMode(page));
        mobile = true;
      } else if (!chose && await otherModes(page).count() === 1) {
        await click(otherModes(page));
        chose = true;
      } else if (!opened && !chose && !mobile && await loginEntry(page).count() === 1) {
        await click(loginEntry(page));
        opened = true;
      }
    }
    await delay(250);
  }
  throw Error(unknown);
}

export class NeteaseLogin {
  private readonly active = new Set<string>();
  private readonly paused = new WeakMap<BrowserContext, { page: Page; code: string; revision?: string }>();
  constructor(private readonly credentials: NeteaseLoginCredentials) {}

  async ensure(page: Page, account: NeteaseAccount, guard: () => void) {
    if (!this.credentials.has(account.id)) return;
    if (this.active.has(account.id)) throw Error("TIANYIN_LOGIN_BUSY");
    this.active.add(account.id);
    const context = page.context();
    try {
      guard();
      const pending = this.paused.get(context);
      if (pending && !pending.page.isClosed()) {
        const challenge = await neteaseVerification(pending.page);
        if (challenge) throw Error(challenge);
        if (await signedIn(pending.page)) { this.paused.delete(context); return; }
        if (!pending.revision || pending.revision === this.credentials.read(account).revision) throw Error(pending.code);
      }
      this.paused.delete(context);
      let revision: string | undefined;
      const read = () => {
        guard();
        const values = this.credentials.read(account);
        revision ??= values.revision;
        if (values.revision !== revision) throw Error("TIANYIN_PHONE_INVALID");
        return values;
      };
      try {
        await navigatePlatformPage(page, neteaseLoginUrl, 20_000, { platform: "ACCOUNT", origin, guard });
        guard();
        official(page);
        await loginForm(page, read, guard);
        guard();
      } catch (error) {
        guard();
        const code = error instanceof Error && Object.hasOwn(neteaseLoginMessages, error.message) ? error.message : unknown;
        if (code === unknown && revision === undefined && !page.url().startsWith(origin + "/")) throw Error(unknown);
        this.paused.set(context, { page, code, revision });
        throw Error(code);
      }
    } finally { this.active.delete(account.id); }
  }

  pending(context: BrowserContext) {
    const pending = this.paused.get(context);
    return pending && !pending.page.isClosed() ? pending : undefined;
  }

  async reason(context: BrowserContext) {
    const pending = this.pending(context);
    if (!pending) return;
    const challenge = await neteaseVerification(pending.page).catch(() => undefined);
    if (challenge) return challenge;
    if (!await signedIn(pending.page).catch(() => false)) return pending.code;
    if (this.paused.get(context) === pending) this.paused.delete(context);
  }
}
