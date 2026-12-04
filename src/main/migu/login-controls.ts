import {
  miguLoginSchemas,
  type MiguCreatorIdentity,
  type MiguPasswordLogin,
} from "../../shared/migu-login";
import type { MiguLoginCredentials } from "./login-credentials";
import type { MiguPublication } from "./publication";

type ControlMethod = keyof typeof miguLoginSchemas;
type Options = {
  credentials: MiguLoginCredentials;
  publication: Pick<MiguPublication, "cancelPasswordLogin" | "confirmIdentity" | "hasBoundIdentity" | "bindLogin">;
  workspace: () => string;
  account: (accountId: string) => Promise<{ provider: string }>;
  readCreator: (accountId: string) => Promise<Omit<MiguCreatorIdentity, "confirmed"> | null>;
};

export function isMiguLoginMethod(method: string): method is ControlMethod {
  return Object.hasOwn(miguLoginSchemas, method);
}

export class MiguLoginControls {
  private readonly deleting = new Set<string>();

  constructor(private readonly options: Options) {}

  private accountCheck(accountId: string, signal?: AbortSignal) {
    const workspace = this.options.workspace();
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (this.options.workspace() !== workspace) throw Error("WORKSPACE_CHANGED");
      if (this.deleting.has(accountId)) throw Error("MIGU_ACCOUNT_REQUIRED");
    };
    return async () => {
      assertCurrent();
      const account = await this.options.account(accountId);
      assertCurrent();
      if (account.provider !== "migu") throw Error("MIGU_ACCOUNT_REQUIRED");
    };
  }

  passwordLogin(accountId: string, signal: AbortSignal): MiguPasswordLogin | undefined {
    if (!this.options.credentials.has(accountId)) return;
    const verifyAccount = this.accountCheck(accountId, signal);
    const { credentials } = this.options;
    return async () => {
      await verifyAccount();
      signal.throwIfAborted();
      const { username, password, revision } = credentials.read(accountId);
      return { username, password, check: async () => {
        await verifyAccount();
        signal.throwIfAborted();
        credentials.assertCurrent(accountId, revision);
      } };
    };
  }

  async action(method: ControlMethod, raw: unknown) {
    const input = miguLoginSchemas[method].parse(raw);
    const { accountId } = input;
    const { credentials, publication } = this.options;
    const verifyAccount = this.accountCheck(accountId);
    await verifyAccount();
    switch (method) {
      case "migu.credentials.status":
        return credentials.status(accountId);
      case "migu.credentials.read": {
        const { username, password } = credentials.read(accountId);
        return { username, password };
      }
      case "migu.credentials.save": {
        const saved = credentials.save(miguLoginSchemas[method].parse(raw));
        publication.cancelPasswordLogin(accountId);
        return saved;
      }
      case "migu.credentials.clear":
        publication.cancelPasswordLogin(accountId);
        return credentials.clear(accountId);
      case "migu.identity.read": {
        const identity = await this.options.readCreator(accountId);
        await verifyAccount();
        return identity && { ...identity, confirmed: publication.hasBoundIdentity(accountId, "creator:" + identity.creatorId) };
      }
      case "migu.identity.confirm": {
        const { creatorId } = miguLoginSchemas[method].parse(raw);
        const identity = await this.options.readCreator(accountId);
        await verifyAccount();
        if (identity?.creatorId !== creatorId) throw Error("MIGU_IDENTITY_UNVERIFIED");
        publication.bindLogin(accountId, "creator:" + creatorId);
        return { ...identity, confirmed: true };
      }
      case "migu.run.confirmIdentity":
        publication.confirmIdentity(accountId, miguLoginSchemas[method].parse(raw).confirmationId);
        return null;
    }
  }

  async deleteAccount<T extends { ok: boolean }>(accountId: string, remove: () => Promise<T>): Promise<T> {
    if (this.deleting.has(accountId)) throw Error("MIGU_RUN_BUSY");
    this.deleting.add(accountId);
    this.options.publication.cancelPasswordLogin(accountId);
    try {
      const result = await remove();
      if (result.ok && this.options.credentials.has(accountId)) this.options.credentials.clear(accountId);
      return result;
    } finally {
      this.deleting.delete(accountId);
    }
  }
}
