export type MemberAccount = {
  id: string;
  phone: string | null;
  username?: string;
  state: "trial" | "member" | "expired";
  trialStartedAt: string | null;
  expiresAt: string | null;
  serverTime: string;
};

export type MembershipLoginFields = { username: string; password: string };

export function normalizeInvitationCode(value: unknown) {
  if (typeof value !== "string") return null;
  const code = value.trim();
  return /^[A-Za-z0-9]{8}$/.test(code) ? code.toUpperCase() : null;
}

export type MemberReferralProfile = {
  inviteCode: string;
  inviteUrl: string;
  inviterCode: string | null;
  loginMethod: "wechat" | "password";
  passwordSet: boolean;
};

export type MembershipPayment = "wechat" | "alipay";
export type MembershipStatus = {
  required: boolean;
  membershipEnabled: boolean;
  account: MemberAccount | null;
  access: boolean;
  signInNotice?: string;
  serviceAvailable: boolean;
  passwordSignIn: boolean;
  wechatSignIn: boolean;
  paymentChannels: MembershipPayment[];
};
export type MembershipPackage = { code: string; label: string; months: number; amountFen: number };
export type MembershipOrder = {
  id: string;
  label: string;
  amountFen: number;
  provider: MembershipPayment;
  status: "pending" | "paid" | "closed" | "refund_pending" | "refunded";
  checkoutUrl: string | null;
  createdAt: string;
  expiresAt: string;
};
export type MemberWithdrawal = {
  id: string;
  amountFen: number;
  status: "reserved" | "processing" | "awaiting_confirmation" | "paid" | "failed";
  updatedAt: string;
};
export type MemberWallet = {
  availableFen: number;
  pendingFen: number;
  adjustmentFen: number;
  inviteUrl: string;
  withdrawalAvailable: boolean;
  minFen: number;
  maxFen: number;
  commissions: { orderId: string; amountFen: number; availableAt: string; status: "pending" | "available" | "reversed" | "refund_pending" }[];
  withdrawals: MemberWithdrawal[];
};
