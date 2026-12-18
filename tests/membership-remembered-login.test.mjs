import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const source = buildSync({
  stdin: {
    contents: 'export * from "./src/main/membership"; export * from "./src/main/membership-login-store";',
    resolveDir: path.resolve(import.meta.dirname, ".."),
  },
  write: false, bundle: true, platform: "node", format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
compileFunction(source, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { createMembershipAccess, createMembershipLoginStore } = module.exports;

test("password sign-in remembers verified credentials between launches without signing in automatically", async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "rainfall-remembered-login-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, "membership-login.bin");
  const key = randomBytes(32);
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "kwallet6",
    async encryptStringAsync(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    async decryptStringAsync(bytes) {
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8") };
    },
  };
  const credentials = { username: "fixture-member", password: "test password 1" };
  const token = "a".repeat(64);
  const account = { id: "fixture-account", phone: null, state: "member",
    expiresAt: "2026-12-19T12:00:00Z", serverTime: "2026-12-18T12:00:00Z" };
  const origin = "https://members.example.test";
  const calls = [];
  let serverPassword = credentials.password;
  const makeAccess = (endpoint = origin, encryptor = storage) => createMembershipAccess(endpoint, {
    loginStore: createMembershipLoginStore(file, encryptor),
    openExternal: async () => assert.fail("unexpected external navigation"),
    getDeviceId: async () => "fixture-device",
    fetcher: async (url, request) => {
      calls.push(url.pathname);
      switch (url.pathname) {
        case "/v1/status": return Response.json({ passwordSignIn: true });
        case "/v1/auth/password": {
          const body = JSON.parse(request.body);
          assert.equal(body.remember, undefined);
          return body.password === serverPassword ? Response.json({ token, account }) :
            Response.json({ code: "BAD_PASSWORD" }, { status: 401 });
        }
        case "/v1/account": return Response.json(account);
        case "/v1/auth/change-password":
          serverPassword = JSON.parse(request.body).password;
          return Response.json({ token: "b".repeat(64) });
        case "/v1/auth/logout": return Response.json({});
        default: assert.fail(url.pathname);
      }
    },
  });
  const submit = (access, password, remember = true) => access.handle("password", {
    username: credentials.username, phone: credentials.username, password, remember,
  });

  const access = makeAccess();
  assert.equal((await access.handle("rememberedLogin")).value, null);
  assert.equal((await submit(access, "incorrect password")).ok, false);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  assert.equal((await submit(access, credentials.password)).ok, true);
  assert.equal((await access.handle("rememberedLogin")).value, null);
  const encrypted = await fs.readFile(file);
  assert.equal(encrypted.includes(credentials.password), false);
  assert.equal(encrypted.includes(credentials.username), false);

  const reopened = makeAccess();
  const count = calls.length;
  assert.deepEqual((await reopened.handle("rememberedLogin")).value, credentials);
  assert.equal(calls.length, count);
  const signedOut = (await reopened.handle("status")).value;
  assert.equal(signedOut.account, null);
  assert.equal(signedOut.access, false);
  assert.equal((await makeAccess("https://other.example.test").handle("rememberedLogin")).value, null);
  await makeAccess("https://other.example.test").handle("forgetRememberedLogin");
  assert.deepEqual((await reopened.handle("rememberedLogin")).value, credentials);

  assert.equal((await submit(reopened, credentials.password)).ok, true);
  const password = "new test password 2";
  assert.equal((await reopened.handle("changePassword", { password })).ok, true);
  await reopened.handle("logout");
  assert.deepEqual((await reopened.handle("rememberedLogin")).value, { username: credentials.username, password });
  await reopened.handle("forgetRememberedLogin");
  assert.equal((await makeAccess().handle("rememberedLogin")).value, null);
  assert.equal((await submit(makeAccess(), password, false)).ok, true);
  assert.equal((await makeAccess().handle("rememberedLogin")).value, null);

  const unavailable = makeAccess(origin, { ...storage, isAsyncEncryptionAvailable: async () => false });
  assert.equal((await submit(unavailable, password)).ok, true);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});
