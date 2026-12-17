export type MembershipPolicySwitch = { enabled: boolean; label: string };
export type MembershipAccountPolicy = MembershipPolicySwitch & {
  maxAccounts: number;
  usedAccounts: number;
  reservedAccounts: number;
  remainingAccounts: number;
};

export type MembershipPolicySnapshot = {
  protocolVersion: 1;
  policyRevision: number;
  checkedAt?: string;
  modules: Record<string, MembershipPolicySwitch>;
  platforms: Record<string, MembershipPolicySwitch>;
  accounts: Record<string, MembershipAccountPolicy>;
};

export type MembershipPolicyRequest = {
  operation: string;
  moduleKey: string;
  platformKeys: readonly string[];
  accountSlotIds?: readonly string[];
};

export type MembershipPolicyFailure = {
  code: "MODULE_NOT_OPEN" | "POLICY_UNAVAILABLE";
  message: string;
  platformKey?: string;
  policyRevision?: number;
};

export class MembershipPolicyError extends Error {
  constructor(readonly failure: MembershipPolicyFailure) {
    super(failure.message);
  }
  get code() { return this.failure.code; }
}

export function membershipPolicyFailure(policy: MembershipPolicySnapshot | null | undefined, moduleKey: string,
  platformKeys: readonly string[] = []): MembershipPolicyFailure | undefined {
  if (policy === undefined) return;
  if (!policy || policy.protocolVersion !== 1) {
    return { code: "POLICY_UNAVAILABLE", message: "暂时无法校验开放权限" };
  }
  const denied = (key: string, label?: string): MembershipPolicyFailure => ({
    code: "MODULE_NOT_OPEN",
    message: (label ?? key) + "模块暂时未开放",
    platformKey: key,
    policyRevision: policy.policyRevision,
  });
  const module = Object.hasOwn(policy.modules, moduleKey) ? policy.modules[moduleKey] : undefined;
  if (!module?.enabled) return denied(moduleKey, module?.label);
  for (const key of platformKeys) {
    const platform = Object.hasOwn(policy.platforms, key) ? policy.platforms[key] : undefined;
    if (!platform?.enabled) return denied(key, platform?.label);
  }
}

export function workflowNodePlatformKey(nodeId: string): string | undefined {
  switch (nodeId) {
    case "doubao_lyrics": return "doubao_web";
    case "tianyin_lyrics": return "netease_tianyin";
    case "music:qishui_studio": return "miaoxiang";
    case "lyrics":
    case "creation": return nodeId;
    default: return /^(?:text|music|publish):([a-z][a-z0-9_-]*)$/.exec(nodeId)?.[1];
  }
}
