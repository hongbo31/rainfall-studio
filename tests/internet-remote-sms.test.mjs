import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import {
  extractSmsCode,
  remoteSmsBody,
  remoteSmsContent,
  remoteSmsCsv,
  remoteSmsMessage,
  remoteSmsTextFile,
} from "../src/shared/internet-remote-assist.ts";

const project = path.resolve(import.meta.dirname, "..");
const projection = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/RemoteProjection.java"), "utf8");
const receiver = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/SmsReceiver.java"), "utf8");
const activity = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/RemoteActivity.java"), "utf8");
const notification = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/SmsAlertListener.java"), "utf8");
const identity = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/DeviceIdentity.java"), "utf8");
const updater = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/UpdateManager.java"), "utf8");
const installReceiver = readFileSync(path.join(project, "android/internet-remote/src/com/rainfallstudio/remote/PackageInstallReceiver.java"), "utf8");
const buildScript = readFileSync(path.join(project, "android/internet-remote/Build-Android.ps1"), "utf8");
const manifest = readFileSync(path.join(project, "android/internet-remote/AndroidManifest.xml"), "utf8");
const renderer = readFileSync(path.join(project, "src/renderer/components/InternetRemoteAssist.tsx"), "utf8");
const signaling = readFileSync(path.join(project, "remote-assist-service/server.mjs"), "utf8");
const mainSource = buildSync({
  absWorkingDir: project,
  entryPoints: ["src/main/internet-remote-assist.ts"],
  write: false,
  bundle: true,
  platform: "node",
  format: "cjs",
}).outputFiles[0].text;
const mainModule = { exports: {} };
compileFunction(mainSource, ["require", "module", "exports", "__dirname"])(
  createRequire(import.meta.url), mainModule, mainModule.exports, path.join(project, "src/main"),
);
const { createInternetRemoteAssist } = mainModule.exports;

test("live SMS accepts every ordinary body, including credential-class text", () => {
  const bodies = [
    "周六图书馆开放提醒\n取书窗口是二楼。",
    "测试验证码 123456",
    "Your verification code is 654321",
    "动态密码：987654，请妥善保管。",
  ];
  for (const text of bodies) {
    assert.equal(remoteSmsContent.safeParse(text).success, true);
    assert.deepEqual(remoteSmsMessage.parse({ type: "sms-body", text }), { type: "sms-body", text });
  }
});

test("the existing OCR and keyword target filter still rejects credential-class text", () => {
  assert.equal(remoteSmsBody.safeParse("社区读书会将在明天举行").success, true);
  assert.equal(remoteSmsBody.safeParse("测试验证码 123456").success, false);
  assert.equal(remoteSmsBody.safeParse("Your verification code is 654321").success, false);
});

test("SMS protocol still rejects malformed or unsafe values", () => {
  for (const value of [
    { type: "sms-body", text: "" },
    { type: "sms-body", text: "   " },
    { type: "sms-body", text: "x".repeat(2401) },
    { type: "sms-body", text: "invalid\u0000control" },
    { type: "sms-body", text: "extra field rejected", sender: "not-allowed" },
  ]) assert.equal(remoteSmsMessage.safeParse(value).success, false);
});

test("desktop clipboard copy accepts the same complete SMS body", async () => {
  const copied = [];
  const call = createInternetRemoteAssist({
    url: "https://remote.example.test",
    available: () => true,
    tokenForOrigin: () => "test-token",
    writeClipboard: text => { copied.push(text); },
  });
  const body = "测试验证码 123456";
  assert.deepEqual(await call("copySms", body), { ok: true, value: null });
  assert.deepEqual(copied, [body]);
});

test("TXT export preserves every body and its order", () => {
  const bodies = ["第一条\n正文", "第二条：验证码 123456", "第三条\r\n正文"];
  assert.equal(remoteSmsTextFile(bodies), "第一条\r\n正文\r\n\r\n第二条：验证码 123456\r\n\r\n第三条\r\n正文");
});

test("verification codes are extracted as 4 or 6 digits near credential wording", () => {
  assert.equal(extractSmsCode("【电子牵】验证码：643915，5分钟内有效。"), "643915");
  assert.equal(extractSmsCode("Your one-time code is 4829, do not share it."), "4829");
  assert.equal(extractSmsCode("验证码 830291，有效期 5 分钟"), "830291");
  assert.equal(extractSmsCode("今天是2026年12月30日，会议改到15:30。"), "");
});

