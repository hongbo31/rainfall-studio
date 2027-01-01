package com.rainfallstudio.remote;

import java.util.Locale;

final class SmsAlertRules {
    enum Category {
        PARCEL("parcel", "快递取件"), PROPERTY("property", "物业通知"), DEVICE("device", "设备告警"), OTHER("other", "其他提醒");

        final String id;
        final String label;
        Category(String id, String label) { this.id = id; this.label = label; }
    }

    private SmsAlertRules() {}

    static Category match(String body, String[] fields) {
        if (!SmsBody.alertEligible(body)) return null;
        String normalized = body.toLowerCase(Locale.ROOT);
        Category[] categories = Category.values();
        for (int index = 0; index < categories.length; index++) {
            for (String term : fields[index].split("[、，,\\r\\n]+")) {
                String keyword = term.trim().toLowerCase(Locale.ROOT);
                if (keyword.length() >= 2 && keyword.length() <= 64 && normalized.contains(keyword)) return categories[index];
            }
        }
        return null;
    }
}
