package com.rainfallstudio.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class RemoteActivity extends Activity {
    private static final int SHARE_SCREEN = 10;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout content;
    private EditText link;
    private EditText name;
    private TextView status;
    private Button accept;
    private Button decline;
    private Button stop;
    private Button shareSms;
    private Button remove;
    private Button pair;
    private RemoteApi registration;
    private JSONObject pending;
    private String approving;
    private boolean visible;
    private boolean busy;
    private boolean dead;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        ScrollView scroll = new ScrollView(this);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int inset = (int) (28 * getResources().getDisplayMetrics().density);
        content.setPadding(inset, inset * 2, inset, inset * 2);
        scroll.addView(content);
        setContentView(scroll);
        TextView heading = new TextView(this);
        heading.setText("Rainfall 远控");
        heading.setTextSize(27);
        content.addView(heading);
        status = new TextView(this);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(status);
        link = new EditText(this);
        link.setSingleLine(true);
        link.setHint("粘贴工作坊配对链接");
        link.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        link.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        content.addView(link);
        name = new EditText(this);
        name.setSingleLine(true);
        name.setHint("手机名称");
        name.setText(Build.MODEL);
        name.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(48)});
        content.addView(name);
        pair = button("配对", () -> pair());
        button("开启远控无障碍权限", () -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        button("短信提醒规则", () -> startActivity(new Intent(this, SmsAlertSettings.class)));
        accept = button("允许共享并操作", this::approve);
        decline = button("拒绝连接", () -> stopPending());
        stop = button("结束当前会话", () -> stopService(new Intent(this, RemoteProjection.class)));
        shareSms = button("导入短信正文", () -> startActivity(new Intent(this, SmsShareActivity.class)));
        remove = button("解除配对", this::unpair);
        try { registration = RemoteApi.saved(this); }
        catch (Exception error) { RemoteApi.clear(this); }
        receive(getIntent());
        render(registration == null ? "等待配对" : "正在连接远控服务");
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); receive(intent); }

    private void receive(Intent intent) {
        if (registration == null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getDataString() != null) {
            String value = intent.getDataString();
            if (value.length() <= 512) link.setText(value);
        }
    }

    private Button button(String label, Runnable action) {
        Button value = new Button(this);
        value.setText(label);
        value.setOnClickListener(view -> action.run());
        content.addView(value);
        return value;
    }

    private void render(String message) {
        if (dead) return;
        boolean sharing = RemoteProjection.isRunning();
        status.setText(sharing ? "正在共享屏幕" : pending == null ? message : "工作坊请求查看屏幕并执行点按、滑动");
        link.setVisibility(registration == null ? View.VISIBLE : View.GONE);
        name.setVisibility(registration == null ? View.VISIBLE : View.GONE);
        pair.setVisibility(registration == null ? View.VISIBLE : View.GONE);
        pair.setEnabled(!busy);
        accept.setVisibility(!sharing && pending != null ? View.VISIBLE : View.GONE);
        accept.setEnabled(!busy && approving == null);
        decline.setVisibility(!sharing && pending != null ? View.VISIBLE : View.GONE);
        decline.setEnabled(approving == null && !busy);
        stop.setVisibility(sharing ? View.VISIBLE : View.GONE);
        shareSms.setVisibility(sharing ? View.VISIBLE : View.GONE);
        remove.setVisibility(!sharing && registration != null ? View.VISIBLE : View.GONE);
        remove.setEnabled(!busy && approving == null);
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (!visible || dead) return;
            RemoteApi registered = registration;
            if (registered == null || busy || approving != null || RemoteProjection.isRunning()) {
                render(registered == null ? status.getText().toString() : "在线");
                main.postDelayed(this, 1_500);
                return;
            }
            network.execute(() -> {
                try {
                    JSONObject session = registered.post("poll", new JSONObject()).optJSONObject("session");
                    schedule(() -> {
                        if (registered != registration || approving != null || RemoteProjection.isRunning()) return;
                        pending = session != null && !session.optBoolean("active") ? session : null;
                        render("在线 · 等待工作坊连接");
                    });
                } catch (Exception error) {
                    schedule(() -> {
                        if (registered != registration) return;
                        pending = null;
                        render("未连上公网服务，请检查网络和配对状态");
                    });
                }
            });
        }
    };

    private void schedule(Runnable action) {
        main.post(() -> {
            if (dead) return;
            action.run();
            main.removeCallbacks(poll);
            if (visible) main.postDelayed(poll, 1_500);
        });
    }

    @Override protected void onStart() { super.onStart(); visible = true; main.post(poll); }
    @Override protected void onStop() { visible = false; main.removeCallbacks(poll); super.onStop(); }
    @Override protected void onDestroy() { dead = true; network.shutdown(); super.onDestroy(); }

    private void pair() {
        RemoteApi invite;
        try { invite = RemoteApi.invitation(link.getText().toString()); }
        catch (RuntimeException error) { render("请粘贴完整的工作坊配对链接"); return; }
        String label = name.getText().toString().trim();
        if (label.isEmpty()) { render("请填写手机名称"); return; }
        busy = true;
        render("正在配对 · " + invite.server);
        Context app = getApplicationContext();
        network.execute(() -> {
            try {
                JSONObject result = invite.post("pair", new JSONObject().put("name", label));
                invite.save(app, result.getString("key"));
                RemoteApi saved = RemoteApi.saved(app);
                schedule(() -> { registration = saved; busy = false; link.setText(""); render("已配对"); });
            } catch (Exception error) {
                schedule(() -> { busy = false; render("配对失败，请检查网络并在工作坊生成新链接"); });
            }
        });
    }

    private void unpair() {
        RemoteApi registered = registration;
        if (registered == null) return;
        busy = true;
        render("正在解除配对");
        network.execute(() -> {
            try {
                registered.post("unpair", new JSONObject());
                clearPairing();
            } catch (RemoteApi.ResponseError error) {
                if (error.status == 401) clearPairing();
                else schedule(() -> { busy = false; render("解除配对失败，请重试"); });
            } catch (Exception error) {
                schedule(() -> { busy = false; render("解除配对失败，请检查网络后重试"); });
            }
        });
    }

    private void clearPairing() {
        RemoteApi.clear(this);
        schedule(() -> { registration = null; pending = null; busy = false; render("已解除配对"); });
    }

    private void approve() {
        if (pending == null || approving != null) return;
        if (!RemoteGestures.available()) {
            status.setText("请先开启 Rainfall 远控操作的系统无障碍权限");
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 11);
            return;
        }
        MediaProjectionManager projection = getSystemService(MediaProjectionManager.class);
        Intent capture = Build.VERSION.SDK_INT >= 34
                ? projection.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                : projection.createScreenCaptureIntent();
        approving = pending.optString("id");
        render("等待屏幕共享授权");
        startActivityForResult(capture, SHARE_SCREEN);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != SHARE_SCREEN || pending == null || !pending.optString("id").equals(approving)) return;
        approving = null;
        if (result != RESULT_OK || data == null || !RemoteGestures.available()) { stopPending(); return; }
        Intent service = new Intent(this, RemoteProjection.class).putExtra("capture", data).putExtra("offer", pending.toString());
        startForegroundService(service);
        pending = null;
        render("正在共享屏幕");
    }

    private void stopPending() {
        RemoteApi registered = registration;
        JSONObject session = pending;
        pending = null;
        if (registered == null || session == null) return;
        busy = true;
        render("正在结束请求");
        network.execute(() -> {
            try { registered.post("stop", new JSONObject().put("id", session.getString("id"))); }
            catch (Exception ignored) { /* Expired and disconnected requests are also removed by the service. */ }
            schedule(() -> { busy = false; render("请求已结束"); });
        });
    }
}
