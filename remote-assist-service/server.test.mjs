import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createRemoteAssistService } from "./server.mjs";

test("paired phones receive only their own live sessions and can disconnect independently", async t => {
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
  time += 16_000;
  assert.equal((await call("phone/poll", {}, second.key)).session, null);
  await call("desk/poll", { id: b.id }, key, 404);
  await call("desk/remove", { deviceId: second.id });
  await call("phone/poll", {}, second.key, 401);
});
