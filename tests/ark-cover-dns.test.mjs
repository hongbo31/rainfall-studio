import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const source = buildSync({
  stdin: {
    contents: "export { nodeHttpsTransport } from './src/core/workflow/yourmusic';",
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const require = createRequire(import.meta.url);
const load = compileFunction(source, ["module", "exports", "require", "AbortSignal"]);
const arkHost = "ark.cn-beijing.volces.com";
const imageUrl = "https://" + arkHost + "/api/v3/images/generations";
const modelListUrl = "https://" + arkHost + "/api/v3/models";
const resolverHosts = ["cloudflare-dns.com", "dns.alidns.com"];
const syntheticAddress = "198.19.4.20";
const publicAddress = "93.184.216.34";
const canonical = "ark-image.example.net.";
const dnsAnswer = {
  Status: 0, TC: false,
  Question: [{ name: arkHost + ".", type: 1 }],
  Answer: [
    { name: arkHost + ".", type: 5, TTL: 60, data: canonical },
    { name: canonical, type: 1, TTL: 60, data: publicAddress },
  ],
};

function fixture({
  addresses = [syntheticAddress],
  answer = dnsAnswer,
  dnsStatus = 200,
  onResolverEnd,
  onConnect,
  onProviderResponse,
  lookup = async () => addresses,
  signalApi = AbortSignal,
} = {}) {
  const calls = [];
  const connections = [];
  const events = [];
  const dns = {
    promises: {
      async lookup(host) {
        events.push("lookup:" + host);
        return (await lookup()).map(address => ({ address, family: 4 }));
      },
    },
  };
  const tls = {
    connect(options) {
      const socket = new EventEmitter();
      Object.assign(socket, {
        options, authorized: false, destroyed: false, writable: true,
        destroy(error) {
          if (socket.destroyed) return socket;
          socket.destroyed = true;
          socket.writable = false;
          queueMicrotask(() => {
            if (error) socket.emit("error", error);
            socket.emit("close");
          });
          return socket;
        },
      });
      connections.push(socket);
      Promise.resolve().then(() => onConnect?.(socket)).then(() => {
        if (!socket.destroyed) {
          socket.authorized = true;
          socket.emit("secureConnect");
        }
      }, error => socket.destroy(error));
      return socket;
    },
  };
  const https = {
    request(rawUrl, options, callback) {
      const url = new URL(rawUrl);
      const call = { url, options, body: "" };
      calls.push(call);
      events.push("request:" + url.hostname);
      const request = new EventEmitter();
      let closed = false;
      request.setTimeout = () => request;
      request.destroy = (error) => {
        closed = true;
        if (error) queueMicrotask(() => request.emit("error", error));
      };
      request.write = chunk => { call.body += chunk; };
      request.end = (body) => {
        if (body) request.write(body);
        queueMicrotask(() => request.emit("finish"));
        const isResolver = resolverHosts.includes(url.hostname);
        if (isResolver && onResolverEnd) {
          onResolverEnd(url);
          return;
        }
        queueMicrotask(() => {
          if (closed) return;
          const response = new EventEmitter();
          response.destroy = request.destroy;
          response.statusCode = isResolver ? (typeof dnsStatus === "function" ? dnsStatus(url) : dnsStatus) : 200;
          response.headers = {};
          callback(response);
          if (!closed) response.emit("data", Buffer.from(JSON.stringify(isResolver
            ? typeof answer === "function" ? answer(url) : answer : { image: "fixture" })));
          if (!closed && !isResolver && onProviderResponse) onProviderResponse(response);
          else if (!closed) response.emit("end");
        });
      };
      options.signal?.addEventListener("abort", () => request.destroy(options.signal.reason), { once: true });
      if (options.signal?.aborted) request.destroy(options.signal.reason);
      return request;
    },
  };
  const module = { exports: {} };
  const stubs = { "node:https": https, "node:dns": dns, "node:tls": tls };
  const signals = signalApi === AbortSignal ? AbortSignal : { any: entries => AbortSignal.any(entries), ...signalApi };
  load(module, module.exports, name => stubs[name] ?? require(name), signals);
  return { request: module.exports.nodeHttpsTransport, calls, connections, events };
}

const staleAddress = "93.184.216.35";
const differentAddress = "93.184.216.36";
const badCertificate = () => Object.assign(Error("fixture hostname mismatch"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });

test("a plausible but invalid system answer does not prevent a second address from connecting", async () => {
  const f = fixture({ addresses: [staleAddress, publicAddress], onConnect(socket) {
    if (socket.options.host === staleAddress) throw badCertificate();
  } });
  await f.request(imageRequest(f.events, { async assertDispatch() {
    assert.equal(f.connections.at(-1)?.authorized, true);
    assert.equal(f.calls.length, 0);
    f.events.push("dispatch");
  } }));
  assert.deepEqual(f.connections.map(socket => socket.options.host), [staleAddress, publicAddress]);
  assert.ok(f.connections[0].destroyed);
  assert.equal(f.calls[0].options.createConnection(), f.connections[1]);
  assert.deepEqual(f.events, ["lookup:" + arkHost, "dispatch", "request:" + arkHost]);
});

test("a synthetic system answer and bad first resolver route recover through a second resolver", async () => {
  const f = fixture({
    answer: url => ({ ...dnsAnswer, Answer: [dnsAnswer.Answer[0],
      { name: canonical, type: 1, data: staleAddress },
      ...(url.hostname === resolverHosts[1] ? [{ name: canonical, type: 1, data: differentAddress }] : []),
    ] }),
    onConnect(socket) { if (socket.options.host === staleAddress) throw badCertificate(); },
  });
  const result = await f.request(imageRequest(f.events));
  assert.deepEqual(result.body, { image: "fixture" });
  assert.deepEqual(f.connections.map(socket => socket.options.host), [staleAddress, differentAddress]);
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "request:dns.alidns.com", "dispatch", "request:" + arkHost]);
  assert.equal(f.calls[2].options.createConnection(), f.connections[1]);
});

test("invalid TLS on every candidate leaves a paid request unsent", async () => {
  const f = fixture({ addresses: [staleAddress], onConnect() { throw badCertificate(); } });
  await assert.rejects(f.request(imageRequest(f.events)), { message: "HTTP_TLS_FAILED" });
  assert.deepEqual(f.connections.map(socket => socket.options.host), [staleAddress, publicAddress]);
  assert.ok(f.connections.every(socket => socket.destroyed));
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "request:dns.alidns.com"]);
});

