import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = name => readFileSync(path.join(root, name), "utf8");
const main = read("src/renderer/main.tsx");
const activity = read("android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java");
const projection = read("android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java");
const manifest = read("android/internet-remote/AndroidManifest.xml");

test("工作坊切页只隐藏已打开的远控页，不卸载活动会话", () => {
  assert.match(main, /if \(p === "remote-assist"\) setRemoteMounted\(true\)/);
  assert.match(main, /\(remoteMounted \|\| remoteSmsEnabled\) &&/);
  assert.match(main, /hidden=\{page !== "remote-assist"\}/);
  assert.doesNotMatch(main, /page === "remote-assist" && <MemoRemoteAssist/);
});

test("已配对设备刷新后恢复隐藏远控会话，并持续镜像签约短信快照", () => {
  assert.match(main, /readDesiredRemoteDevices\(\)\.length > 0/);
  assert.match(main, /useContractSmsPush\(remoteSmsEnabled\)/);
});

test("安卓离开页面、锁屏和短暂心跳超时不主动结束连接", () => {
  assert.match(activity, /@Override protected void onStop\(\) \{\s*visible = false;\s*main\.removeCallbacks\(poll\);[\s\S]*?super\.onStop\(\);\s*\}/);
  assert.doesNotMatch(projection, /isKeyguardLocked\(\)\) \{ end\(\)/);
  assert.doesNotMatch(projection, /lastProof > 20_000/);
  assert.doesNotMatch(projection, /postDelayed\(checkProof/);
  assert.match(projection, /main\.post\(heartbeat\)/);
});

test("有效连接允许锁屏期间同步新短信，但手势仍受系统锁屏约束", () => {
  const smsGate = projection.slice(projection.indexOf("boolean canSendSms()"), projection.indexOf("void sendSmsAlert("));
  assert.ok(smsGate.length > 0);
  assert.doesNotMatch(smsGate, /KeyguardManager|isKeyguardLocked|fullScreen/);
  assert.match(smsGate, /sms != null/);
  assert.match(projection, /workspace != null \|\| ending \|\| smsReview != null \|\| !fullScreen/);
  assert.match(smsGate, /lastProof <= 6_000/);
  assert.match(activity, /离开本页面或锁屏不会自动断开/);
});

test("保留电脑停止、手机停止和解绑失效的明确清理入口", () => {
  assert.match(projection, /"end"\.equals\(intent\.getAction\(\)\)/);
  assert.match(projection, /failure\.status == 401 \|\| failure\.status == 404/);
  assert.match(main, /if \(p === "remote-assist"\)/);
  assert.match(manifest, /android:versionCode="27" android:versionName="1\.6\.1"/);
});
