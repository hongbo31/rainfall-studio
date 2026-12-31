import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";

const {outputFiles} = await build({
  stdin: {
    contents: `export {contractSmsRouter} from "./src/main/fanqie/contract-sms-router";`,
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  platform: "node",
  format: "cjs",
});
const module = {exports: {}};
new Function("require", "module", "exports", outputFiles[0].text)(
  createRequire(import.meta.url), module, module.exports,
);
const {contractSmsRouter} = module.exports;

test("signing SMS router starts armed with an empty inbox", () => {
  const snapshot = contractSmsRouter.latest();
  assert.equal(snapshot.hasSms, false);
  assert.deepEqual(snapshot.codes, []);
  assert.ok(Number.isInteger(snapshot.observedAt) && snapshot.observedAt > 0);
});

test("remote SMS router validates and retains the latest signing snapshot", () => {
  const at = Date.now();
  const snapshot = {
    hasSms: true,
    observedAt: at,
    codes: [{code: "136082", receivedAt: at}],
  };
  contractSmsRouter.update(snapshot);
  assert.deepEqual(contractSmsRouter.latest(), snapshot);
  assert.throws(() => contractSmsRouter.update({hasSms: true, codes: []}));
  assert.throws(() => contractSmsRouter.update({
    ...snapshot,
    codes: [{code: "12345", receivedAt: at}],
  }));
});