test("cancelling a TLS handshake closes that socket before any request bytes or alternate lookups", async () => {
  const controller = new AbortController();
  const f = fixture({ addresses: [staleAddress, publicAddress], onConnect() {
    controller.abort(Error("FIXTURE_CANCELLED"));
    return new Promise(() => {});
  } });
  await assert.rejects(f.request(imageRequest(f.events, { signal: controller.signal })), { message: "FIXTURE_CANCELLED" });
  assert.equal(f.connections.length, 1);
  assert.equal(f.connections[0].destroyed, true);
  assert.deepEqual(f.events, ["lookup:" + arkHost]);
});

test("a stalled TLS candidate times out without imposing its short deadline on the next HTTP response", async t => {
  const f = fixture({ addresses: [staleAddress, publicAddress],
    onConnect(socket) {
      if (socket.options.host === staleAddress) return new Promise(() => {});
    },
    onProviderResponse(response) { setTimeout(() => response.emit("end"), 20); },
    signalApi: {
      any: signals => AbortSignal.any(signals),
      timeout(ms) {
        if (ms !== 2500) return AbortSignal.timeout(ms);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new DOMException("test deadline", "TimeoutError")), 5);
        t.after(() => clearTimeout(timer));
        return controller.signal;
      },
    },
  });
  await f.request(imageRequest(f.events));
  assert.deepEqual(f.connections.map(socket => socket.options.host), [staleAddress, publicAddress]);
  assert.equal(f.connections[0].destroyed, true);
  assert.deepEqual(f.events, ["lookup:" + arkHost, "dispatch", "request:" + arkHost]);
});

test("an expired request exits a stalled dispatch confirmation and ignores a late acknowledgement", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  const f = fixture({ addresses: [publicAddress] });
  const started = Promise.withResolvers();
  const acknowledgement = Promise.withResolvers();
  const request = f.request(imageRequest(f.events, {
    signal: controller.signal,
    assertDispatch() {
      started.resolve();
      return acknowledgement.promise;
    },
  }));
  await started.promise;
  controller.abort(Error("FIXTURE_EXPIRED"));
  await assert.rejects(request, { message: "FIXTURE_EXPIRED" });
  acknowledgement.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.connections[0].destroyed, true);
  assert.deepEqual(f.events, ["lookup:" + arkHost]);
});

