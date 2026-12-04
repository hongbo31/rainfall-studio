import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  automationBrowserUpdateSchema, automationPlatformSchema, defaultAutomationBrowserMode,
  legacyAutomationBrowserModesSchema, type AutomationBrowserPreference,
} from "../shared/automation-browser";

function readPreferenceFile(file: string): unknown {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error("AUTOMATION_SETTINGS_UNAVAILABLE");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function createAutomationBrowserSettings(root: string) {
  const file = path.join(root, "automation-browser-mode.json");
  const legacyFile = path.join(root, "automation-browser-preferences.json");
  const read = (): AutomationBrowserPreference => {
    const saved = readPreferenceFile(file);
    if (saved !== undefined) return automationBrowserUpdateSchema.parse(saved);
    try {
      const previous = legacyAutomationBrowserModesSchema.safeParse(readPreferenceFile(legacyFile));
      if (previous.success && automationPlatformSchema.options.every(platform => previous.data[platform] === "visible")) {
        return { mode: "visible" };
      }
    } catch { /* Keep the background default if the retired preference cannot be read. */ }
    return { mode: defaultAutomationBrowserMode };
  };

  return {
    get() {
      try { return read().mode; }
      catch { return defaultAutomationBrowserMode; }
    },
    list: read,
    set(input: unknown) {
      const settings = automationBrowserUpdateSchema.parse(input);
      readPreferenceFile(file);
      const temporary = file + "." + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(temporary, JSON.stringify(settings), { flag: "wx", flush: true });
        fs.renameSync(temporary, file);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
      return settings;
    },
  };
}
