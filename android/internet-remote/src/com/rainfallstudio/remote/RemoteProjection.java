package com.rainfallstudio.remote;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.database.Cursor;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjection;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Telephony;
import android.view.WindowManager;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaStream;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.ScreenCapturerAndroid;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

public final class RemoteProjection extends Service implements DisplayManager.DisplayListener {
    private static final String CHANNEL = "rainfall-remote-screen";
    private static final int NOTIFICATION = 1;
    private static boolean running;
    private static boolean initialized;
    private static RemoteProjection current;
    private static String status = "";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private RemoteApi api;
    private String session;
    private PeerConnectionFactory factory;
    private EglBase egl;
    private SurfaceTextureHelper texture;
    private ScreenCapturerAndroid capture;
    private VideoSource source;
    private VideoTrack video;
    private PeerConnection peer;
    private DataChannel workflow;
    FlowWorkspace workspace;

    private void registerWorkflow(DataChannel channel) {
        workflow = channel;
        channel.registerObserver(new DataChannel.Observer() {
            @Override public void onBufferedAmountChange(long amount) {}
            @Override public void onStateChange() {}
            @Override public void onMessage(DataChannel.Buffer buffer) {
                if (buffer.binary || buffer.data.remaining() > 1800) return;
                String value = StandardCharsets.UTF_8.decode(buffer.data).toString();
                main.post(() -> {
                    if (workflow != channel || ending || channel.state() != DataChannel.State.OPEN) return;
                    try {
                        JSONObject command = new JSONObject(value);
                        String key = command.getString("key");
                        if (key.length() != 36) return;
                        JSONObject response = null;
                        if (workspace != null && current == RemoteProjection.this && connected && controlAllowed
                                && fullScreen && smsReview == null && !getSystemService(KeyguardManager.class).isKeyguardLocked()
                                && SystemClock.elapsedRealtime() - lastProof <= 6_000) {
                            response = workspace.handle(command);
                        }
                        if (response == null) response = new JSONObject().put("error", "WORKSPACE_UNAVAILABLE");
                        byte[] reply = response.put("key", key).toString().getBytes(StandardCharsets.UTF_8);
                        channel.send(new DataChannel.Buffer(java.nio.ByteBuffer.wrap(reply), false));
                    } catch (Exception ignored) { /* The workbench stops on missing acknowledgement. */ }
                });
            }
        });
    }

    private DataChannel input;
    private DataChannel sms;
    private Activity smsReview;
    private final ArrayDeque<String> pendingSms = new ArrayDeque<>();
    private InboxObserver inbox;
    private long sessionStartedAt;
    private final ArrayDeque<SmsReceipt> recentSms = new ArrayDeque<>();
    private int receivedSms;
    private int synchronizedSms;
    private int droppedSms;
    private String smsIssue = "";
    private final SmsTelemetry telemetry = new SmsTelemetry();
    private PowerManager.WakeLock smsWakeLock;
    private WifiManager.WifiLock smsWifiLock;
    private long lastSmsAlert;
    private boolean ending;
    private boolean answerSent;
    private boolean relayOnly;
    private final IceAnswer localIce = new IceAnswer();
    private boolean fullScreen;
    private boolean startedCapture;
    private boolean controlAllowed;
    private boolean connected;
    private int captureWidth;
    private int captureHeight;
    private String failureCode;
    private long lastProof;

    static boolean isRunning() { return running; }
    static RemoteProjection current() { return current; }
    static String lastStatus() { return status; }
    static boolean isConnected() { return current != null && current.connected; }
    static boolean allowsControl() { return current != null && current.controlAllowed && RemoteGestures.available(); }
    static String smsSyncStatus() {
        RemoteProjection value = current;
        return value == null ? "无活动会话" : value.smsStatus();
    }

    private String smsStatus() {
        String channel = sms == null ? "短信通道未建立"
                : sms.state() == DataChannel.State.OPEN ? "短信通道已连接" : "短信通道" + sms.state().name();
        String source = (hasSmsInboxObserver() ? "新收件箱监听" : "系统广播备用")
                + (SmsAlertListener.hasAccess(this) ? " + 通知正文" : "；通知备用未授权");
        return "App " + appVersion() + "；" + source + "；" + channel + "；收到 " + receivedSms + " 条，已同步 " + synchronizedSms + " 条，待补发 " + pendingSms.size() + " 条"
                + (droppedSms == 0 ? "" : "；队列溢出丢弃 " + droppedSms + " 条")
                + "；" + telemetry.summary()
                + (smsIssue.isEmpty() ? "" : "；" + smsIssue);
    }

