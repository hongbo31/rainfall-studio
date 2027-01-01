package com.rainfallstudio.remote;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Downloads and verifies the public APK, then hands it to the system package installer. */
final class UpdateManager {
    private static final int MAX_APK_BYTES = 200 * 1024 * 1024;
    private static final String STATE_PREFS = "update-state";
    private static final String KEY_EXPECTED_CODE = "expectedCode";
    private static final String KEY_EXPECTED_NAME = "expectedName";
    private static final String KEY_APK_PATH = "apkPath";
    private static final String KEY_SHA256 = "sha256";
    private static final String KEY_SIZE = "size";
    private static final String KEY_STATUS = "status";

    static final String STATUS_DOWNLOADED = "DOWNLOADED";
    static final String STATUS_COMMITTED = "COMMITTED";
    static final String STATUS_USER_ACTION = "USER_ACTION";
    static final String STATUS_SUCCESS = "SUCCESS";
    static final String STATUS_FAILED = "FAILED";
    static final String STATUS_DISMISSED = "DISMISSED";

    static final class Release {
        final long versionCode;
        final String versionName;
        final String sha256;
        final long size;

        Release(long versionCode, String versionName, String sha256, long size) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.sha256 = sha256;
            this.size = size;
        }
    }

    interface Progress {
        void onPercent(int percent);
    }

    private UpdateManager() {}

    static long currentVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception unavailable) {
            return 0;
        }
    }

    static Release fetchLatest(String server) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(server + "/Rainfall-Remote.latest.json").openConnection();
        try {
            connection.setConnectTimeout(8_000);
            connection.setReadTimeout(8_000);
            connection.setInstanceFollowRedirects(true);
            connection.setUseCaches(false);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Cache-Control", "no-cache, no-store");
            connection.setRequestProperty("Pragma", "no-cache");
            int status = connection.getResponseCode();
            if (status != 200) throw new IllegalStateException("UPDATE_MANIFEST_HTTP_" + status);
            String text = readFully(connection.getInputStream(), 64_000);
            JSONObject json = new JSONObject(text);
            long code = json.optLong("versionCode", 0);
            String name = json.optString("versionName", "");
            String hash = json.optString("sha256", "").toLowerCase();
            long size = json.optLong("size", 0);
            if (code <= 0 || name.isEmpty() || !hash.matches("[a-f0-9]{64}") || size <= 0 || size > MAX_APK_BYTES) {
                throw new IllegalArgumentException("UPDATE_MANIFEST_INVALID");
            }
            return new Release(code, name, hash, size);
        } finally {
            connection.disconnect();
        }
    }

    static File targetFile(Context context, Release release) {
        File directory = new File(context.getCacheDir(), "updates");
        if (!directory.exists()) directory.mkdirs();
        return new File(directory, "Rainfall-Remote-" + release.versionCode + ".apk");
    }

    private static SharedPreferences state(Context context) {
        return context.getSharedPreferences(STATE_PREFS, Context.MODE_PRIVATE);
    }

    static void markDownloaded(Context context, Release release, File apk) {
        state(context).edit()
                .putLong(KEY_EXPECTED_CODE, release.versionCode)
                .putString(KEY_EXPECTED_NAME, release.versionName)
                .putString(KEY_APK_PATH, apk.getAbsolutePath())
                .putString(KEY_SHA256, release.sha256)
                .putLong(KEY_SIZE, release.size)
                .putString(KEY_STATUS, STATUS_DOWNLOADED)
                .apply();
    }

    static void markStatus(Context context, String status) {
        SharedPreferences preferences = state(context);
        long expected = preferences.getLong(KEY_EXPECTED_CODE, 0);
        if (expected <= 0) return;
        preferences.edit().putString(KEY_STATUS, status).apply();
    }

    static long expectedCode(Context context) {
        return state(context).getLong(KEY_EXPECTED_CODE, 0);
    }

    static String expectedName(Context context) {
        return state(context).getString(KEY_EXPECTED_NAME, "");
    }

    static String updateStatus(Context context) {
        return state(context).getString(KEY_STATUS, "");
    }

    static File expectedApk(Context context) {
        String path = state(context).getString(KEY_APK_PATH, "");
        return path.isEmpty() ? null : new File(path);
    }

    static boolean isVerifiedApk(Context context, File apk) {
        SharedPreferences preferences = state(context);
        long size = preferences.getLong(KEY_SIZE, -1);
        String hash = preferences.getString(KEY_SHA256, "");
        if (apk == null || size <= 0 || !hash.matches("[a-f0-9]{64}")) return false;
        if (!apk.isFile() || apk.length() != size) return false;
        try {
            return hash.equals(sha256(apk));
        } catch (Exception unavailable) {
            return false;
        }
    }

    static void clearExpected(Context context) {
        state(context).edit().clear().apply();
    }

    static boolean isExpectedInstalled(Context context) {
        long expected = expectedCode(context);
        return expected > 0 && currentVersionCode(context) >= expected;
    }

    static void download(String server, Release release, File target, Progress progress) throws Exception {
        if (target.exists() && target.length() == release.size && sha256(target).equals(release.sha256)) {
            if (progress != null) progress.onPercent(100);
            return;
        }
        File temporary = new File(target.getParentFile(), target.getName() + ".part");
        HttpURLConnection connection = (HttpURLConnection) new URL(server + "/Rainfall-Remote.apk").openConnection();
        try {
            connection.setConnectTimeout(10_000);
            connection.setReadTimeout(30_000);
            connection.setInstanceFollowRedirects(true);
            connection.setUseCaches(false);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Cache-Control", "no-cache, no-store");
            connection.setRequestProperty("Pragma", "no-cache");
            int status = connection.getResponseCode();
            if (status != 200) throw new IllegalStateException("APK_HTTP_" + status);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = connection.getInputStream();
                 OutputStream output = new FileOutputStream(temporary, false)) {
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > MAX_APK_BYTES || total > release.size + 1024 * 1024) {
                        throw new IllegalStateException("APK_TOO_LARGE");
                    }
                    digest.update(buffer, 0, count);
                    output.write(buffer, 0, count);
                    if (progress != null && release.size > 0) {
                        int percent = (int) Math.min(99, total * 100 / release.size);
                        progress.onPercent(percent);
                    }
                }
                output.flush();
            }
            if (temporary.length() != release.size) throw new IllegalStateException("APK_SIZE_MISMATCH");
            String actual = hex(digest.digest());
            if (!actual.equals(release.sha256)) throw new IllegalStateException("APK_SHA256_MISMATCH");
            if (!temporary.renameTo(target)) {
                if (target.exists() && !target.delete()) throw new IllegalStateException("APK_REPLACE_FAILED");
                if (!temporary.renameTo(target)) throw new IllegalStateException("APK_RENAME_FAILED");
            }
            if (progress != null) progress.onPercent(100);
        } catch (Exception failure) {
            if (temporary.exists()) temporary.delete();
            throw failure;
        } finally {
            connection.disconnect();
        }
    }

    static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        return hex(digest.digest());
    }

    static boolean canRequestInstalls(Context context) {
        return Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls();
    }

    static Intent unknownSourcesIntent(Context context) {
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + context.getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return intent;
    }

    static void install(Context context, File apk) throws Exception {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params =
                new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setSize(apk.length());
        int sessionId = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(sessionId);
        try (FileInputStream input = new FileInputStream(apk);
             OutputStream output = session.openWrite("rainfall-update", 0, apk.length())) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            session.fsync(output);
        } catch (Exception failure) {
            session.abandon();
            markStatus(context, STATUS_FAILED);
            throw failure;
        }

        markStatus(context, STATUS_COMMITTED);
        Intent statusIntent = new Intent(context, PackageInstallReceiver.class);
        statusIntent.setPackage(context.getPackageName());
        int flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= android.app.PendingIntent.FLAG_IMMUTABLE;
        android.app.PendingIntent pending = android.app.PendingIntent.getBroadcast(
                context, sessionId, statusIntent, flags);
        session.commit(pending.getIntentSender());
        session.close();
    }

    private static String readFully(InputStream input, int maxBytes) throws Exception {
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (bytes.size() + count > maxBytes) throw new IllegalStateException("UPDATE_RESPONSE_TOO_LARGE");
            bytes.write(buffer, 0, count);
        }
        return bytes.toString("UTF-8");
    }

    private static String hex(byte[] bytes) {
        StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte item : bytes) value.append(String.format("%02x", item));
        return value.toString();
    }
}
