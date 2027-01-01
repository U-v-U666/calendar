package com.calender.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import okhttp3.Credentials;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/** Credentials never enter WebView reads. Only the fixed HTTPS WebDAV endpoint is allowed. */
@CapacitorPlugin(name = "CalenderSync")
public class CalenderSyncPlugin extends Plugin {
    private static final String KEY = "calender-webdav-credentials";
    private static final int MAX_BYTES = 8 * 1024 * 1024;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final OkHttpClient client = new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).callTimeout(25, TimeUnit.SECONDS).build();
    private SharedPreferences preferences() { return getContext().getSharedPreferences("calender-sync", Context.MODE_PRIVATE); }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (!store.containsAlias(KEY)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY, null);
    }
    private String encrypt(String password) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key());
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(password.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
    }
    private String decrypt(String value) throws Exception {
        String[] parts = value.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }
    private JSObject state() {
        SharedPreferences prefs = preferences();
        return new JSObject().put("enabled", prefs.getBoolean("enabled", false)).put("username", prefs.getString("username", ""))
            .put("folder", prefs.getString("folder", "CalenderSync")).put("hasPassword", prefs.contains("password"));
    }
    @PluginMethod public void getConfig(PluginCall call) { call.resolve(state()); }
    @PluginMethod public synchronized void saveConfig(PluginCall call) {
        try {
            String username = call.getString("username", "").trim();
            String folder = call.getString("folder", "CalenderSync");
            String password = call.getString("password", "");
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            if (username.length() > 200 || username.matches("(?s).*[\\r\\n:].*") || folder.length() > 160 || folder.isEmpty()) throw new IllegalArgumentException();
            for (String part : folder.split("/", -1)) if (part.isEmpty() || part.equals(".") || part.equals("..") || part.matches("(?s).*[\\\\<>:\"|?*%\\x00-\\x1f].*")) throw new IllegalArgumentException();
            if (password.length() > 1000 || password.contains("\r") || password.contains("\n")) throw new IllegalArgumentException();
            SharedPreferences prefs = preferences();
            String encrypted = password.isEmpty() && username.equals(prefs.getString("username", "")) ? prefs.getString("password", "") : password.isEmpty() ? "" : encrypt(password);
            if (enabled && (username.isEmpty() || encrypted.isEmpty())) throw new IllegalArgumentException();
            SharedPreferences.Editor edit = prefs.edit().putString("username", username).putString("folder", folder).putBoolean("enabled", enabled);
            if (encrypted.isEmpty()) edit.remove("password"); else edit.putString("password", encrypted);
            if (!edit.commit()) throw new IllegalStateException();
            call.resolve(state());
        } catch (Exception error) { call.reject("无法保存同步配置，请检查账号、目录及系统安全存储。"); }
    }
    static String checkedPath(String path) throws Exception {
        if (path == null || path.startsWith("/") || path.contains("\\") || path.contains("?") || path.contains("#") || path.contains(":") || path.contains("\r") || path.contains("\n")) throw new IllegalArgumentException();
        for (String part : path.split("/")) {
            String decoded = java.net.URLDecoder.decode(part, "UTF-8");
            if (decoded.equals(".") || decoded.equals("..") || decoded.contains("/") || decoded.contains("\\") || decoded.contains("%")) throw new IllegalArgumentException();
        }
        return path;
    }
    @PluginMethod public void request(PluginCall call) {
        executor.execute(() -> {
            try {
                String method = call.getString("method", "");
                if (!method.matches("GET|PUT|PROPFIND|MKCOL")) throw new IllegalArgumentException();
                String path = checkedPath(call.getString("path"));
                SharedPreferences prefs = preferences();
                if (!prefs.getBoolean("enabled", false)) throw new IllegalStateException();
                String body = call.getString("body");
                if (body != null && body.getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) throw new IllegalArgumentException();
                Request.Builder builder = new Request.Builder().url("https://dav.jianguoyun.com/dav/" + path);
                JSObject headers = call.getObject("headers", new JSObject());
                for (Iterator<String> it = headers.keys(); it.hasNext();) {
                    String name = it.next();
                    if (!name.matches("(?i)Depth|Content-Type|If-Match|If-None-Match")) throw new IllegalArgumentException();
                    builder.header(name, headers.getString(name));
                }
                builder.header("Authorization", Credentials.basic(prefs.getString("username", ""), decrypt(prefs.getString("password", "")), StandardCharsets.UTF_8));
                RequestBody requestBody = body == null ? (method.equals("PUT") ? RequestBody.create("", MediaType.parse("application/json")) : null)
                    : RequestBody.create(body, MediaType.parse(headers.optString("Content-Type", "application/json; charset=utf-8")));
                builder.method(method, requestBody);
                try (Response response = client.newCall(builder.build()).execute()) {
                    ByteArrayOutputStream output = new ByteArrayOutputStream();
                    if (response.body() != null) try (InputStream stream = response.body().byteStream()) {
                        byte[] buffer = new byte[8192]; int count;
                        while ((count = stream.read(buffer)) != -1) { if (output.size() + count > MAX_BYTES) throw new IllegalArgumentException(); output.write(buffer, 0, count); }
                    }
                    call.resolve(new JSObject().put("status", response.code()).put("body", new String(output.toByteArray(), StandardCharsets.UTF_8))
                        .put("headers", new JSObject().put("etag", response.header("ETag", ""))));
                }
            } catch (Exception error) { call.reject("无法连接坚果云，请检查网络、第三方应用密码或重新保存配置。"); }
        });
    }
    @Override protected void handleOnDestroy() { executor.shutdownNow(); client.dispatcher().cancelAll(); }
}
