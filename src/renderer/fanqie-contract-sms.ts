import type {ContractSmsCode, ContractSmsSnapshot} from "../shared/fanqie-downloads";
import {extractSmsCode} from "../shared/internet-remote-assist";

// The remote SMS DataChannel terminates in this renderer and the same messages
// feed the 远控 → 短信同步 table. Keep an in-memory, pollable snapshot here so
// contract automation can diff against codes that already existed before it
// requested a new verification code. Nothing is persisted by this module.

const MAX_CODES = 20;
const channels = new Set<string>();
const codes = new Map<string, ContractSmsCode>();
let hasSms = false;

const credentialPattern = /(?:验证码|校验码|认证码|确认码|授权码|安全码|动态码|动态密码|verification\s+code|security\s+code|passcode|\bOTP\b)/iu;

function resolveContractCode(text: string, explicitCode?: string) {
  // The signing provider commonly writes “签署/签约/授权” and links in the same
  // message, so those words must not be used as rejection rules. Require an
  // actual credential context to avoid treating order/book numbers as codes.
  if (!credentialPattern.test(text)) return undefined;
  const candidate = (explicitCode && /^\d{6}$/u.test(explicitCode) ? explicitCode : extractSmsCode(text));
  return /^\d{6}$/u.test(candidate) ? candidate : undefined;
}

export function contractSmsConnection(session: string, connected: boolean) {
  if (connected) channels.add(session);
  else channels.delete(session);
}

export function ingestContractSms(text: string, receivedAt: number, explicitCode?: string) {
  if (typeof text !== "string" || !text.trim() || !Number.isFinite(receivedAt)) return;
  hasSms = true;
  const code = resolveContractCode(text, explicitCode);
  if (!code) return;
  // Re-broadcasts and inbox/notification duplicates keep the newest receipt.
  const previous = codes.get(code);
  codes.set(code, {code, receivedAt: Math.max(receivedAt, previous?.receivedAt ?? 0)});
  if (codes.size > MAX_CODES) {
    const oldest = [...codes.values()].sort((a, b) => a.receivedAt - b.receivedAt)[0];
    if (oldest) codes.delete(oldest.code);
  }
}

export function rememberContractSms(session: string, text: string, receivedAt: number, explicitCode?: string) {
  if (!session || !channels.has(session)) return;
  ingestContractSms(text, receivedAt, explicitCode);
}

export function getContractSmsSnapshot(): ContractSmsSnapshot {
  return {
    hasSms,
    codes: [...codes.values()].sort((a, b) => b.receivedAt - a.receivedAt),
    observedAt: Date.now(),
  };
}

export function resetContractSmsSnapshot() {
  codes.clear();
  hasSms = false;
}

// Send through the remote-assist bridge instead of a Fanqie account action. The
// signing inbox is process-wide and must work while the operator remains on the
// remote page or the Fanqie panel is temporarily unmounted.
export function pushContractSmsSnapshot() {
  if (typeof window === "undefined" || !window.rainfall?.internetRemoteAssist) return;
  const snapshot = getContractSmsSnapshot();
  void window.rainfall.internetRemoteAssist("contractSms", snapshot).catch(() => undefined);
}

export function contractSmsChannelCount() {
  return channels.size;
}
