import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import path from "node:path";

const [electron, snapshot, fingerprint] = process.argv.slice(2);
const args = [snapshot, "--rainfall-browser", "--rainfall-browser-fresh", "--rainfall-browser-launch-check",
  "--rainfall-browser-build-fingerprint=" + fingerprint];
if (process.env.RAINFALL_OFFLINE_ACCEPTANCE === "1") args.push("--rainfall-browser-no-open");

// Detach the entire preview (including its Core workers) from the launcher's
// console control events and standard handles. The launcher owns only startup.
const preview = spawn(electron, args, {
  cwd: snapshot, detached: true, windowsHide: true, stdio: "ignore",
});
preview.once("error", error => {
  console.error("无法启动浏览器预览", error.code);
  process.exitCode = 1;
});
if (preview.pid) {
  const ready = path.join(snapshot, ".browser-ready-" + preview.pid);
  const poll = setInterval(() => {
    if (!existsSync(ready)) return;
    clearInterval(poll);
    preview.unref();
    try { unlinkSync(ready); } catch { /* Private snapshot retention also removes this marker. */ }
  }, 150);
  preview.once("exit", code => {
    clearInterval(poll);
    process.exitCode = code === 73 ? 73 : 1;
  });
}
