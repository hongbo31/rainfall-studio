import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createOfflineRoot, cleanupElectronFixture } from "../scripts/performance/benchmark-electron-journey.mjs";

const project = path.resolve(import.meta.dirname, "..");
const launcher = path.join(project, "scripts/launch-browser.mjs");
const electron = createRequire(import.meta.url)("electron");
const core = path.join(project, "build/core.cjs");
const main = path.join(project, "build/main.cjs");

async function waitFor(predicate, description) {
  const end = Date.now() + 30_000;
  while (!predicate()) {
    if (Date.now() > end) throw Error(description);
    await delay(100);
  }
}

// A private entry point wraps the real main bundle. Only the fixture sees the
// login URL. The delayed probe has to reach Core after the launcher has exited.
function probe() {
  const fs = require("node:fs");
  const { app, BrowserWindow } = require("electron");
  const file = name => require("node:path").join(__dirname, name);
  fs.writeFileSync(file("pid"), String(process.pid));
  const expiry = setTimeout(() => app.quit(), 60_000);
  const original = console.log;
  console.log = (message, ...rest) => {
    if (!String(message).startsWith("RAINFALL_BROWSER_URL=")) return original(message, ...rest);
    const url = new URL(message.slice("RAINFALL_BROWSER_URL=".length));
    fs.writeFileSync(file("started"), "");
    // Hold the ready notification until the test interrupts this fixture's launcher.
    if (fs.existsSync(file("hold"))) {
      const limit = Date.now() + 15_000;
      while (!fs.existsSync(file("continue")) && Date.now() < limit)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    const poll = setInterval(async () => {
      if (fs.existsSync(file("quit"))) {
        clearInterval(poll);
        clearTimeout(expiry);
        app.quit();
      } else if (fs.existsSync(file("continue")) && !fs.existsSync(file("result"))) {
        const response = await fetch(new URL("/rpc", url), {
          method: "POST", headers: { origin: url.origin, authorization: "Bearer " + url.hash.slice(1).split(".")[0],
            "content-type": "application/json" },
          body: JSON.stringify({ channel: "rainfall:call", args: ["snapshot.revision", {}] }),
        });
        const result = await response.json();
        fs.writeFileSync(file("result"), JSON.stringify({ ok: result.ok, windows: BrowserWindow.getAllWindows().length }));
      }
    }, 200);
  };
  require(process.env.FIXTURE_MAIN);
}

test("preview outlives launch, keeps the workspace lease, and releases it on normal quit", {
  skip: process.platform !== "win32", timeout: 100_000,
}, async () => {
  assert.ok(fs.existsSync(main), "run the desktop build in an isolated checkout first");
  const root = createOfflineRoot();
  const { Studio } = createRequire(import.meta.url)(core);
  new Studio(root, "production").close();
  const env = { ...process.env, TEMP: root, TMP: root, TMPDIR: root, NODE_PATH: path.join(project, "node_modules"),
    RAINFALL_DATA_ROOT: root, RAINFALL_MODE: "production", RAINFALL_OFFLINE_ACCEPTANCE: "1", FIXTURE_MAIN: main };
  delete env.ELECTRON_RUN_AS_NODE;

  async function launch(name, expected, interrupt = false) {
    const dir = path.join(root, name);
    const file = leaf => path.join(dir, leaf);
    fs.mkdirSync(dir);
    if (interrupt) fs.writeFileSync(file("hold"), "");
    fs.writeFileSync(file("package.json"), JSON.stringify({ name: "isolated-preview", main: "probe.cjs", version: "1.0.0" }));
    fs.writeFileSync(file("probe.cjs"), "(" + probe.toString() + ")();");
    const parent = spawn(process.execPath, [launcher, electron, dir, "fixture"], {
      env, cwd: dir, windowsHide: true, stdio: "ignore",
    });
    const closed = once(parent, "exit");
    if (interrupt) {
      await waitFor(() => fs.existsSync(file("started")), "preview did not start");
      assert.ok(parent.kill(), "launcher should still be waiting for readiness");
    }
    const [exit] = await closed;
    if (!interrupt) assert.equal(exit, expected);
    return file;
  }
  async function stop(file) {
    fs.writeFileSync(file("quit"), "");
    const pid = Number(fs.readFileSync(file("pid"), "utf8"));
    await waitFor(() => {
      try { process.kill(pid, 0); return false; }
      catch (error) { return error.code === "ESRCH"; }
    }, "preview did not quit");
  }
  try {
    const first = await launch("首次 启动", 0);
    try {
      assert.equal(fs.readdirSync(path.dirname(first("pid"))).some(name => name.startsWith(".browser-ready-")), false);
      await launch("duplicate", 73);
      fs.writeFileSync(first("continue"), "");
      await waitFor(() => fs.existsSync(first("result")), "Core unavailable after closing the launcher");
      assert.deepEqual(JSON.parse(fs.readFileSync(first("result"), "utf8")), { ok: true, windows: 0 });
    } finally {
      await stop(first);
    }
    const next = await launch("restart", undefined, true);
    try {
      fs.writeFileSync(next("continue"), "");
      await waitFor(() => fs.existsSync(next("result")), "in-flight task stopped with its launcher");
      assert.deepEqual(JSON.parse(fs.readFileSync(next("result"), "utf8")), { ok: true, windows: 0 });
    } finally {
      await stop(next);
    }
  } finally {
    cleanupElectronFixture(root);
  }
});
