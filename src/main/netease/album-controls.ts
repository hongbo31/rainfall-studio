import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { clickBrowserControl } from "../browser-control";

export const neteaseSongUpload = "https://music.163.com/musician/artist/manage/album/nalbum/songupload";
export const uploadTimeout = 30 * 60_000;
const origin = new URL(neteaseSongUpload).origin;
export const dialogSelector = '.ant-modal:visible, [role="dialog"]:visible, .ant-drawer-content:visible';
export const visible = (locator: Locator) => locator.filter({ visible: true });
export const normalize = (value: string) => value.trim().replace(/\s+/gu, " ");
export function officialStudio(page: Page) {
  if (page.isClosed()) return false;
  const url = new URL(page.url());
  return url.origin === origin && /^\/(?:musician\/artist|st\/musician)(?:\/|$)/u.test(url.pathname);
}

export function field(scope: Locator, name: string, label: string) {
  const named = scope.locator(`[data-schemaform-field="${name}"],[data-ne2e-name="${name}"]`);
  const caption = new RegExp("^\\s*" + escapePattern(label) + "(?:\\s*[（(](?:选填|可选)[）)])?\\s*$", "u");
  const row = scope.locator(".ant-row, .ant-form-item").filter({ has: scope.page().getByText(caption) });
  return visible(named.or(row.filter({ hasNot: named })));
}

export class AlbumControls {
  readonly main: Locator;
  readonly dialog: Locator;
  constructor(readonly page: Page, private readonly check: () => void) {
    this.main = visible(page.locator(".mcc-page-layout-content, main")).first();
    this.dialog = page.locator(dialogSelector).filter({ hasNot: page.locator(dialogSelector) });
  }

  guard = () => {
    this.check();
    if (!officialStudio(this.page)) throw Error("网易音乐人页面已切换，请检查登录状态和上传窗口。");
  };

  async until(probe: () => Promise<boolean>, timeout: number) {
    const deadline = Date.now() + timeout;
    do {
      this.guard();
      if (await probe()) {
        this.guard();
        return true;
      }
      await delay(250);
    } while (Date.now() < deadline);
    return false;
  }

  async wait(probe: () => Promise<boolean>, reason: string, timeout = 20_000) {
    if (!await this.until(probe, timeout)) throw Error(reason);
  }

  async idle(scope = this.main, timeout = 45_000) {
    await this.wait(async () => await scope.count() === 1 && await scope.isVisible() &&
      !await scope.locator(".ant-spin-spinning:visible, .ant-btn-loading:visible, [aria-busy=true]:visible").count(),
    "官网仍在加载，请核对当前页面。", timeout);
  }

  async ready(locator: Locator, reason: string, timeout = 20_000) {
    await this.wait(async () => {
      const count = await locator.count();
      if (count > 1) throw Error(reason + " 匹配到了多个控件，请人工核对。");
      return count === 1 && await locator.isVisible() && await locator.isEnabled({ timeout: 1_000 });
    }, reason, timeout);
  }

  async click(locator: Locator, reason: string, timeout = 15_000) {
    await this.ready(locator, reason, timeout);
    await clickBrowserControl(this.page, locator, { timeout, guard: this.guard, code: reason });
  }

