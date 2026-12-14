import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: [path.join(import.meta.dirname, "../src/main/migu/publication.ts")],
  bundle: true, write: false, platform: "node", format: "esm",
});
const { MiguPublication } = await import("data:text/javascript;base64," +
  Buffer.from(bundled.outputFiles[0].contents).toString("base64"));

function fixture(t, openPortal, passwordLogin) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "rainfall-migu-auth-batch-"));
  const downloadRoot = path.join(root, "downloads");
  const stateDirectory = path.join(root, "state");
  const accountId = randomUUID();
  const selection = { accountId, templateId: randomUUID() };
  const accountName = "模拟咪咕账号";
  const template = { id: selection.templateId, accountId, language: "中文", name: "模拟模板",
    aName: "甲", bName: "乙", revision: 1, copyrightProofPath: null, instrumental: false };
  const files = ["wav", "txt", "jpg"].map(ext => path.join(downloadRoot, "咪咕音乐", accountName, template.name,
    template.aName, "模拟歌曲." + ext));
  fs.mkdirSync(path.dirname(files[0]), { recursive: true });
  for (const file of files) fs.writeFileSync(file, "fixture " + path.extname(file));
  const service = new MiguPublication({
    stateDirectory, diagnosticsDirectory: path.join(root, "diagnostics"), openPortal, passwordLogin,
    resolveScope: async (_requested, configured) => ({ accountId, accountName, template, root: configured ? downloadRoot : null }),
  });
  t.after(async () => {
    await service.close();
    if (path.dirname(fs.realpathSync.native(root)) === parent) fs.rmSync(root, { recursive: true, force: true });
  });
  return { accountId, selection, service, files, stateDirectory };
}

async function until(read, wanted) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const current = read();
    if (wanted(current)) return current;
    await delay(10);
  }
  throw Error("fixture did not settle");
}

const complete = async job => {
  await job.onStep("uploading-audio");
  job.onAudioHandoff();
  await job.onStep("submitting");
  return { publishedTitles: job.songs.map(song => song.title), failedTitles: [] };
};

test("first configured creator waits for the matching confirmation and resumes the same batch", async t => {
  let checks = 0;
  let uploads = 0;
  let passwordReads = 0;
  const f = fixture(t, async job => {
    assert.equal(typeof job.passwordLogin, "function");
    await job.onStep("checking-login");
    await job.verifyLogin("creator:1234567", async () => { checks++; });
    uploads++;
    return complete(job);
  }, () => async () => {
    passwordReads++;
    throw Error("a signed-in page does not need the configured password");
  });
  const { batchKey } = await f.service.preview(f.selection);
  await f.service.start({ ...f.selection, batchKey });
  const read = () => f.service.status(f.accountId);
  const waiting = await until(read, value => !!value?.identityConfirmation);
  assert.equal(waiting.step, "confirming-identity");
  assert.equal(waiting.identityConfirmation.creatorId, "1234567");
  assert.equal(uploads, 0);
  assert.equal(fs.existsSync(path.join(f.stateDirectory, f.accountId + ".identity.json")), false);
  assert.throws(() => f.service.confirmIdentity(f.accountId, randomUUID()), /MIGU_IDENTITY_CONFIRMATION_EXPIRED/u);
  f.service.confirmIdentity(f.accountId, waiting.identityConfirmation.confirmationId);
  const result = await until(read, value => value?.state === "completed");
  assert.deepEqual(result.publishedTitles, ["模拟歌曲"]);
  assert.equal(passwordReads, 0);
  assert.equal(checks, 1);
  assert.equal(uploads, 1);
  assert.equal(f.service.hasBoundIdentity(f.accountId, "creator:1234567"), true);
});

test("credential changes interrupt identity confirmation before any upload or binding", async t => {
  const f = fixture(t, async job => {
    await job.onStep("checking-login");
    await job.verifyLogin("creator:1234567", async () => {});
    assert.fail("a cancelled login must not reach upload");
  }, () => async () => ({ username: "fixture", password: "fixture", check: async () => {} }));
  const { batchKey } = await f.service.preview(f.selection);
  await f.service.start({ ...f.selection, batchKey });
  const read = () => f.service.status(f.accountId);
  const waiting = await until(read, value => !!value?.identityConfirmation);
  f.service.cancelPasswordLogin(f.accountId);
  assert.throws(() => f.service.confirmIdentity(f.accountId, waiting.identityConfirmation.confirmationId),
    /MIGU_IDENTITY_CONFIRMATION_EXPIRED/u);
  const result = await until(read, value => value?.state === "stopped");
  assert.equal(result.reason, "MIGU_LOGIN_CONFIG_CHANGED");
  assert.equal(result.removedFiles, 0);
  assert.ok(f.files.every(file => fs.existsSync(file)));
  assert.equal(f.service.hasBoundIdentity(f.accountId, "creator:1234567"), false);
});