    boolean beginSmsReview(Activity activity) {
        if (ending || current != this) return false;
        smsReview = activity;
        return true;
    }

    void endSmsReview(Activity activity) {
        if (smsReview == activity) smsReview = null;
    }

    boolean sendSmsBody(SmsShareActivity activity, String text) {
        return smsReview == activity && SmsBody.valid(text) && sendSmsMessage("sms-body", "text", text);
    }

    boolean hasSmsInboxObserver() {
        return inbox != null && inbox.active;
    }

    void requestInboxRead(String source) {
        holdSmsDeliveryWakeLock();
        InboxObserver observer = inbox;
        if (observer != null) observer.scheduleEvent(source);
    }

    private void holdSmsDeliveryWakeLock() {
        try {
            if (smsWakeLock == null) {
                PowerManager manager = (PowerManager) getSystemService(POWER_SERVICE);
                if (manager == null) return;
                smsWakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Rainfall:sms-delivery");
                smsWakeLock.setReferenceCounted(true);
            }
            // Each event gets a bounded CPU lease. Timeout release prevents a leaked lock if the provider or WebRTC stalls.
            smsWakeLock.acquire(20_000L);
        } catch (RuntimeException ignored) { /* Lock unavailable; foreground service remains the primary guarantee. */ }
    }

    private void acquireSmsNetworkLock() {
        try {
            if (smsWifiLock == null) {
                WifiManager manager = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                if (manager == null) return;
                smsWifiLock = manager.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Rainfall:sms-network");
                smsWifiLock.setReferenceCounted(false);
            }
            if (!smsWifiLock.isHeld()) smsWifiLock.acquire();
        } catch (RuntimeException ignored) { /* Cellular networks do not use Wi-Fi locks. */ }
    }

    private void releaseSmsNetworkLock() {
        try {
            if (smsWifiLock != null && smsWifiLock.isHeld()) smsWifiLock.release();
        } catch (RuntimeException ignored) { /* Already released by the system. */ }
    }