test("a post-dispatch disconnect never falls back to a second address or resolver", async () => {
  const f = fixture({ addresses: [staleAddress, publicAddress], onProviderResponse(response) {
    const error = Object.assign(Error("fixture disconnect"), { code: "ECONNRESET" });
    response.emit("error", error);
  } });
  await assert.rejects(f.request(imageRequest(f.events)), { code: "ECONNRESET" });
  assert.equal(f.connections.length, 1);
  assert.deepEqual(f.events, ["lookup:" + arkHost, "dispatch", "request:" + arkHost]);
});

function imageRequest(events, extra = {}) {
  return {
    method: "POST", url: imageUrl, purpose: "doubao_image",
    headers: { Authorization: "Bearer fixture-secret", "Content-Type": "application/json" },
    body: { prompt: "fixture-work-prompt" },
    async assertDispatch() { events.push("dispatch"); },
    ...extra,
  };
}

test("text scoring gets a separate connection and response budget", { timeout: 1000 }, async () => {
  const deadlines = [];
  const f = fixture({ addresses: [publicAddress],
    onProviderResponse(response) { setTimeout(() => response.emit("end"), 35); },
    signalApi: { any: signals => AbortSignal.any(signals), timeout(ms) {
      deadlines.push(ms);
      return AbortSignal.timeout(ms === 30000 ? 15 : 200);
    } },
  });
  const phases = [];
  const response = await f.request({ method: "POST", url: "https://api.deepseek.com/chat/completions",
    purpose: "provider_text", textPhase: "score", body: { fixture: true },
    onNetworkPhase: (phase, elapsedMs) => phases.push([phase, elapsedMs]), });
  assert.equal(response.status, 200);
  assert.ok(deadlines.includes(10000));
  assert.ok(deadlines.includes(90000));
  assert.deepEqual(phases.map(([phase]) => phase), ["connected", "dispatch_allowed", "write_finished", "response_headers", "response_complete"]);
  assert.equal(f.calls.filter(call => call.url.hostname === "api.deepseek.com").length, 1);
});

test("text preflight expiry sends no request", { timeout: 1000 }, async () => {
  const f = fixture({ addresses: [publicAddress], onConnect() { return new Promise(() => {}); },
    signalApi: { any: signals => AbortSignal.any(signals), timeout(ms) {
      return AbortSignal.timeout(ms === 10000 ? 5 : 200);
    } },
  });
  await assert.rejects(f.request({ method: "POST", url: "https://api.deepseek.com/chat/completions",
    purpose: "provider_text", textPhase: "generate", body: { fixture: true } }), { message: "HTTP_CONNECT_TIMEOUT" });
  assert.equal(f.calls.filter(call => call.url.hostname === "api.deepseek.com").length, 0);
});

test("text response expiry after headers preserves one dispatched POST", { timeout: 1000 }, async () => {
  const f = fixture({ addresses: [publicAddress], onProviderResponse() { /* incomplete body */ },
    signalApi: { any: signals => AbortSignal.any(signals), timeout(ms) {
      return AbortSignal.timeout(ms === 90000 ? 12 : 200);
    } },
  });
  let dispatched = 0;
  const phases = [];
  await assert.rejects(f.request({ method: "POST", url: "https://api.deepseek.com/chat/completions",
    purpose: "provider_text", textPhase: "score", body: { fixture: true },
    onDispatch: () => dispatched++, onNetworkPhase: phase => phases.push(phase) }), { message: "HTTP_TIMEOUT" });
  assert.equal(dispatched, 1);
  assert.equal(f.calls.filter(call => call.url.hostname === "api.deepseek.com").length, 1);
  assert.deepEqual(phases, ["connected", "dispatch_allowed", "write_finished", "response_headers"]);
});