test("a bound plan logs in with its own saved password and continues the same batch", async t => {
  let reads = 0;
  let readinessChecks = 0;
  let uploads = 0;
  const f = fixture(t, async job => {
    await job.onStep("checking-login");
    await job.onStep("logging-in");
    const login = await job.passwordLogin();
    assert.equal(login.username, "fixture plan login");
    assert.equal(login.password, "fixture plan password");
    await login.check();
    await job.onStep("waiting-login");
    assert.equal(uploads, 0);
    await job.verifyLogin("creator:1234567", async () => { readinessChecks++; });
    uploads++;
    return complete(job);
  }, accountId => {
    assert.equal(accountId, f.accountId);
    return async () => {
      reads++;
      return { username: "fixture plan login", password: "fixture plan password", check: async () => {} };
    };
  });
  f.service.bindLogin(f.accountId, "creator:1234567");
  const plan = { ...f.selection, runId: randomUUID() };
  await f.service.startPlan(plan, async () => true);
  const result = await until(() => f.service.planStatus(plan), status => !!status && status.state !== "running");
  assert.equal(result.state, "completed");
  assert.deepEqual(result.publishedTitles, ["模拟歌曲"]);
  assert.equal(reads, 1);
  assert.equal(readinessChecks, 1);
  assert.equal(uploads, 1);
});

test("a configured plan with a valid session needs no password read", async t => {
  let reads = 0;
  const f = fixture(t, async job => {
    assert.equal(typeof job.passwordLogin, "function");
    await job.onStep("checking-login");
    await job.verifyLogin("creator:1234567", async () => {});
    return complete(job);
  }, () => async () => {
    reads++;
    throw Error("the cached session should be used");
  });
  f.service.bindLogin(f.accountId, "creator:1234567");
  const plan = { ...f.selection, runId: randomUUID() };
  await f.service.startPlan(plan, async () => true);
  const result = await until(() => f.service.planStatus(plan), status => !!status && status.state !== "running");
  assert.equal(result.state, "completed");
  assert.equal(reads, 0);
});

test("an unverified creator stops a plan before password use or uploading", async t => {
  let reads = 0;
  const f = fixture(t, async job => {
    await job.onStep("checking-login");
    await job.onStep("logging-in");
    await job.passwordLogin();
    assert.fail("an unverified creator must not start uploading");
  }, () => async () => {
    reads++;
    throw Error("an unverified creator must not read the saved password");
  });
  const plan = { ...f.selection, runId: randomUUID() };
  await f.service.startPlan(plan, async () => true);
  const result = await until(() => f.service.planStatus(plan), status => !!status && status.state !== "running");
  assert.equal(result.reason, "MIGU_IDENTITY_CONFIRMATION_REQUIRED");
  assert.equal(reads, 0);
  assert.ok(f.files.every(file => fs.existsSync(file)));
  assert.equal(f.service.hasBoundIdentity(f.accountId, "creator:1234567"), false);
});

test("a stopped plan cannot submit a password that was already read", async t => {
  let active = true;
  let reads = 0;
  let submits = 0;
  const f = fixture(t, async job => {
    await job.onStep("checking-login");
    await job.onStep("logging-in");
    const login = await job.passwordLogin();
    active = false;
    await login.check();
    submits++;
    assert.fail("the stopped plan must never click the login form");
  }, () => async () => {
    reads++;
    return { username: "fixture", password: "fixture", check: async () => {} };
  });
  f.service.bindLogin(f.accountId, "creator:1234567");
  const plan = { ...f.selection, runId: randomUUID() };
  await f.service.startPlan(plan, async () => active);
  const result = await until(() => f.service.planStatus(plan), status => !!status && status.state !== "running");
  assert.equal(result.state, "stopped");
  assert.equal(result.reason, "MIGU_PLAN_STOPPED");
  assert.equal(reads, 1);
  assert.equal(submits, 0);
  assert.ok(f.files.every(file => fs.existsSync(file)));
});
