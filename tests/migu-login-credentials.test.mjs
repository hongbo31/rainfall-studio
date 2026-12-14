import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileFunction } from "node:vm";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const { outputFiles } = await build({
  stdin: {
    resolveDir: root,
    contents: `
      export { MiguLoginCredentials } from "./src/main/migu/login-credentials";
      export { CredentialVault } from "./src/main/credentials";
      export { miguSchemas, miguErrors } from "./src/shared/migu";
      export { MiguIdentityConfirmationSchema, isMiguLoginStep, miguLoginTerms } from "./src/shared/migu-login";
    `,
  },
  bundle: true, write: false, platform: "node", packages: "external", format: "cjs",
});
const mod = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(mod, mod.exports, createRequire(import.meta.url));
const {
  CredentialVault, MiguLoginCredentials, miguSchemas, miguErrors,
  MiguIdentityConfirmationSchema, isMiguLoginStep, miguLoginTerms,
} = mod.exports;

const username = "test-credential@example.invalid";
const password = " fake vault secret ! ";
const unavailable = { message: "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE" };
const revokes = { message: "MIGU_LOGIN_CONFIG_CHANGED" };

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rainfall-migu-vault-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(32);
  const state = { available: true, encryptFails: false, decrypts: 0 };
  const storage = {
    isEncryptionAvailable() { return state.available; },
    encryptString(plain) {
      if (state.encryptFails) throw new Error(plain);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
    },
    decryptString(bytes) {
      state.decrypts++;
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
  const accountId = randomUUID();
  const file = id => path.join(directory, "credentials", "migu-login", id + ".bin");
  const open = (dataRoot = directory) => new MiguLoginCredentials(dataRoot, storage);
  return { directory, file, open, state, storage, credentials: open(), input: { accountId, username, password, consent: true } };
}

test("咪咕凭据按账号和数据根隔离，重开后保留，回执和磁盘无明文", t => {
  const { directory, file, open, credentials, input } = fixture(t);
  const secondId = randomUUID();
  assert.deepEqual(credentials.status(input.accountId), { configured: false, available: true });
  assert.throws(() => credentials.read(input.accountId), { message: "MIGU_LOGIN_CREDENTIALS_REQUIRED" });

  const saved = credentials.save(input);
  credentials.save({ ...input, accountId: secondId, username: "admin2", password: "other fake secret" });
  const restarted = open();
  assert.equal(restarted.read(input.accountId).username, username);
  assert.equal(restarted.read(input.accountId).password, password);
  assert.equal(restarted.read(secondId).password, "other fake secret");
  assert.deepEqual(restarted.status(input.accountId), saved);
  assert.deepEqual(open(path.join(directory, "another-library")).status(input.accountId), { configured: false, available: true });

  assert.equal(typeof saved.maskedUsername, "string");
  assert.notEqual(saved.maskedUsername, username);
  assert.deepEqual(Object.keys(saved).sort(), ["available", "configured", "maskedUsername"]);
  for (const secret of [username, password]) {
    assert.equal(JSON.stringify(saved).includes(secret), false);
    assert.equal(fs.readFileSync(file(input.accountId)).includes(secret), false);
  }
});

test("写入失败保留旧配置和修订；替换、清除及重新保存使旧修订过期", t => {
  const { file, credentials, input, state } = fixture(t);
  credentials.save(input);
  const original = credentials.read(input.accountId);
  const before = fs.readFileSync(file(input.accountId));
  state.encryptFails = true;
  assert.throws(() => credentials.save({ ...input, password: "fake replacement secret" }), unavailable);
  state.encryptFails = false;
  assert.deepEqual(fs.readFileSync(file(input.accountId)), before);
  assert.doesNotThrow(() => credentials.assertCurrent(input.accountId, original.revision));

  const credentialFile = file(input.accountId);
  const rename = fs.renameSync;
  const commit = t.mock.method(fs, "renameSync", (source, destination) => {
    if (destination === credentialFile) throw new Error("simulated commit failure with private path");
    return rename(source, destination);
  });
  assert.throws(() => credentials.save({ ...input, password: "fake replacement secret" }), unavailable);
  commit.mock.restore();
  assert.deepEqual(fs.readFileSync(credentialFile), before);
  assert.deepEqual(fs.readdirSync(path.dirname(credentialFile)), [path.basename(credentialFile)]);
  assert.doesNotThrow(() => credentials.assertCurrent(input.accountId, original.revision));

  credentials.save({ ...input, password: "fake valid replacement" });
  assert.throws(() => credentials.assertCurrent(input.accountId, original.revision), revokes);
  const replacement = credentials.read(input.accountId);
  assert.deepEqual(credentials.clear(input.accountId), { configured: false, available: true });
  assert.throws(() => credentials.assertCurrent(input.accountId, replacement.revision), revokes);
  assert.equal(fs.existsSync(file(input.accountId)), false);
  credentials.save(input);
  assert.throws(() => credentials.assertCurrent(input.accountId, original.revision), revokes);
});

test("凭据存在性查询不解密，存储不可用或文件损坏只返回脱敏状态和错误", t => {
  const { credentials, file, input, state } = fixture(t);
  credentials.save(input);
  const original = credentials.read(input.accountId);
  const decrypts = state.decrypts;
  assert.equal(credentials.has(input.accountId), true);
  assert.equal(credentials.has(randomUUID()), false);
  assert.equal(credentials.has("../../other"), false);
  assert.equal(state.decrypts, decrypts);
  assert.throws(() => credentials.assertCurrent(input.accountId, "forged revision"), revokes);

  state.available = false;
  assert.deepEqual(credentials.status(input.accountId), { configured: true, available: false });
  assert.throws(() => credentials.read(input.accountId), unavailable);
  assert.throws(() => credentials.save(input), unavailable);

  state.available = true;
  const secondId = randomUUID();
  fs.copyFileSync(file(input.accountId), file(secondId));
  assert.deepEqual(credentials.status(secondId), { configured: true, available: false });
  assert.throws(() => credentials.read(secondId), unavailable);

  fs.writeFileSync(file(input.accountId), Buffer.from("corrupt " + password));
  assert.deepEqual(credentials.status(input.accountId), { configured: true, available: false });
  assert.throws(() => credentials.read(input.accountId), unavailable);
  assert.throws(() => credentials.assertCurrent(input.accountId, original.revision), unavailable);
  state.available = false;
  assert.deepEqual(credentials.clear(input.accountId), { configured: false, available: false });
});

test("读取修订遇到并发清除时视为修订过期", t => {
  const { credentials, file, input } = fixture(t);
  credentials.save(input);
  const active = credentials.read(input.accountId);
  const credentialFile = file(input.accountId);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (filename, ...options) => {
    if (filename === credentialFile) fs.unlinkSync(credentialFile);
    return read(filename, ...options);
  });
  assert.throws(() => credentials.assertCurrent(input.accountId, active.revision), revokes);
});

