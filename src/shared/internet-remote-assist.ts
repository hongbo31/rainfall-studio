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
export const remoteSmsBody = z.string().max(2400).refine(value =>
  Boolean(value.trim()) && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value) && !credentialText.test(value));

export const smsAlertLabels = { parcel: "快递取件", property: "物业通知", device: "设备告警", other: "其他提醒" } as const;
export const remoteSmsMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("sms-body"), text: remoteSmsBody }),
  z.strictObject({ type: z.literal("sms-alert"), category: z.enum(["parcel", "property", "device", "other"]) }),
]);

export function remoteSmsTextFile(bodies: readonly string[]) {
  return bodies.map(body => body.replace(/\r\n|\r|\n/g, "\r\n")).join("\r\n\r\n");
}

export type InternetRemoteAction = "status" | "download" | "copySms" | keyof typeof internetRemoteInputs;
export type InternetRemoteDevice = { id: string; name: string; online: boolean };
