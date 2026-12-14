import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  miguLoginSchemas, miguLoginTerms,
  type MiguLoginCredentialInput, type MiguLoginCredentialStatus,
} from "../../shared/migu-login";
import { CredentialVault } from "../credentials";

type Storage = ConstructorParameters<typeof CredentialVault>[1];
const accountIdSchema = miguLoginSchemas["migu.credentials.status"].shape.accountId;
const saveSchema = miguLoginSchemas["migu.credentials.save"];
const storedSchema = saveSchema.omit({ accountId: true }).extend({
  revision: z.uuid(),
  version: z.literal(1),
  terms: z.strictObject({
    service: z.literal(miguLoginTerms.service),
    privacy: z.literal(miguLoginTerms.privacy),
  }),
});
type StoredCredentials = z.infer<typeof storedSchema>;

function binding(accountId: string) {
  return { accountId: accountId.toLowerCase(), providerId: "migu", remoteSubject: "migu-password-login" };
}

function masked(username: string): MiguLoginCredentialStatus {
  const characters = Array.from(username);
  const maskedUsername = characters.length > 4 ? characters[0] + "***" + characters.at(-1) : "***";
  return { configured: true, available: true, maskedUsername };
}

export class MiguLoginCredentials {
  private readonly root: string;
  private readonly vault: CredentialVault;

  constructor(dataRoot: string, private readonly storage: Storage) {
    this.root = path.join(dataRoot, "credentials", "migu-login");
    this.vault = new CredentialVault(this.root, storage);
  }

  private file(accountId: string) {
    return path.join(this.root, binding(accountId).accountId + ".bin");
  }

  private available() {
    try {
      return this.vault.isAvailable();
    } catch {
      return false;
    }
  }

  has(accountId: string): boolean {
    return accountIdSchema.safeParse(accountId).success && fs.existsSync(this.file(accountId));
  }

  status(accountId: string): MiguLoginCredentialStatus {
    const configured = this.has(accountId);
    const available = this.available();
    if (!configured || !available) return { configured, available };

    try {
      return masked(this.load(accountId).username);
    } catch {
      return { configured: true, available: false };
    }
  }

  save(input: MiguLoginCredentialInput): MiguLoginCredentialStatus {
    const parsed = saveSchema.safeParse(input);
    if (!parsed.success || !this.available()) throw Error("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
    const { accountId, username, password, consent } = parsed.data;
    const record: StoredCredentials = {
      username, password, consent, revision: randomUUID(), version: 1, terms: miguLoginTerms,
    };

    const file = this.file(accountId);
    const fileName = path.basename(file);
    let staging: string | undefined;
    try {
      fs.mkdirSync(this.root, { recursive: true });
      // Give concurrent writers their own vault files, then replace the account file atomically.
      staging = fs.mkdtempSync(path.join(this.root, ".pending-"));
      const accountBinding = binding(accountId);
      new CredentialVault(staging, this.storage).put(accountBinding, JSON.stringify(record));
      fs.renameSync(path.join(staging, fileName), file);
    } catch {
      throw Error("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
    } finally {
      if (staging) {
        try {
          fs.rmSync(path.join(staging, fileName), { force: true });
          fs.rmSync(path.join(staging, fileName + ".tmp"), { force: true });
          fs.rmdirSync(staging);
        } catch {
          // A cleanup failure leaves only encrypted staging data.
        }
      }
    }

    return masked(username);
  }

  clear(accountId: string): MiguLoginCredentialStatus {
    if (!accountIdSchema.safeParse(accountId).success) throw Error("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
    try {
      this.vault.delete(binding(accountId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
    }
    return { configured: false, available: this.available() };
  }

  private load(accountId: string, missingError = "MIGU_LOGIN_CREDENTIALS_REQUIRED"): StoredCredentials {
    try {
      return storedSchema.parse(JSON.parse(this.vault.get(binding(accountId))));
    } catch {
      throw Error(this.has(accountId) ? "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE" : missingError);
    }
  }

  read(accountId: string): { username: string; password: string; revision: string } {
    if (!accountIdSchema.safeParse(accountId).success) throw Error("MIGU_LOGIN_CREDENTIALS_UNAVAILABLE");
    if (!this.has(accountId)) throw Error("MIGU_LOGIN_CREDENTIALS_REQUIRED");
    const { username, password, revision } = this.load(accountId);
    return { username, password, revision };
  }

  assertCurrent(accountId: string, revision: string): void {
    const changed = "MIGU_LOGIN_CONFIG_CHANGED";
    if (!this.has(accountId) || this.load(accountId, changed).revision !== revision) throw Error(changed);
  }
}
