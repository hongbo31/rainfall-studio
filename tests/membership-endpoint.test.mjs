import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const source = buildSync({
  stdin: { contents: 'export * from "./src/main/membership-endpoint";', resolveDir: project, loader: "ts" },
  write: false, bundle: true, platform: "node", format: "cjs",
}).outputFiles[0].text;
const module = { exports: {} };
compileFunction(source, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { membershipServiceConfigPath, readMembershipServiceEndpoint } = module.exports;

test("membership endpoint override uses the per-user client config location on Windows", () => {
  assert.equal(membershipServiceConfigPath("C:\\Users\\friend\\AppData\\Local", "C:\\Users\\friend\\AppData\\Roaming"),
    "C:\\Users\\friend\\AppData\\Local\\RainfallStudio\\membership-service.json");
});

test("membership endpoint config accepts version 1 and returns only the URL", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "rainfall-membership-endpoint-"));
  try {
    const config = path.join(root, "membership-service.json");
    mkdirSync(root, { recursive: true });
    writeFileSync(config, JSON.stringify({ version: 1, url: "https://temporary.trycloudflare.com" }));
    assert.equal(readMembershipServiceEndpoint(config), "https://temporary.trycloudflare.com");
    writeFileSync(config, JSON.stringify({ version: 2, url: "https://temporary.trycloudflare.com" }));
    assert.throws(() => readMembershipServiceEndpoint(config), /配置格式无效/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("missing membership endpoint config falls through to the packaged service URL", () => {
  assert.equal(readMembershipServiceEndpoint(path.join(os.tmpdir(), "rainfall-missing-membership-endpoint.json")), undefined);
});
