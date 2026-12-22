import { createPublicKey, randomBytes, verify } from "node:crypto";

class DiscoveryUnavailable extends Error {}
export class MembershipEndpointRateLimited extends Error {
  readonly retryAfter: string | null;
  constructor(retryAfter: string | null) {
    super("账号服务入口请求过于频繁。");
    this.retryAfter = retryAfter;
  }
}
const manifestRefreshMs = 15_000;
const manifestOutageReuseMs = 5 * 60_000;

export function createMembershipDiscovery(configUrl: string, publicKey: string, fetcher = fetch) {
  if (!configUrl && !publicKey) return undefined;
  const config = new URL(configUrl);
  if (config.origin !== "https://gitee.com" || config.username || config.password || config.hash ||
      !/^\/api\/v5\/repos\/[\w.-]+\/[\w.-]+\/contents\/rainfall-login\.json$/u.test(config.pathname) ||
      [...config.searchParams.keys()].some(key => key !== "ref") || config.searchParams.getAll("ref").length !== 1 ||
      !config.searchParams.get("ref")) {
    throw Error("账号服务地址配置入口无效。");
  }
  const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), type: "spki", format: "der" });
  if (key.asymmetricKeyType !== "ed25519") throw Error("账号服务配置签名密钥无效。");
  const repoPath = config.pathname.split("/").slice(4, 6).join("/");
  const rawPath = `/${repoPath}/raw/${encodeURIComponent(config.searchParams.get("ref")!)}/rainfall-login.json`;
  const rawUrl = new URL(rawPath, config.origin);
  const signatureValid = (purpose: string, origin: string, nonce: string, signature: unknown) =>
    typeof signature === "string" && /^[\w-]{86}$/u.test(signature) &&
    verify(null, Buffer.from(JSON.stringify([purpose, config.href, origin, nonce])), key, Buffer.from(signature, "base64url"));
  let current: URL | undefined;
  let checkedAt = 0;
  let signedManifestAt = 0;
  let resolving: Promise<URL> | undefined;

  async function configRequest(url: URL, options: RequestInit) {
    try { return await fetcher(url, options); }
    catch { throw new DiscoveryUnavailable("账号服务配置入口暂不可用。"); }
  }
  function temporaryStatus(status: number) {
    return status === 408 || status === 429 || status >= 500;
  }

  async function readRaw(signal: AbortSignal) {
    const source = new URL(rawUrl);
    source.searchParams.set("v", String(Math.floor(Date.now() / manifestRefreshMs)));
    const redirect = await configRequest(source, { redirect: "manual", cache: "no-store", signal });
    let response = redirect;
    if (redirect.status === 301 || redirect.status === 302 || redirect.status === 307 || redirect.status === 308) {
      const location = redirect.headers.get("Location");
      await redirect.body?.cancel();
      if (!location) throw Error("账号服务地址重定向无效。");
      const target = new URL(location, source);
      if (target.origin !== "https://raw.giteeusercontent.com" || target.pathname !== rawPath ||
          target.username || target.password || target.hash) throw Error("账号服务地址重定向无效。");
      response = await configRequest(target, { redirect: "error", cache: "no-store", signal });
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (temporaryStatus(response.status) || response.status === 403) throw new DiscoveryUnavailable("账号服务配置入口暂不可用。");
      throw Error("账号服务地址暂不可用。");
    }
    const body = await response.text().catch(() => { throw new DiscoveryUnavailable("账号服务配置响应中断。"); });
    if (body.length > 4096) throw Error("账号服务地址配置格式无效。");
    return JSON.parse(body);
  }

  async function readOrigin() {
    const manifest = await (async () => {
      const response = await configRequest(config, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        await response.body?.cancel();
        if (temporaryStatus(response.status) || response.status === 403) throw new DiscoveryUnavailable("账号服务配置入口暂不可用。");
        throw Error("账号服务地址暂不可用。");
      }
      const file = await response.json();
      if (file.encoding !== "base64" || typeof file.content !== "string" || file.content.length > 4096) {
        throw Error("账号服务地址配置格式无效。");
      }
      return JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
    })().catch(error => {
      if (!(error instanceof DiscoveryUnavailable)) throw error;
      return readRaw(AbortSignal.timeout(8000));
    });
    if (manifest.version !== 1 || typeof manifest.origin !== "string" ||
        !/^https:\/\/(?:[a-z\d-]+\.)+cpolar\.(?:top|cn|io)$/u.test(manifest.origin) ||
        !signatureValid("rainfall-login-config-v1", manifest.origin, "", manifest.signature)) {
      throw Error("账号服务地址配置签名无效。");
    }
    return new URL(manifest.origin);
  }

  async function getOrigin() {
    if (current && Date.now() - checkedAt < manifestRefreshMs && Date.now() - signedManifestAt < manifestOutageReuseMs) return current;
    try {
      current = await readOrigin();
      signedManifestAt = Date.now();
    } catch (error) {
      if (!(error instanceof DiscoveryUnavailable) || !current || Date.now() - signedManifestAt >= manifestOutageReuseMs) throw error;
    }
    checkedAt = Date.now();
    return current;
  }

  async function prove(origin: URL) {
    const nonce = randomBytes(24).toString("base64url");
    const response = await fetcher(new URL("/v1/status", origin), {
      headers: { "X-Rainfall-Endpoint-Challenge": nonce }, redirect: "error", signal: AbortSignal.timeout(4000),
    });
    const valid = response.ok && signatureValid("rainfall-login-proof-v1", origin.origin, nonce,
      response.headers.get("X-Rainfall-Endpoint-Proof"));
    await response.body?.cancel();
    if (response.status === 429) throw new MembershipEndpointRateLimited(response.headers.get("Retry-After"));
    if (!valid) throw Error("账号服务身份校验失败。");
    return origin;
  }

  async function resolve() {
    const origin = await getOrigin();
    try { return await prove(origin); }
    catch (error) {
      if (error instanceof MembershipEndpointRateLimited) throw error;
      if (current === origin) checkedAt = 0;
      const updated = await getOrigin();
      if (updated.origin === origin.origin) throw error;
      return prove(updated);
    }
  }
  return function resolveEndpoint() {
    resolving ??= resolve().finally(() => { resolving = undefined; });
    return resolving;
  };
}
