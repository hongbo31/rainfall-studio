import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const source = buildSync({
  stdin: {
    contents: 'export * from "./src/main/membership"; export * from "./src/main/membership-invite";',
    resolveDir: project,
    loader: "ts",
  },
  write: false, bundle: true, platform: "node", format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
compileFunction(source, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { createMembershipAccess, membershipInvitationFromArguments } = module.exports;

test("workspace calls share a slow account check and still require a valid session", async () => {
  const account = { id: "trial-id", state: "trial", expiresAt: null, serverTime: "2026-12-18T12:00:00Z" };
  let finish;
  let checks = 0;
  const access = createMembershipAccess("https://members.example.test", {
    membershipEnabled: false,
    openExternal: async () => {},
    getDeviceId: async () => "test-device",
    fetcher: async url => {
      if (url.pathname === "/v1/status") return Response.json({ passwordSignIn: true });
      if (url.pathname === "/v1/auth/password") return Response.json({ token: "f".repeat(64), account });
      assert.equal(url.pathname, "/v1/account");
      checks++;
      return new Promise(resolve => { finish = resolve; });
    },
  });
  assert.equal((await access.handle("password", { username: "trial", password: "fixture" })).ok, true);
  const status = access.handle("status");
  const workspace = Array.from({ length: 5 }, () => access.authorizeWorkspace());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  finish(Response.json(account));
  assert.deepEqual(await Promise.all(workspace), Array(5).fill(true));
  assert.equal((await status).value.access, true);
  const followup = access.authorizeWorkspace();
  assert.equal(checks, 2);
  finish(Response.json({ code: "SESSION_REPLACED" }, { status: 401 }));
  assert.equal(await followup, false);
  assert.equal(access.canUse(), false);
});

test("signed-in session retries transient reads and resumes after rate limiting without replaying sign-in", async () => {
  const account = { id: "trial-id", state: "trial", expiresAt: null, serverTime: "2026-12-18T12:00:00Z" };
  let clock = 1;
  const reads = [];
  const waits = [];
  let replyAccount = () => Response.json(account);
  const access = createMembershipAccess("https://members.example.test", {
    membershipEnabled: false, now: () => clock, wait: async ms => { waits.push(ms); clock += ms; },
    openExternal: async () => {}, getDeviceId: async () => "test-device",
    fetcher: async url => {
      reads.push(url.pathname);
      if (url.pathname === "/v1/status") return Response.json({ passwordSignIn: true });
      if (url.pathname === "/v1/auth/password") return Response.json({ token: "f".repeat(64), account });
      assert.equal(url.pathname, "/v1/account");
      return replyAccount();
    },
  });
  assert.equal((await access.handle("password")).ok, true);
  let outage = true;
  replyAccount = () => {
    if (!outage) return Response.json(account);
    outage = false;
    throw new TypeError("fetch failed");
  };
  assert.equal((await access.handle("status")).value.access, true);
  assert.deepEqual(waits, [400]);
  assert.deepEqual(reads, ["/v1/status", "/v1/auth/password", "/v1/account", "/v1/account"]);

  replyAccount = () => new Response("throttled", { status: 429, headers: { "Retry-After": "7" } });
  const limited = (await access.handle("status")).value;
  assert.equal(limited.access, false);
  assert.equal(limited.account.id, account.id);
  assert.equal(access.denied().error.code, "MEMBERSHIP_SERVICE_UNAVAILABLE");
  assert.equal(await access.authorizeWorkspace(), false);
  assert.equal(reads.length, 5);
  clock += 7_000;
  replyAccount = () => Response.json(account);
  assert.equal(await access.authorizeWorkspace(), true);
  assert.equal(reads.length, 6);
  replyAccount = () => Response.json({ code: "SIGN_IN_REQUIRED" }, { status: 401 });
  assert.equal(await access.authorizeWorkspace(), false);
  assert.equal(reads.length, 7);
  assert.equal(access.denied().error.code, "SIGN_IN_REQUIRED");
});

test("a failed password POST is never retried automatically", async () => {
  let posts = 0;
  const access = createMembershipAccess("https://members.example.test", {
    openExternal: async () => {}, getDeviceId: async () => "test-device",
    fetcher: async url => {
      if (url.pathname === "/v1/status") return Response.json({ passwordSignIn: true });
      posts++;
      throw new TypeError("fetch failed after POST");
    },
  });
  assert.equal((await access.handle("password")).error.code, "MEMBERSHIP_SERVICE_UNAVAILABLE");
  assert.equal(posts, 1);
});

test("Windows invitation arguments accept only an unambiguous eight-character code", () => {
  assert.equal(membershipInvitationFromArguments(["--other", "rainfall-studio://invite/abc12DEF"]), "ABC12DEF");
  assert.equal(membershipInvitationFromArguments(["rainfall-studio://invite/00000000/"]), "00000000");
  for (const link of [
    "rainfall-studio://invite/short", "rainfall-studio://invite/ABC12DEF?redirect=other",
    "rainfall-studio://invite/ABC12DEF#fragment", "rainfall-studio://delegate@invite/ABC12DEF",
    "rainfall-studio://invite/ABC12DEF\n", "rainfall-studio://invite/../ABC12DEF", "https://invite/ABC12DEF",
  ]) {
    assert.equal(membershipInvitationFromArguments([link]), null, link);
  }
});

test("WeChat registration forwards the selected invitation and keeps authorization proofs in Main", async () => {
  const token = "f".repeat(64);
  const pollToken = "a".repeat(64);
  const attemptId = "3bc38da0-f27f-45a1-bd22-4a66f87201e6";
  const authorizeUrl = "https://open.weixin.qq.com/connect/qrconnect?appid=fixture";
  const expiresAt = "2026-12-18T12:00:00Z";
  const opened = [];
  const calls = [];
  const profile = { inviteCode: "MEMBER12", inviteUrl: "https://members.example.test/invite/MEMBER12",
    inviterCode: "ABCD1234", loginMethod: "wechat", passwordSet: true };
  const access = createMembershipAccess("https://members.example.test", {
    openExternal: async url => opened.push(url),
    getDeviceId: async () => "test-device",
    fetcher: async (url, request) => {
      const body = request.body && JSON.parse(request.body);
      calls.push([url.pathname, body, request.headers.Authorization]);
      switch (url.pathname) {
        case "/v1/status": return Response.json({ wechatSignIn: true });
        case "/v1/auth/wechat/start": return Response.json({ attemptId, pollToken, authorizeUrl, expiresAt });
        case "/v1/auth/wechat/poll": return Response.json({ stage: "bind-phone" });
        case "/v1/auth/wechat/sms": return Response.json({ retryAfterSeconds: 60 });
        case "/v1/auth/wechat/bind": return Response.json({
          stage: "signed-in", token, account: { id: "member-id", expiresAt, serverTime: "2026-12-17T12:00:00Z", state: "trial" },
        });
        case "/v1/member/referral-profile": return Response.json(profile);
        default: assert.fail(url.pathname);
      }
    },
  });
  access.acceptInvitation("abcd1234");
  assert.deepEqual(await access.handle("invite"), { ok: true, value: { inviteCode: "ABCD1234" } });
  assert.equal((await access.handle("password", {})).error.code, "PASSWORD_SIGN_IN_UNAVAILABLE");
  assert.deepEqual(calls.splice(0), [["/v1/status", undefined, undefined]]);
  assert.deepEqual(await access.handle("startWechat", { invite: "ignored" }), { ok: true, value: { expiresAt } });
  assert.deepEqual(await access.handle("openWechat", { url: "https://untrusted.example.test" }), { ok: true, value: { expiresAt } });
  assert.deepEqual(opened, [authorizeUrl, authorizeUrl]);
  assert.deepEqual(await access.handle("pollWechat"), { ok: true, value: { stage: "bind-phone" } });
  await access.handle("sendSms", { phone: "13900000001" });
  const registration = { phone: "13900000001", code: "123456", inviteCode: "ABCD1234", password: "fixture password" };
  assert.deepEqual(await access.handle("bindPhone", registration), { ok: true, value: { stage: "signed-in" } });
  assert.deepEqual(calls, [
    ["/v1/auth/wechat/start", { deviceId: "test-device" }, undefined],
    ["/v1/auth/wechat/poll", { attemptId, pollToken }, undefined],
    ["/v1/auth/wechat/sms", { attemptId, pollToken, phone: registration.phone }, undefined],
    ["/v1/auth/wechat/bind", { attemptId, pollToken, ...registration }, undefined],
  ]);
  assert.deepEqual(await access.handle("invite"), { ok: true, value: { inviteCode: null } });
  assert.deepEqual(await access.handle("referralProfile"), { ok: true, value: profile });
  assert.deepEqual(calls.at(-1), ["/v1/member/referral-profile", undefined, "Bearer " + token]);
});

test("an invalid authorization address leaves Main without an openable QR page", async () => {
  const access = createMembershipAccess("https://members.example.test", {
    openExternal: () => assert.fail("unexpected browser open"),
    getDeviceId: async () => "test-device",
    fetcher: async () => Response.json({
      authorizeUrl: "https://open.weixin.qq.com@other.example.test/connect/qrconnect",
    }),
  });
  assert.equal((await access.handle("startWechat")).error.code, "MEMBERSHIP_NAVIGATION_REJECTED");
  assert.equal((await access.handle("openWechat")).error.code, "WECHAT_ATTEMPT_EXPIRED");
});
