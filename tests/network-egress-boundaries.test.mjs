import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const primitives = /(?:\bfrom\s+|\b(?:import|require)\s*\(\s*|^\s*import\s+)["']((?:node:)?(?:https?|dns(?:\/promises)?|tls|net|undici|axios|got|node-fetch))["']|\b(fetch|XMLHttpRequest|WebSocket|downloadURL)\s*\(/gmu;

// App-owned model requests must go through nodeHttpsTransport. The other primitives here are
// fixed DNS resolvers, loopback/remote-assist services, local files, Chromium-owned page fetches,
// or verified Windows update assets whose redirects and content are checked by app-update-delta.
const approved = {
  "core/workflow/public-dns.ts": ["node:dns", "node:https", "node:net"],
  "core/workflow/public-https.ts": ["node:tls"],
  "core/workflow/yourmusic.ts": ["node:https", "node:tls"],
  "main/app-update-delta.ts": ["fetch"],
  "main/bootstrap.ts": ["fetch", "fetch"],
  "main/browser-studio.ts": ["node:http"],
  "main/fanqie/catalog-lookup.ts": ["fetch"],
  "main/publish-workbench.ts": ["node:http"],
  "main/pule-wav-transfer.ts": ["fetch"],
  "main/remote-assist-apk.ts": ["node:http"],
  "main/remote-assist-server.ts": ["node:http", "node:https", "node:net"],
  "main/session-runtime.ts": ["node:net"],
  "main/tme/ai-cloud-session.ts": ["WebSocket", "node:http"],
  "renderer/browser-studio.ts": ["fetch"],
  "renderer/pages/BrowserPublishWorkbench.tsx": ["fetch"],
};

test("direct network primitives stay at the audited transport boundaries", () => {
  const actual = {};
  for (const name of readdirSync(root, { recursive: true })) {
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(name)) continue;
    const file = readFileSync(path.join(root, name), "utf8");
    const calls = [...file.matchAll(primitives)].map(match => match[1] ?? match[2]).sort();
    if (calls.length) actual[name.replaceAll(path.sep, "/")] = calls;
  }
  assert.deepEqual(actual, approved, "Use the shared transport for model requests and review new network primitives");
});
