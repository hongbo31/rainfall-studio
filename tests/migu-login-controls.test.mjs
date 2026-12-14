import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";

const built = await build({
  stdin: { resolveDir: path.resolve(import.meta.dirname, ".."), contents: [
    'export { MiguLoginControls } from "./src/main/migu/login-controls";',
    'export { MiguLoginCredentials } from "./src/main/migu/login-credentials";',
    'export { startBrowserStudio } from "./src/main/browser-studio";',
  ].join("\n") },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { MiguLoginControls, MiguLoginCredentials, startBrowserStudio } = await import("data:text/javascript;base64," +
  Buffer.from(built.outputFiles[0].contents).toString("base64"));

test("authorized loopback RPC keeps configured password private and revocation stops using it", async t => {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "rainfall-migu-login-control-"));
  const secret = "SYNTHETIC-SECRET-" + randomUUID();
  const accountId = randomUUID();
  const wrongId = randomUUID();
  const credentials = new MiguLoginCredentials(root, {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString(),
  });
  let cancelled = 0;
  let live = true;
  const controls = new MiguLoginControls({
    credentials,
    workspace: () => "fixture",
    account: async requested => {
      if (!live) throw Error("MIGU_ACCOUNT_REQUIRED");
      return { provider: requested === accountId ? "migu" : "fanqie" };
    },
    readCreator: async () => null,
    publication: { cancelPasswordLogin: () => { cancelled++; } },
  });
  const server = startBrowserStudio(root, {
    dispatch: async (_channel, [method, args]) => {
      try { return { ok: true, value: await controls.action(method, args) }; }
      catch (error) { return { ok: false, error: { code: error.message } }; }
    },
    media: async () => new Response(null, { status: 404 }),
  });
  t.after(async () => {
    await server.close();
    if (path.dirname(fs.realpathSync.native(root)) === parent) fs.rmSync(root, { recursive: true, force: true });
  });
  const url = new URL(await server.ready);
  const token = url.hash.slice(1).split(".")[0];
  const post = (method, args, origin = url.origin) => fetch(new URL("/rpc", url), {
    method: "POST",
    headers: { Origin: origin, Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "rainfall:call", args: [method, args] }),
  });
  const save = { accountId, username: "syntheticAccount", password: secret, consent: true };
  assert.equal((await post("migu.credentials.save", save, "https://untrusted.example")).status, 403);
  assert.equal(credentials.has(accountId), false);
  const wrong = await (await post("migu.credentials.save", { ...save, accountId: wrongId })).json();
  assert.equal(wrong.error.code, "MIGU_ACCOUNT_REQUIRED");
  const response = await (await post("migu.credentials.save", save)).text();
  assert.ok(JSON.parse(response).value.configured);
  assert.ok(!response.includes(secret) && !response.includes(save.username));
  const access = await controls.passwordLogin(accountId, new AbortController().signal)();
  assert.equal(access.password, secret);
  await access.check();
  const removed = await controls.deleteAccount(accountId, async () => { live = false; return { ok: true }; });
  assert.equal(removed.ok, true);
  assert.equal(credentials.has(accountId), false);
  await assert.rejects(access.check, /MIGU_ACCOUNT_REQUIRED|MIGU_LOGIN_CONFIG_CHANGED/u);
  assert.ok(cancelled >= 2);
});
