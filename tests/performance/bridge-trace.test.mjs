import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { build } from "esbuild";

const compiled = await build({
  stdin: { resolveDir: process.cwd(), contents: `export { createBridge } from './src/shared/bridge';` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const mod = { exports: {} };
compileFunction(compiled.outputFiles[0].text, ["module", "exports", "require", "__dirname"])(
  mod, mod.exports, createRequire(import.meta.url), process.cwd(),
);
const { createBridge } = mod.exports;

test("bridge calls share a trace ID with their bounded renderer timing event", async () => {
  const calls = [];
  const bridge = createBridge(async (channel, ...args) => {
    calls.push({ channel, args });
    return { ok: true, value: null };
  });

  await bridge.call("snapshot");
  const call = calls.find(entry => entry.channel === "rainfall:call");
  assert.ok(call);
  const traceId = call.args[2];
  assert.match(traceId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);

  await bridge.performance.recordTelemetry({ events: [] });
  const metricCalls = calls.filter(entry => entry.channel === "rainfall:performance-telemetry");
  const metric = metricCalls.flatMap(entry => entry.args[0]?.events ?? []).find(event => event.name === "bridge-call");
  assert.ok(metric);
  assert.equal(metric.traceId, traceId);
  assert.ok(metric.durationMs >= 0);
  assert.equal(metric.kind, "query");
});