test("旧版条款的有效密文无法授权当前登录", t => {
  const { credentials, file, input, storage } = fixture(t);
  credentials.save(input);
  const binding = { accountId: input.accountId, providerId: "migu", remoteSubject: "migu-password-login" };
  const vault = new CredentialVault(path.dirname(file(input.accountId)), storage);
  const saved = JSON.parse(vault.get(binding));
  assert.equal(saved.terms.service, "https://passport.migu.cn/portal/protocol?sourceid=220029");
  assert.equal(saved.terms.privacy, "https://passport.migu.cn/portal/privacy/protocol?sourceid=220029");
  saved.terms.service = saved.terms.service.replace("220029", "100001");
  vault.put(binding, JSON.stringify(saved));
  assert.deepEqual(credentials.status(input.accountId), { configured: true, available: false });
  assert.throws(() => credentials.read(input.accountId), unavailable);
});

test("共享合约限定各接口请求，保存必须显式授权，核对只接受有效达人 ID", () => {
  const accountId = randomUUID();
  const confirmationId = randomUUID();
  const consent = { accountId, username, password, consent: true };
  for (const method of ["migu.credentials.status", "migu.credentials.clear", "migu.identity.read"]) {
    assert.equal(miguSchemas[method].safeParse({ accountId }).success, true, method);
    assert.equal(miguSchemas[method].safeParse({ accountId, password }).success, false, method);
  }
  assert.deepEqual(miguSchemas["migu.credentials.save"].parse(consent), consent);
  assert.equal(miguSchemas["migu.credentials.save"].safeParse({ ...consent, consent: false }).success, false);
  assert.equal(miguSchemas["migu.credentials.save"].safeParse({ ...consent, password: "" }).success, false);
  assert.equal(miguSchemas["migu.identity.confirm"].safeParse({ accountId, creatorId: "123456789012345678901" }).success, true);
  for (const creatorId of ["0", "-1", "1.2", "a2", 12345]) {
    assert.equal(miguSchemas["migu.identity.confirm"].safeParse({ accountId, creatorId }).success, false);
  }
  assert.equal(miguSchemas["migu.run.confirmIdentity"].safeParse({ accountId, confirmationId }).success, true);
  assert.equal(miguSchemas["migu.run.confirmIdentity"].safeParse({ accountId, confirmationId: "bad" }).success, false);
  assert.equal(MiguIdentityConfirmationSchema.safeParse({ confirmationId, creatorId: "123" }).success, true);
  const maskedIdentity = { confirmationId, creatorId: "123", maskedAccount: "陈**" };
  assert.deepEqual(MiguIdentityConfirmationSchema.parse(maskedIdentity), maskedIdentity);
  assert.equal(MiguIdentityConfirmationSchema.safeParse({ ...maskedIdentity, maskedAccount: username }).success, false);
  assert.equal(miguLoginTerms.service, "https://passport.migu.cn/portal/protocol?sourceid=220029");
  assert.equal(miguLoginTerms.privacy, "https://passport.migu.cn/portal/privacy/protocol?sourceid=220029");
  for (const code of [
    "MIGU_LOGIN_UNVERIFIED", "MIGU_LOGIN_FORM_UNVERIFIED", "MIGU_LOGIN_CREDENTIALS_REQUIRED",
    "MIGU_LOGIN_CREDENTIALS_UNAVAILABLE", "MIGU_LOGIN_CONFIG_CHANGED", "MIGU_LOGIN_REJECTED",
    "MIGU_LOGIN_CHALLENGE_REQUIRED", "MIGU_LOGIN_TERMS_REQUIRED", "MIGU_LOGIN_OUTCOME_UNKNOWN",
    "MIGU_IDENTITY_UNVERIFIED", "MIGU_IDENTITY_CONFIRMATION_EXPIRED",
  ]) {
    assert.equal(typeof miguErrors[code], "string", code);
  }
});

test("登录及账号核对阶段共用诊断保护范围", () => {
  for (const step of ["checking-login", "logging-in", "waiting-login", "confirming-identity"]) {
    assert.equal(isMiguLoginStep(step), true, step);
  }
  for (const step of ["uploading", "checking-drafts", "completed", ""]) {
    assert.equal(isMiguLoginStep(step), false, step);
  }
});
