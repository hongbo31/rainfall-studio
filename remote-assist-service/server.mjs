import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const second = 1_000;
const proof = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[a-f0-9-]{36}$/;
const phoneFailures = new Set(["SCREEN_CAPTURE_FAILED", "ICE_FAILED", "SCREEN_SHARE_DENIED", "PHONE_START_FAILED", "PEER_FAILED"]);
const digest = value => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

class RequestError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function requireValue(condition, status = 400, code = "INVALID_REQUEST") {
  if (!condition) throw new RequestError(status, code);
}
function description(sdp, type) {
  requireValue(typeof sdp === "string" && sdp.length <= 48_000 && sdp.startsWith("v=0") && !sdp.includes("\0"));
  return { type, sdp };
}
async function readBody(request) {
  requireValue(request.headers["content-type"] === "application/json", 415, "JSON_REQUIRED");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    requireValue(size <= 64_000, 413, "REQUEST_TOO_LARGE");
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  requireValue(value && typeof value === "object" && !Array.isArray(value));
  return value;
}

export function createRemoteAssistService({ database, controllerKey, memberOrigin, turnUrls, turnSecret, forceRelay = false, apk, now = Date.now }) {
  if (controllerKey && !proof.test(controllerKey)) throw Error("Invalid controller key");
  const memberUrl = memberOrigin ? new URL("/v1/account", memberOrigin) : null;
  if (memberUrl && memberUrl.protocol !== "https:") throw Error("Member origin must use HTTPS");
  if (!controllerKey && !memberUrl) throw Error("Controller authentication is required");
  if (!turnSecret || turnSecret.length < 32 || !turnUrls?.length || turnUrls.some(url => !/^turns?:[^\s]+$/.test(url))) {
    throw Error("TURN configuration is required");
  }
  const controllerHash = controllerKey ? digest(controllerKey) : null;
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE
  ) STRICT; CREATE INDEX IF NOT EXISTS devices_by_owner ON devices(owner);`);
  const pairings = new Map();
  const sessions = new Map();
  const presence = new Map();

  function prune() {
    const time = now();
    for (const [code, pair] of pairings) if (pair.expiresAt <= time) pairings.delete(code);
    for (const [id, session] of sessions) if (session.expiresAt <= time || (!session.failure && (
      session.controllerSeen + 25 * second <= time ||
      (session.answer && session.phoneSeen + 25 * second <= time)))) sessions.delete(id);
    for (const [id, lastSeen] of presence) if (lastSeen + 15 * second <= time) presence.delete(id);
  }

  async function controller(token, tokenHash) {
    if (controllerHash && tokenHash === controllerHash) return "workbench";
    requireValue(memberUrl && /^[a-f0-9]{64}$/i.test(token), 401, "UNAUTHORIZED");
    let response;
    try {
      response = await fetch(memberUrl, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(4_000) });
    } catch { throw new RequestError(503, "MEMBERSHIP_UNAVAILABLE"); }
    requireValue(response.ok, 401, "UNAUTHORIZED");
    const member = await response.json();
    requireValue(typeof member.id === "string" && member.id.length > 0 &&
      Date.parse(member.expiresAt) > Date.parse(member.serverTime) && member.state !== "expired", 403, "MEMBERSHIP_REQUIRED");
    return `member:${member.id}`;
  }

  function ice() {
    const username = `${Math.floor(now() / second) + 6 * 60 * 60}:${randomUUID()}`;
    const credential = createHmac("sha1", turnSecret).update(username).digest("base64");
    return [{ urls: turnUrls, username, credential }];
  }
  function ownedSession(input, match) {
    const session = sessions.get(input.id);
    requireValue(session && match(session), 404, "SESSION_ENDED");
    return session;
  }

  async function handle(path, token, input) {
    const tokenHash = digest(token);
    prune();
    if (path === "/v1/remote/phone/pair") {
      requireValue(proof.test(token) && typeof input.name === "string" &&
        /^[\p{L}\p{M}\p{N} ._()（）·\-]{1,48}$/u.test(input.name.trim()));
      const pair = pairings.get(tokenHash);
      requireValue(pair, 401, "PAIR_EXPIRED");
      const id = randomUUID(), deviceKey = secret();
      db.prepare("INSERT INTO devices VALUES (?, ?, ?, ?)").run(id, pair.owner, input.name.trim(), digest(deviceKey));
      pairings.delete(tokenHash);
      presence.set(id, now());
      return { id, key: deviceKey };
    }
    if (path.startsWith("/v1/remote/phone/")) {
      requireValue(proof.test(token), 401, "UNAUTHORIZED");
      const device = db.prepare("SELECT id FROM devices WHERE token_hash = ?").get(tokenHash);
      requireValue(device, 401, "UNAUTHORIZED");
      presence.set(device.id, now());
      if (path === "/v1/remote/phone/poll") {
        const session = [...sessions.values()].find(item => item.deviceId === device.id && !item.failure);
        if (!session) return { session: null };
        session.phoneSeen = now();
        if (session.phoneStage === "requested") session.phoneStage = "received";
        return { session: { id: session.id, offer: session.offer, active: Boolean(session.answer), iceServers: session.iceServers, forceRelay } };
      }
      if (path === "/v1/remote/phone/unpair") {
        db.prepare("DELETE FROM devices WHERE id = ?").run(device.id);
        presence.delete(device.id);
        for (const [id, item] of sessions) if (item.deviceId === device.id) sessions.delete(id);
        return {};
      }
      const session = ownedSession(input, item => item.deviceId === device.id);
      if (path === "/v1/remote/phone/progress") {
        if (input.stage === "failed") {
          requireValue(phoneFailures.has(input.failure));
          if (!session.failure) {
            session.failure = input.failure;
            session.expiresAt = now() + 30 * second;
            session.answer = null;
          }
        } else {
          requireValue(input.stage === "preparing" && input.failure === undefined);
          requireValue(!session.failure, 404, "SESSION_ENDED");
          session.phoneStage = "preparing";
          session.phoneSeen = now();
        }
        return {};
      }
      if (path.endsWith("/answer")) {
        requireValue(!session.failure, 404, "SESSION_ENDED");
        const answer = description(input.sdp, "answer");
        requireValue(!session.answer || session.answer.sdp === answer.sdp, 409, "ALREADY_ANSWERED");
        if (!session.answer) session.expiresAt = now() + 4 * 60 * 60 * second;
        session.answer = answer;
        session.phoneStage = "preparing";
        session.phoneSeen = now();
        return {};
      }
      if (path.endsWith("/stop")) { sessions.delete(session.id); return {}; }
      throw new RequestError(404, "UNKNOWN_ACTION");
    }

    const owner = await controller(token, tokenHash);
    prune();
    switch (path) {
      case "/v1/remote/desk/list": {
        const devices = db.prepare("SELECT id, name FROM devices WHERE owner = ? ORDER BY rowid").all(owner);
        return { devices: devices.map(device => ({ ...device, online: presence.has(device.id) })) };
      }
      case "/v1/remote/desk/pair": {
        requireValue(db.prepare("SELECT count(*) AS size FROM devices WHERE owner = ?").get(owner).size < 24, 409, "DEVICE_LIMIT");
        for (const [code, pair] of pairings) if (pair.owner === owner) pairings.delete(code);
        requireValue(pairings.size < 1024, 429, "SERVICE_BUSY");
        const code = secret(), expiresAt = now() + 180 * second;
        pairings.set(digest(code), { owner, expiresAt });
        return { code, expiresAt };
      }
      case "/v1/remote/desk/remove": {
        requireValue(typeof input.deviceId === "string" && uuid.test(input.deviceId));
        const removed = db.prepare("DELETE FROM devices WHERE id = ? AND owner = ?").run(input.deviceId, owner).changes;
        if (removed) {
          presence.delete(input.deviceId);
          for (const [id, item] of sessions) if (item.deviceId === input.deviceId) sessions.delete(id);
        }
        return {};
      }
      case "/v1/remote/desk/ice": return { iceServers: ice(), forceRelay };
      case "/v1/remote/desk/start": {
        requireValue(typeof input.deviceId === "string" && uuid.test(input.deviceId));
        requireValue(db.prepare("SELECT id FROM devices WHERE id = ? AND owner = ?").get(input.deviceId, owner), 404, "DEVICE_NOT_FOUND");
        requireValue(presence.has(input.deviceId), 409, "DEVICE_OFFLINE");
        requireValue(![...sessions.values()].some(session => session.deviceId === input.deviceId && !session.failure), 409, "DEVICE_BUSY");
        requireValue(sessions.size < 1024, 429, "SERVICE_BUSY");
        const id = randomUUID(), expiresAt = now() + 90 * second;
        sessions.set(id, { id, deviceId: input.deviceId, owner, controllerHash: tokenHash,
          offer: description(input.sdp, "offer"), answer: null, phoneStage: "requested", failure: null, iceServers: ice(), expiresAt, controllerSeen: now() });
        return { id, expiresAt };
      }
      case "/v1/remote/desk/poll": {
        const session = ownedSession(input, item => item.owner === owner && item.controllerHash === tokenHash);
        session.controllerSeen = now();
        return { answer: session.answer, phoneStage: session.phoneStage, failure: session.failure };
      }
      case "/v1/remote/desk/stop": {
        const session = ownedSession(input, item => item.owner === owner && item.controllerHash === tokenHash);
        sessions.delete(session.id);
        return {};
      }
      default: throw new RequestError(404, "UNKNOWN_ACTION");
    }
  }

  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 5_000, requestTimeout: 8_000 }, async (request, response) => {
    function send(status, value) {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify(value));
    }
    try {
      if (request.method === "GET" && request.url === "/healthz") { send(200, { ok: true }); return; }
      if (apk && /^\/(Rainfall-Remote\.apk|Rainfall-Remote\.apk\.sha256)$/.test(request.url) &&
          (request.method === "GET" || request.method === "HEAD")) {
        const checksum = request.url.endsWith(".sha256");
        const file = checksum ? `${apk}.sha256` : apk;
        const metadata = statSync(file);
        response.writeHead(200, { "Content-Type": checksum ? "text/plain" : "application/vnd.android.package-archive",
          "Content-Length": metadata.size, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
          "Content-Disposition": `attachment; filename="Rainfall-Remote.apk${checksum ? ".sha256" : ""}"` });
        if (request.method === "HEAD") response.end();
        else createReadStream(file).on("error", () => response.destroy()).pipe(response);
        return;
      }
      requireValue(request.method === "POST" && !request.headers.origin, 403, "SOURCE_REJECTED");
      const token = /^Bearer ([A-Za-z0-9_-]{43,64})$/.exec(request.headers.authorization ?? "")?.[1];
      requireValue(token, 401, "UNAUTHORIZED");
      send(200, await handle(request.url, token, await readBody(request)));
    } catch (error) {
      if (!response.destroyed) send(error.status ?? (error instanceof SyntaxError ? 400 : 503),
        { code: error instanceof RequestError ? error.message : "REQUEST_FAILED" });
    }
  });
  server.maxConnections = 128;
  server.setTimeout(10_000);
  server.once("close", () => db.close());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = process.env;
  if (!options.RAINFALL_REMOTE_DB) throw Error("RAINFALL_REMOTE_DB is required");
  const server = createRemoteAssistService({ database: options.RAINFALL_REMOTE_DB,
    controllerKey: options.RAINFALL_REMOTE_CONTROLLER_KEY, memberOrigin: options.RAINFALL_REMOTE_MEMBER_ORIGIN,
    turnUrls: options.RAINFALL_REMOTE_TURN_URLS?.split(","), turnSecret: options.RAINFALL_REMOTE_TURN_SECRET,
    forceRelay: options.RAINFALL_REMOTE_FORCE_RELAY === "1", apk: options.RAINFALL_REMOTE_APK });
  server.listen(Number(options.PORT || 8188), "127.0.0.1");
}
