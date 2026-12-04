import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

test("a plan detail stops discovering new file checks when its material scope keeps changing", async () => {
  const bundle = buildSync({
    stdin: { resolveDir: process.cwd(), contents:
      "export { preparePublicationFileVerification } from './src/core/publication-file-verification';" },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  }).outputFiles[0].text;
  const compiled = { exports: {} };
  compileFunction(bundle, ["module", "exports", "require", "__dirname"])(
    compiled, compiled.exports, createRequire(import.meta.url), process.cwd());
  const { preparePublicationFileVerification } = compiled.exports;
  let lookups = 0;
  const studio = {
    closing: false, repo: { maybe: () => undefined },
    get() { lookups++; throw Error("NOT_FOUND"); },
  };
  let scope = 0;
  await assert.rejects(preparePublicationFileVerification(studio, async step => step(), view => {
    if (++scope === 6) return "This unstable inspection would otherwise continue";
    return view.locate(`changing-asset-${scope}`);
  }, { maxRounds: 3 }), /PUBLICATION_PREPARATION_CHANGED/u);
  assert.equal(lookups, 3);
});
