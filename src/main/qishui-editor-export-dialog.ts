import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { recordBrowserStep, traceBrowserOperation } from "./browser-step-log";

type Guard = () => void;
export const qishuiExportDialogTimeout = 90_000;
const qishuiExportModeValues = { "mixing-mastering": "MixingAIMastering", "ai-mastering": "AIMastering" } as const;
const qishuiMasteringStyleLabels = { standard: "标准风格", powerful: "强劲风格", warm: "温暖风格" } as const;
const settingsStage = '[data-export-stage="settings"]';

const qishuiExportSongName = (dialog: Locator) =>
  dialog.locator('[class*="songNameSection"] input[type="text"]').filter({ visible: true });

async function waitForDialog(guard: Guard, ready: () => Promise<boolean>, code: string) {
  return traceBrowserOperation("wait", code, code, qishuiExportDialogTimeout, async () => {
    const deadline = Date.now() + qishuiExportDialogTimeout;
    do {
      guard();
      if (await ready()) { guard(); return; }
      await delay(400);
    } while (Date.now() < deadline);
    throw Error(code);
  });
}

export async function waitForQishuiExportDialogReady(dialog: Locator, guard: Guard) {
  const confirmExport = dialog.locator('button[aria-label="确认导出"]')
    .or(dialog.getByRole("button", { name: "确认导出", exact: true }))
    .or(dialog.getByRole("button", { name: "导出", exact: true })).filter({ visible: true });
  const songName = qishuiExportSongName(dialog);
  const mixing = dialog.locator(`button[value="${qishuiExportModeValues["mixing-mastering"]}"]`).filter({ visible: true });
  const mastering = dialog.locator(`button[value="${qishuiExportModeValues["ai-mastering"]}"]`).filter({ visible: true });
  const coreControls = [
    ["dialog", dialog], ["song-name", songName], ["mixing-mode", mixing],
    ["mastering-mode", mastering], ["confirm-export", confirmExport],
  ] as const;
  const settingsControls = [
    ["start-time", dialog.getByText("开始时间", { exact: true })],
    ["end-time", dialog.getByText("结束时间", { exact: true })],
    ["mode-label", dialog.getByText("选择模式", { exact: true })],
    ["merge-mode", dialog.getByText("轨道合并", { exact: true })],
    ["trim-silence", dialog.getByText("去除首尾无声片段", { exact: true })],
    ["trim-checkbox", dialog.getByRole("checkbox")],
  ] as const;
  let stable = 0;
  let missingControl = "dialog";
  const blocked = (control: string) => {
    missingControl = control;
    stable = 0;
    return false;
  };
  const timeout = "QISHUI_EXPORT_DIALOG_CONTENT_UNAVAILABLE";
  try {
    await waitForDialog(guard, async () => {
      for (const [key, control] of coreControls) {
        const count = await control.count();
        if (count > 1) throw Error("QISHUI_EXPORT_DIALOG_AMBIGUOUS");
        if (count !== 1) return blocked(key);
      }
      const currentLayout = await dialog.locator(settingsStage).count() > 0 ||
        await confirmExport.getAttribute("aria-label") !== "确认导出" &&
        (await confirmExport.textContent())?.trim() === "导出";
      if (currentLayout) {
        for (const [key, control] of settingsControls) {
          if (await control.filter({ visible: true }).count() !== 1) return blocked(key);
        }
        if (await dialog.locator('input:not([type="checkbox"])').filter({ visible: true }).count() < 3)
          return blocked("time-inputs");
      }
      if (!await songName.isEnabled() || await songName.getAttribute("readonly") !== null)
        return blocked("song-name-not-editable");
      if (!await mixing.isEnabled()) return blocked("mixing-mode-disabled");
      if (!await mastering.isEnabled()) return blocked("mastering-mode-disabled");
      if (await confirmExport.getAttribute("aria-busy") === "true" || await dialog.getAttribute("aria-busy") === "true")
        return blocked("dialog-busy");
      return ++stable >= 3;
    }, timeout);
  } catch (error) {
    if (error instanceof Error && error.message === timeout)
      await recordBrowserStep("wait", "error", "export-dialog-blocked-control", {
        target: missingControl, code: error.message, timeoutMs: qishuiExportDialogTimeout });
    throw error;
  }
  return confirmExport;
}

export async function findQishuiExportDialog(page: Page, guard: Guard) {
  const heading = page.getByRole("heading", { name: "导出", exact: true })
    .or(page.locator('[class*="exportTitle"]').and(page.getByText("导出", { exact: true })));
  // Older editor builds can omit the heading and expose the settings through the mode buttons.
  const marker = heading.or(page.locator(settingsStage))
    .or(page.locator('button[value="MixingAIMastering"], button[value="AIMastering"]'));
  const dialog = page.locator('[role="dialog"][aria-modal="true"]').filter({ visible: true, has: marker });
  await waitForDialog(guard, async () => {
    const count = await dialog.count();
    if (count > 1) throw Error("QISHUI_EXPORT_DIALOG_AMBIGUOUS");
    return count === 1;
  }, "QISHUI_EXPORT_DIALOG_OPEN_TIMEOUT");
  const confirmExport = await waitForQishuiExportDialogReady(dialog, guard);
  return { dialog, confirmExport, songName: qishuiExportSongName(dialog) };
}

