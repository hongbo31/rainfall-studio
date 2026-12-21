package com.rainfallstudio.remote;

import android.app.Activity;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.media.projection.MediaProjection;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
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
    private DataChannel input;
    private DataChannel sms;
    private Activity smsReview;
    private long lastSmsAlert;
    private boolean ending;
    private boolean answerSent;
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

    boolean canSendSms() {
        return !ending && current == this && fullScreen && !getSystemService(KeyguardManager.class).isKeyguardLocked()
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
            controlAllowed = intent.getBooleanExtra("allowControl", true) && RemoteGestures.available();
            startForeground(NOTIFICATION, notification());
            running = true;
            connect(permission, offer);
            current = this;
            lastProof = SystemClock.elapsedRealtime();
            network.execute(() -> reportProgress("preparing", null));
            main.post(heartbeat);
            main.postDelayed(checkProof, 1_000);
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
        return new Notification.Builder(this, CHANNEL).setContentTitle("Rainfall 正在共享屏幕")
                .setContentText("点按结束可以立即断开远控。")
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
        if (offer.optBoolean("forceRelay")) options.iceTransportsType = PeerConnection.IceTransportsType.RELAY;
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
        if (ending || answerSent || peer.getLocalDescription() == null) return;
        if (!timeout && peer.iceGatheringState() != PeerConnection.IceGatheringState.COMPLETE) return;
        String sdp = peer.getLocalDescription().description;
        if (!sdp.contains("a=candidate:")) { fail("ICE_FAILED", "手机未能连通远控中继，请检查网络后重试。"); return; }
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
                    JSONObject value = api.post("poll", new JSONObject()).optJSONObject("session");
                    main.post(() -> {
                        if (ending) return;
                        if (value == null || !session.equals(value.optString("id"))) { end(); return; }
                        lastProof = SystemClock.elapsedRealtime();
                        main.postDelayed(this, 1_500);
                    });
                } catch (RemoteApi.ResponseError failure) {
                    main.post(() -> { if (failure.status == 401 || failure.status == 404) end(); else if (!ending) main.postDelayed(this, 1_500); });
                } catch (Exception failure) { main.post(() -> { if (!ending) main.postDelayed(this, 1_500); }); }
            });
        }
    };

    private final Runnable checkProof = new Runnable() {
        @Override public void run() {
            if (ending) return;
            if (getSystemService(KeyguardManager.class).isKeyguardLocked()) { end(); return; }
            if (SystemClock.elapsedRealtime() - lastProof > 20_000) {
                fail("PEER_FAILED", "与工作坊失去连接，请检查手机网络后重试。"); return;
            }
            main.postDelayed(this, 1_000);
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
        smsReview = null;
        main.removeCallbacksAndMessages(null);
        getSystemService(DisplayManager.class).unregisterDisplayListener(this);
        if (input != null) { input.unregisterObserver(); input.close(); input.dispose(); }
        if (sms != null) { sms.close(); sms.dispose(); }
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
        @Override public void onIceCandidate(IceCandidate candidate) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) {}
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
                if (!ending && sms == null && "sms-v1".equals(channel.label())) { sms = channel; return; }
                if (ending || !controlAllowed || input != null || !"gesture".equals(channel.label())) { channel.close(); channel.dispose(); return; }
                input = channel;
                channel.registerObserver(new DataChannel.Observer() {
                    @Override public void onBufferedAmountChange(long amount) {}
                    @Override public void onStateChange() {}
                    @Override public void onMessage(DataChannel.Buffer buffer) {
                        if (buffer.binary || buffer.data.remaining() > 512) return;
                        String value = StandardCharsets.UTF_8.decode(buffer.data).toString();
                        main.post(() -> {
                            if (ending || smsReview != null || !fullScreen || SystemClock.elapsedRealtime() - lastProof > 6_000) return;
                            try { RemoteGestures.apply(new JSONObject(value)); }
                            catch (org.json.JSONException ignored) { /* Ignore malformed gestures. */ }
                        });
                    }
                });
            });
        }
    }
}
