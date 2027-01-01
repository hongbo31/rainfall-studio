import { sharedRelayUrl } from "./shared-relay.mjs";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream, appendFileSync, existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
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
function deviceFingerprint(value) {
  if (value === undefined || value === null) return null;
  const invalid = details => {
    const error = new RequestError(400, "INVALID_FINGERPRINT");
    error.details = details;
    throw error;
  };
  if (typeof value !== "string") invalid({ fingerprintType: typeof value, fingerprintLength: null });
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    invalid({ fingerprintType: "string", fingerprintLength: trimmed.length });
  }
  // Current Android clients send a lowercase SHA-256. Keep that identity stable and
  // normalize uppercase. Older/intermediate clients may send an ANDROID_ID or other
  // stable hardware text; hash it server-side instead of blocking pairing.
  if (/^[a-f0-9]{64}$/i.test(trimmed)) return trimmed.toLowerCase();
  return digest(`legacy-device-fingerprint:${trimmed}`);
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

export function createRemoteAssistService({ database, controllerKey, memberOrigin, turnUrls, turnSecret, stunUrls, sharedTurnState, forceRelay = false, apk, pairEventLog, now = Date.now }) {
  if (controllerKey && !proof.test(controllerKey)) throw Error("Invalid controller key");
  const memberUrl = memberOrigin ? new URL("/v1/account", memberOrigin) : null;
  if (memberUrl && memberUrl.protocol !== "https:") throw Error("Member origin must use HTTPS");
  if (!controllerKey && !memberUrl) throw Error("Controller authentication is required");
  if (sharedTurnState && (turnUrls || !forceRelay || stunUrls)) throw Error("Shared cpolar TURN requires relay-only mode without static TURN addresses");
  const directOnly = !sharedTurnState && !turnUrls && !turnSecret && !forceRelay && Array.isArray(stunUrls) && stunUrls.length > 0;
  if (stunUrls && (!Array.isArray(stunUrls) || !stunUrls.length ||
      stunUrls.some(url => !/^stun:[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(url)))) {
    throw Error("Invalid STUN configuration");
  }
  const staticTurn = Array.isArray(turnUrls) && turnUrls.length && turnUrls.every(url => /^turns?:[^\s]+$/.test(url));
  if (!directOnly && (typeof turnSecret !== "string" || turnSecret.length < 32 || (!sharedTurnState && !staticTurn))) {
    throw Error("TURN configuration is required");
  }
  const controllerHash = controllerKey ? digest(controllerKey) : null;
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE
  ) STRICT; CREATE INDEX IF NOT EXISTS devices_by_owner ON devices(owner);`);
  // Keep the display number per owner even when other phones are removed.
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS device_numbers (
      device_id TEXT NOT NULL PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
      owner TEXT NOT NULL, number INTEGER NOT NULL, UNIQUE(owner, number)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS device_counters (owner TEXT PRIMARY KEY, last_number INTEGER NOT NULL) STRICT;
    INSERT OR IGNORE INTO device_numbers
      SELECT id, owner, row_number() OVER (PARTITION BY owner ORDER BY rowid) FROM devices;
    INSERT OR IGNORE INTO device_counters SELECT owner, max(number) FROM device_numbers GROUP BY owner;
    CREATE TRIGGER IF NOT EXISTS number_paired_device AFTER INSERT ON devices BEGIN
      INSERT INTO device_counters VALUES (NEW.owner, 1)
        ON CONFLICT(owner) DO UPDATE SET last_number = last_number + 1;
      INSERT INTO device_numbers SELECT NEW.id, NEW.owner, last_number FROM device_counters WHERE owner = NEW.owner;
    END;`);
    const deviceColumns = db.prepare("PRAGMA table_info(devices)").all();
    if (!deviceColumns.some(column => column.name === "hardware_hash")) {
      db.exec("ALTER TABLE devices ADD COLUMN hardware_hash TEXT");
    }
    if (!deviceColumns.some(column => column.name === "last_paired_at")) {
      db.exec("ALTER TABLE devices ADD COLUMN last_paired_at INTEGER");
    }
    db.exec("CREATE INDEX IF NOT EXISTS devices_owner_hardware ON devices(owner, hardware_hash);");
  const pairings = new Map();
  const sessions = new Map();
  const presence = new Map();
  const smsDiagnostics = new Map();
  const pairLogFile = pairEventLog ?? (sharedTurnState ? join(dirname(sharedTurnState), "pair-events.log") : null);
  function recordPairEvent(outcome, error = null) {
    if (!pairLogFile) return;
    try {
      const event = { time: new Date(now()).toISOString(), outcome };
      if (error) {
        event.status = error.status ?? null;
        event.code = error instanceof RequestError ? error.message
          : error instanceof SyntaxError ? "INVALID_JSON" : "REQUEST_FAILED";
        if (error.details && typeof error.details === "object") Object.assign(event, error.details);
      }
      appendFileSync(pairLogFile, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch { /* Diagnostics must never break pairing. */ }
  }

  function prune() {
    const time = now();
    for (const [code, pair] of pairings) if (pair.expiresAt <= time) pairings.delete(code);
    for (const [id, session] of sessions) if (session.expiresAt <= time || (!session.failure && (
      session.controllerSeen + 25 * second <= time ||
      (session.answer && session.phoneSeen + 25 * second <= time)))) sessions.delete(id);
    for (const [id, lastSeen] of presence) if (lastSeen + 15 * second <= time) {
      presence.delete(id);
      smsDiagnostics.delete(id);
    }
    for (const [id, diagnostic] of smsDiagnostics) if (diagnostic.seen + 30 * second <= time) smsDiagnostics.delete(id);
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
    if (directOnly) return [{ urls: stunUrls }];
    const urls = sharedTurnState ? [sharedRelayUrl(sharedTurnState, now())] : turnUrls;
    requireValue(urls?.[0], 503, "TURN_UNAVAILABLE");
    const username = `${Math.floor(now() / second) + 6 * 60 * 60}:${randomUUID()}`;
    const credential = createHmac("sha1", turnSecret).update(username).digest("base64");
    return [{ urls, username, credential }, ...(stunUrls ? [{ urls: stunUrls }] : [])];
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
      const deviceKey = secret();
      const name = input.name.trim();
      const fingerprint = deviceFingerprint(input.fingerprint);
      let existing = fingerprint
        ? db.prepare("SELECT id, hardware_hash FROM devices WHERE owner = ? AND hardware_hash = ? ORDER BY last_paired_at DESC, rowid DESC LIMIT 1")
          .get(pair.owner, fingerprint)
        : null;
      if (!existing) {
        // Legacy clients do not send a hardware fingerprint. Reuse a unique model-name record,
        // but never guess when the account has multiple devices with the same display name.
        const sameName = db.prepare("SELECT id, hardware_hash FROM devices WHERE owner = ? AND name = ?").all(pair.owner, name);
        if (sameName.length === 1 && !sameName[0].hardware_hash) existing = sameName[0];
      }
      let id;
      if (existing) {
        id = existing.id;
        db.prepare("UPDATE devices SET name = ?, token_hash = ?, hardware_hash = COALESCE(hardware_hash, ?), last_paired_at = ? WHERE id = ?")
          .run(name, digest(deviceKey), fingerprint, now(), id);
      } else {
        id = randomUUID();
        db.prepare("INSERT INTO devices (id, owner, name, token_hash, hardware_hash, last_paired_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(id, pair.owner, name, digest(deviceKey), fingerprint, now());
      }
      pairings.delete(tokenHash);
      presence.set(id, now());
      return { id, key: deviceKey, reused: Boolean(existing) };
    }
    if (path.startsWith("/v1/remote/phone/")) {
      requireValue(proof.test(token), 401, "UNAUTHORIZED");
      const device = db.prepare("SELECT id, owner, hardware_hash FROM devices WHERE token_hash = ?").get(tokenHash);
      requireValue(device, 401, "UNAUTHORIZED");
      presence.set(device.id, now());
      if (path === "/v1/remote/phone/poll") {
        if (input.fingerprint !== undefined && input.fingerprint !== null) {
          const fingerprint = deviceFingerprint(input.fingerprint);
          if (!device.hardware_hash) {
            db.prepare("UPDATE devices SET hardware_hash = ?, last_paired_at = ? WHERE id = ? AND hardware_hash IS NULL")
              .run(fingerprint, now(), device.id);
            device.hardware_hash = fingerprint;
          }
        }
        if (input.smsStatus !== undefined) {
          requireValue(typeof input.smsStatus === "string" && input.smsStatus.length <= 600 &&
            !/[\u0000-\u001f\u007f]/.test(input.smsStatus));
          smsDiagnostics.set(device.id, { text: input.smsStatus, seen: now() });
        }
        const session = [...sessions.values()].find(item => item.deviceId === device.id && !item.failure);
        if (!session) return { session: null };
        session.phoneSeen = now();
        if (session.phoneStage === "requested") session.phoneStage = "received";
        return { session: { id: session.id, offer: session.offer, active: Boolean(session.answer), iceServers: session.iceServers, forceRelay } };
      }
      if (path === "/v1/remote/phone/unpair") {
        db.prepare("DELETE FROM devices WHERE id = ?").run(device.id);
        presence.delete(device.id);
        smsDiagnostics.delete(device.id);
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
        const devices = db.prepare(`SELECT d.id, d.name, n.number FROM devices d
          JOIN device_numbers n ON n.device_id = d.id WHERE d.owner = ? ORDER BY n.number`).all(owner);
        const time = now();
        return { devices: devices.map(device => {
          const diagnostic = smsDiagnostics.get(device.id);
          return { ...device, online: presence.has(device.id),
            smsStatus: diagnostic && diagnostic.seen + 30 * second > time ? diagnostic.text : null };
        }) };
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
          smsDiagnostics.delete(input.deviceId);
          for (const [id, item] of sessions) if (item.deviceId === input.deviceId) sessions.delete(id);
        }
        return {};
      }
      case "/v1/remote/desk/ice": return { iceServers: ice(), forceRelay };
      case "/v1/remote/desk/start": {
        requireValue(typeof input.deviceId === "string" && uuid.test(input.deviceId));
        requireValue(db.prepare("SELECT id FROM devices WHERE id = ? AND owner = ?").get(input.deviceId, owner), 404, "DEVICE_NOT_FOUND");
        requireValue(presence.has(input.deviceId), 409, "DEVICE_OFFLINE");
        const activeSessions = [...sessions.values()].filter(session =>
          session.deviceId === input.deviceId && !session.failure);
        const foreignSession = activeSessions.find(session =>
          session.owner !== owner || session.controllerHash !== tokenHash);
        requireValue(!foreignSession, 409, "DEVICE_BUSY");
        // A reconnect from the same workbench replaces its stale offer instead of waiting for heartbeat expiry.
        for (const session of activeSessions) sessions.delete(session.id);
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
      const publicDownload = /^\/Rainfall-Remote\.(apk|apk\.sha256|latest\.json)$/.exec(request.url);
      if (apk && publicDownload && (request.method === "GET" || request.method === "HEAD")) {
        const kind = publicDownload[1];
        const file = kind === "apk" ? apk
          : kind === "apk.sha256" ? `${apk}.sha256`
          : `${apk}.latest.json`;
        if (!existsSync(file)) {
          response.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          response.end(JSON.stringify({ code: "NOT_FOUND" }));
          return;
        }
        const metadata = statSync(file);
        const contentType = kind === "apk" ? "application/vnd.android.package-archive"
          : kind === "apk.sha256" ? "text/plain" : "application/json";
        response.writeHead(200, { "Content-Type": contentType,
          "Content-Length": metadata.size, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
          "Content-Disposition": kind === "latest.json" ? "inline" : `attachment; filename="Rainfall-Remote.${kind}"` });
        if (request.method === "HEAD") response.end();
        else createReadStream(file).on("error", () => response.destroy()).pipe(response);
        return;
      }
      requireValue(request.method === "POST" && !request.headers.origin, 403, "SOURCE_REJECTED");
      const token = /^Bearer ([A-Za-z0-9_-]{43,64})$/.exec(request.headers.authorization ?? "")?.[1];
      requireValue(token, 401, "UNAUTHORIZED");
      const result = await handle(request.url, token, await readBody(request));
      if (request.url === "/v1/remote/phone/pair") recordPairEvent("paired");
      send(200, result);
    } catch (error) {
      if (request.method === "POST" && request.url === "/v1/remote/phone/pair") {
        recordPairEvent("rejected", error);
      }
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
    stunUrls: options.RAINFALL_REMOTE_STUN_URLS?.split(","),
    sharedTurnState: options.RAINFALL_REMOTE_CPOLAR_TURN_STATE,
    turnUrls: options.RAINFALL_REMOTE_TURN_URLS?.split(","), turnSecret: options.RAINFALL_REMOTE_TURN_SECRET,
    forceRelay: options.RAINFALL_REMOTE_FORCE_RELAY === "1", apk: options.RAINFALL_REMOTE_APK });
  server.listen(Number(options.PORT || 8188), "127.0.0.1");
}
