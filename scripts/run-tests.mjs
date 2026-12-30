import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";
const workflowBundles = {
  RAINFALL_WORKFLOW_BUNDLE: [
    "src/core/workflow/index.ts",
    "output/workflow-build/workflow.cjs",
  ],
  RAINFALL_CORE_BUNDLE: ["src/core/index.ts", "output/workflow-build/core.cjs"],
  RAINFALL_QUALITY_BUNDLE: [
    "src/core/quality/index.ts",
    "output/quality-build/quality.cjs",
  ],
  RAINFALL_WORKFLOW_UI_BUNDLE: [
    "tests/fixtures/workflow-render.tsx",
    "output/workflow-build/ui.cjs",
  ],
};
const bundleEnvironment = {};
// Legacy integration files import these paths directly. Build them from this
// checkout rather than accidentally testing yesterday's desktop artifacts.
for (const [entry, outfile] of [
  ["src/core/index.ts", "build/core.cjs"],
  ["src/main/api-credentials.ts", "build/api-credentials.cjs"],
  ["src/main/credentials.ts", "build/vault.cjs"],
  ["src/main/live-music.ts", "build/live-music.cjs"],
])
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    packages: "external",
  });
const providerTextBundle = path.resolve(
  "output/provider-text-test/provider-text.cjs",
);
await build({
  stdin: {
    contents: `
 export {Repository} from './src/core/database';
 export {ProviderTextService} from './src/core/provider-text';
 export {ProviderTextAdapter} from './src/core/workflow/provider-text';
 export {createProviderTextBroker} from './src/main/provider-text';
 export {ApiCredentials} from './src/main/api-credentials';
 export {canStoreApiCredential,apiProfileInputSchema} from './src/shared/api-profiles';
 export {saveApiProfile} from './src/core/api-profiles';
 export {nodeHttpsTransport} from './src/core/workflow/yourmusic';
 export {verifyProviderTextGeneration,verifyProviderTextProof} from './src/core/provider-text';
`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: providerTextBundle,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  packages: "external",
});
bundleEnvironment.RAINFALL_PROVIDER_TEXT_BUNDLE = providerTextBundle;
for (const [key, [entry, outfile]] of Object.entries(workflowBundles)) {
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    packages: "external",
  });
  bundleEnvironment[key] = path.resolve(outfile);
}
const files = fs
  .readdirSync("tests/integration")
  .filter((x) => x.endsWith(".test.cjs"))
  .map((x) => "tests/integration/" + x);
files.push(
  "tests/ark-cover-dns.test.mjs",
  "tests/network-egress-boundaries.test.mjs",
  "tests/doubao-lyrics.test.mjs",
  "tests/doubao-review-settings.test.mjs",
  "tests/doubao-plan.test.mjs",
  "tests/doubao-browser.test.mjs",
  "tests/doubao-lyric-ui.test.mjs",
  "tests/lyric-title-preflight.test.mjs",
  "tests/lyric-title-repair.test.mjs",
  "tests/internet-remote-sms.test.mjs",
  "tests/internet-remote-background.test.mjs",
  "tests/app-updater.test.mjs",
  "tests/app-update-delta.test.mjs",
  "tests/windows-update-delta-build.test.mjs",
  "tests/squirrel-update-payload.test.mjs",
);
const executable =
  process.env.RAINFALL_TEST_RUNTIME === "node"
    ? process.execPath
    : (await import("electron")).default;
const r = spawnSync(executable, ["--test", ...files], {
  stdio: "inherit",
  env: { ...process.env, ...bundleEnvironment, ELECTRON_RUN_AS_NODE: "1" },
});
process.exit(r.status ?? 1);
