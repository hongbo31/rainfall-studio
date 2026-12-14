import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const project = path.resolve(import.meta.dirname, "..");
const { outputFiles } = buildSync({
  entryPoints: [path.join(project, "src/main/automation-browser-settings.ts")],
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
});
const module = { exports: {} };
compileFunction(outputFiles[0].text, ["module", "exports", "require"])(module, module.exports, createRequire(import.meta.url));
const { createAutomationBrowserSettings } = module.exports;

function fixture(t) {
  const output = path.join(path.dirname(project), `${path.basename(project)}-build`);
  fs.mkdirSync(output, { recursive: true });
  const buildRoot = fs.realpathSync(output);
  const root = fs.mkdtempSync(path.join(buildRoot, "automation-browser-global-"));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), buildRoot);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test("the common window preference defaults to background and is read after each change", t => {
  const root = fixture(t);
  const firstWindow = createAutomationBrowserSettings(root);
  const secondWindow = createAutomationBrowserSettings(root);

  assert.deepEqual(firstWindow.list(), { mode: "background" });
  assert.equal(secondWindow.get(), "background");
  assert.deepEqual(firstWindow.set({ mode: "visible" }), { mode: "visible" });
  assert.equal(secondWindow.get(), "visible");
  assert.deepEqual(secondWindow.set({ mode: "background" }), { mode: "background" });
  assert.equal(createAutomationBrowserSettings(root).get(), "background");
  assert.throws(() => firstWindow.set({ mode: "default" }));
  assert.throws(() => firstWindow.set({ mode: "visible", platform: "migu" }));
  assert.equal(secondWindow.get(), "background");
});

test("legacy choices carry over when all four platforms selected visible and an explicit global choice wins", t => {
  const root = fixture(t);
  const legacyFile = path.join(root, "automation-browser-preferences.json");
  const agreed = { fanqie: "visible", migu: "visible", yourmusic: "visible", suno_cn: "visible" };
  fs.writeFileSync(legacyFile, JSON.stringify(agreed));
  const settings = createAutomationBrowserSettings(root);
  assert.deepEqual(settings.list(), { mode: "visible" });

  const mixed = { ...agreed, migu: "background" };
  fs.writeFileSync(legacyFile, JSON.stringify(mixed));
  assert.deepEqual(settings.list(), { mode: "background" });
  settings.set({ mode: "visible" });
  assert.deepEqual(JSON.parse(fs.readFileSync(legacyFile, "utf8")), mixed);
  assert.equal(createAutomationBrowserSettings(root).get(), "visible");
});
