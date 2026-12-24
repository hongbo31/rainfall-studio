import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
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

  async function pair(name) {
    const { code } = await call("desk/pair", {});
    const phone = await call("phone/pair", { name }, code);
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