  async fill(locator: Locator, value: string, reason: string) {
    await this.ready(locator, reason);
    this.guard();
    await locator.fill(value, { timeout: 5000 }).catch(() => { throw Error(reason); });
    await locator.blur({ timeout: 3000 }).catch(() => undefined);
    await this.wait(async () => await locator.count() === 1 && await locator.evaluate(el =>
      el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el as HTMLElement).innerText)
      .then(actual => normalize(actual) === normalize(value)), reason, 5000);
  }

  async upload(input: Locator, files: string | string[], reason: string, options?: { reselect: true }) {
    await this.wait(async () => await input.count() === 1 && await input.isEnabled({ timeout: 1000 }), reason);
    const control = await input.elementHandle({ timeout: 1500 });
    try {
      this.guard();
      if (options?.reselect) {
        // Chromium can suppress change when an input still holds the same file. Reset
        // only the single-file picker, without dispatching an empty change event.
        const cleared = await control.evaluate(node => {
          if (!(node instanceof HTMLInputElement) || node.type !== "file" || node.multiple || !node.isConnected) return false;
          node.value = "";
          return true;
        });
        if (!cleared || !await input.evaluateAll((matches, original) => matches.length === 1 && matches[0] === original, control))
          throw Error(reason);
        this.guard();
      }
      await control.setInputFiles(files, { timeout: 60_000 }).catch(() => { throw Error(reason); });
    } finally {
      await control.dispose();
    }
    this.guard();
  }

  async choiceMatches(row: Locator, value: string) {
    // The AI tool selector can be nested inside the same row as the Yes/No radio group.
    const wrapper = visible(row.locator("label").filter({ hasText: exact(value) }));
    if (!await wrapper.count()) {
      const native = row.locator("select:visible");
      if (!await native.count()) return this.tagsMatch(row, [value]);
      const labels = await native.locator("option:checked").allTextContents();
      return labels.length === 1 && exact(value).test(labels[0]);
    }
    if (await wrapper.count() !== 1) return false;
    const radio = wrapper.locator('input[type="radio"]');
    return await radio.count() === 1 ? radio.isChecked({ timeout: 1500 })
      : await wrapper.getAttribute("aria-checked") === "true";
  }

  async choose(row: Locator, value: string, reason: string) {
    await this.ready(row, reason);
    const wrapper = visible(row.locator("label").filter({ hasText: exact(value) }));
    const native = row.locator("select:visible");
    if (!await wrapper.count() && await native.count() === 1) {
      const option = native.locator("option").filter({ hasText: exact(value) });
      await this.wait(async () => await option.count() === 1, reason);
      this.guard();
      await native.selectOption({ label: (await option.innerText()).trim() }, { timeout: 4000 });
      await this.wait(async () => exact(value).test(await native.locator("option:checked").innerText()), reason);
      return;
    }
    const combo = row.locator(".ant-select-selection:visible, [role=combobox]:visible");
    await this.wait(async () => await wrapper.count() === 1 || await combo.count() === 1, reason);
    if (!await wrapper.count()) return this.tags(row, [value], reason);
    const selected = () => this.choiceMatches(row, value);
    if (!await selected()) await this.click(wrapper, reason);
    await this.wait(selected, reason);
  }

  private selectedTags(row: Locator) {
    return row.locator(".ant-select-selection__choice__content, .ant-select-selection-item, .ant-select-selection-selected-value");
  }

  async tagsMatch(row: Locator, values: string[]) {
    if (await row.count() !== 1) return false;
    const actual = (await this.selectedTags(row).allTextContents()).map(normalize);
    return actual.length === values.length && values.every(wanted => actual.some(label => choice(wanted).test(label)));
  }

  async tags(row: Locator, values: string[], reason: string) {
    const combo = row.locator(".ant-select-selection:visible, [role=combobox]:visible");
    await this.ready(combo, reason);
    const selected = this.selectedTags(row);
    const read = async () => (await selected.allTextContents()).map(normalize);
    const matches = () => this.tagsMatch(row, values);
    if (await matches()) return;
    for (const entry of await read()) {
      if (values.some(name => choice(name).test(entry))) continue;
      const item = selected.filter({ hasText: exact(entry) });
      await this.click(item.locator("..").locator(".ant-select-selection__choice__remove, .ant-select-selection-item-remove"), reason);
      await this.wait(async () => !(await read()).includes(entry), reason);
    }
    const dropdown = this.page.locator(".ant-select-dropdown:visible:not(.ant-select-dropdown-hidden), [role=listbox]:visible:not(.ant-select-dropdown *)");
    for (const value of values) {
      const contains = async () => (await read()).some(name => choice(value).test(name));
      if (await contains()) continue;
      // An asynchronous form refresh can discard a choice while closing the dropdown.
      // Re-read first: clicking an already selected multi-select option would remove it.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (await combo.getAttribute("aria-expanded") !== "true") await this.click(combo, reason);
        const options = visible(dropdown.locator('[role=option], .ant-select-dropdown-menu-item, .panel-item > p:first-child'))
          .filter({ hasText: choice(value) });
        await this.ready(options, reason + " 请在官网核对「" + value + "」。");
        if (!await contains()) await this.click(options, reason);
        await this.until(contains, 5000);
        if (await dropdown.count()) {
          this.guard();
          await combo.press("Escape", { timeout: 2000 });
        }
        await this.wait(async () => !await dropdown.count(), reason, 5000);
        if (await contains()) break;
        if (attempt) throw Error(reason + " 官网未保留「" + value + "」。");
        await this.idle(row);
      }
    }
    await this.wait(matches, reason);
  }
}

function escapePattern(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function exact(value: string) {
  return new RegExp("^\\s*" + escapePattern(value) + "\\s*$", "u");
}

// NetEase appends the English tag to a selected Chinese genre (e.g. 流行 Pop).
function choice(value: string) {
  return new RegExp(exact(value).source.replace(/\\s\*\$$/u, "(?:\\s+[a-zA-Z].*)?\\s*$"), "u");
}
