package com.rainfallstudio.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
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
    private static final int BACKGROUND = 0xff15131e;
    private static final int SURFACE = 0xff211d2d;
    private static final int FIELD = 0xff191625;
    private static final int BORDER = 0xff443a55;
    private static final int TEXT = 0xfff7efff;
    private static final int MUTED = 0xffc6b9d6;
    private static final int LAVENDER = 0xffd3adfd;
    private static final int ON_LAVENDER = 0xff28183a;
    private static final int GREEN = 0xffabdcc5;
    private static final int AMBER = 0xfff4c789;
    private static final int PINK = 0xfff7bacb;

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout form;
    private LinearLayout settings;
    private EditText link;
    private EditText name;
    private TextView badge;
    private TextView heading;
    private TextView status;
    private Button primary;
    private Button enableTouch;
    private Button decline;
    private Button shareSms;
    private Button settingsToggle;
    private Button remove;
    private RemoteApi registration;
    private JSONObject pending;
    private JSONObject approvalOffer;
    private boolean approvalAllowedControl;
    private long startingUntil;
    private boolean wasSharing;
    private boolean hasContact;
    private boolean pollInFlight;
    private boolean visible;
    private boolean busy;
    private boolean dead;
    private boolean settingsOpen;
    private String notice;
    private String connectionIssue;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(BACKGROUND);
        getWindow().setNavigationBarColor(BACKGROUND);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(BACKGROUND);
        final int screenPadding = dp(20);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            scroll.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                int keyboard = insets.getInsets(WindowInsets.Type.ime()).bottom;
                view.setPadding(bars.left + screenPadding, bars.top + dp(32), bars.right + screenPadding,
                        Math.max(bars.bottom, keyboard) + dp(24));
                return insets;
            });
        } else {
            scroll.setPadding(screenPadding, dp(32), screenPadding, dp(24));
        }

        LinearLayout page = column();
        scroll.addView(page);
        setContentView(scroll);
        TextView brand = label("Rainfall", 17, LAVENDER, true);
        brand.setLetterSpacing(.08f);
        add(page, brand, 0);
        add(page, label("远控", 36, TEXT, true), 4);

        LinearLayout card = column();
        card.setPadding(dp(20), dp(20), dp(20), dp(20));
        card.setBackground(shape(SURFACE, 24, BORDER));
        add(page, card, 24);
        badge = label("", 13, LAVENDER, true);
        badge.setPadding(dp(10), dp(4), dp(10), dp(4));
        LinearLayout.LayoutParams badgeSize = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        card.addView(badge, badgeSize);
        heading = label("", 24, TEXT, true);
        add(card, heading, 12);
        status = label("", 15, MUTED, false);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setLineSpacing(dp(3), 1.05f);
        add(card, status, 7);

        form = column();
        add(card, form, 4);
        link = field("粘贴工作坊配对链接");
        link.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        link.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(512)});
        link.setSaveEnabled(false);
        add(form, link, 12);
        name = field("手机名称");
        name.setText(Build.MODEL);
        name.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(48)});
        add(form, name, 8);

        primary = button(card, "配对手机", true, this::primaryAction);
        enableTouch = button(card, "开启触控权限", false, this::openAccessibilitySettings);
        decline = button(card, "拒绝连接", false, () -> stopPending("SCREEN_SHARE_DENIED", "已拒绝这次连接。"));
        shareSms = button(card, "导入短信正文", false,
                () -> startActivity(new Intent(this, SmsShareActivity.class)));

        settingsToggle = button(page, "设置", false, () -> {
            settingsOpen = !settingsOpen;
            render();
        });
        settings = column();
        settings.setPadding(dp(12), 0, dp(12), 0);
        add(page, settings, 0);
        button(settings, "短信提醒规则", false, () -> startActivity(new Intent(this, SmsAlertSettings.class)));
        button(settings, "触控权限", false, this::openAccessibilitySettings);
        if (Build.VERSION.SDK_INT >= 33) button(settings, "通知设置", false, () -> {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            openSystemSettings(intent);
        });
        remove = button(settings, "解除配对", false, this::confirmUnpair);

        try { registration = RemoteApi.saved(this); }
        catch (Exception error) {
            RemoteApi.clear(this);
            notice = "配对信息已失效，请在工作坊生成新链接。";
        }
        if (saved != null) {
            String storedOffer = saved.getString("approvalOffer");
            if (storedOffer != null && registration != null) {
                try { approvalOffer = new JSONObject(storedOffer); }
                catch (org.json.JSONException ignored) { /* A new poll will recover the active request. */ }
            }
            approvalAllowedControl = saved.getBoolean("approvalAllowedControl");
        }
        receive(getIntent());
        render();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        if (approvalOffer != null) {
            state.putString("approvalOffer", approvalOffer.toString());
            state.putBoolean("approvalAllowedControl", approvalAllowedControl);
        }
        super.onSaveInstanceState(state);
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); receive(intent); }

    private void receive(Intent intent) {
        if (registration == null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getDataString() != null) {
            String value = intent.getDataString();
            if (value.length() <= 512) link.setText(value);
        }
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private LinearLayout column() {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    private void add(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        size.topMargin = dp(top);
        parent.addView(child, size);
    }

    private GradientDrawable shape(int color, int corner, int stroke) {
        GradientDrawable result = new GradientDrawable();
        result.setColor(color);
        result.setCornerRadius(dp(corner));
        if (stroke != Color.TRANSPARENT) result.setStroke(dp(1), stroke);
        return result;
    }

    private TextView label(String text, int size, int color, boolean strong) {
        TextView value = new TextView(this);
        value.setText(text);
        value.setTextSize(size);
        value.setTextColor(color);
        if (strong) value.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return value;
    }

    private EditText field(String hint) {
        EditText value = new EditText(this);
        value.setSingleLine();
        value.setHint(hint);
        value.setTextSize(16);
        value.setTextColor(TEXT);
        value.setHintTextColor(MUTED);
        value.setMinHeight(dp(52));
        value.setPadding(dp(14), dp(8), dp(14), dp(8));
        value.setBackground(shape(FIELD, 12, BORDER));
        value.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        return value;
    }

    private Button button(LinearLayout container, String label, boolean strong, Runnable action) {
        Button value = new Button(this);
        value.setText(label);
        value.setTextSize(16);
        value.setAllCaps(false);
        value.setMinHeight(dp(52));
        value.setPadding(dp(12), dp(8), dp(12), dp(8));
        value.setTextColor(strong ? ON_LAVENDER : TEXT);
        value.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        value.setBackground(new RippleDrawable(ColorStateList.valueOf(0x28ffffff),
                shape(strong ? LAVENDER : SURFACE, 14, strong ? Color.TRANSPARENT : BORDER), null));
        value.setFilterTouchesWhenObscured(true);
        value.setOnClickListener(view -> action.run());
        add(container, value, strong ? 17 : 9);
        return value;
    }

    private void show(View view, boolean show) { view.setVisibility(show ? View.VISIBLE : View.GONE); }

    private void openAccessibilitySettings() { openSystemSettings(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); }

    private void openSystemSettings(Intent intent) {
        try { startActivity(intent); }
        catch (RuntimeException error) { notice = "无法打开系统设置，请从手机设置进入。"; render(); }
    }

    private void primaryAction() {
        if (RemoteProjection.isRunning()) {
            notice = "已结束屏幕共享。";
            stopService(new Intent(this, RemoteProjection.class));
        } else if (registration == null) pair();
        else if (pending != null) approve();
        else main.post(poll);
    }

    private void updateProjectionState(boolean sharing, String projectionStatus) {
        if (sharing) {
            startingUntil = 0;
            wasSharing = true;
        } else if (wasSharing || startingUntil != 0 && SystemClock.elapsedRealtime() >= startingUntil) {
            notice = projectionStatus.isEmpty() ? (wasSharing ? "已结束屏幕共享。" : "启动屏幕共享失败。请从工作坊重新发起连接。") : projectionStatus;
            wasSharing = false;
            startingUntil = 0;
        }
    }

    private void render() {
        if (dead) return;
        boolean sharing = RemoteProjection.isRunning();
        String projectionStatus = RemoteProjection.lastStatus();
        updateProjectionState(sharing, projectionStatus);
        boolean enrolling = registration == null;
        boolean requesting = !sharing && pending != null && approvalOffer == null && startingUntil == 0;
        boolean canControl = RemoteGestures.available();
        boolean starting = startingUntil != 0;
        boolean connected = sharing && RemoteProjection.isConnected();

        String badgeText;
        String title;
        String message;
        String action = "刷新连接";
        int tone = LAVENDER;
        if (connected) {
            badgeText = "已连接";
            tone = GREEN;
            title = "正在共享屏幕";
            message = RemoteProjection.allowsControl() && canControl ? "工作坊可点按和滑动。" : "工作坊可以查看画面。";
            action = "结束共享";
        } else if (sharing || starting) {
            badgeText = "连接中";
            title = "正在建立共享";
            message = projectionStatus.isEmpty() || starting ? "请稍候，正在连接工作坊。" : projectionStatus;
            action = "结束共享";
        } else if (approvalOffer != null) {
            badgeText = "等待授权";
            tone = AMBER;
            title = "确认屏幕共享";
            message = "请完成手机系统弹窗中的确认。";
        } else if (requesting) {
            badgeText = "待确认";
            tone = AMBER;
            title = "工作坊请求连接";
            message = canControl ? "允许后，工作坊可查看画面、点按和滑动。" : "可以直接共享画面。需要点按和滑动时，先开启触控权限。";
            action = canControl ? "共享并允许操作" : "仅共享屏幕";
        } else if (enrolling) {
            badgeText = "待配对";
            title = "连接到工作坊";
            message = "使用工作坊生成的配对链接。";
            action = "配对手机";
        } else if (connectionIssue != null) {
            badgeText = "连接异常";
            tone = PINK;
            title = "暂未连上工作坊";
            message = connectionIssue;
        } else {
            badgeText = hasContact ? "在线" : "连接中";
            tone = hasContact ? GREEN : LAVENDER;
            title = hasContact ? "等待连接" : "正在连接工作坊";
            message = hasContact ? "在工作坊的「远控」页面选择此手机并连接。" : "请稍候，手机正在连接远控服务。";
        }

        badge.setText(badgeText);
        badge.setTextColor(tone);
        badge.setBackground(shape(0x24ffffff, 15, Color.TRANSPARENT));
        heading.setText(title);
        boolean showNotice = notice != null && !sharing && !starting && approvalOffer == null && !requesting;
        status.setText(showNotice ? notice : message);
        primary.setText(action);
        boolean showPrimary = enrolling || requesting || sharing || connectionIssue != null && !starting && approvalOffer == null;
        show(primary, showPrimary);
        boolean primaryEnabled = !busy && (enrolling || sharing || !pollInFlight || requesting);
        primary.setEnabled(primaryEnabled);
        primary.setAlpha(primaryEnabled ? 1 : .6f);
        show(form, enrolling);
        show(enableTouch, requesting && !canControl);
        show(decline, requesting);
        show(shareSms, connected);
        boolean showSettings = !enrolling && !requesting && !sharing && !starting && approvalOffer == null;
        settingsToggle.setText(settingsOpen ? "收起设置" : "设置");
        show(settingsToggle, showSettings);
        show(settings, showSettings && settingsOpen);
        remove.setEnabled(!busy);
    }

    private final Runnable poll = new Runnable() {
        @Override public void run() {
            if (!visible || dead) return;
            main.removeCallbacks(this);
            render();
            RemoteApi registered = registration;
            if (registered != null && !busy && approvalOffer == null && startingUntil == 0 && !RemoteProjection.isRunning() && !pollInFlight) {
                pollInFlight = true;
                network.execute(() -> {
                    try {
                        JSONObject session = registered.post("poll", new JSONObject()).optJSONObject("session");
                        schedule(() -> {
                            pollInFlight = false;
                            if (registered != registration || busy || approvalOffer != null || startingUntil != 0 || RemoteProjection.isRunning()) return;
                            hasContact = true;
                            connectionIssue = null;
                            JSONObject offer = session != null && !session.optBoolean("active") ? session : null;
                            if (offer != null && (pending == null || !offer.optString("id").equals(pending.optString("id")))) notice = null;
                            pending = offer;
                        });
                    } catch (Exception error) {
                        schedule(() -> {
                            pollInFlight = false;
                            if (registered != registration || busy || approvalOffer != null || startingUntil != 0 || RemoteProjection.isRunning()) return;
                            pending = null;
                            notice = null;
                            connectionIssue = error instanceof RemoteApi.ResponseError && ((RemoteApi.ResponseError) error).status == 401
                                    ? "配对已失效，请在设置中解除配对后重新连接。" : "请检查手机网络，再点「刷新连接」。";
                        });
                    }
                });
            }
            main.postDelayed(this, 1_500);
        }
    };

    private void schedule(Runnable action) {
        main.post(() -> {
            if (dead) return;
            action.run();
            render();
            main.removeCallbacks(poll);
            if (visible) main.postDelayed(poll, 1_500);
        });
    }

    @Override protected void onStart() { super.onStart(); visible = true; main.post(poll); }
    @Override protected void onStop() { visible = false; main.removeCallbacks(poll); super.onStop(); }
    @Override protected void onDestroy() { dead = true; network.shutdown(); super.onDestroy(); }

    private void pair() {
        if (busy) return;
        RemoteApi invite;
        try { invite = RemoteApi.invitation(link.getText().toString()); }
        catch (RuntimeException error) { notice = "请粘贴完整的工作坊配对链接。"; render(); return; }
        String label = name.getText().toString().trim();
        if (label.isEmpty()) { notice = "请填写手机名称。"; render(); return; }
        busy = true;
        notice = "正在配对…";
        render();
        Context app = getApplicationContext();
        network.execute(() -> {
            try {
                JSONObject result = invite.post("pair", new JSONObject().put("name", label));
                invite.save(app, result.getString("key"));
                RemoteApi saved = RemoteApi.saved(app);
                schedule(() -> { registration = saved; busy = false; link.setText(""); notice = null; });
            } catch (Exception error) {
                schedule(() -> { busy = false; notice = "配对失败，请检查网络或重新获取配对链接。"; });
            }
        });
    }

    private void confirmUnpair() {
        new android.app.AlertDialog.Builder(this).setTitle("解除配对？")
                .setMessage("之后需要在工作坊重新生成配对链接。")
                .setNegativeButton("取消", null).setPositiveButton("解除配对", (dialog, which) -> unpair()).show();
    }

    private void unpair() {
        RemoteApi registered = registration;
        if (registered == null || busy) return;
        busy = true;
        notice = "正在解除配对…";
        render();
        network.execute(() -> {
            try {
                registered.post("unpair", new JSONObject());
                clearPairing();
            } catch (RemoteApi.ResponseError error) {
                if (error.status == 401) clearPairing();
                else schedule(() -> { busy = false; notice = "解除配对失败，请重试。"; });
            } catch (Exception error) {
                schedule(() -> { busy = false; notice = "解除配对失败，请检查网络后重试。"; });
            }
        });
    }

    private void clearPairing() {
        RemoteApi.clear(this);
        schedule(() -> {
            registration = null;
            pending = null;
            busy = false;
            hasContact = false;
            settingsOpen = false;
            connectionIssue = null;
            notice = "已解除配对。";
        });
    }

    private void approve() {
        if (pending == null || approvalOffer != null) return;
        approvalOffer = pending;
        approvalAllowedControl = RemoteGestures.available();
        render();
        try {
            MediaProjectionManager projection = getSystemService(MediaProjectionManager.class);
            Intent capture = Build.VERSION.SDK_INT >= 34
                    ? projection.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
                    : projection.createScreenCaptureIntent();
            startActivityForResult(capture, SHARE_SCREEN);
        } catch (RuntimeException error) {
            approvalOffer = null;
            stopPending("PHONE_START_FAILED", "无法打开系统屏幕共享，请从工作坊重新发起连接。");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != SHARE_SCREEN || approvalOffer == null || registration == null) return;
        pending = approvalOffer;
        approvalOffer = null;
        if (result != RESULT_OK || data == null) {
            stopPending("SCREEN_SHARE_DENIED", "本次屏幕共享未授权。需要时可从工作坊重新连接。");
            return;
        }
        Intent service = new Intent(this, RemoteProjection.class).putExtra("capture", data)
                .putExtra("offer", pending.toString()).putExtra("allowControl", approvalAllowedControl && RemoteGestures.available());
        try {
            startForegroundService(service);
            pending = null;
            startingUntil = SystemClock.elapsedRealtime() + 5_000;
            render();
        } catch (RuntimeException error) {
            stopPending("PHONE_START_FAILED", "无法启动屏幕共享，请从工作坊重新连接。");
        }
    }

    private void stopPending(String failure, String message) {
        RemoteApi registered = registration;
        JSONObject session = pending;
        pending = null;
        if (registered == null || session == null) return;
        busy = true;
        notice = message;
        render();
        network.execute(() -> {
            String id = session.optString("id");
            try {
                registered.post("progress", new JSONObject().put("id", id).put("stage", "failed").put("failure", failure));
            } catch (RemoteApi.ResponseError error) {
                if (error.status == 404) {
                    try { registered.post("stop", new JSONObject().put("id", id)); }
                    catch (Exception ignored) { /* The request also expires remotely. */ }
                }
            } catch (Exception ignored) { /* The request also expires remotely. */ }
            schedule(() -> busy = false);
        });
    }
}
