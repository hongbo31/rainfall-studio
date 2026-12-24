import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { createMembershipDiscovery, MembershipEndpointRateLimited } from "../src/main/membership-discovery.ts";

const config = "https://gitee.com/api/v5/repos/example/trial/contents/rainfall-login.json?ref=master";
const first = "https://first.r61.cpolar.top";
const second = "https://second.r61.cpolar.top";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const encodedKey = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const signature = (purpose, origin, nonce = "") => sign(null,
  Buffer.from(JSON.stringify([purpose, config, origin, nonce])), privateKey).toString("base64url");

function contents(origin, signedOrigin = origin) {
  const manifest = { version: 1, origin, signature: signature("rainfall-login-config-v1", signedOrigin) };
  return Response.json({ encoding: "base64", content: Buffer.from(JSON.stringify(manifest)).toString("base64") });
}

test("a running client resolves the new tunnel on the first request after rotation", async () => {
  let current = first;
  const challenged = [];
  const resolve = createMembershipDiscovery(config, encodedKey, async (address, options) => {
    const url = new URL(address);
    if (url.href === config) return contents(current);
    assert.equal(url.pathname, "/v1/status");
    assert.equal(options.redirect, "error");
    challenged.push(url.origin);
    const nonce = new Headers(options.headers).get("X-Rainfall-Endpoint-Challenge");
    return Response.json({}, { headers: { "X-Rainfall-Endpoint-Proof": signature("rainfall-login-proof-v1", current, nonce) } });
  });
  assert.equal((await resolve()).origin, first);
  current = second;
  assert.equal((await resolve()).origin, second);
  assert.deepEqual(challenged, [first, first, second]);
});

test("a tampered manifest is rejected before contacting any tunnel", async () => {
  const resolve = createMembershipDiscovery(config, encodedKey, async url => {
    assert.equal(url.href, config);
    return contents(second, first);
  });
  await assert.rejects(resolve(), /配置签名无效/u);
});

test("a stale tunnel replaying another challenge cannot receive a login request", async () => {
  const resolve = createMembershipDiscovery(config, encodedKey, async address => {
    const url = new URL(address);
    if (url.href === config) return contents(first);
    return Response.json({}, { headers: { "X-Rainfall-Endpoint-Proof": signature("rainfall-login-proof-v1", first, "stale") } });
  });
  await assert.rejects(resolve(), /身份校验失败/u);
});

test("Gitee anonymous API rate limits fall back to the pinned raw repository path", async () => {
  const raw = "/example/trial/raw/master/rainfall-login.json";
  const resolve = createMembershipDiscovery(config, encodedKey, async (address, options) => {
    const url = new URL(address);
    if (url.href === config) return new Response(null, { status: 403 });
    if (url.origin === "https://gitee.com") {
      assert.equal(url.pathname, raw);
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: 302, headers: { Location: "https://raw.giteeusercontent.com" + raw + "?signature=test" } });
    }
    if (url.origin === "https://raw.giteeusercontent.com") {
      assert.equal(url.pathname, raw);
      return Response.json({ version: 1, origin: second, signature: signature("rainfall-login-config-v1", second) });
    }
    const nonce = new Headers(options.headers).get("X-Rainfall-Endpoint-Challenge");
    return Response.json({}, { headers: { "X-Rainfall-Endpoint-Proof": signature("rainfall-login-proof-v1", second, nonce) } });
  });
  assert.equal((await resolve()).origin, second);
});

test("a configuration API outage falls back to raw and coalesces simultaneous endpoint challenges", async () => {
  let apiCalls = 0, rawCalls = 0;
  const requests = [];
  const resolve = createMembershipDiscovery(config, encodedKey, async (address, options) => {
    const url = new URL(address);
    if (url.href === config) {
      apiCalls++;
      throw new TypeError("configuration API timed out");
    }
    if (url.origin === "https://gitee.com") {
      rawCalls++;
      return Response.json({ version: 1, origin: first, signature: signature("rainfall-login-config-v1", first) });
    }
    const nonce = new Headers(options.headers).get("X-Rainfall-Endpoint-Challenge");
    requests.push(nonce);
    return Response.json({}, { headers: { "X-Rainfall-Endpoint-Proof": signature("rainfall-login-proof-v1", first, nonce) } });
  });
  assert.deepEqual((await Promise.all([resolve(), resolve(), resolve()])).map(url => url.origin), [first, first, first]);
  assert.deepEqual([apiCalls, rawCalls, requests.length], [1, 1, 1]);
  await resolve();
  assert.deepEqual([apiCalls, rawCalls, requests.length], [1, 1, 2]);
  assert.notEqual(requests[0], requests[1]);
});

test("a temporary Gitee outage still requires a fresh proof for the previously signed address", async t => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  let unavailable = false, validProof = true, challenges = 0;
  const resolve = createMembershipDiscovery(config, encodedKey, async (address, options) => {
    const url = new URL(address);
    if (url.origin === "https://gitee.com") return unavailable ? new Response(null, { status: 503 }) : contents(first);
    challenges++;
    const nonce = validProof ? new Headers(options.headers).get("X-Rainfall-Endpoint-Challenge") : "expired-challenge";
    return Response.json({}, { headers: { "X-Rainfall-Endpoint-Proof": signature("rainfall-login-proof-v1", first, nonce) } });
  });
  assert.equal((await resolve()).origin, first);
  time += 15_100;
  unavailable = true;
  assert.equal((await resolve()).origin, first);
  validProof = false;
  await assert.rejects(resolve(), /身份校验失败/u);
  assert.equal(challenges, 3);
  time += 5 * 60_000;
  await assert.rejects(resolve(), /配置入口暂不可用/u);
  assert.equal(challenges, 3);
});

test("a rate-limited endpoint challenge preserves the retry window and does not trigger address rediscovery", async () => {
  let checks = 0;
  const resolve = createMembershipDiscovery(config, encodedKey, async address => {
    checks++;
    if (new URL(address).href === config) return contents(first);
    return new Response(null, { status: 429, headers: { "Retry-After": "9" } });
  });
  await assert.rejects(resolve(), error => error instanceof MembershipEndpointRateLimited && error.retryAfter === "9");
  assert.equal(checks, 2);
});