test("text generation and rewrite use the bounded 120-second response policy", async () => {
  for (const textPhase of ["generate", "rewrite"]) {
    const deadlines = [];
    const f = fixture({ addresses: [publicAddress], signalApi: { any: signals => AbortSignal.any(signals),
      timeout(ms) { deadlines.push(ms); return AbortSignal.timeout(200); } } });
    await f.request({ method: "POST", url: "https://api.deepseek.com/chat/completions",
      purpose: "provider_text", textPhase, body: { fixture: true } });
    assert.ok(deadlines.includes(10000));
    assert.ok(deadlines.includes(120000));
    assert.equal(f.calls.filter(call => call.url.hostname === "api.deepseek.com").length, 1);
  }
});

async function assertPin(call, address) {
  if (call.options.createConnection) {
    assert.equal(call.options.agent, undefined);
    const socket = call.options.createConnection();
    assert.equal(socket.authorized, true);
    assert.deepEqual(socket.options, { host: address, port: 443, servername: call.url.hostname,
      rejectUnauthorized: true, ALPNProtocols: ["http/1.1"] });
    return;
  }
  const lookup = all => new Promise((resolve, reject) => {
    call.options.lookup(call.url.hostname, { all }, (error, records, family) => {
      if (error) reject(error);
      else resolve([records, family]);
    });
  });
  assert.deepEqual(await lookup(true), [[{ address, family: 4 }], undefined]);
  assert.deepEqual(await lookup(false), [address, 4]);
}

test("Ark cover DNS uses the fixed TLS resolver for an all-benchmark system result", async () => {
  const f = fixture({ addresses: ["198.18.0.1", syntheticAddress] });
  const result = await f.request(imageRequest(f.events));
  assert.deepEqual(result.body, { image: "fixture" });
  assert.deepEqual(f.events, [
    "lookup:" + arkHost, "request:cloudflare-dns.com", "dispatch", "request:" + arkHost,
  ]);
  const [resolver, provider] = f.calls;
  assert.equal(resolver.url.href, "https://cloudflare-dns.com/dns-query?name=ark.cn-beijing.volces.com&type=A");
  assert.equal(resolver.options.method, "GET");
  assert.equal(resolver.options.rejectUnauthorized, true);
  assert.equal(resolver.options.servername, "cloudflare-dns.com");
  assert.equal(resolver.options.agent, false);
  assert.equal(resolver.body, "");
  assert.deepEqual(resolver.options.headers, { Accept: "application/dns-json" });
  await assertPin(resolver, "1.1.1.1");
  assert.equal(provider.url.href, imageUrl);
  assert.equal(provider.options.headers.Authorization, "Bearer fixture-secret");
  assert.deepEqual(JSON.parse(provider.body), { prompt: "fixture-work-prompt" });
  await assertPin(provider, publicAddress);
});

test("Ark image credential check uses the same fallback without sending its key to DNS", async () => {
  const f = fixture({ answer: { ...dnsAnswer, Answer: [{ name: arkHost + ".", type: 1, data: publicAddress }] } });
  await f.request({
    method: "GET", url: modelListUrl, purpose: "image_credential_check",
    headers: { Authorization: "Bearer fixture-secret" },
  });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].url.hostname, "cloudflare-dns.com");
  assert.equal(JSON.stringify(f.calls[0].options.headers).includes("fixture-secret"), false);
  assert.equal(f.calls[1].url.href, modelListUrl);
  assert.equal(f.calls[1].options.method, "GET");
  await assertPin(f.calls[1], publicAddress);
});

test("Ark cover with public system DNS goes straight to Ark", async () => {
  const f = fixture({ addresses: [publicAddress] });
  await f.request(imageRequest(f.events));
  assert.deepEqual(f.events, ["lookup:" + arkHost, "dispatch", "request:" + arkHost]);
  await assertPin(f.calls[0], publicAddress);
});

for (const [name, addresses] of [
  ["private DNS", ["10.8.0.2"]],
  ["private and benchmark mix", ["192.168.2.3", syntheticAddress]],
  ["link-local DNS", ["169.254.169.254"]],
  ["carrier-grade NAT DNS", ["100.64.0.1"]],
  ["multicast DNS", ["239.1.2.3"]],
  ["deprecated relay DNS", ["192.88.99.2"]],
]) test("Ark cover keeps rejecting " + name, async () => {
  const f = fixture({ addresses });
  await assert.rejects(f.request(imageRequest(f.events)), { message: "HTTP_ADDRESS_REJECTED" });
  assert.deepEqual(f.events, ["lookup:" + arkHost]);
});