type ExportSettings = {
  title: string;
  exportMode: keyof typeof qishuiExportModeValues;
  masteringStyle: keyof typeof qishuiMasteringStyleLabels;
};

function hasSelectedChoice(choices: Locator, includePressed = true) {
  return choices.evaluateAll((nodes, pressed) => nodes.some(node =>
    (pressed && node.getAttribute("aria-pressed") === "true") || node.getAttribute("aria-checked") === "true" ||
    /(?:^|\s)(?:selected|active|checked)(?:[-_\s]|$)/iu.test(node.getAttribute("class") ?? "")), includePressed);
}

export async function configureQishuiExportDialog(
  { dialog, confirmExport, songName }: Awaited<ReturnType<typeof findQishuiExportDialog>>,
  { title, exportMode, masteringStyle }: ExportSettings, writingMode: "classic" | "ai", guard: Guard,
) {
  const classic = writingMode === "classic";
  const timeout = qishuiExportDialogTimeout;
  const wait = (check: () => Promise<boolean>, code: string) => waitForDialog(guard, check, code);
  const waitStable = (check: () => Promise<boolean>, code: string) => {
    let readbacks = 0;
    return wait(async () => {
      readbacks = await check() ? readbacks + 1 : 0;
      return readbacks >= 2;
    }, code);
  };
  const isReady = async (control: Locator) => await control.count() === 1 && await control.isEnabled();
  const isSelected = async (control: Locator) => await control.count() === 1 && await hasSelectedChoice(control);
  const titleMatches = async () => await songName.count() === 1 && await songName.inputValue() === title;
  const confirmReady = async () => await isReady(confirmExport) && await confirmExport.getAttribute("aria-busy") !== "true";
  const ensureTitle = async () => {
    await wait(() => isReady(songName), classic ? "QISHUI_EXPORT_SONG_NAME_FIELD_UNAVAILABLE" : "QISHUI_AI_EXPORT_NAME_UNAVAILABLE");
    if (!await titleMatches()) {
      guard();
      await traceBrowserOperation("click", "export-song-name", "export-song-name-input", timeout,
        () => songName.fill(title, { timeout }));
    }
    await waitStable(titleMatches, classic ? "QISHUI_EXPORT_SONG_NAME_UNVERIFIED" : "QISHUI_AI_EXPORT_NAME_UNVERIFIED");
  };

  await ensureTitle();
  const mode = dialog.locator(`button[value="${qishuiExportModeValues[exportMode]}"]`).filter({ visible: true });
  const modes = dialog.locator('button[value="MixingAIMastering"], button[value="AIMastering"], button[value="BasicMixing"]');
  const modeMatches = async () => !await hasSelectedChoice(modes) || await isSelected(mode);
  await wait(() => isReady(mode), classic ? "QISHUI_EXPORT_MODE_UNAVAILABLE" : "QISHUI_AI_EXPORT_MODE_UNAVAILABLE");
  guard();
  await traceBrowserOperation("click", "export-mode", "export-mode-option", timeout, () => mode.click({ timeout }));

  let styleScope = dialog;
  if (classic) {
    await waitStable(() => isSelected(mode), "QISHUI_EXPORT_MODE_UNVERIFIED");
    await ensureTitle();
    const section = dialog.locator('[class*="masteringStyleSection"]').filter({ visible: true });
    await wait(async () => await section.count() === 1, "QISHUI_EXPORT_STYLE_SECTION_UNAVAILABLE");
    const group = section.getByRole("radiogroup", { name: "母带风格选择", exact: true }).filter({ visible: true });
    await wait(async () => await group.count() === 1, "QISHUI_EXPORT_STYLE_GROUP_UNAVAILABLE");
    styleScope = group;
  }
  const style = styleScope.getByRole("radio", { name: qishuiMasteringStyleLabels[masteringStyle], exact: true })
    .filter({ visible: true });
  if (classic) {
    await wait(() => isReady(style), "QISHUI_EXPORT_STYLE_OPTION_UNAVAILABLE");
  } else {
    await waitStable(async () => {
      if (await style.count() > 1) throw Error("QISHUI_AI_EXPORT_STYLE_AMBIGUOUS");
      return await isReady(style) && await modeMatches();
    }, "QISHUI_AI_EXPORT_STYLE_UNAVAILABLE");
    await ensureTitle();
    await wait(() => isReady(style), "QISHUI_AI_EXPORT_STYLE_UNAVAILABLE");
  }
  guard();
  await traceBrowserOperation("click", "mastering-style", "mastering-style-option", timeout, () => style.click({ timeout }));

  if (classic) await waitStable(() => isSelected(style), "QISHUI_EXPORT_STYLE_SELECTION_UNVERIFIED");
  await ensureTitle();
  if (classic) {
    await wait(async () => await titleMatches() && await isSelected(mode) && await isSelected(style),
      "QISHUI_EXPORT_SETTINGS_UNVERIFIED");
    await waitStable(confirmReady, "QISHUI_EXPORT_CONFIRM_BUTTON_UNAVAILABLE");
  } else {
    // Older AI editor builds show no selected marker on any of the style radios.
    const styles = dialog.getByRole("radio");
    await waitStable(async () => await isReady(style) && await titleMatches() && await confirmReady() &&
      await modeMatches() &&
      (!await hasSelectedChoice(styles, false) || await isSelected(style)), "QISHUI_AI_EXPORT_SETTINGS_UNVERIFIED");
  }
}
