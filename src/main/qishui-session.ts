import type { Page } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
import { qishuiOrigin, type QishuiSessionState } from "../shared/qishui";
import { qishuiFullSongReleaseName } from "./qishui-song-detail-action";
import { recoverPlatformLogin } from "./platform-login-recovery";

export async function isQishuiLoginPage(page: Page): Promise<boolean> {
  try {
    if (page.isClosed()) return false;
    const url = new URL(page.url());
    if (url.origin !== qishuiOrigin) return false;
    if (/^\/(?:login|signin|sign-in)(?:\/|$)/iu.test(url.pathname)) return true;
    const loginLabel = /^\s*(?:登录\s*[/／]\s*注册|登录后创作)\s*$/u;
    const phone = /请输入.*(?:手机号|手机号码)/u;
    const dialog = page.getByRole("dialog").filter({ visible: true });
    if (await dialog.getByPlaceholder(phone).filter({ visible: true }).count() ||
        await dialog.getByText(loginLabel).filter({ visible: true }).count()) return true;
    if (await page.locator('[data-e2e-authenticated="true"]').filter({ visible: true }).count()) return false;
    return !!(await page.getByText(loginLabel).filter({ visible: true }).count() ||
      await page.getByPlaceholder(phone).filter({ visible: true }).count());
  } catch {
    return false;
  }
}

export async function waitForQishuiLoginRecovery(page: Page, check: () => void, code: string) {
  check();
  if (!await isQishuiLoginPage(page)) return;
  // The site can briefly render its signed-out shell while hydrating the existing session.
  const deadline = performance.now() + 5_000;
  do {
    await delay(250);
    check();
    if (!await isQishuiLoginPage(page)) return;
  } while (performance.now() < deadline);
  await recoverPlatformLogin(page, {
    code, guard: check,
    authenticated: async candidate => {
      const state = await inspectQishuiSession(candidate);
      return state === "studio_ready" || state === "release_page" || state === "release_form" ||
        state === "unverified" && await candidate.locator('[data-e2e-authenticated="true"]').filter({ visible: true }).count() > 0;
    },
  });
}

export async function readQishuiSessionStorage(page: Page) {
  return page.evaluate(origin => location.origin === origin ? Object.entries(window.sessionStorage) : [], qishuiOrigin)
    .catch(() => []);
}

export async function restoreQishuiSessionStorage(page: Page, values: [string, string][]) {
  if (!values.length) return;
  await page.addInitScript(({ origin, values }) => {
    if (window !== window.top || location.origin !== origin) return;
    const restored = "__rainfall_qishui_session_restored__";
    if (sessionStorage.getItem(restored)) return;
    for (const [key, value] of values) if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, value);
    sessionStorage.setItem(restored, "1");
  }, { origin: qishuiOrigin, values });
}

export async function inspectQishuiSession(page: Page): Promise<QishuiSessionState> {
  try {
  if (page.isClosed()) return "closed";
  const url = new URL(page.url());
  if (url.origin !== qishuiOrigin) return "unverified";

  if (await isQishuiLoginPage(page)) return "login_required";
  if (url.pathname.replace(/\/$/, "") === "/studio/create") {
    const create = page.getByTestId("create-mode-buttons");
    if (await create.count() === 1 && await create.isVisible()) return "studio_ready";
  }
  if (url.pathname.replace(/\/$/, "") === "/console/complete-publish") {
    const heading = page.getByRole("heading", { name: "发布全曲", exact: true });
    const title = page.getByRole("textbox", { name: "歌曲标题*", exact: true });
    for (const control of [heading, title]) {
      if (await control.count() !== 1 || !(await control.isVisible())) return "unverified";
    }
    return page.url() === url.href ? "release_form" : "unverified";
  }
  if (url.pathname.replace(/\/$/, "") !== "/console/publish") return "unverified";

  // The route may render before authentication redirects complete. Require visible release UI.
  const release = page.getByRole("button", { name: qishuiFullSongReleaseName });
  if (await release.count() !== 1 || !(await release.isVisible())) return "unverified";
  return page.url() === url.href ? "release_page" : "unverified";
  } catch {
    // A tab can navigate or close while its controls are being inspected.
    return page.isClosed() ? "closed" : "unverified";
  }
}
