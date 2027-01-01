import { readFileSync } from "node:fs";

export function sharedRelayUrl(file, now) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch { return; }
  if (!value || !Number.isSafeInteger(value.updated) || now < value.updated || now - value.updated > 35_000) return;
  if (!/^https:\/\/(?:[a-z0-9-]+\.)+cpolar\.(?:top|cn|io)$/i.test(value.origin)) return;
  const match = /^turn:(?:[a-z0-9-]+\.)+cpolar\.(?:top|cn|io):([1-9][0-9]{0,4})\?transport=tcp$/i.exec(value.endpoint);
  if (match && Number(match[1]) <= 65535) return value.endpoint;
}
