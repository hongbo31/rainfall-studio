import fs from "node:fs";
import path from "node:path";
import type { RpcResult } from "../shared/contracts";
import { internetRemoteInputs, remoteSmsBody } from "../shared/internet-remote-assist";

const messages: Record<string, string> = {
  REMOTE_UNCONFIGURED: "此客户端尚未配置公网远控服务。",
  UNAUTHORIZED: "远控账号验证失败，请检查登录和服务配置。",
  DEVICE_OFFLINE: "请在手机打开 Rainfall 远控 App，等待设备上线。",
  DEVICE_BUSY: "这台手机已有连接请求，请先结束该会话。",
  DEVICE_LIMIT: "设备数量已达上限，请先移除不用的设备。",
  SESSION_ENDED: "远控会话已结束。",
  MEMBERSHIP_REQUIRED: "请登录有效的工作坊账号。",
  REQUEST_FAILED: "公网远控请求失败，请稍后重试。",
  SMS_COPY_FAILED: "无法写入剪贴板，请选中文本后复制。",
};

export function resolveInternetRemoteSettings(env = process.env): { url?: string; key?: string } {
  if (env.RAINFALL_REMOTE_URL) return { url: env.RAINFALL_REMOTE_URL.trim(), key: env.RAINFALL_REMOTE_CONTROLLER_KEY };
  if (!env.LOCALAPPDATA) return {};
  try {
    const file = path.join(env.LOCALAPPDATA, "RainfallStudioLauncher", "internet-remote-trial.json");
    if (fs.statSync(file).size > 2048) return {};
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof value.origin === "string" && typeof value.controller === "string" && /^[A-Za-z0-9_-]{43}$/.test(value.controller)) {
      return { url: value.origin, key: value.controller };
    }
  } catch { /* A workstation without a trial uses its explicit runtime configuration. */ }
  return {};
}

export function createInternetRemoteAssist({ url, key, tokenForOrigin, available, openExternal, writeClipboard, fetcher = fetch }: {
  url?: string;
  key?: string;
  tokenForOrigin: (url: URL) => string | undefined;
  available: () => boolean;
  openExternal?: (url: string) => Promise<void>;
  writeClipboard?: (text: string) => Promise<void> | void;
  fetcher?: typeof fetch;
}) {
  let origin: URL | undefined;
  try {
    const parsed = new URL(url ?? "");
    if (parsed.protocol === "https:" && parsed.pathname === "/" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) origin = parsed;
  } catch { /* The feature reports a missing endpoint in the UI. */ }
  const downloadUrl = origin ? new URL("/Rainfall-Remote.apk", origin).href : undefined;
  function error(code: string): RpcResult {
    return { ok: false, error: { code, message: messages[code] ?? messages.REQUEST_FAILED } };
  }
  return async (action: unknown, input: unknown): Promise<RpcResult> => {
    if (action === "status") return { ok: true, value: { configured: Boolean(origin), downloadUrl } };
    if (!origin) return error("REMOTE_UNCONFIGURED");
    if (!available()) return error("MEMBERSHIP_REQUIRED");
    if (action === "copySms") {
      const body = remoteSmsBody.safeParse(input);
      if (!body.success || !writeClipboard) return error("SMS_COPY_FAILED");
      try {
        await writeClipboard(body.data);
        return { ok: true, value: null };
      } catch { return error("SMS_COPY_FAILED"); }
    }
    if (action === "download") {
      try {
        if (!openExternal || !downloadUrl) return error("REQUEST_FAILED");
        await openExternal(downloadUrl);
        return { ok: true, value: null };
      } catch { return error("REQUEST_FAILED"); }
    }
    if (typeof action !== "string" || !Object.hasOwn(internetRemoteInputs, action)) return error("INVALID_REQUEST");
    const body = internetRemoteInputs[action as keyof typeof internetRemoteInputs].safeParse(input);
    if (!body.success) return error("INVALID_REQUEST");
    const token = key && /^[A-Za-z0-9_-]{43}$/.test(key) ? key : tokenForOrigin(origin);
    if (!token) return error("UNAUTHORIZED");
    try {
      const response = await fetcher(new URL(`/v1/remote/desk/${action}`, origin), {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body.data), redirect: "error", signal: AbortSignal.timeout(7_000),
      });
      const data = await response.json();
      if (!response.ok) return error(typeof data.code === "string" && Object.hasOwn(messages, data.code) ? data.code : "REQUEST_FAILED");
      if (action === "pair" && /^[A-Za-z0-9_-]{43}$/.test(data.code)) {
        const invite = new URL("rainfall-remote://pair");
        invite.searchParams.set("server", origin.origin);
        invite.searchParams.set("code", data.code);
        return { ok: true, value: { invite: invite.href, expiresAt: data.expiresAt } };
      }
      return { ok: true, value: data };
    } catch { return error("REQUEST_FAILED"); }
  };
}