    SmsTelemetry smsTelemetry() { return telemetry; }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException unavailable) {
            return "未知";
        }
    }

    boolean isCurrentSessionSmsTime(long timestamp) {
        return timestamp > 0 && timestamp >= sessionStartedAt - 5_000;
    }

    private void startSmsInboxObserver() {
        if (checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return;
        try {
            inbox = new InboxObserver();
            inbox.start();
            inbox.scheduleEvent("session-start");
        } catch (RuntimeException failure) {
            if (inbox != null) inbox.close();
            inbox = null;
            smsIssue = "新收件箱监听启动失败，已使用系统广播备用";
        }
    }

    boolean acceptsIncomingSms() {
        return running && !ending && current == this;
    }

    void noteSmsIssue(String issue) {
        smsIssue = issue;
    }

    private static final class SmsReceipt {
        final String key;
        final long timestamp;
        SmsReceipt(String key, long timestamp) { this.key = key; this.timestamp = timestamp; }
    }

    boolean sendIncomingSms(String text) {
        return sendIncomingSms(text, System.currentTimeMillis());
    }

    boolean sendIncomingSms(String text, long timestamp) {
        if (!SmsBody.valid(text)) {
            noteSmsIssue("短信正文格式未通过校验");
            return false;
        }
        if (!acceptsIncomingSms()) return false;
        holdSmsDeliveryWakeLock();
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(() -> sendIncomingSms(text, timestamp));
            return true;
        }
        long actualTime = timestamp > 0 ? timestamp : System.currentTimeMillis();
        String key = text.replaceAll("\\s+", "");
        for (SmsReceipt receipt : recentSms) {
            if (receipt.key.equals(key) && Math.abs(receipt.timestamp - actualTime) <= 5_000) return true;
        }
        recentSms.addLast(new SmsReceipt(key, actualTime));
        while (recentSms.size() > 60) recentSms.removeFirst();
        receivedSms++;
        smsIssue = "";
        // Bound memory and retain only messages received during this approved session.
        if (pendingSms.size() >= 20) {
            pendingSms.removeFirst();
            droppedSms++;
        }
        pendingSms.addLast(text);
        drainIncomingSms();
        return true;
    }

    private void drainIncomingSms() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(this::drainIncomingSms);
            return;
        }
        while (!pendingSms.isEmpty() && canSendSms()) {
            String text = pendingSms.peekFirst();
            if (!sendSmsMessage("sms-body", "text", text)) {
                smsIssue = "通道暂未接受发送，将自动重试";
                return;
            }
            pendingSms.removeFirst();
            synchronizedSms++;
        }
    }

    boolean canSendSms() {
        // SMS belongs to the approved live session, not to gesture coordinate mapping.
        // Android 14+ can report a captured content size different from the physical display.
        return !ending && current == this
                && SystemClock.elapsedRealtime() - lastProof <= 6_000 && sms != null
                && sms.state() == DataChannel.State.OPEN && sms.bufferedAmount() < 64_000;
    }

    void sendSmsAlert(SmsAlertRules.Category category) {
        long now = SystemClock.elapsedRealtime();
        if (now - lastSmsAlert < 1_000) return;
        if (sendSmsMessage("sms-alert", "category", category.id)) lastSmsAlert = now;
    }

    private boolean sendSmsMessage(String type, String field, String value) {
        if (!canSendSms()) return false;
        try {
            byte[] body = new JSONObject().put("type", type).put(field, value).toString().getBytes(StandardCharsets.UTF_8);
            return sms.send(new DataChannel.Buffer(java.nio.ByteBuffer.wrap(body), false));
        } catch (org.json.JSONException | IllegalStateException unavailable) { return false; }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || "end".equals(intent.getAction())) { end(); return START_NOT_STICKY; }
        if (running || ending) return START_NOT_STICKY;
        status = "正在建立远控连接…";
        try {
            api = RemoteApi.saved(this);
            JSONObject offer = new JSONObject(intent.getStringExtra("offer"));
            session = offer.getString("id");
            @SuppressWarnings("deprecation") Intent permission = intent.getParcelableExtra("capture");
            if (api == null || permission == null) throw new IllegalStateException();
            controlAllowed = intent.getBooleanExtra("allowControl", false) && RemoteGestures.available();
            startForeground(NOTIFICATION, notification());
            running = true;
            acquireSmsNetworkLock();
            connect(permission, offer);
            current = this;
            lastProof = SystemClock.elapsedRealtime();
            sessionStartedAt = System.currentTimeMillis();
            telemetry.reset();
            startSmsInboxObserver();
            SmsAlertListener.ensureConnected(this);
            SmsAlertListener.scanActive();
            network.execute(() -> reportProgress("preparing", null));
            main.post(heartbeat);
            main.postDelayed(() -> { if (!ending && !connected) fail("PEER_FAILED", "等待电脑连接超时，请重新发起。"); }, 40_000);
        } catch (Exception | LinkageError failure) { fail("SCREEN_CAPTURE_FAILED", "无法启动屏幕共享，请重新发起并确认系统录屏授权。"); }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "远控屏幕共享", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RemoteProjection.class).setAction("end"),
                PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, RemoteActivity.class), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL).setContentTitle("水母远控正在共享屏幕")
                .setContentText("离开 App 或锁屏保持连接；点按结束可立即断开。")
                .setSmallIcon(android.R.drawable.ic_menu_camera).setOngoing(true).setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, "结束远控", stop).build()).build();
    }

    private Point display() { return RemoteGestures.displaySize(getSystemService(WindowManager.class)); }

    private void resize(Point size) {
        if (!startedCapture || ending || size.x <= 0 || size.y <= 0) return;
        double ratio = Math.min(1, 1280.0 / Math.max(size.x, size.y));
        int width = scaled(size.x, ratio), height = scaled(size.y, ratio);
        if (width == captureWidth && height == captureHeight) return;
        captureWidth = width;
        captureHeight = height;
        capture.changeCaptureFormat(width, height, 15);
    }

    private static int scaled(int dimension, double ratio) { return Math.max(2, ((int) (dimension * ratio)) & ~1); }

    private void connect(Intent permission, JSONObject offer) throws Exception {
        if (!initialized) {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(getApplicationContext()).createInitializationOptions());
            initialized = true;
        }
        egl = EglBase.create();
        factory = PeerConnectionFactory.builder()
                .setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true))
                .setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext())).createPeerConnectionFactory();
        PeerConnection.RTCConfiguration options = new PeerConnection.RTCConfiguration(iceServers(offer.getJSONArray("iceServers")));
        options.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
        relayOnly = offer.optBoolean("forceRelay");
        if (relayOnly) options.iceTransportsType = PeerConnection.IceTransportsType.RELAY;
        peer = factory.createPeerConnection(options, new Observer());
        if (peer == null) throw new IllegalStateException();
        source = factory.createVideoSource(true);
        texture = SurfaceTextureHelper.create("rainfall-share", egl.getEglBaseContext());
        fullScreen = Build.VERSION.SDK_INT < 34;
        capture = new ScreenCapturerAndroid(permission, new MediaProjection.Callback() {
            @Override public void onStop() { main.post(RemoteProjection.this::end); }
            @Override public void onCapturedContentResize(int width, int height) {
                main.post(() -> {
                    if (ending || width <= 0 || height <= 0) return;
                    Point screen = display();
                    fullScreen = screen.x == width && screen.y == height;
                    // OEMs can report a content area smaller than the real display. Keep video, but map gestures only for a full display.
                    try { resize(new Point(width, height)); }
                    catch (RuntimeException failure) { fail("SCREEN_CAPTURE_FAILED", "屏幕共享无法继续，请重新连接。"); }
                });
            }
        });
        capture.initialize(texture, getApplicationContext(), source.getCapturerObserver());
        Point size = display();
        double ratio = Math.min(1, 1280.0 / Math.max(size.x, size.y));
        captureWidth = scaled(size.x, ratio);
        captureHeight = scaled(size.y, ratio);
        startedCapture = true;
        capture.startCapture(captureWidth, captureHeight, 15);
        getSystemService(DisplayManager.class).registerDisplayListener(this, main);
        video = factory.createVideoTrack("rainfall-screen", source);
        peer.addTrack(video, Collections.singletonList("rainfall-display"));
        SessionDescription remote = new SessionDescription(SessionDescription.Type.OFFER, offer.getJSONObject("offer").getString("sdp"));
        peer.setRemoteDescription(new SdpSteps() {
            @Override public void onSetSuccess() { main.post(() -> {
                if (!ending) peer.createAnswer(new SdpSteps() {
                    @Override public void onCreateSuccess(SessionDescription sdp) { main.post(() -> {
                        if (ending) return;
                        peer.setLocalDescription(new SdpSteps() {
                            @Override public void onSetSuccess() { main.post(() -> {
                                sendAnswer(false);
                                main.postDelayed(() -> sendAnswer(true), 14_000);
                            }); }
                        }, sdp);
                    }); }
                }, new org.webrtc.MediaConstraints());
            }); }
        }, remote);
    }

    private List<PeerConnection.IceServer> iceServers(JSONArray configured) throws Exception {
        List<PeerConnection.IceServer> result = new ArrayList<>();
        for (int i = 0; i < configured.length(); i++) {
            JSONObject server = configured.getJSONObject(i);
            JSONArray urls = server.getJSONArray("urls");
            List<String> values = new ArrayList<>();
            for (int j = 0; j < urls.length(); j++) values.add(urls.getString(j));
            PeerConnection.IceServer.Builder builder = PeerConnection.IceServer.builder(values);
            if (server.has("username")) builder.setUsername(server.getString("username")).setPassword(server.getString("credential"));
            result.add(builder.createIceServer());
        }
        return result;
    }

    private void sendAnswer(boolean timeout) {
        if (ending || answerSent || peer == null) return;
        if (!timeout && peer.iceGatheringState() != PeerConnection.IceGatheringState.COMPLETE) return;
        SessionDescription local = peer.getLocalDescription();
        String sdp = local == null ? "" : localIce.resolve(local.description);
        if (!sdp.contains("a=candidate:")) {
            // COMPLETE can reach the main thread before the description or final callback.
            if (timeout) fail("ICE_FAILED", relayOnly
                    ? "未取得中继地址，请检查工作坊中继是否可用。"
                    : "手机没有取得可用的画面连接地址，请切换 Wi-Fi 或移动数据后重新连接。");
            return;
        }
        answerSent = true;
        network.execute(() -> {
            for (int attempt = 0; attempt < 2; attempt++) {
                try { api.post("answer", new JSONObject().put("id", session).put("sdp", sdp)); return; }
                catch (Exception error) {
                    // Retry network errors with the same answer. A rejected or expired request remains terminal.
                    if (!(error instanceof java.io.IOException) ||
                            error instanceof RemoteApi.ResponseError && ((RemoteApi.ResponseError) error).status < 500) break;
                }
            }
            main.post(() -> fail("PEER_FAILED", "无法将手机连接结果返回工作坊，请重新连接。"));
        });
    }

    private void reportProgress(String stage, String failure) {
        try {
            JSONObject body = new JSONObject().put("id", session).put("stage", stage);
            if (failure != null) body.put("failure", failure);
            api.post("progress", body);
        } catch (Exception ignored) { /* Older signaling services do not receive explicit progress. */ }
    }

    private final Runnable heartbeat = new Runnable() {
        @Override public void run() {
            if (ending) return;
            network.execute(() -> {
                try {
                    JSONObject pollBody = new JSONObject().put("smsStatus", smsStatus());
                    String fingerprint = DeviceIdentity.fingerprint(getApplicationContext());
                    if (!fingerprint.isEmpty()) pollBody.put("fingerprint", fingerprint);
                    JSONObject value = api.post("poll", pollBody).optJSONObject("session");
                    main.post(() -> {
                        if (ending) return;
                        if (value == null || !session.equals(value.optString("id"))) { end(); return; }
                        lastProof = SystemClock.elapsedRealtime();
                        drainIncomingSms();
                        main.postDelayed(this, 1_500);
                    });
                } catch (RemoteApi.ResponseError failure) {
                    main.post(() -> { if (failure.status == 401 || failure.status == 404) end(); else if (!ending) main.postDelayed(this, 1_500); });
                } catch (Exception failure) { main.post(() -> { if (!ending) main.postDelayed(this, 1_500); }); }
            });
        }
    };

    private void fail(String code, String explanation) {
        if (ending) return;
        failureCode = code;
        status = explanation;
        end();
    }

    private void end() {
        if (ending) return;
        ending = true;
        if (failureCode == null) status = "";
        stopSelf();
    }

    @Override public void onDestroy() {
        ending = true;
        running = false;
        if (current == this) current = null;
        if (inbox != null) { inbox.close(); inbox = null; }
        releaseSmsNetworkLock();
        smsReview = null;
        pendingSms.clear();
        recentSms.clear();
        main.removeCallbacksAndMessages(null);
        getSystemService(DisplayManager.class).unregisterDisplayListener(this);
        if (workspace != null) { workspace.finish(); workspace = null; }
        if (workflow != null) { workflow.unregisterObserver(); workflow.close(); workflow.dispose(); workflow = null; }
        if (input != null) { input.unregisterObserver(); input.close(); input.dispose(); }
        if (sms != null) { sms.unregisterObserver(); sms.close(); sms.dispose(); sms = null; }
        if (capture != null) { if (startedCapture) capture.stopCapture(); capture.dispose(); }
        if (peer != null) peer.dispose();
        if (video != null) video.dispose();
        if (source != null) source.dispose();
        if (texture != null) texture.dispose();
        if (factory != null) factory.dispose();
        if (egl != null) egl.release();
        if (api != null && session != null) network.execute(() -> {
            try {
                if (failureCode != null) reportProgress("failed", failureCode);
                else api.post("stop", new JSONObject().put("id", session));
            }
            catch (Exception ignored) { /* A closed session also expires at the relay. */ }
        });
        network.shutdown();
        super.onDestroy();
    }

    @Override public void onDisplayAdded(int id) {}
    @Override public void onDisplayRemoved(int id) {}
    @Override public void onDisplayChanged(int id) { if (id == 0 && Build.VERSION.SDK_INT < 34) resize(display()); }

    private final class InboxObserver extends ContentObserver {
        private static final long EVENT_DEBOUNCE_MS = 450L;
        private static final long RETRY_BASE_MS = 700L;
        private final Set<String> seen = new HashSet<>();
        private final ArrayDeque<String> seenOrder = new ArrayDeque<>();
        private int retryAttempt;
        private final Runnable debouncedRead = () -> readNew(retryAttempt);
        private boolean active;
        private boolean registered;
        private long baselineId = -1L;
        private long baselineDate;

        InboxObserver() { super(main); }

        void start() {
            initializeBaseline();
            getContentResolver().registerContentObserver(Telephony.Sms.CONTENT_URI, true, this);
            registered = true;
            active = true;
        }

        void close() {
            active = false;
            main.removeCallbacks(debouncedRead);
            seen.clear();
            seenOrder.clear();
            if (!registered) return;
            getContentResolver().unregisterContentObserver(this);
            registered = false;
        }

        @Override public void onChange(boolean selfChange) {
            scheduleEvent("provider");
        }

        void scheduleEvent(String source) {
            if (!active || !acceptsIncomingSms()) return;
            telemetry.inboxEvent.incrementAndGet();
            telemetry.event("短信事件:" + source);
            retryAttempt = 0;
            main.removeCallbacks(debouncedRead);
            main.postDelayed(debouncedRead, EVENT_DEBOUNCE_MS);
        }

        private void scheduleRetry(int attempt) {
            if (!active || ending || attempt >= 4) return;
            retryAttempt = attempt + 1;
            main.removeCallbacks(debouncedRead);
            long delay = RETRY_BASE_MS * (1L << Math.min(attempt, 3));
            main.postDelayed(debouncedRead, delay);
        }

        private void initializeBaseline() {
            String[] projection = {"_id", "date", "date_sent"};
            try (Cursor cursor = getContentResolver().query(Telephony.Sms.CONTENT_URI,
                    projection, null, null, "_id DESC LIMIT 1")) {
                if (cursor != null && cursor.moveToFirst()) {
                    int idColumn = cursor.getColumnIndexOrThrow("_id");
                    int dateColumn = cursor.getColumnIndexOrThrow("date");
                    int sentColumn = cursor.getColumnIndexOrThrow("date_sent");
                    baselineId = cursor.getLong(idColumn);
                    baselineDate = Math.max(cursor.getLong(dateColumn), cursor.getLong(sentColumn));
                    telemetry.event("短信基线#" + baselineId);
                } else {
                    baselineDate = sessionStartedAt - 5_000L;
                    telemetry.event("短信基线为空");
                }
            } catch (RuntimeException failure) {
                baselineDate = sessionStartedAt - 5_000L;
                telemetry.inboxError.incrementAndGet();
                telemetry.event("基线异常:" + failure.getClass().getSimpleName());
            }
        }

        void readNew(int attempt) {
            if (!active || !acceptsIncomingSms()) return;
            telemetry.inboxPoll.incrementAndGet();
            boolean incomplete = false;
            long timeCutoff = Math.max(sessionStartedAt - 5_000L, baselineDate - 30_000L);
            String selection = "_id > ? OR date >= ? OR date_sent >= ?";
            String[] args = {
                    Long.toString(baselineId),
                    Long.toString(timeCutoff),
                    Long.toString(timeCutoff)
            };
            try (Cursor cursor = getContentResolver().query(Telephony.Sms.CONTENT_URI,
                    new String[]{"_id", "body", "date", "date_sent", "type"},
                    selection, args, "_id ASC")) {
                if (cursor == null) throw new IllegalStateException("SMS provider unavailable");
                int idColumn = cursor.getColumnIndexOrThrow("_id");
                int bodyColumn = cursor.getColumnIndexOrThrow("body");
                int dateColumn = cursor.getColumnIndexOrThrow("date");
                int sentColumn = cursor.getColumnIndexOrThrow("date_sent");
                int typeColumn = cursor.getColumnIndexOrThrow("type");
                while (cursor.moveToNext()) {
                    telemetry.inboxRows.incrementAndGet();
                    long id = cursor.getLong(idColumn);
                    long date = cursor.getLong(dateColumn);
                    long sent = cursor.getLong(sentColumn);
                    long receivedAt = Math.max(date, sent);
                    if (id > baselineId) baselineId = id;
                    if (receivedAt > baselineDate) baselineDate = receivedAt;

                    // The query is already limited by ID/time. Dedupe by provider id and timestamp because OEM clocks and IDs can both be irregular.
                    telemetry.inboxFresh.incrementAndGet();
                    int type = cursor.getInt(typeColumn);
                    if (type != Telephony.Sms.MESSAGE_TYPE_INBOX && type != 0) {
                        telemetry.inboxWrongType.incrementAndGet();
                        continue;
                    }
                    String body = cursor.getString(bodyColumn);
                    if (body == null || body.trim().isEmpty()) {
                        telemetry.inboxBlank.incrementAndGet();
                        incomplete = true;
                        continue;
                    }
                    String key = id + ":" + receivedAt;
                    if (!seen.add(key)) continue;
                    seenOrder.addLast(key);
                    while (seenOrder.size() > 500) seen.remove(seenOrder.removeFirst());
                    telemetry.inboxMatched.incrementAndGet();
                    telemetry.event("收件箱命中#" + id);
                    sendIncomingSms(body, receivedAt > 0 ? receivedAt : System.currentTimeMillis());
                }
            } catch (RuntimeException failure) {
                telemetry.inboxError.incrementAndGet();
                telemetry.event("查询异常:" + failure.getClass().getSimpleName());
                smsIssue = "短信写入尚未完成，将短暂补偿读取";
                scheduleRetry(attempt);
                return;
            }
            if (incomplete) scheduleRetry(attempt);
        }
    }

    private class SdpSteps implements SdpObserver {
        @Override public void onCreateSuccess(SessionDescription value) {}
        @Override public void onSetSuccess() {}
        @Override public void onCreateFailure(String error) { main.post(() -> fail("PEER_FAILED", "无法建立画面连接，请重新发起。")); }
        @Override public void onSetFailure(String error) { main.post(() -> fail("PEER_FAILED", "无法建立画面连接，请重新发起。")); }
    }

    private final class Observer implements PeerConnection.Observer {
        @Override public void onSignalingChange(PeerConnection.SignalingState state) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) {}
        @Override public void onIceConnectionReceivingChange(boolean receiving) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState state) { main.post(() -> sendAnswer(false)); }
        @Override public void onIceCandidate(IceCandidate candidate) {
            main.post(() -> {
                if (ending || answerSent) return;
                localIce.add(candidate.sdpMid, candidate.sdpMLineIndex, candidate.sdp, relayOnly);
                sendAnswer(false);
            });
        }
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) {
            main.post(() -> {
                if (ending || answerSent) return;
                for (IceCandidate candidate : candidates) localIce.remove(candidate.sdp);
            });
        }
        @Override public void onAddStream(MediaStream stream) {}
        @Override public void onRemoveStream(MediaStream stream) {}
        @Override public void onRenegotiationNeeded() {}
        @Override public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            main.post(() -> {
                if (ending) return;
                connected = state == PeerConnection.PeerConnectionState.CONNECTED;
                if (connected) status = "";
                else if (state == PeerConnection.PeerConnectionState.FAILED) fail("PEER_FAILED", "手机与电脑未能建立画面连接，请检查网络。");
            });
        }
        @Override public void onDataChannel(DataChannel channel) {
            main.post(() -> {
                if (!ending && sms == null && "sms-v1".equals(channel.label())) {
                    sms = channel;
                    channel.registerObserver(new DataChannel.Observer() {
                        @Override public void onBufferedAmountChange(long amount) { main.post(RemoteProjection.this::drainIncomingSms); }
                        @Override public void onStateChange() {
                            main.post(() -> {
                                drainIncomingSms();
                                if (sms != null && sms.state() == DataChannel.State.OPEN) {
                                    requestInboxRead("sms-channel-open");
                                }
                            });
                        }
                        @Override public void onMessage(DataChannel.Buffer buffer) {}
                    });
                    drainIncomingSms();
                    return;
                }
                if (!ending && controlAllowed && workflow == null && "flow-v1".equals(channel.label())) {
                    registerWorkflow(channel);
                    return;
                }
                if (ending || !controlAllowed || input != null || !"gesture".equals(channel.label())) { channel.close(); channel.dispose(); return; }
                input = channel;
                channel.registerObserver(new DataChannel.Observer() {
                    @Override public void onBufferedAmountChange(long amount) {}
                    @Override public void onStateChange() {}
                    @Override public void onMessage(DataChannel.Buffer buffer) {
                        if (buffer.binary || buffer.data.remaining() > 512) return;
                        String value = StandardCharsets.UTF_8.decode(buffer.data).toString();
                        main.post(() -> {
                            if (workspace != null || ending || smsReview != null || !fullScreen || SystemClock.elapsedRealtime() - lastProof > 6_000) return;
                            try { RemoteGestures.apply(new JSONObject(value)); }
                            catch (org.json.JSONException ignored) { /* Ignore malformed gestures. */ }
                        });
                    }
                });
            });
        }
    }
}
