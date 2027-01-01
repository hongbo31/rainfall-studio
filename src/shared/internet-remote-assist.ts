import { z } from "zod";

export const internetRemoteInputs = {
  list: z.strictObject({}),
  pair: z.strictObject({}),
  ice: z.strictObject({}),
  start: z.strictObject({ deviceId: z.uuid(), sdp: z.string().min(1).max(48_000) }),
  poll: z.strictObject({ id: z.uuid() }),
  stop: z.strictObject({ id: z.uuid() }),
  remove: z.strictObject({ deviceId: z.uuid() }),
};
const credentialText = /验证码|校验码|认证码|登录码|确认码|授权码|安全码|动态码|动态密码|一次性(?:代码|密码|口令)|(?:交易|支付|登录|账户|账号)密码|\b(?:OTP|2FA|MFA|PIN|(?:verification|security|authentication|sign[- ]?in|access)\s+code|passcode|password|one[- ]time\s+(?:code|pass(?:word|code)))\b/iu;
const remoteText = z.string().max(2400).refine(value =>
  Boolean(value.trim()) && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value));
// OCR and flow targets keep their existing credential filter; live SMS sync does not.
export const remoteSmsBody = remoteText.refine(value => !credentialText.test(value));
export const remoteSmsContent = remoteText;

export const smsAlertLabels = { parcel: "快递取件", property: "物业通知", device: "设备告警", other: "其他提醒" } as const;
export const remoteSmsMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("sms-body"), text: remoteSmsContent }),
  z.strictObject({ type: z.literal("sms-alert"), category: z.enum(["parcel", "property", "device", "other"]) }),
]);

export function remoteSmsTextFile(bodies: readonly string[]) {
  return bodies.map(body => body.replace(/\r\n|\r|\n/g, "\r\n")).join("\r\n\r\n");
}

export type RemoteSmsRecord = {
  id: string;
  deviceId: string;
  deviceName: string;
  text: string;
  code: string;
  receivedAt: number;
};

const smsCodePattern = /(?<!\d)(\d{6}|\d{4})(?!\d)/g;
const smsCredentialPattern = /(?:验证码|校验码|认证码|登录码|确认码|授权码|安全码|动态码|动态密码|一次性(?:代码|密码|口令)|(?:verification|security|authentication|sign[- ]?in|access)[^\n]{0,12}code|\bOTP\b|\b2FA\b|\bMFA\b|\bpasscode\b)/giu;

function isLikelyDateOrYear(code: string, text: string, index: number) {
  if (code.length !== 4) return false;
  if (/^(?:19|20)\d{2}$/.test(code)) return true;
  const around = text.slice(Math.max(0, index - 12), index + 16);
  return /\d{4}\s*年|\d{1,2}\s*月|\d{1,2}\s*日|\d{1,2}:\d{2}/.test(around);
}

export function extractSmsCode(text: string) {
  if (!text) return "";
  const candidates = [...text.matchAll(smsCodePattern)].map(match => ({
    code: match[1],
    index: match.index ?? 0,
  })).filter(item => !isLikelyDateOrYear(item.code, text, item.index));
  if (!candidates.length) return "";

  const keywords = [...text.matchAll(smsCredentialPattern)].map(match => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  if (keywords.length) {
    let best: { code: string; distance: number } | undefined;
    for (const candidate of candidates) {
      const distance = keywords.reduce((minimum, keyword) => {
        if (candidate.index >= keyword.start && candidate.index <= keyword.end + 80) {
          return Math.min(minimum, candidate.index - keyword.end);
        }
        if (candidate.index < keyword.start) {
          return Math.min(minimum, keyword.start - candidate.index);
        }
        return minimum;
      }, Number.POSITIVE_INFINITY);
      if (distance <= 80 && (!best || distance < best.distance)) {
        best = { code: candidate.code, distance };
      }
    }
    if (best) return best.code;
  }

  return candidates.find(item => item.code.length === 6)?.code
    ?? candidates.find(item => item.code.length === 4)?.code
    ?? "";
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

export function remoteSmsCsv(records: readonly Pick<RemoteSmsRecord, "deviceName" | "text" | "code">[]) {
  const header = "设备名称,短信正文,验证码";
  const rows = records.map(record => [record.deviceName, record.text, record.code]
    .map(value => csvCell(value ?? "")).join(","));
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export type InternetRemoteAction = "inspectText" | "status" | "download" | "copySms" | "contractSms" | keyof typeof internetRemoteInputs;
export type InternetRemoteDevice = { id: string; number?: number; name: string; online: boolean; smsStatus?: string | null };

export type PageLine = { left: number; top: number; width: number; height: number; text: string };
