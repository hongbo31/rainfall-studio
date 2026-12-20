package com.rainfallstudio.remote;

import android.app.Notification;
import android.content.SharedPreferences;
import android.provider.Telephony;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

public final class SmsAlertListener extends NotificationListenerService {
    static boolean connected;

    @Override public void onListenerConnected() { connected = true; }
    @Override public void onListenerDisconnected() { connected = false; }

    @Override public void onNotificationPosted(StatusBarNotification event) {
        RemoteProjection session = RemoteProjection.current();
        if (session == null || event == null || !session.canSendSms()) return;
        SharedPreferences rules = SmsAlertSettings.rules(this);
        if (!rules.getBoolean("enabled", false) || !event.getPackageName().equals(Telephony.Sms.getDefaultSmsPackage(this))) return;
        Notification notification = event.getNotification();
        if (notification.extras == null || !Notification.CATEGORY_MESSAGE.equals(notification.category) ||
                (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        CharSequence preview = notification.extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (preview == null) preview = notification.extras.getCharSequence(Notification.EXTRA_TEXT);
        if (preview == null || preview.length() > SmsBody.MAX_LENGTH) return;
        SmsAlertRules.Category[] categories = SmsAlertRules.Category.values();
        String[] fields = new String[categories.length];
        for (int i = 0; i < fields.length; i++) fields[i] = rules.getString(categories[i].id, "");
        SmsAlertRules.Category match = SmsAlertRules.match(preview.toString(), fields);
        if (match != null) session.sendSmsAlert(match);
    }
}