for (const [name, url, purpose, method, binary = false] of [
  ["Ark text", "https://" + arkHost + "/api/v3/chat/completions", undefined, "POST"],
  ["智谱出图", "https://open.bigmodel.cn/api/paas/v4/images/generations", undefined, "POST"],
  ["OpenAI 出图", "https://api.openai.com/v1/images/generations", undefined, "POST"],
  ["OpenAI 图像 Key 检查", "https://api.openai.com/v1/models", "image_credential_check", "GET"],
  ["DeepSeek 作词", "https://api.deepseek.com/chat/completions", undefined, "POST"],
  ["谱乐 API", "https://api.yourmusic.fun/v1/suno/generate/custom", undefined, "POST"],
  ["谱乐素材下载", "https://oss.yourmusic.fun/song.wav?signature=fixture-private", undefined, "GET", true],
  ["智谱结果下载", "https://cdn.bigmodel.cn/cover.jpg?signature=fixture-private", undefined, "GET", true],
]) test(name + " resolves the same allowed host over HTTPS", async () => {
  const host = new URL(url).hostname;
  const f = fixture({ answer: query => {
    assert.equal(query.searchParams.get("name"), host);
    assert.equal(query.searchParams.get("type"), "A");
    assert.equal(query.searchParams.size, 2);
    return { Status: 0, TC: false, Question: { name: host, type: 1 },
      Answer: [{ name: host, type: 1, data: publicAddress }] };
  } });
  await f.request({ method, url, purpose, binary });
  assert.deepEqual(f.events, ["lookup:" + host, "request:cloudflare-dns.com", "request:" + host]);
  const [resolver, provider] = f.calls;
  assert.equal(resolver.body, "");
  assert.equal(provider.url.href, url);
  await assertPin(provider, publicAddress);
});

for (const [name, lookup] of [
  ["empty system DNS", async () => []],
  ["mixed public and synthetic system DNS", async () => [publicAddress, syntheticAddress]],
  ["a transient system lookup error", async () => { throw Object.assign(Error("getaddrinfo"), { code: "EAI_AGAIN" }); }],
]) test(name + " uses secure public resolution before dispatch", async () => {
  const f = fixture({ lookup });
  await f.request(imageRequest(f.events));
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "dispatch", "request:" + arkHost]);
  await assertPin(f.calls[1], publicAddress);
});

test("one failed resolver changes DNS only and still sends the provider request once", async () => {
  const f = fixture({
    dnsStatus: url => url.hostname === "cloudflare-dns.com" ? 503 : 200,
    answer: { ...dnsAnswer, Question: dnsAnswer.Question[0] },
  });
  await f.request(imageRequest(f.events));
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "request:dns.alidns.com", "dispatch", "request:" + arkHost]);
  const [, resolver, provider] = f.calls;
  assert.equal(resolver.url.pathname, "/resolve");
  assert.equal(resolver.url.searchParams.get("name"), arkHost);
  assert.equal(resolver.options.servername, "dns.alidns.com");
  assert.equal(resolver.options.rejectUnauthorized, true);
  assert.deepEqual(resolver.options.headers, { Accept: "application/dns-json" });
  await assertPin(resolver, "223.5.5.5");
  await assertPin(provider, publicAddress);
});

test("only an allowlisted provider route can trigger public DNS fallback", async () => {
  for (const url of ["https://invalid.example.com/image", "https://open.bigmodel.cn/private", "http://api.deepseek.com/models"]) {
    const f = fixture();
    await assert.rejects(f.request({ url, method: "GET" }), { message: "HTTP_HOST_REJECTED" });
    assert.deepEqual(f.events, []);
  }
});

