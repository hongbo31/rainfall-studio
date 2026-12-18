import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { MembershipLoginFields } from "../shared/membership";

type SavedLogin = MembershipLoginFields & { accountId: string; origin: string };
type CredentialStorage = Pick<Electron.SafeStorage,
  "isAsyncEncryptionAvailable" | "encryptStringAsync" | "decryptStringAsync" | "getSelectedStorageBackend">;

export function createMembershipLoginStore(filename: string, storage: CredentialStorage) {
  let writes = Promise.resolve();
  const available = async () => await storage.isAsyncEncryptionAvailable() &&
    (process.platform !== "linux" || storage.getSelectedStorageBackend() !== "basic_text");

  async function read(origin: string): Promise<SavedLogin | null> {
    try {
      if (!await available()) return null;
      const { result } = await storage.decryptStringAsync(await fs.readFile(filename));
      const saved = JSON.parse(result) as Partial<SavedLogin> | null;
      if (saved?.origin !== origin || typeof saved.accountId !== "string" || !saved.accountId ||
        typeof saved.username !== "string" || !saved.username || saved.username.length > 32 ||
        typeof saved.password !== "string" || !saved.password || saved.password.length > 1024) return null;
      return { origin, accountId: saved.accountId, username: saved.username, password: saved.password };
    } catch { return null; }
  }

  async function save(saved: SavedLogin) {
    if (!await available()) return;
    const encrypted = await storage.encryptStringAsync(JSON.stringify(saved));
    await fs.mkdir(path.dirname(filename), { recursive: true });
    const temporary = filename + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(temporary, encrypted, { flag: "wx", mode: 0o600 });
      await fs.rename(temporary, filename);
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  }

  function write(operation: () => Promise<void>) {
    writes = writes.then(operation).catch(() => undefined);
    return writes;
  }

  return {
    async read(origin: string): Promise<MembershipLoginFields | null> {
      await writes;
      const saved = await read(origin);
      return saved ? { username: saved.username, password: saved.password } : null;
    },
    remember(origin: string, accountId: string, username: unknown, password: unknown) {
      return write(async () => {
        if (typeof username !== "string" || !username.trim() || username.trim().length > 32 ||
          typeof password !== "string" || !password || password.length > 1024) return;
        await save({ origin, accountId, username: username.trim(), password });
      });
    },
    forget(origin: string) {
      return write(async () => {
        if (await read(origin)) await fs.unlink(filename);
      });
    },
    changePassword(origin: string, accountId: string, password: unknown) {
      return write(async () => {
        if (typeof password !== "string" || !password || password.length > 1024) return;
        const saved = await read(origin);
        if (saved?.accountId === accountId) await save({ ...saved, password });
      });
    },
  };
}

export type MembershipLoginStore = ReturnType<typeof createMembershipLoginStore>;
