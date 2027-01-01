package com.rainfallstudio.remote;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
import android.provider.Telephony;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.List;

public final class SmsAlertListener extends NotificationListenerService {
    static boolean connected;
    private static SmsAlertListener instance;
    private final Handler main = new Handler(Looper.getMainLooper());

    static boolean hasAccess(Context context) {
        if (Build.VERSION.SDK_INT < 27) return connected;
        ComponentName component = new ComponentName(context, SmsAlertListener.class);
        return context.getSystemService(NotificationManager.class).isNotificationListenerAccessGranted(component);
    }

    static void ensureConnected(Context context) {
        if (Build.VERSION.SDK_INT >= 24 && hasAccess(context) && !connected) {
            requestRebind(new ComponentName(context, SmsAlertListener.class));
        }
    }

    static void scanActive() {
        SmsAlertListener listener = instance;
        if (listener == null) return;
        listener.main.post(listener::scanActiveNotifications);
    }

    static String extractSmsText(Notification notification) {
        if (notification == null || notification.extras == null) return null;

        // Modern OEM messaging apps put the complete latest conversation line in EXTRA_MESSAGES
        // even when EXTRA_TEXT is a sender name or the notification is a group summary.
        try {
            @SuppressWarnings("deprecation")
            Parcelable[] parcels = notification.extras.getParcelableArray(Notification.EXTRA_MESSAGES);
            if (parcels != null) {
                List<Notification.MessagingStyle.Message> messages =
                        Notification.MessagingStyle.Message.getMessagesFromBundleArray(parcels);
                if (messages != null && !messages.isEmpty()) {
                    for (int i = messages.size() - 1; i >= 0; i--) {
                        Notification.MessagingStyle.Message message = messages.get(i);
                        if (message != null && message.getText() != null) {
                            String value = message.getText().toString().trim();
                            if (!value.isEmpty()) return value;
                        }
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // Fall through to legacy extras used by Vivo/OEM messaging packages.
        }

        String[] keys = {
                Notification.EXTRA_BIG_TEXT,
                Notification.EXTRA_TEXT,
                Notification.EXTRA_SUMMARY_TEXT,
                "android.text",
                "android.bigText",
                "android.summaryText"
        };
        for (String key : keys) {
            Object value = notification.extras.get(key);
            if (value instanceof CharSequence) {
                String text = value.toString().trim();
                if (!text.isEmpty()) return text;
            }
        }

        CharSequence[] lines = notification.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (lines != null) {
            for (int i = lines.length - 1; i >= 0; i--) {
                if (lines[i] != null) {
                    String text = lines[i].toString().trim();
                    if (!text.isEmpty()) return text;
                }
            }
        }
        return null;
    }

    @Override public void onCreate() {
        super.onCreate();
        instance = this;
    }

    @Override public void onDestroy() {
        if (instance == this) instance = null;
        connected = false;
        super.onDestroy();
    }

    @Override public void onListenerConnected() {
        connected = true;
        scanActiveNotifications();
    }

    @Override public void onListenerDisconnected() { connected = false; }

    @Override public void onNotificationPosted(StatusBarNotification event) {
        handleNotification(event, false);
    }

    private void scanActiveNotifications() {
        RemoteProjection session = RemoteProjection.current();
        if (!connected || session == null || !session.acceptsIncomingSms()) return;
        SmsTelemetry telemetry = session.smsTelemetry();
        telemetry.activeScan.incrementAndGet();
        try {
            StatusBarNotification[] events = getActiveNotifications();
            if (events == null) {
                telemetry.event("活动通知为空");
                return;
            }
            for (StatusBarNotification event : events) handleNotification(event, true);
        } catch (RuntimeException failure) {
            telemetry.event("补扫异常:" + failure.getClass().getSimpleName());
        }
    }

    private boolean isSmsPackage(String packageName, String defaultPackage) {
        if (packageName == null) return false;
        if (packageName.equals(defaultPackage)) return true;

        // Vivo's observed ingress is com.android.mms.service rather than the default app package.
        if (packageName.startsWith("com.android.mms")
                || packageName.contains(".mms")
                || packageName.contains(".sms")) {
            return true;
        }

        // Third-party/default SMS apps generally declare one of the SMS permissions. This avoids
        // treating ordinary chat applications as SMS sources without hard-coding every OEM.
        try {
            PackageInfo info = getPackageManager().getPackageInfo(packageName, PackageManager.GET_PERMISSIONS);
            if (info.requestedPermissions != null) {
                for (String permission : info.requestedPermissions) {
                    if ("android.permission.RECEIVE_SMS".equals(permission)
                            || "android.permission.READ_SMS".equals(permission)) {
                        return true;
                    }
                }
            }
        } catch (PackageManager.NameNotFoundException | RuntimeException ignored) {
            // The package may be an ephemeral system transport; known prefixes above still apply.
        }
        return false;
    }

    private void handleNotification(StatusBarNotification event, boolean activeScan) {
        RemoteProjection session = RemoteProjection.current();
        if (session == null || event == null || !session.acceptsIncomingSms()) return;
        SmsTelemetry telemetry = session.smsTelemetry();
        if (!activeScan) telemetry.notificationEvent.incrementAndGet();

        String packageName = event.getPackageName();
        String defaultPackage = Telephony.Sms.getDefaultSmsPackage(this);
        if (!isSmsPackage(packageName, defaultPackage)) {
            if (!activeScan) {
                telemetry.notificationIgnoredPackage.incrementAndGet();
                telemetry.event("通知忽略包:" + packageName);
            }
            return;
        }
        telemetry.notificationSms.incrementAndGet();

        Notification notification = event.getNotification();
        if (notification == null) {
            telemetry.notificationBlank.incrementAndGet();
            telemetry.event("通知无Notification");
            return;
        }
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            telemetry.notificationSummary.incrementAndGet();
        }
        if (activeScan && !session.isCurrentSessionSmsTime(event.getPostTime())) {
            telemetry.notificationOld.incrementAndGet();
            return;
        }

        String body = extractSmsText(notification);
        if (body == null || body.trim().isEmpty()) {
            telemetry.notificationBlank.incrementAndGet();
            telemetry.event("通知无正文:" + packageName);
            return;
        }
        telemetry.notificationExtracted.incrementAndGet();

        if (body.length() <= SmsBody.MAX_LENGTH) {
            boolean accepted = session.sendIncomingSms(body, event.getPostTime());
            if (accepted) {
                telemetry.notificationSent.incrementAndGet();
                telemetry.event(activeScan ? "补扫通知命中" : "通知命中");
            }
            if (!activeScan) session.requestInboxRead("notification");
        } else {
            telemetry.event("通知正文超长");
        }

        SharedPreferences rules = SmsAlertSettings.rules(this);
        if (!rules.getBoolean("enabled", false)) return;
        SmsAlertRules.Category[] categories = SmsAlertRules.Category.values();
        String[] fields = new String[categories.length];
        for (int i = 0; i < fields.length; i++) fields[i] = rules.getString(categories[i].id, "");
        SmsAlertRules.Category match = SmsAlertRules.match(body, fields);
        if (match != null) session.sendSmsAlert(match);
    }
}
