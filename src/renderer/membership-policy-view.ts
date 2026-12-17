import type { MembershipPolicySnapshot } from "../shared/membership-policy";

export interface MembershipPolicyAccess {
  required: boolean;
  policy?: MembershipPolicySnapshot;
}

export const policyUnavailable = "暂时无法校验开放权限";
export const featureNotOpen = "该功能还未开发完成";
export const pendingMembershipPolicy: MembershipPolicyAccess = { required: true };

export function membershipPolicyIssue(access: MembershipPolicyAccess | undefined,
  group: "modules" | "platforms" | "accounts", key: string | undefined): string | undefined {
  if (!access?.required || !key) return;
  if (!access.policy) return policyUnavailable;
  if (access.policy[group][key]?.enabled !== true) return featureNotOpen;
}

export async function readMembershipPolicy(): Promise<MembershipPolicyAccess> {
  const result = await window.rainfall.call("membership.capabilities");
  if (!result.ok || result.value?.required !== true || result.value.policy?.protocolVersion !== 1)
    throw Error(policyUnavailable);
  return result.value;
}
