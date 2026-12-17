import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AccountProviderSchema, PlatformAccountSaveSchema } from "../shared/platform-accounts";
import type { Row } from "./database";
import type { Studio } from "./studio";

const librarySetting = "membership-account-library";
const slotPrefix = "membership-account-slot:";
const slotKey = (id: string) => slotPrefix + id;
const idSchema = z.strictObject({ id: z.uuid() });
const identity = z.strictObject({ memberId: z.uuid(), slotId: z.uuid() });

export function membershipAccountAction(studio: Studio, action: string, input: unknown) {
  const repo = studio.repo;
  const isDeleted = (id: string) => Boolean(repo.db.prepare(
    "SELECT 1 FROM accounts WHERE id=? AND json_extract(data, '$.deleted')=1",
  ).get(id));
  const metadata = (row: Row) => ({
    id: row.id, provider: row.provider,
    ...identity.safeParse(repo.maybe("settings", slotKey(row.id))?.value).data,
  });
  if (action === "library") {
    z.strictObject({}).parse(input);
    return repo.transaction(() => {
      const existing = z.uuid().safeParse(repo.maybe("settings", librarySetting)?.value);
      if (existing.success) return existing.data;
      const value = randomUUID();
      repo.save("settings", { id: librarySetting, value });
      return value;
    });
  }
  if (action === "list") {
    const { provider } = z.strictObject({ provider: AccountProviderSchema.optional() }).parse(input);
    return repo.all("accounts").filter(row => !row.deleted && (!provider || row.provider === provider)).map(metadata);
  }
  if (action === "get") {
    const { id } = idSchema.parse(input);
    const row = repo.maybe("accounts", id);
    return row && !row.deleted ? metadata(row) : null;
  }
  if (action === "deletedSlots") {
    const { memberId } = identity.pick({ memberId: true }).parse(input);
    return repo.settingsByPrefix(slotPrefix, { path: "$.value.memberId", values: [memberId] }).flatMap(row => {
      const id = row.id.slice(slotPrefix.length), parsed = identity.safeParse(row.value);
      return parsed.success && isDeleted(id) ? [{ id, slotId: parsed.data.slotId }] : [];
    });
  }
  if (action === "clearDeletedSlot") {
    const { id, memberId, slotId } = idSchema.extend(identity.shape).parse(input);
    return repo.transaction(() => {
      const current = identity.safeParse(repo.maybe("settings", slotKey(id))?.value).data;
      if (!isDeleted(id) || current?.memberId !== memberId || current.slotId !== slotId) return false;
      repo.db.prepare("DELETE FROM settings WHERE id=?").run(slotKey(id));
      return true;
    });
  }
  if (action === "create") {
    const { id, provider, name, dailyLimit } = PlatformAccountSaveSchema.required({ id: true }).parse(input);
    return repo.transaction(() => {
      const row = repo.maybe("accounts", id);
      if (isDeleted(id) || row && row.provider !== provider) throw Error("IDENTITY_IMMUTABLE");
      return row ?? studio.savePlatformAccount({ provider, name, dailyLimit }, id);
    });
  }
  if (action === "setSlot") {
    const { id, ...value } = idSchema.extend(identity.shape).parse(input);
    return repo.transaction(() => {
      const row = repo.maybe("accounts", id);
      if (!row || row.deleted) throw Error("ACCOUNT_NOT_FOUND");
      const current = metadata(row);
      if (current.memberId && current.memberId !== value.memberId) throw Error("ACCOUNT_SLOT_OWNER_MISMATCH");
      repo.save("settings", { id: slotKey(id), value });
      return metadata(row);
    });
  }
  throw Error("METHOD_NOT_ALLOWED");
}
