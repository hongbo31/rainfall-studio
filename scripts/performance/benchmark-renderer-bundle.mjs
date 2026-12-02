import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { createPerformanceFixture, removePerformanceFixture } from "./fixture-location.mjs";

const FIXTURE_PREFIX = "rainfall-renderer-perf-fixture-";

function measureFile(root, relativePath) {
  const filename = path.resolve(root, relativePath.replace(/^\.\//u, ""));
  if (filename !== root && !filename.startsWith(root + path.sep)) throw Error("RENDERER_ASSET_PATH_ESCAPED");
  const content = fs.readFileSync(filename);
  return { bytes: content.length, gzipBytes: gzipSync(content, { level: 9, mtime: 0 }).length };
}

function listJavaScript(root) {
  const assets = path.join(root, "assets");
  return fs.readdirSync(assets, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".js"))
    .map(entry => ({ name: entry.name, ...measureFile(root, `assets/${entry.name}`) }));
}

export async function benchmarkRendererBundle(repositoryRoot = process.cwd()) {
  const root = createPerformanceFixture(FIXTURE_PREFIX);
  try {
    const dependencyRoot = path.resolve(import.meta.dirname, "../..");
    const candidatePackage = JSON.parse(fs.readFileSync(path.join(dependencyRoot, "package.json"), "utf8"));
    const packageNames = Object.keys({ ...candidatePackage.dependencies, ...candidatePackage.devDependencies })
      .filter(name => name !== "vite");
    const aliases = packageNames.map(name => ({
      find: new RegExp(`^${name}(?=/|$)`),
      replacement: path.join(dependencyRoot, "node_modules", name),
    }));
    await build({
      root: path.resolve(repositoryRoot, "src/renderer"),
      base: "./",
      resolve: { alias: aliases },
      logLevel: "silent",
      build: { outDir: root, emptyOutDir: true, reportCompressedSize: false },
    });
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const script = /<script\b[^>]*\bsrc="([^"]+\.js)"/iu.exec(html)?.[1];
    const style = /<link\b[^>]*\bhref="([^"]+\.css)"/iu.exec(html)?.[1];
    if (!script || !style) throw Error("RENDERER_ENTRY_ASSETS_MISSING");
    const entryJavaScript = measureFile(root, script);
    const entryStylesheet = measureFile(root, style);
    const chunks = listJavaScript(root);
    const entryName = path.posix.basename(script);
    const deferredChunks = chunks.filter(chunk => chunk.name !== entryName);
    const maxChunk = deferredChunks.length
      ? deferredChunks.reduce((largest, current) => current.bytes > largest.bytes ? current : largest, deferredChunks[0])
      : { bytes: 0, gzipBytes: 0 };
    return {
      schema: "rainfall.renderer-bundle-performance.v1",
      entryJavaScript,
      entryStylesheet,
      initialTransfer: {
        bytes: entryJavaScript.bytes + entryStylesheet.bytes,
        gzipBytes: entryJavaScript.gzipBytes + entryStylesheet.gzipBytes,
      },
      javascriptChunks: {
        count: chunks.length,
        totalBytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
        totalGzipBytes: chunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0),
        maxChunkBytes: maxChunk.bytes,
        maxChunkGzipBytes: maxChunk.gzipBytes,
      },
    };
  } finally {
    removePerformanceFixture(root, FIXTURE_PREFIX);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const sourceRoot = process.argv.find(item => item.startsWith("--source-root="))?.slice("--source-root=".length) ?? process.cwd();
    const report = await benchmarkRendererBundle(sourceRoot);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "RENDERER_BENCHMARK_FAILED"}\n`);
    process.exitCode = 1;
  }
}