for (const [name, config] of [
  ["a private answer mixed with a public A", { answer: { ...dnsAnswer, Answer: [
    ...dnsAnswer.Answer, { name: canonical, type: 1, data: "127.0.0.1" },
  ] } }],
  ["an unrelated A record", { answer: { ...dnsAnswer, Answer: [
    ...dnsAnswer.Answer, { name: "unrelated.example.net.", type: 1, data: publicAddress },
  ] } }],
  ["a different question", { answer: { ...dnsAnswer, Question: { name: "wrong.example.net.", type: 1 } } }],
  ["a truncated result", { answer: { ...dnsAnswer, TC: true } }],
  ["a resolver redirect", { dnsStatus: 302 }],
  ["an oversized answer", { answer: { ...dnsAnswer, padding: "x".repeat(64 * 1024) } }],
]) test("Ark cover rejects " + name + " before dispatch", async () => {
  const f = fixture(config);
  await assert.rejects(f.request(imageRequest(f.events)), { message: "HTTP_ADDRESS_REJECTED" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "request:dns.alidns.com"]);
});

test("cancellation during resolver lookup prevents a cover dispatch", async () => {
  const controller = new AbortController();
  const f = fixture({ onResolverEnd: () => controller.abort(new Error("FIXTURE_CANCELLED")) });
  await assert.rejects(f.request(imageRequest(f.events, { signal: controller.signal })), { message: "FIXTURE_CANCELLED" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com"]);
});

test("workspace invalidation during DNS fallback prevents a cover dispatch", async () => {
  const f = fixture();
  await assert.rejects(f.request(imageRequest(f.events, {
    assertActive() {
      if (f.calls.length) throw Error("WORKSPACE_CHANGED");
    },
  })), { message: "WORKSPACE_CHANGED" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com"]);
});

test("a resolver that never returns is cancelled within its own budget", async t => {
  const signalApi = {
    timeout(ms) {
      if (ms === 90_000) return AbortSignal.timeout(ms);
      assert.ok(ms <= 3000);
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(new Error("FIXTURE_DNS_TIMEOUT")), 10);
      t.after(() => clearTimeout(deadline));
      return controller.signal;
    },
  };
  const f = fixture({ onResolverEnd: () => {}, signalApi });
  await assert.rejects(f.request(imageRequest(f.events)), { message: "HTTP_ADDRESS_REJECTED" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "request:dns.alidns.com"]);
});

test("a stalled system lookup has a deadline and cannot stall image generation", { timeout: 2000 }, async t => {
  const signalApi = {
    timeout(ms) {
      if (ms === 90_000) return AbortSignal.timeout(ms);
      assert.ok(ms <= 3000);
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(new DOMException("test deadline", "TimeoutError")), 10);
      t.after(() => clearTimeout(deadline));
      return controller.signal;
    },
  };
  const f = fixture({ lookup: () => new Promise(() => {}), signalApi });
  await f.request(imageRequest(f.events));
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com", "dispatch", "request:" + arkHost]);
});

test("a rejected dispatch guard closes the verified connection with no provider HTTP request", async () => {
  const f = fixture();
  await assert.rejects(f.request(imageRequest(f.events, {
    async assertDispatch() { throw Error("STOP_BEFORE_DISPATCH"); },
  })), { message: "STOP_BEFORE_DISPATCH" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "request:cloudflare-dns.com"]);
  assert.equal(f.connections[0].destroyed, true);
});

test("a partial image response cannot keep a charged POST open past its total deadline", async () => {
  const deadline = new AbortController();
  const f = fixture({ addresses: [publicAddress],
    signalApi: { timeout: ms => ms === 90_000 ? deadline.signal : AbortSignal.timeout(ms) },
    onProviderResponse(response) {
      deadline.abort(new DOMException("fixture total deadline", "TimeoutError"));
      setImmediate(() => response.emit("end"));
    },
  });
  await assert.rejects(f.request(imageRequest(f.events)), { message: "HTTP_TIMEOUT" });
  assert.deepEqual(f.events, ["lookup:" + arkHost, "dispatch", "request:" + arkHost]);
});

test("a large WAV download retains its caller's ten-minute deadline", async () => {
  const signal = AbortSignal.timeout(10 * 60_000);
  const budgets = [];
  const f = fixture({ addresses: [publicAddress], signalApi: {
    timeout(ms) { budgets.push(ms); return AbortSignal.timeout(ms); },
    any: signals => AbortSignal.any(signals),
  } });
  await f.request({ method: "GET", url: "https://oss.yourmusic.fun/song.wav", binary: true, signal });
  assert.equal(f.calls[0].options.signal, signal);
  assert.deepEqual(budgets, [2000, 2500]);
});