test("unified SMS CSV contains exactly device, body and code columns", () => {
  const csv = remoteSmsCsv([
    { deviceName: "V2219A", text: "验证码 643915", code: "643915" },
    { deviceName: "BKL-AL20", text: "普通通知", code: "" },
  ]);
  assert.ok(csv.startsWith("\uFEFF设备名称,短信正文,验证码\r\n"));
  assert.match(csv, /"V2219A","验证码 643915","643915"/);
  assert.match(csv, /"BKL-AL20","普通通知",""/);
});

test("workbench renders one cross-device SMS table and reconnect intent", () => {
  assert.match(renderer, /设备名称/);
  assert.match(renderer, /短信正文/);
  assert.match(renderer, /验证码/);
  assert.match(renderer, /setSmsRecords/);
  assert.match(renderer, /extractSmsCode\(text\)/);
  assert.match(renderer, /scheduleReconnect/);
  assert.match(renderer, /desired\.current/);
  assert.doesNotMatch(renderer, /disabled=\{!device\.online \|\| busy\}/);
});

test("new SMS is queued within the live session and retried when its channel recovers", () => {
  assert.doesNotMatch(receiver, /!session\.canSendSms\(\)/);
  assert.match(receiver, /session\.acceptsIncomingSms\(\)/);
  assert.match(projection, /pendingSms\.size\(\) >= 20/);
  assert.match(projection, /pendingSms\.addLast\(text\)/);
  assert.match(projection, /onStateChange\(\) \{ main\.post\(RemoteProjection\.this::drainIncomingSms\)/);
  assert.match(projection, /lastProof = SystemClock\.elapsedRealtime\(\);\s*drainIncomingSms\(\)/);
  assert.match(projection, /pendingSms\.clear\(\)/);
});

test("phone exposes content-free version and SMS channel diagnostics without ADB", () => {
  assert.match(activity, /App " \+ appVersion\(\)/);
  assert.match(activity, /RemoteProjection\.smsSyncStatus\(\)/);
  assert.match(projection, /收到 " \+ receivedSms \+ " 条，已同步 " \+ synchronizedSms/);
  assert.match(activity, /Manifest\.permission\.READ_SMS/);
});

test("inbox observer uses an ID watermark with timestamp fallback and polls quickly", () => {
  assert.match(projection, /registerContentObserver\(Telephony\.Sms\.CONTENT_URI, true, this\)/);
  assert.match(projection, /sessionStartedAt = System\.currentTimeMillis\(\)/);
  assert.match(projection, /_id > \? OR date >= \? OR date_sent >= \?/);
  assert.match(projection, /Telephony\.Sms\.MESSAGE_TYPE_INBOX/);
  assert.match(projection, /main\.postDelayed\(this, 1_000\)/);
  assert.doesNotMatch(receiver, /hasSmsInboxObserver\(\)/);
  assert.match(projection, /inbox\.close\(\); inbox = null/);
});

test("SMS ingress reports content-free source counters and rescans current notifications", () => {
  assert.match(projection, /App " \+ appVersion\(\)/);
  assert.match(projection, /new SmsTelemetry\(\)/);
  assert.match(projection, /telemetry\.inboxPoll\.incrementAndGet\(\)/);
  assert.match(receiver, /telemetry\.broadcast\.incrementAndGet\(\)/);
  assert.match(notification, /notificationEvent\.incrementAndGet\(\)/);
  assert.match(notification, /getActiveNotifications\(\)/);
  assert.match(notification, /isCurrentSessionSmsTime\(event\.getPostTime\(\)\)/);
  assert.match(projection, /SmsAlertListener\.scanActive\(\)/);
  assert.doesNotMatch(projection, /telemetry\.event\([^)]*body/i);
});

test("notification listener is bindable and extracts OEM/MessagingStyle bodies", () => {
  assert.match(manifest, /<service android:name="\.SmsAlertListener"[\s\S]*?android:exported="true"[\s\S]*?BIND_NOTIFICATION_LISTENER_SERVICE/);
  assert.match(notification, /Notification\.EXTRA_MESSAGES/);
  assert.match(notification, /getMessagesFromBundleArray/);
  assert.match(notification, /Notification\.EXTRA_BIG_TEXT/);
  assert.match(notification, /Notification\.EXTRA_TEXT_LINES/);
  assert.match(notification, /com\.android\.mms/);
  assert.match(notification, /android\.permission\.RECEIVE_SMS/);
});

test("stable hardware fingerprint is generated and sent during pairing", () => {
  assert.match(identity, /Settings\.Secure\.getString\(context\.getContentResolver\(\), Settings\.Secure\.ANDROID_ID\)/);
  assert.match(identity, /SHA-256/);
  assert.match(activity, /DeviceIdentity\.fingerprint\(app\)/);
  assert.match(projection, /DeviceIdentity\.fingerprint\(getApplicationContext\(\)\)/);
  assert.match(activity, /pairBody\.put\("fingerprint"/);
  assert.match(signaling, /hardware_hash/);
  assert.match(signaling, /ORDER BY last_paired_at DESC, rowid DESC/);
});

test("live SMS diagnostics are reported without message bodies and rendered by the workbench", () => {
  assert.match(projection, /put\("smsStatus", smsStatus\(\)\)/);
  assert.match(signaling, /smsDiagnostics\.set\(device\.id/);
  assert.match(signaling, /smsStatus: diagnostic/);
  assert.match(renderer, /selectedDevice\.smsStatus/);
  assert.doesNotMatch(projection, /put\("smsBody"/);
});

test("notification fallback forwards live bodies without enabling reminders and deduplicates sources", () => {
  assert.match(notification, /session\.acceptsIncomingSms\(\)/);
  assert.match(notification, /session\.sendIncomingSms\(body, event\.getPostTime\(\)\)/);
  assert.doesNotMatch(notification, /!session\.canSendSms\(\)/);
  assert.match(activity, /开启通知自动同步/);
  assert.match(projection, /recentSms\.addLast/);
  assert.match(projection, /Math\.abs\(receipt\.timestamp - actualTime\) <= 5_000/);
  assert.match(projection, /recentSms\.clear\(\)/);
});

test("desktop refreshes the shared public origin without restarting", async () => {
  let current = { url: "https://one.cpolar.top", key: "A".repeat(43) };
  const requests = [];
  const call = createInternetRemoteAssist({
    settings: () => current,
    available: () => true,
    tokenForOrigin: () => undefined,
    fetcher: async (url, init) => {
      requests.push({ url: String(url), authorization: init.headers.Authorization });
      return new Response('{"devices":[]}', { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal((await call("list", {})).ok, true);
  current = { url: "https://two.cpolar.top", key: "B".repeat(43) };
  assert.equal((await call("list", {})).ok, true);
  assert.deepEqual(requests, [
    { url: "https://one.cpolar.top/v1/remote/desk/list", authorization: "Bearer " + "A".repeat(43) },
    { url: "https://two.cpolar.top/v1/remote/desk/list", authorization: "Bearer " + "B".repeat(43) },
  ]);
});

test("Android checks a signed release manifest, verifies the APK, and launches the system installer", () => {
  assert.match(manifest, /android:versionCode="21"/);
  assert.match(manifest, /android:versionName="1\.5\.5"/);
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /PackageInstallReceiver/);

  assert.match(signaling, /latest\\\.json/);
  assert.match(buildScript, /\.latest\.json/);
  assert.match(buildScript, /versionCode = \$versionCode/);
  assert.match(buildScript, /sha256 = \$hash/);

  assert.match(updater, /Rainfall-Remote\.latest\.json/);
  assert.match(updater, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(updater, /APK_SHA256_MISMATCH/);
  assert.match(updater, /PackageInstaller\.SessionParams\.MODE_FULL_INSTALL/);
  assert.match(updater, /session\.commit\(/);
  assert.match(updater, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(activity, /checkForUpdate\(false\)/);
  assert.match(activity, /checkForUpdate\(true\)/);
  assert.match(activity, /beginSystemInstall\(apk\)/);
  assert.match(installReceiver, /STATUS_PENDING_USER_ACTION/);
  assert.match(installReceiver, /Intent\.EXTRA_INTENT/);
});
