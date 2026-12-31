import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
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

test("remote SMS snapshots enter the account-independent contract inbox", async () => {
  const snapshots = [];
  const call = createInternetRemoteAssist({
    url: "https://remote.example.test",
    available: () => true,
    tokenForOrigin: () => "test-token",
    onContractSms: snapshot => snapshots.push(snapshot),
  });
  const snapshot = { hasSms: true, observedAt: 1_798_000_000_000, codes: [{ code: "136082", receivedAt: 1_798_000_000_000 }] };
  assert.deepEqual(await call("contractSms", snapshot), { ok: true, value: { accepted: true } });
  assert.deepEqual(snapshots, [snapshot]);

  const rejecting = createInternetRemoteAssist({
    url: "https://remote.example.test",
    available: () => true,
    tokenForOrigin: () => "test-token",
    onContractSms: () => { throw new Error("INVALID_CONTRACT_SMS"); },
  });
  assert.equal((await rejecting("contractSms", { hasSms: true })).ok, false);

  // The signing heartbeat is local IPC and must not be blocked by missing remote
  // configuration or an expired membership/signaling entitlement.
  const localOnly = [];
  const unconfigured = createInternetRemoteAssist({
    available: () => false,
    tokenForOrigin: () => undefined,
    onContractSms: snapshot => localOnly.push(snapshot),
  });
  const emptySnapshot = { hasSms: false, observedAt: 1_798_000_000_001, codes: [] };
  assert.deepEqual(await unconfigured("contractSms", emptySnapshot), { ok: true, value: { accepted: true } });
  assert.deepEqual(localOnly, [emptySnapshot]);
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
  assert.match(renderer, /starting = useRef\(new Set/);
  assert.match(renderer, /starting\.current\.has\(deviceId\)/);
  assert.match(renderer, /starting\.current\.add\(deviceId\)/);
  assert.match(renderer, /starting\.current\.delete\(deviceId\)/);
  assert.match(renderer, /rememberContractSms\(session\.id, text, now, record\.code\)/);
  assert.match(renderer, /pushContractSmsSnapshot\(\)/);
  assert.match(renderer, /useRemoteControllerLeader\(\)/);
  assert.match(renderer, /readDesiredRemoteDevices\(\)/);
  assert.match(renderer, /remoteAssistBroadcast\.post\(\{type: "sms", record\}\)/);
  assert.doesNotMatch(renderer, /accountId: "internet-remote-sms"/);
  const closeSession = renderer.slice(renderer.indexOf("function closeSession"), renderer.indexOf("function disconnect"));
  assert.ok(closeSession.indexOf("entries.delete") < closeSession.indexOf("scheduleReconnect"));
  assert.doesNotMatch(renderer, /disabled=\{!device\.online \|\| busy\}/);
});

test("new SMS is queued within the live session and retried when its channel recovers", () => {
  assert.doesNotMatch(receiver, /!session\.canSendSms\(\)/);
  assert.match(receiver, /session\.acceptsIncomingSms\(\)/);
  assert.match(projection, /pendingSms\.size\(\) >= 20/);
  assert.match(projection, /pendingSms\.addLast\(text\)/);
  assert.match(projection, /onStateChange\(\) \{\s*main\.post\(\(\) -> \{\s*drainIncomingSms\(\)/);
  assert.match(projection, /lastProof = SystemClock\.elapsedRealtime\(\);\s*drainIncomingSms\(\)/);
  assert.match(projection, /pendingSms\.clear\(\)/);
});

test("phone exposes content-free version and SMS channel diagnostics without ADB", () => {
  assert.match(activity, /App " \+ appVersion\(\)/);
  assert.match(activity, /RemoteProjection\.smsSyncStatus\(\)/);
  assert.match(projection, /收到 " \+ receivedSms \+ " 条，已同步 " \+ synchronizedSms/);
  assert.match(activity, /Manifest\.permission\.READ_SMS/);
});

test("inbox reads are event-driven with an ID watermark and bounded write retries", () => {
  assert.match(projection, /registerContentObserver\(Telephony\.Sms\.CONTENT_URI, true, this\)/);
  assert.match(projection, /sessionStartedAt = System\.currentTimeMillis\(\)/);
  assert.match(projection, /_id > \? OR date >= \? OR date_sent >= \?/);
  assert.match(projection, /Telephony\.Sms\.MESSAGE_TYPE_INBOX/);
  assert.match(projection, /void scheduleEvent\(String source\)/);
  assert.match(projection, /main\.postDelayed\(debouncedRead, EVENT_DEBOUNCE_MS\)/);
  assert.match(projection, /scheduleRetry\(attempt\)/);
  assert.doesNotMatch(projection, /postDelayed\(this, 1_000\)/);
  assert.match(receiver, /requestInboxRead\("broadcast"\)/);
  assert.match(notification, /requestInboxRead\("notification"\)/);
  assert.match(projection, /requestInboxRead\("sms-channel-open"\)/);
  assert.match(projection, /inbox\.close\(\); inbox = null/);
});

test("lock-screen SMS delivery uses bounded wake and network locks plus battery exemption", () => {
  assert.match(manifest, /android\.permission\.WAKE_LOCK/);
  assert.match(manifest, /android\.permission\.CHANGE_WIFI_STATE/);
  assert.match(manifest, /android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
  assert.match(projection, /PowerManager\.PARTIAL_WAKE_LOCK/);
  assert.match(projection, /smsWakeLock\.acquire\(20_000L\)/);
  assert.match(projection, /WifiManager\.WIFI_MODE_FULL_HIGH_PERF/);
  assert.match(projection, /acquireSmsNetworkLock\(\)/);
  assert.match(projection, /releaseSmsNetworkLock\(\)/);
  assert.match(activity, /requestBackgroundKeepAlive\(\)/);
  assert.match(activity, /ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
});

test("Jellyfish branding, generated artwork and persistent component identity are packaged", () => {
  assert.match(manifest, /android:label="水母远控"/);
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(activity, /水母远控/);
  assert.match(activity, /getIdentifier\("ocean_bg", "drawable"/);
  assert.match(activity, /Gravity\.FILL/);
  assert.match(projection, /水母远控正在共享屏幕/);
  for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"]) {
    assert.ok(existsSync(path.join(project, `android/internet-remote/res/mipmap-${density}/ic_launcher.png`)));
  }
  assert.ok(existsSync(path.join(project, "android/internet-remote/res/drawable-nodpi/ocean_bg.jpg")));
  // Keeping package, service, receiver and accessibility component names stable lets Android preserve grants across same-signature updates.
  assert.match(manifest, /package="com\.rainfallstudio\.remote"/);
  assert.match(manifest, /android:name="\.RemoteProjection"/);
  assert.match(manifest, /android:name="\.SmsReceiver"/);
  assert.match(manifest, /android:name="\.SmsAlertListener"/);
  assert.match(manifest, /android:name="\.RemoteGestures"/);
});

test("SMS ingress reports content-free source counters and rescans current notifications", () => {
  assert.match(projection, /App " \+ appVersion\(\)/);
  assert.match(projection, /new SmsTelemetry\(\)/);
  assert.match(projection, /telemetry\.inboxEvent\.incrementAndGet\(\)/);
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

test("Android checks a signed release manifest, verifies the APK, and completes the system install handoff", () => {
  assert.match(manifest, /android:versionCode="27"/);
  assert.match(manifest, /android:versionName="1\.6\.1"/);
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
  assert.match(updater, /markDownloaded\(/);
  assert.match(updater, /expectedCode\(/);
  assert.match(updater, /isExpectedInstalled\(/);
  assert.match(updater, /STATUS_USER_ACTION/);
  assert.match(updater, /STATUS_SUCCESS/);
  assert.match(updater, /STATUS_FAILED/);
  assert.match(activity, /checkForUpdate\(false\)/);
  assert.match(activity, /checkForUpdate\(true\)/);
  assert.match(activity, /AUTO_UPDATE_POLL_INTERVAL_MS/);
  assert.match(activity, /periodicUpdateCheck/);
  assert.match(activity, /becameSharing/);
  assert.match(activity, /RemoteApi\.saved\(this\)/);
  assert.match(activity, /正在自动下载/);
  assert.match(activity, /beginSystemInstall\(apk\)/);
  assert.match(activity, /verifyInstalledUpdate\(\)/);
  assert.match(activity, /showInstallGate\(apk, status\)/);
  assert.match(activity, /仅下载不会替换当前页面/);
  assert.match(activity, /更新已完成/);
  assert.match(activity, /autoAcceptPaired/);
  assert.match(activity, /connection-preferences/);
  assert.match(activity, /自动接回：/);
  assert.match(activity, /approve\(\)/);
  assert.match(activity, /Android 系统弹窗点「立即开始」/);
  assert.match(installReceiver, /STATUS_PENDING_USER_ACTION/);
  assert.match(installReceiver, /Intent\.EXTRA_INTENT/);
  assert.match(installReceiver, /STATUS_SUCCESS/);
});
