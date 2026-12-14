import dns from "node:dns";
import https from "node:https";
import { isIP } from "node:net";
import { z } from "zod";
import { awaitBeforeAbort } from "./await-before-abort";

const systemLookupMs = 2_000;
const resolverLookupMs = 2_500;
const resolverMaxBytes = 8 * 1024;
const resolvers = [
  { url: "https://cloudflare-dns.com/dns-query", address: "1.1.1.1" },
  { url: "https://dns.alidns.com/resolve", address: "223.5.5.5" },
];
const lookupFailures = new Set(["EAI_AGAIN", "EAI_FAIL", "EAI_NONAME", "ENOTFOUND"]);
const question = z.object({ name: z.string().max(254), type: z.literal(1) });
const dnsAnswer = z.object({
  Status: z.literal(0),
  TC: z.literal(false),
  Question: z.union([question, z.tuple([question])]),
  Answer: z.array(z.object({
    name: z.string().min(1).max(254),
    type: z.union([z.literal(1), z.literal(5)]),
    data: z.string().min(1).max(254),
  })).min(1).max(32),
});

export function publicIpv4(value: string) {
  if (isIP(value) !== 4) return false;
  const [a, b, c] = value.split(".").map(Number);
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || b === 2 || (b === 88 && c === 99))) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function pinnedIpv4Lookup(address: string): NonNullable<https.RequestOptions["lookup"]> {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family: 4 }]);
    else callback(null, address, 4);
  };
}

function timedSignal(ms: number, upstream?: AbortSignal) {
  const deadline = AbortSignal.timeout(ms);
  return upstream ? AbortSignal.any([upstream, deadline]) : deadline;
}

function lookupSystem(hostname: string, upstream: AbortSignal) {
  return awaitBeforeAbort(timedSignal(systemLookupMs, upstream),
    () => dns.promises.lookup(hostname, { family: 4, all: true }));
}

function checkedDnsAnswer(hostname: string, raw: unknown) {
  const dnsName = (value: string) => value.toLowerCase().replace(/\.$/u, "");
  const result = dnsAnswer.parse(raw);
  const answerQuestion = Array.isArray(result.Question) ? result.Question[0] : result.Question;
  if (dnsName(answerQuestion.name) !== hostname) throw Error("HTTP_ADDRESS_REJECTED");
  const aliases = result.Answer.filter(record => record.type === 5);
  const targets = new Map(aliases.map(record => [dnsName(record.name), dnsName(record.data)]));
  let owner = hostname;
  const seen = new Set<string>();
  for (let target = targets.get(owner); target !== undefined; target = targets.get(owner)) {
    if (seen.has(owner) || !target) throw Error("HTTP_ADDRESS_REJECTED");
    seen.add(owner);
    owner = target;
  }
  const addresses = result.Answer.filter(record => record.type === 1);
  if (seen.size !== aliases.length || !addresses.length ||
      addresses.some(record => dnsName(record.name) !== owner || !publicIpv4(record.data)))
    throw Error("HTTP_ADDRESS_REJECTED");
  return addresses.map(record => record.data);
}

function lookupHttps(hostname: string, resolver: typeof resolvers[number], upstream?: AbortSignal) {
  const url = new URL(resolver.url);
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", "A");
  const signal = timedSignal(resolverLookupMs, upstream);
  signal.throwIfAborted();
  return new Promise<string[]>((resolve, reject) => {
    const request = https.request(url, {
      method: "GET", headers: { Accept: "application/dns-json" }, signal,
      agent: false, servername: url.hostname, rejectUnauthorized: true,
      lookup: pinnedIpv4Lookup(resolver.address),
    }, response => {
      response.on("error", reject);
      if (response.statusCode !== 200 || Number(response.headers["content-length"] ?? 0) > resolverMaxBytes) {
        response.destroy();
        reject(Error("HTTP_ADDRESS_REJECTED"));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > resolverMaxBytes) {
          response.destroy();
          reject(Error("HTTP_ADDRESS_REJECTED"));
        } else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          signal.throwIfAborted();
          resolve(checkedDnsAnswer(hostname, JSON.parse(Buffer.concat(chunks).toString("utf8"))));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("error", reject);
    request.end();
  });
}

// Call only after the provider route and hostname have passed their allowlist checks.
export async function* publicIpv4Candidates(hostname: string, signal: AbortSignal, assertActive?: () => void) {
  let addresses: dns.LookupAddress[] = [];
  try {
    addresses = await lookupSystem(hostname, signal);
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as NodeJS.ErrnoException;
    if (failure?.name !== "TimeoutError" && !lookupFailures.has(failure?.code ?? "")) throw error;
  }
  signal.throwIfAborted();
  assertActive?.();
  // Recover known proxy fake-IP replies, while explicitly rejecting other special-use answers.
  if (addresses.some(({ address }) => !publicIpv4(address) &&
      !(isIP(address) === 4 && /^198\.(?:18|19)\./u.test(address))))
    throw Error("HTTP_ADDRESS_REJECTED");
  let resolved = addresses.length > 0 && addresses.every(entry => publicIpv4(entry.address));
  if (resolved) yield addresses.map(entry => entry.address);
  for (const resolver of resolvers) {
    signal.throwIfAborted();
    assertActive?.();
    let candidates: string[];
    try {
      candidates = await lookupHttps(hostname, resolver, signal);
    } catch {
      signal.throwIfAborted();
      continue;
    }
    resolved = true;
    yield candidates;
  }
  signal.throwIfAborted();
  assertActive?.();
  if (!resolved) throw Error("HTTP_ADDRESS_REJECTED");
}
