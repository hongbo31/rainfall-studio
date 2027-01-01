package com.rainfallstudio.remote;

import android.content.Context;
import android.provider.Settings;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** Stable per-app-signing hardware identity used to reuse the same workbench device number. */
final class DeviceIdentity {
    private DeviceIdentity() {}

    static String fingerprint(Context context) {
        try {
            String androidId = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.ANDROID_ID);
            if (androidId == null || androidId.trim().isEmpty() || "9774d56d682e549c".equals(androidId.trim())) {
                return "";
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] value = digest.digest(("rainfall-remote-device-v1:" + androidId.trim())
                    .getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(value.length * 2);
            for (byte item : value) hex.append(Character.forDigit((item >> 4) & 0x0f, 16));
            return hex.toString();
        } catch (Exception ignored) {
            return "";
        }
    }
}
