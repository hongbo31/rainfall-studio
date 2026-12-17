import fs from "node:fs";
import path from "node:path";

export function membershipServiceConfigPath(localAppData = process.env.LOCALAPPDATA, appData = process.env.APPDATA) {
  const profile = process.platform === "win32" && localAppData && path.isAbsolute(localAppData)
    ? localAppData
    : appData && path.isAbsolute(appData) ? appData : undefined;
  return profile ? path.join(profile, "RainfallStudio", "membership-service.json") : undefined;
}

export function readMembershipServiceEndpoint(filename: string | undefined) {
  if (!filename) return undefined;
  let value: unknown;
  try { value = JSON.parse(fs.readFileSync(filename, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw Error("会员服务地址配置文件无法读取。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    (value as Record<string, unknown>).version !== 1 || typeof (value as Record<string, unknown>).url !== "string") {
    throw Error("会员服务地址配置格式无效，请重新设置服务地址。");
  }
  return ((value as { url: string }).url).trim();
}
