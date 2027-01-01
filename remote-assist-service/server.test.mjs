import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRemoteAssistService } from "./server.mjs";

async function fixture(t) {
  let time = Date.now();
  const key = randomBytes(32).toString("base64url");
  const server = createRemoteAssistService({ database: ":memory:", controllerKey: key, now: () => time,
    turnUrls: ["turn:turn.example.test?transport=tcp"], turnSecret: randomBytes(32).toString("hex"), forceRelay: true });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/v1/remote/`;

  async function call(route, body, token = key, status = 200) {
    const response = await fetch(base + route, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    assert.equal(response.status, status, route);
    return response.json();
  }

  async function pair(name, fingerprint) {
    const { code } = await call("desk/pair", {});
    const body = { name };
    if (fingerprint) body.fingerprint = fingerprint;
    const phone = await call("phone/pair", body, code);
    await call("phone/pair", { name }, code, 401);
    return phone;
  }

  return { call, pair, key, advance: ms => { time += ms; } };
}

test("paired phones receive only their own live sessions and can disconnect independently", async t => {
  const { call, pair, key, advance } = await fixture(t);
  const first = await pair("vivo Y77");
  const second = await pair("安卓 B");
  assert.deepEqual((await call("desk/list", {})).devices.map(device => device.name), ["vivo Y77", "安卓 B"]);
  await call("desk/list", {}, first.key, 401);
  await call("phone/poll", {}, key, 401);
  const a = await call("desk/start", { deviceId: first.id, sdp: "v=0\r\ns=First" });
  const b = await call("desk/start", { deviceId: second.id, sdp: "v=0\r\ns=Second" });
  assert.equal((await call("phone/poll", {}, first.key)).session.id, a.id);
  assert.equal((await call("phone/poll", {}, second.key)).session.id, b.id);
  assert.equal((await call("phone/poll", {}, second.key)).session.forceRelay, true);
  await call("phone/answer", { id: b.id, sdp: "v=0\r\ns=First" }, first.key, 404);
  await call("phone/answer", { id: a.id, sdp: "v=0\r\ns=First" }, first.key);
  await call("phone/answer", { id: b.id, sdp: "v=0\r\ns=Second" }, second.key);
  assert.equal((await call("desk/poll", { id: b.id })).answer.sdp, "v=0\r\ns=Second");
  await call("desk/stop", { id: a.id });
  assert.equal((await call("phone/poll", {}, first.key)).session, null);
  assert.equal((await call("phone/poll", {}, second.key)).session.active, true);
  advance(26_000);
  assert.equal((await call("phone/poll", {}, second.key)).session, null);
  await call("desk/poll", { id: b.id }, key, 404);
  await call("desk/remove", { deviceId: second.id });
  await call("phone/poll", {}, second.key, 401);
});

test("same hardware fingerprint reuses the paired device number after app upgrade or token loss", async t => {
  const { call, pair } = await fixture(t);
  const fingerprint = "a".repeat(64);
  const before = await pair("V2219A", fingerprint);
  const after = await pair("V2219A", fingerprint);

  assert.equal(after.id, before.id);
  assert.equal(after.reused, true);
  assert.notEqual(after.key, before.key);
  const devices = (await call("desk/list", {})).devices;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].number, 1);
  assert.equal(devices[0].name, "V2219A");
  await call("phone/poll", {}, before.key, 401);
  assert.equal((await call("phone/poll", {}, after.key)).session, null);
});

test("an upgraded phone binds its hardware fingerprint on the first authenticated poll", async t => {
  const { call, pair } = await fixture(t);
  const fingerprint = "b".repeat(64);
  const existing = await pair("V2219A");
  await call("phone/poll", { fingerprint }, existing.key);

  const repaired = await pair("V2219A", fingerprint);
  assert.equal(repaired.id, existing.id);
  assert.equal((await call("desk/list", {})).devices.length, 1);
  await call("phone/poll", { fingerprint: "bad" }, repaired.key, 400);
});

test("legacy and uppercase fingerprints are normalized without creating duplicate devices", async t => {
  const { pair } = await fixture(t);
  const legacy = "a1b2c3d4e5f60718";
  const first = await pair("V2219A", legacy);
  const second = await pair("V2219A", legacy);
  assert.equal(second.id, first.id);

  const uppercase = "C".repeat(64);
  const upperFirst = await pair("BKL-AL20", uppercase);
  const lowerSecond = await pair("BKL-AL20", uppercase.toLowerCase());
  assert.equal(lowerSecond.id, upperFirst.id);
});

test("a unique legacy model-name record is reused when an upgraded phone first reports fingerprint", async t => {
  const { call, pair } = await fixture(t);
  const legacy = await pair("V2219A");
  const upgraded = await pair("V2219A", "c".repeat(64));

  assert.equal(upgraded.id, legacy.id);
  assert.equal((await call("desk/list", {})).devices.length, 1);
});

test("duplicate legacy display names are not merged by name alone", async t => {
  const { call, pair } = await fixture(t);
  const first = await pair("BKL-AL20", "a".repeat(64));
  const second = await pair("BKL-AL20", "b".repeat(64));
  const third = await pair("BKL-AL20");
  assert.notEqual(third.id, first.id);
  assert.notEqual(third.id, second.id);
  assert.equal((await call("desk/list", {})).devices.length, 3);
});

test("a reconnect from the same controller replaces its stale active offer", async t => {
  const { call, pair } = await fixture(t);
  const phone = await pair("自动重连手机");
  const first = await call("desk/start", { deviceId: phone.id, sdp: "v=0\r\ns=First" });
  const second = await call("desk/start", { deviceId: phone.id, sdp: "v=0\r\ns=Second" });
  assert.notEqual(second.id, first.id);
  const poll = await call("phone/poll", {}, phone.key);
  assert.equal(poll.session.id, second.id);
  assert.equal(poll.session.offer.sdp, "v=0\r\ns=Second");
});

test("the controller distinguishes an unseen invite, handset receipt and capture preparation", async t => {
  const { call, pair } = await fixture(t);
  const handset = await pair("状态测试手机");
  const { id } = await call("desk/start", { deviceId: handset.id, sdp: "v=0\r\ns=Offer" });

  const unseen = await call("desk/poll", { id });
  assert.equal(unseen.phoneStage, "requested");
  assert.equal(unseen.answer, null);

  assert.equal((await call("phone/poll", {}, handset.key)).session.id, id);
  assert.equal((await call("desk/poll", { id })).phoneStage, "received");

  await call("phone/progress", { id, stage: "preparing" }, handset.key);
  const preparing = await call("desk/poll", { id });
  assert.equal(preparing.phoneStage, "preparing");
  assert.equal(preparing.answer, null);

  const sdp = "v=0\r\ns=Answer";
  await call("phone/answer", { id, sdp }, handset.key);
  assert.deepEqual((await call("desk/poll", { id })).answer, { type: "answer", sdp });
});

test("desk list receives content-free live SMS diagnostics from the phone heartbeat", async t => {
  const { call, pair, advance } = await fixture(t);
  const phone = await pair("诊断测试手机");
  await call("phone/poll", { smsStatus: "新收件箱监听；短信通道已连接；收到 1 条" }, phone.key);
  let devices = (await call("desk/list", {})).devices;
  assert.equal(devices[0].smsStatus, "新收件箱监听；短信通道已连接；收到 1 条");

  advance(31_000);
  devices = (await call("desk/list", {})).devices;
  assert.equal(devices[0].smsStatus, null);

  await call("phone/poll", { smsStatus: "bad\nbody" }, phone.key, 400);
});

test("handset errors stay scoped to their session, are briefly visible, and allow a fresh invite", async t => {
  const { call, pair, key, advance } = await fixture(t);
  const first = await pair("故障测试手机");
  const other = await pair("另一部手机");
  const { id } = await call("desk/start", { deviceId: first.id, sdp: "v=0\r\ns=Offer" });
  const captureFailure = { id, stage: "failed", failure: "SCREEN_CAPTURE_FAILED" };

  await call("phone/progress", captureFailure, other.key, 404);
  await call("phone/progress", { id, stage: "active" }, first.key, 400);
  await call("phone/progress", { ...captureFailure, failure: "UNSUPPORTED_CODE" }, first.key, 400);
  assert.equal((await call("desk/poll", { id })).phoneStage, "requested");

  await call("phone/poll", {}, first.key);
  await call("phone/progress", { id, stage: "preparing" }, first.key);
  await call("phone/progress", captureFailure, first.key);
  await call("phone/progress", { ...captureFailure, failure: "ICE_FAILED" }, first.key);
  await call("phone/progress", { id, stage: "preparing" }, first.key, 404);
  await call("phone/answer", { id, sdp: "v=0\r\ns=LateAnswer" }, first.key, 404);
  assert.equal((await call("desk/poll", { id })).failure, "SCREEN_CAPTURE_FAILED");
  assert.equal((await call("phone/poll", {}, first.key)).session, null);

  const next = await call("desk/start", { deviceId: first.id, sdp: "v=0\r\ns=FreshOffer" });
  assert.notEqual(next.id, id);
  assert.equal((await call("phone/poll", {}, first.key)).session.id, next.id);
  assert.equal((await call("desk/poll", { id: next.id })).failure, null);
  assert.equal((await call("desk/poll", { id })).failure, "SCREEN_CAPTURE_FAILED");

  advance(31_000);
  await call("desk/poll", { id }, key, 404);
});

test("public APK manifest and checksum are served without controller credentials", async t => {
  const directory = await mkdtemp(join(tmpdir(), "rainfall-apk-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const apk = join(directory, "Rainfall-Remote.apk");
  const manifest = { versionCode: 21, versionName: "1.5.5", sha256: "a".repeat(64), size: 3 };
  await writeFile(apk, "apk");
  await writeFile(`${apk}.sha256`, `${manifest.sha256}  Rainfall-Remote.apk`);
  await writeFile(`${apk}.latest.json`, JSON.stringify(manifest));

  const server = createRemoteAssistService({ database: ":memory:",
    controllerKey: randomBytes(32).toString("base64url"),
    turnUrls: ["turn:turn.example.test?transport=tcp"],
    turnSecret: randomBytes(32).toString("hex"), forceRelay: true, apk });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;

  const latest = await fetch(`${origin}/Rainfall-Remote.latest.json`);
  assert.equal(latest.status, 200);
  assert.match(latest.headers.get("content-type"), /application\/json/);
  assert.deepEqual(await latest.json(), manifest);

  const checksum = await fetch(`${origin}/Rainfall-Remote.apk.sha256`);
  assert.equal(checksum.status, 200);
  assert.match(await checksum.text(), /^a{64}/);

  const apkHead = await fetch(`${origin}/Rainfall-Remote.apk`, { method: "HEAD" });
  assert.equal(apkHead.status, 200);
  assert.equal(apkHead.headers.get("content-length"), "3");
});

test("failed phone pairing writes only a content-free diagnostic event", async t => {
  const directory = await mkdtemp(join(tmpdir(), "rainfall-pair-log-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pairEventLog = join(directory, "pair-events.log");
  const server = createRemoteAssistService({ database: ":memory:",
    controllerKey: randomBytes(32).toString("base64url"),
    turnUrls: ["turn:turn.example.test?transport=tcp"],
    turnSecret: randomBytes(32).toString("hex"), forceRelay: true, pairEventLog });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");

  const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/remote/phone/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${"c".repeat(43)}` },
    body: JSON.stringify({ name: "V2219A", fingerprint: "d".repeat(64) }),
  });
  assert.equal(response.status, 401);
  const events = (await readFile(pairEventLog, "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, "rejected");
  assert.equal(events[0].status, 401);
  assert.equal(events[0].code, "PAIR_EXPIRED");
  assert.deepEqual(Object.keys(events[0]).sort(), ["code", "outcome", "status", "time"]);
});
