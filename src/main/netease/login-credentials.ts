import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { neteaseCredentials, type NeteaseCredentialStatus } from "../../shared/netease-login";
import { CredentialVault } from "../credentials";

const stored = neteaseCredentials.omit({ accountId: true }).extend({ revision: z.uuid(), version: z.literal(1) });
const unavailable = "TIANYIN_PHONE_INVALID";
export type NeteaseAccount = { id: string; provider: string };

function binding(account: NeteaseAccount) {
  if (account.provider !== "netease" && account.provider !== "netease_tianyin") throw Error("TIANYIN_ACCOUNT_REQUIRED");
  return { accountId: z.uuid().parse(account.id).toLowerCase(), providerId: account.provider, remoteSubject: "netease-phone-v1" };
}

export class NeteaseLoginCredentials {
  private directory: string;
  private vault: CredentialVault;
  constructor(root: string, storage: ConstructorParameters<typeof CredentialVault>[1]) {
    this.directory = path.join(root, "credentials", "netease-login");
    this.vault = new CredentialVault(this.directory, storage);
  }

  has(id: string) {
    return z.uuid().safeParse(id).success && fs.existsSync(path.join(this.directory, id.toLowerCase() + ".bin"));
  }

  read(account: NeteaseAccount) {
    const key = binding(account);
    try {
      return stored.parse(JSON.parse(this.vault.get(key)));
    } catch { throw Error(unavailable); }
  }

  status(account: NeteaseAccount): NeteaseCredentialStatus {
    binding(account);
    const configured = this.has(account.id);
    try {
      const available = this.vault.isAvailable();
      if (!available || !configured) return { configured, available };
      const { phone } = this.read(account);
      return { configured, available, maskedPhone: phone.slice(0, 3) + "****" + phone.slice(-4) };
    } catch { return { configured, available: false }; }
  }

  save(account: NeteaseAccount, raw: unknown) {
    const key = binding(account);
    const input = neteaseCredentials.safeParse(raw);
    if (!input.success || input.data.accountId !== account.id) throw Error(unavailable);
    const { phone, password, consent } = input.data;
    try {
      this.vault.put(key, JSON.stringify({ phone, password, consent, version: 1, revision: randomUUID() }));
    } catch { throw Error(unavailable); }
    return this.status(account);
  }

  clear(id: string) {
    const accountId = z.uuid().parse(id).toLowerCase();
    try {
      this.vault.delete({ accountId, providerId: "netease", remoteSubject: "netease-phone-v1" });
    } catch { throw Error(unavailable); }
  }
}
