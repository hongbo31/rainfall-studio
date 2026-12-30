import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { build as viteBuild } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import { createMembershipDiscovery } from "../src/main/membership-discovery.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const configuredOutput = (process.env.RAINFALL_BUILD_OUTPUT_DIR ?? "").trim();
const output = configuredOutput
  ? path.resolve(projectRoot, configuredOutput)
  : path.join(projectRoot, "build");
const updateFeedUrl = (process.env.RAINFALL_UPDATE_FEED_URL ?? "").trim();
const membershipEnabled = process.env.RAINFALL_MEMBERSHIP_ENABLED === "1";
const membershipReleaseUrl = (process.env.RAINFALL_MEMBERSHIP_RELEASE_URL ?? "").trim();
const membershipDiscoveryUrl = (process.env.RAINFALL_MEMBERSHIP_DISCOVERY_URL ?? "").trim();
const membershipDiscoveryKey = (process.env.RAINFALL_MEMBERSHIP_DISCOVERY_KEY ?? "").trim();
const membershipDiscovery = createMembershipDiscovery(membershipDiscoveryUrl, membershipDiscoveryKey);
if (membershipDiscovery && (membershipReleaseUrl !== "https://gitee.com" || membershipEnabled) ||
    membershipReleaseUrl === "https://gitee.com" && !membershipDiscovery) {
  throw Error("Gitee 登录试用构建需要同时配置地址、验签公钥，并暂停会员权益。");
}
if (updateFeedUrl && !membershipReleaseUrl) {
  throw Error("RAINFALL_MEMBERSHIP_RELEASE_URL is required for desktop builds with an update feed");
}
if (membershipReleaseUrl) {
  const origin = new URL(membershipReleaseUrl);
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw Error("RAINFALL_MEMBERSHIP_RELEASE_URL must be an HTTPS origin");
  }
}
if (updateFeedUrl) {
  let parsed;
  try { parsed = new URL(updateFeedUrl); } catch { throw Error("Invalid RAINFALL_UPDATE_FEED_URL"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw Error("RAINFALL_UPDATE_FEED_URL must be an HTTPS directory URL without credentials, query, or fragment");
  }
  if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
}
await fs.mkdir(output, { recursive: true });
if (process.platform === "win32") {
  const framework = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
  const metadata = path.join(process.env.SystemRoot, "System32", "WinMetadata");
  execFileSync(path.join(framework, "csc.exe"), [
    "/nologo", "/target:exe", "/out:" + path.join(output, "page-text.exe"),
    ...["System.Runtime", "System.Runtime.WindowsRuntime"].map(name => "/r:" + path.join(framework, name + ".dll")),
    ...["Foundation", "Storage", "Graphics", "Media", "Globalization"].map(name =>
      "/r:" + path.join(metadata, "Windows." + name + ".winmd")),
    path.join(projectRoot, "src/main/page-text.cs"),
  ], { windowsHide: true, env: { ...process.env, TEMP: output, TMP: output } });
}
const cacheRetention = path.join(output, "build-cache-retention");
await fs.mkdir(cacheRetention, { recursive: true });
for (const name of ["Build-CacheRetention.ps1", "Build-ArtifactRetention.ps1", "Build-OutputRetention.ps1",
  "Build-QaArtifactRetention.ps1", "Build-UpdateTrialRetention.ps1", "Build-FixtureRetention.ps1", "Browser-ArtifactRetention.ps1"]) {
  await fs.copyFile(path.join(projectRoot, "scripts", name), path.join(cacheRetention, name));
}
for (const [name, source] of Object.entries({
  "dot-rename-exclusive.ps1": "src/core/inbox/dot-rename-exclusive.ps1",
  "dot-volume-facts.ps1": "src/core/inbox/dot-volume-facts.ps1",
  "tme-uia-host.ps1": "src/main/tme/uia-host.ps1",
  "tme-ai-uia-host.ps1": "src/main/tme/ai-uia-host.ps1",
  "uia-grid.ps1": "src/main/tme/uia-grid.ps1",
  "Set-MembershipEndpoint.ps1": "scripts/Set-MembershipEndpoint.ps1",
})) {
  await fs.copyFile(path.join(projectRoot, source), path.join(output, name));
}
for (const [name, entry] of Object.entries({
  main: "src/main/desktop-entry.ts",
  preload: "src/preload/index.ts",
  core: "src/core/index.ts",
  'dot-inbox-host': "src/core/inbox/headless-host.ts",
  vault: "src/main/credentials.ts",
  "api-credentials": "src/main/api-credentials.ts",
  "live-music": "src/main/live-music.ts",
  quality: "src/core/quality/index.ts",
  'tme-browser': 'src/main/tme/index.ts',
})) {
  await build({
    absWorkingDir: projectRoot,
    entryPoints: [entry],
    outfile: path.join(output, `${name}.cjs`),
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    packages: "external",
    sourcemap: true,
    ...(name === "core" ? { minifyWhitespace: true, minifySyntax: true } : {}),
    ...(name === "main" ? {
      define: {
        "process.env.RAINFALL_UPDATE_FEED_URL": JSON.stringify(updateFeedUrl),
        "process.env.RAINFALL_MEMBERSHIP_ENABLED": JSON.stringify(membershipEnabled ? "1" : "0"),
        "process.env.RAINFALL_MEMBERSHIP_RELEASE_URL": JSON.stringify(membershipReleaseUrl),
        "process.env.RAINFALL_MEMBERSHIP_DISCOVERY_URL": JSON.stringify(membershipDiscoveryUrl),
        "process.env.RAINFALL_MEMBERSHIP_DISCOVERY_KEY": JSON.stringify(membershipDiscoveryKey),
      },
    } : {}),
  });
}
await viteBuild({
  root: path.join(projectRoot, "src", "renderer"),
  base: "./",
  build: { outDir: path.join(output, "ui"), emptyOutDir: true },
  logLevel: "warn",
});
console.log("Desktop Main / preload / Core / renderer built");
