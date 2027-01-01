package com.rainfallstudio.remote;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;

/** Receives new SMS messages only while the user-approved live session can send them. */
public final class SmsReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        RemoteProjection session = RemoteProjection.current();
        SmsTelemetry telemetry = session == null ? null : session.smsTelemetry();
        if (telemetry != null) telemetry.broadcast.incrementAndGet();
        // Accept during the approved session even if the data channel is still recovering.
        // The session-owned queue retries on channel open and is destroyed with the session.
        if (session == null || !session.acceptsIncomingSms()) {
            if (telemetry != null) telemetry.event("广播忽略:无活动会话");
            return;
        }
        final SmsMessage[] parts;
        try { parts = Telephony.Sms.Intents.getMessagesFromIntent(intent); }
        catch (RuntimeException failure) {
            telemetry.broadcastInvalid.incrementAndGet();
            telemetry.event("广播解析异常");
            session.noteSmsIssue("系统短信广播解析失败");
            return;
        }
        if (parts == null || parts.length == 0) {
            telemetry.broadcastInvalid.incrementAndGet();
            telemetry.event("广播无分片");
            session.noteSmsIssue("系统短信广播没有可读取的分片");
            return;
        }
        StringBuilder text = new StringBuilder();
        long receivedAt = 0;
        for (SmsMessage part : parts) {
            if (part == null || part.getMessageBody() == null) {
                telemetry.broadcastInvalid.incrementAndGet();
                telemetry.event("广播分片不完整");
                session.noteSmsIssue("系统短信广播分片不完整");
                return;
            }
            receivedAt = Math.max(receivedAt, part.getTimestampMillis());
            text.append(part.getMessageBody());
        }
        telemetry.event("广播收到正文");
        session.sendIncomingSms(text.toString(), receivedAt);
        // The provider can commit slightly after SMS_DELIVER. Trigger one watermark read;
        // dedupe by body/time prevents a duplicate from the broadcast copy.
        session.requestInboxRead("broadcast");
    }
}
