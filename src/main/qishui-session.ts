import type { Page } from "playwright-core";
import { qishuiOrigin, type QishuiSessionState } from "../shared/qishui";
import { qishuiFullSongReleaseName } from "./qishui-song-detail-action";

export async function isQishuiLoginPage(page: Page): Promise<boolean> {
  try {
    if (page.isClosed() || new URL(page.url()).origin !== qishuiOrigin) return false;
    const indicators = [
      page.getByText(/^\s*登录\s*[/／]\s*注册\s*$/u).filter({ visible: true }),
      page.getByText(/^\s*登录后创作\s*$/u).filter({ visible: true }),
      page.getByPlaceholder(/请输入.*(?:手机号|手机号码)/u).filter({ visible: true }),
    ];
    for (const indicator of indicators) if (await indicator.count()) return true;
    return false;
  } catch {
    return false;
  }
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
