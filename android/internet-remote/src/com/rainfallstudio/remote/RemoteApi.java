package com.rainfallstudio.remote;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONObject;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

final class RemoteApi {
    private static final String ALIAS = "rainfall-internet-remote-device";
    final String server;
    final String credential;

    private RemoteApi(String server, String credential) {
        URI url = URI.create(server);
        if (!"https".equals(url.getScheme()) || url.getHost() == null || url.getRawUserInfo() != null
                || url.getRawQuery() != null || url.getRawFragment() != null || !url.getPath().isEmpty()
                || credential == null || !credential.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException();
        this.server = server;
        this.credential = credential;
    }

    static RemoteApi invitation(String value) {
        if (value == null || value.length() > 512) throw new IllegalArgumentException();
        Uri link = Uri.parse(value.trim());
        if (!"rainfall-remote".equals(link.getScheme()) || !"pair".equals(link.getAuthority())
                || !"".equals(link.getPath()) || link.getFragment() != null || link.getQueryParameterNames().size() != 2
                || link.getQueryParameters("server").size() != 1 || link.getQueryParameters("code").size() != 1) {
            throw new IllegalArgumentException();
        }
        return new RemoteApi(link.getQueryParameter("server"), link.getQueryParameter("code"));
    }

    private static SharedPreferences settings(Context app) {
        return app.getSharedPreferences("remote-device", Context.MODE_PRIVATE);
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey saved = (SecretKey) store.getKey(ALIAS, null);
        if (saved != null) return saved;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    void save(Context app, String token) throws Exception {
        new RemoteApi(server, token);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(server.getBytes(StandardCharsets.UTF_8));
        byte[] encrypted = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] record = Arrays.copyOf(iv, iv.length + encrypted.length);
        System.arraycopy(encrypted, 0, record, iv.length, encrypted.length);
        if (!settings(app).edit().putString("server", server).putString("record", Base64.encodeToString(record, Base64.NO_WRAP)).commit()) {
            throw new IOException("PAIRING_SAVE_FAILED");
        }
    }

    static RemoteApi saved(Context app) throws Exception {
        String server = settings(app).getString("server", "");
        String encoded = settings(app).getString("record", "");
        if (server.isEmpty() || encoded.isEmpty()) return null;
        byte[] record = Base64.decode(encoded, Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, record, 0, 12));
        cipher.updateAAD(server.getBytes(StandardCharsets.UTF_8));
        return new RemoteApi(server, new String(cipher.doFinal(record, 12, record.length - 12), StandardCharsets.UTF_8));
    }

    static void clear(Context app) { settings(app).edit().clear().apply(); }

    JSONObject post(String route, JSONObject body) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) URI.create(server + "/v1/remote/phone/" + route).toURL().openConnection();
        try {
            connection.setConnectTimeout(5_000);
            connection.setReadTimeout(5_000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + credential);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("User-Agent", "RainfallRemote/1.0");
            connection.setDoOutput(true);
            byte[] encoded = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(encoded.length);
            try (OutputStream output = connection.getOutputStream()) { output.write(encoded); }
            int status = connection.getResponseCode();
            if (status != 200) throw new ResponseError(status);
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (bytes.size() + count > 64_000) throw new IOException("RESPONSE_TOO_LARGE");
                    bytes.write(buffer, 0, count);
                }
                return new JSONObject(bytes.toString("UTF-8"));
            }
        } finally { connection.disconnect(); }
    }

    static final class ResponseError extends IOException {
        final int status;
        ResponseError(int status) { this.status = status; }
    }
}
