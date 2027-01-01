package com.rainfallstudio.remote;

import java.util.concurrent.atomic.AtomicInteger;

/** Content-free counters used to locate which Android SMS ingress failed. */
final class SmsTelemetry {
    final AtomicInteger broadcast = new AtomicInteger();
    final AtomicInteger broadcastInvalid = new AtomicInteger();
    final AtomicInteger inboxEvent = new AtomicInteger();
    final AtomicInteger inboxPoll = new AtomicInteger();
    final AtomicInteger inboxRows = new AtomicInteger();
    final AtomicInteger inboxFresh = new AtomicInteger();
    final AtomicInteger inboxMatched = new AtomicInteger();
    final AtomicInteger inboxWrongType = new AtomicInteger();
    final AtomicInteger inboxBlank = new AtomicInteger();
    final AtomicInteger inboxError = new AtomicInteger();
    final AtomicInteger notificationEvent = new AtomicInteger();
    final AtomicInteger notificationSms = new AtomicInteger();
    final AtomicInteger notificationIgnoredPackage = new AtomicInteger();
    final AtomicInteger notificationSummary = new AtomicInteger();
    final AtomicInteger notificationBlank = new AtomicInteger();
    final AtomicInteger notificationOld = new AtomicInteger();
    final AtomicInteger notificationSent = new AtomicInteger();
    final AtomicInteger notificationExtracted = new AtomicInteger();
    final AtomicInteger activeScan = new AtomicInteger();
    volatile String lastEvent = "无系统事件";

    void event(String value) {
        if (value != null && value.length() <= 100) lastEvent = value;
    }

    void reset() {
        broadcast.set(0);
        broadcastInvalid.set(0);
        inboxEvent.set(0);
        inboxPoll.set(0);
        inboxRows.set(0);
        inboxFresh.set(0);
        inboxMatched.set(0);
        inboxWrongType.set(0);
        inboxBlank.set(0);
        inboxError.set(0);
        notificationEvent.set(0);
        notificationSms.set(0);
        notificationIgnoredPackage.set(0);
        notificationSummary.set(0);
        notificationBlank.set(0);
        notificationOld.set(0);
        notificationSent.set(0);
        notificationExtracted.set(0);
        activeScan.set(0);
        lastEvent = "新会话";
    }

    String summary() {
        return "探针[广播" + broadcast.get()
                + "/事件" + inboxEvent.get()
                + "/读库" + inboxPoll.get()
                + "/候选" + inboxRows.get()
                + "/时间或ID新" + inboxFresh.get()
                + "/命中" + inboxMatched.get()
                + "/非收件箱类型" + inboxWrongType.get()
                + "/空库文" + inboxBlank.get()
                + "/查询错" + inboxError.get()
                + ";通知" + notificationEvent.get()
                + "/短信来源" + notificationSms.get()
                + "/忽略包" + notificationIgnoredPackage.get()
                + "/摘要" + notificationSummary.get()
                + "/空文" + notificationBlank.get()
                + "/旧通知" + notificationOld.get()
                + "/提取" + notificationExtracted.get()
                + "/发送" + notificationSent.get()
                + "/补扫" + activeScan.get()
                + ";最后:" + lastEvent + "]";
    }
}
