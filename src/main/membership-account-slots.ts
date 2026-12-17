import { randomUUID } from "node:crypto";
import type { RpcResult } from "../shared/contracts";
import type { createMembershipAccess } from "./membership";

type LocalAccount = { id: string; provider: string; memberId?: string; slotId?: string };
type AccountInput = { id?: string; requestId?: string; provider: string; name: string; dailyLimit: number };
const failure = (code: string, message: string): RpcResult => ({ ok: false, error: { code, message } });
const ownershipError = () => failure("ACCOUNT_SLOT_OWNER_MISMATCH", "该平台账号属于另一会员。");

export function createManagedAccountSlots(
  access: ReturnType<typeof createMembershipAccess>,
  rpc: (method: string, input?: object) => Promise<RpcResult>,
  workspace: () => number,
) {
  let pending: Promise<unknown> = Promise.resolve();
  const releases = new Map<string, string>();

  function serial(operation: () => Promise<RpcResult>) {
    const next = pending.then(operation);
    pending = next.catch(() => undefined);
    return next;
  }

  async function releasePending(memberId: string) {
    const generation = workspace();
    const recorded = await rpc("internal.membershipAccount.deletedSlots", { memberId });
    if (recorded.ok) {
      for (const { id, slotId } of recorded.value as { id: string; slotId: string }[]) {
        const result = await access.accountSlot("release", { slotId }, memberId);
        if (result.ok || result.error.code === "ACCOUNT_SLOT_MISSING") {
          if (workspace() !== generation) return;
          await rpc("internal.membershipAccount.clearDeletedSlot", { id, slotId, memberId });
          releases.delete(slotId);
        }
      }
    }
    for (const [slotId, owner] of releases) {
      if (memberId !== owner) continue;
      const result = await access.accountSlot("release", { slotId }, owner);
      if (result.ok || result.error.code === "ACCOUNT_SLOT_MISSING") releases.delete(slotId);
    }
  }

  async function register(account: LocalAccount, memberId: string, libraryId: string, generation: number, draft?: AccountInput) {
    if (account.memberId && account.memberId !== memberId) return ownershipError();
    if (account.slotId) {
      const confirmed = await access.accountSlot("confirm", { slotId: account.slotId }, memberId);
      if (confirmed.ok || !["ACCOUNT_SLOT_EXPIRED", "ACCOUNT_SLOT_MISSING"].includes(confirmed.error.code)) return confirmed;
    }
    const reserved = await access.accountSlot("reserve", {
      provider: account.provider, libraryId, localAccountId: account.id, requestId: randomUUID(),
    }, memberId);
    if (!reserved.ok) return reserved;
    const { slotId } = reserved.value;
    if (workspace() !== generation || access.memberId() !== memberId) {
      releases.set(slotId, memberId);
      return failure("WORKSPACE_CHANGED", "工作区已切换，请重新操作。");
    }
    if (draft) {
      const result = await rpc("internal.membershipAccount.create", {
        id: account.id, provider: draft.provider, name: draft.name, dailyLimit: draft.dailyLimit,
      });
      if (!result.ok) {
        releases.set(slotId, memberId);
        await releasePending(memberId);
        return result;
      }
    }
    if (workspace() !== generation || access.memberId() !== memberId) {
      return failure("WORKSPACE_CHANGED", "工作区已切换，请重新操作。");
    }
    const stored = await rpc("internal.membershipAccount.setSlot", { id: account.id, memberId, slotId });
    if (!stored.ok) return stored;
    return access.accountSlot("confirm", { slotId }, memberId);
  }

  async function save(input: AccountInput) {
    return serial(async () => {
      const memberId = access.memberId();
      if (!memberId) return access.denied();
      const generation = workspace();
      await releasePending(memberId);
      const library = await rpc("internal.membershipAccount.library");
      if (!library.ok) return library;
      const id = input.id ?? input.requestId ?? randomUUID();
      const existing = await rpc("internal.membershipAccount.get", { id });
      if (!existing.ok) return existing;
      const account: LocalAccount | null = existing.value;
      if (input.id && !account) return failure("ACCOUNT_SLOT_MISSING", "平台账号不存在。");
      if (account && account.provider !== input.provider) return failure("IDENTITY_IMMUTABLE", "已保存的平台账号不能更换平台。");
      if (account?.memberId && account.memberId !== memberId) return ownershipError();
      const listed = await rpc("internal.membershipAccount.list", { provider: input.provider });
      if (!listed.ok) return listed;
      if (!account) {
        for (const previous of listed.value as LocalAccount[]) {
          if (previous.slotId || previous.memberId && previous.memberId !== memberId) continue;
          const enrolled = await register(previous, memberId, library.value, generation);
          if (!enrolled.ok) return enrolled;
        }
      }
      const registered = await register(account ?? { id, provider: input.provider }, memberId, library.value, generation, account ? undefined : input);
      if (!registered.ok) return registered;
      if (workspace() !== generation || access.memberId() !== memberId) return failure("WORKSPACE_CHANGED", "工作区已切换，请重新操作。");
      return rpc("account.save", { id, provider: input.provider, name: input.name, dailyLimit: input.dailyLimit });
    });
  }

  async function remove(input: { accountId: string; confirmed: true }) {
    return serial(async () => {
      const memberId = access.memberId();
      if (!memberId) return access.denied();
      const existing = await rpc("internal.membershipAccount.get", { id: input.accountId });
      if (!existing.ok) return existing;
      const account: LocalAccount | null = existing.value;
      if (account?.memberId && account.memberId !== memberId) return ownershipError();
      const result = await rpc("account.delete", input);
      if (result.ok && account?.slotId) releases.set(account.slotId, memberId);
      await releasePending(memberId);
      return result;
    });
  }

  async function authorize(id: string, platformKey: string, moduleKey = "platform-accounts") {
    return serial(async () => {
      const memberId = access.memberId();
      if (!memberId) return access.denied();
      const generation = workspace();
      await releasePending(memberId);
      const early = await access.checkOperation({ operation: "account.open", moduleKey, platformKeys: [platformKey] });
      if (!early.ok) return early;
      const existing = await rpc("internal.membershipAccount.get", { id });
      if (!existing.ok) return existing;
      const account: LocalAccount | null = existing.value;
      if (!account) return failure("ACCOUNT_SLOT_MISSING", "平台账号不存在。");
      if (account.memberId && account.memberId !== memberId) return ownershipError();
      const library = await rpc("internal.membershipAccount.library");
      if (!library.ok) return library;
      const registered = await register(account, memberId, library.value, generation);
      if (!registered.ok) return registered;
      if (workspace() !== generation || access.memberId() !== memberId) return failure("WORKSPACE_CHANGED", "工作区已切换，请重新操作。");
      return access.checkOperation({ operation: "account.open", moduleKey, platformKeys: [platformKey],
        accountSlotIds: [registered.value.slotId] });
    });
  }

  return { save, remove, authorize };
}
