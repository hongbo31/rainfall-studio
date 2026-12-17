import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const devicePattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function membershipDevicePath(appData: string, localAppData = process.env.LOCALAPPDATA) {
  const profile = process.platform === "win32" && localAppData && path.isAbsolute(localAppData) ? localAppData : appData;
  return path.join(profile, "RainfallStudio", "membership-device-id");
}

export async function readMembershipDeviceId(filename: string) {
  async function read() {
    const value = (await fs.readFile(filename, "utf8")).trim();
    if (!devicePattern.test(value)) throw Error("MEMBERSHIP_DEVICE_ID_INVALID");
    return value;
  }

  try { return await read(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await fs.mkdir(path.dirname(filename), { recursive: true });
  const id = randomUUID();
  const staged = filename + "." + id + ".tmp";
  try {
    await fs.writeFile(staged, id + "\n", { flag: "wx", mode: 0o600 });
    // Publish the completed file without overwriting a device ID from another window.
    try { await fs.link(staged, filename); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return await read();
    }
    return id;
  } finally {
    await fs.unlink(staged).catch(() => undefined);
  }
}
