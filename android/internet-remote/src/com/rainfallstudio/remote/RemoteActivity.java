package com.rainfallstudio.remote;

import android.app.Activity;
import android.app.AlertDialog;
import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONObject;

import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class RemoteActivity extends Activity {
    private static final int SHARE_SCREEN = 10;
    private static final int RECEIVE_SMS = 12;
    private static final int BACKGROUND = 0xff061826;
    private static final int SURFACE = 0xd90c2638;
    private static final int FIELD = 0xcc103247;
    private static final int BORDER = 0x669be7ff;
    private static final int TEXT = 0xfff3fbff;
    private static final int MUTED = 0xffb9d3e2;
    private static final int LAVENDER = 0xff65e4f2;
    private static final int ON_LAVENDER = 0xff06202b;
    private static final int GREEN = 0xffa9e7c9;
    private static final int AMBER = 0xffffc46b;
    private static final int PINK = 0xffff9eb5;

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private LinearLayout form;
    private LinearLayout settings;
    private static final int SCAN_PAIR = 11;
    private EditText link;
    private EditText name;
    private TextView badge;
    private TextView heading;
    private TextView status;
    private Button primary;
    private Button enableTouch;
    private Button decline;
    private Button workspaceButton;
    private Button shareSms;
    private Button notificationSync;
    private Button settingsToggle;
    private Button autoConnectToggle;
    private Button remove;
    private RemoteApi registration;
    private JSONObject pending;
    private JSONObject approvalOffer;
    private boolean approvalAllowedControl;
    private boolean offeredControl;
    private boolean checkedTouchSettings;
    private long startingUntil;
    private boolean wasSharing;
    private boolean hasContact;
    private boolean pollInFlight;
    private boolean visible;
    private boolean busy;
    private boolean dead;
    private boolean settingsOpen;
    private static final long AUTO_UPDATE_MIN_INTERVAL_MS = 5 * 60_000L;
    private static final long AUTO_UPDATE_POLL_INTERVAL_MS = 15 * 60_000L;
    private boolean updateRunning;
    private long lastUpdateCheckAt;
    private boolean autoAcceptPaired = true;
    private final Runnable periodicUpdateCheck = new Runnable() {
        @Override public void run() {
            checkForUpdate(false);
            main.postDelayed(this, AUTO_UPDATE_POLL_INTERVAL_MS);
        }
    };
    private File pendingUpdateApk;
    private AlertDialog updateDialog;
    private AlertDialog installGateDialog;
    private String notice;
    private String connectionIssue;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setStatusBarColor(BACKGROUND);
        getWindow().setNavigationBarColor(BACKGROUND);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        applyOceanBackground(scroll);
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
        TextView brand = label("水母远控", 17, LAVENDER, true);
        brand.setLetterSpacing(.08f);
        add(page, brand, 0);
        add(page, label("移动控制台", 34, TEXT, true), 4);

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
        button(form, "扫码配对", true, () -> {
            if (!busy && registration == null) startActivityForResult(new Intent(this, PairScanner.class), SCAN_PAIR);
        });
        link = field("粘贴工作坊配对链接");
        link.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        link.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(512)});
        link.setSaveEnabled(false);
        add(form, link, 12);
        name = field("手机名称");
        name.setText(Build.MODEL);
        name.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(48)});
        add(form, name, 8);

        primary = button(card, "使用链接配对", false, this::primaryAction);
        enableTouch = button(card, "开启触控权限", false, this::openAccessibilitySettings);
        decline = button(card, "拒绝连接", false, () -> stopPending("SCREEN_SHARE_DENIED", "已拒绝这次连接。"));
        shareSms = button(card, "手动导入短信正文", false, () -> {
            if (smsPermissionGranted()) startActivity(new Intent(this, SmsShareActivity.class));
            else requestSmsPermissions();
        });

        notificationSync = button(card, "通知自动同步设置", false,
                () -> startActivity(new Intent(this, SmsAlertSettings.class)));

        workspaceButton = button(card, "流程工作区", false,
                () -> startActivity(new Intent(this, FlowWorkspace.class)));
        settingsToggle = button(page, "设置", false, () -> {
            settingsOpen = !settingsOpen;
            render();
        });
        settings = column();
        settings.setPadding(dp(12), 0, dp(12), 0);
        add(page, settings, 0);
        autoAcceptPaired = connectionPreferences().getBoolean("autoAcceptPaired", true);
        autoConnectToggle = button(settings, autoConnectLabel(), false, this::toggleAutoAcceptPaired);
        button(settings, "短信自动同步权限", false, () -> {
            if (smsPermissionGranted()) { notice = "已允许接收短信；连接期间新到短信正文（含验证码）会同步到当前工作坊，不限发件号码。"; render(); }
            else requestSmsPermissions();
        });
        button(settings, "锁屏后台保活", false, this::requestBackgroundKeepAlive);
        button(settings, "短信提醒规则", false, () -> startActivity(new Intent(this, SmsAlertSettings.class)));
        button(settings, "检查应用更新", false, () -> checkForUpdate(true));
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
            checkedTouchSettings = saved.getBoolean("checkedTouchSettings");
            approvalAllowedControl = saved.getBoolean("approvalAllowedControl");
        }
        receive(getIntent());
        main.postDelayed(() -> checkForUpdate(false), 1_200);
        render();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("checkedTouchSettings", checkedTouchSettings);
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

    private void applyOceanBackground(ScrollView scroll) {
        try {
            int backgroundId = getResources().getIdentifier("ocean_bg", "drawable", getPackageName());
            if (backgroundId == 0) throw new IllegalStateException("ocean_bg missing");
            BitmapDrawable image = new BitmapDrawable(getResources(), BitmapFactory.decodeResource(getResources(), backgroundId));
            image.setGravity(Gravity.FILL);
            GradientDrawable veil = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                    new int[]{0xd904101a, 0x73071b29, 0xe604111b});
            scroll.setBackground(new LayerDrawable(new Drawable[]{image, veil}));
        } catch (RuntimeException unavailable) {
            scroll.setBackgroundColor(BACKGROUND);
        }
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
        GradientDrawable surface = strong
                ? new GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                        new int[]{0xff8df3f5, 0xff45bdd9})
                : shape(SURFACE, 14, BORDER);
        surface.setCornerRadius(dp(15));
        if (!strong) surface.setStroke(dp(1), BORDER);
        value.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33ffffff), surface, null));
        value.setFilterTouchesWhenObscured(true);
        value.setOnClickListener(view -> action.run());
        add(container, value, strong ? 17 : 9);
        return value;
    }

    private String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
        catch (PackageManager.NameNotFoundException unavailable) { return "未知"; }
    }

    private SharedPreferences connectionPreferences() {
        return getSharedPreferences("connection-preferences", MODE_PRIVATE);
    }

    private String autoConnectLabel() {
        return "自动接回：" + (autoAcceptPaired ? "开" : "关");
    }

    private void toggleAutoAcceptPaired() {
        autoAcceptPaired = !autoAcceptPaired;
        connectionPreferences().edit().putBoolean("autoAcceptPaired", autoAcceptPaired).apply();
        notice = autoAcceptPaired
                ? "已开启自动接回；系统屏幕共享确认仍由 Android 强制显示。"
                : "已关闭自动接回，工作坊发起连接后需在手机上手动确认。";
        render();
    }

    private String updateServer() {
        if (registration != null) return registration.server;
        try {
            RemoteApi saved = RemoteApi.saved(this);
            return saved == null ? "" : saved.server;
        } catch (Exception unavailable) {
            return "";
        }
    }

    private void checkForUpdate(boolean manual) {
        final String server = updateServer();
        if (server.isEmpty()) {
            if (manual) { notice = "完成配对后才能检查应用更新。"; render(); }
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (updateRunning) return;
        if (!manual && now - lastUpdateCheckAt < AUTO_UPDATE_MIN_INTERVAL_MS) return;
        lastUpdateCheckAt = now;
        updateRunning = true;
        final long currentCode = UpdateManager.currentVersionCode(this);
        if (manual) showUpdateDialog("正在检查新版本…");
        network.execute(() -> {
            try {
                UpdateManager.Release release = UpdateManager.fetchLatest(server);
                if (release.versionCode <= currentCode) {
                    main.post(() -> {
                        updateRunning = false;
                        dismissUpdateDialog();
                        if (manual) { notice = "当前已是最新版本。"; render(); }
                    });
                    return;
                }
                File apk = UpdateManager.targetFile(this, release);
                main.post(() -> showUpdateDialog("发现新版本 " + release.versionName + "，正在自动下载 0%"));
                UpdateManager.download(server, release, apk, percent ->
                        main.post(() -> showUpdateDialog("发现新版本 " + release.versionName + "，正在自动下载 " + percent + "%")));
                main.post(() -> {
                    updateRunning = false;
                    dismissUpdateDialog();
                    UpdateManager.markDownloaded(this, release, apk);
                    beginSystemInstall(apk);
                });
            } catch (Exception failure) {
                main.post(() -> {
                    updateRunning = false;
                    dismissUpdateDialog();
                    if (manual) {
                        notice = "更新检查或下载失败，请稍后重试。";
                        render();
                    }
                });
            }
        });
    }

    private void showUpdateDialog(String message) {
        if (dead) return;
        if (updateDialog == null) {
            updateDialog = new AlertDialog.Builder(this)
                    .setTitle("应用更新")
                    .setMessage(message)
                    .setCancelable(false)
                    .create();
            updateDialog.show();
        } else {
            updateDialog.setMessage(message);
        }
    }

    private void dismissUpdateDialog() {
        if (updateDialog != null) {
            try { if (updateDialog.isShowing()) updateDialog.dismiss(); }
            catch (RuntimeException ignored) { /* Activity is already gone. */ }
            updateDialog = null;
        }
    }

    private void beginSystemInstall(File apk) {
        pendingUpdateApk = apk;
        if (!UpdateManager.canRequestInstalls(this)) {
            new AlertDialog.Builder(this)
                    .setTitle("允许安装更新")
                    .setMessage("请允许水母远控安装应用，返回后会自动继续。")
                    .setPositiveButton("去授权", (dialog, which) -> {
                        try { startActivity(UpdateManager.unknownSourcesIntent(this)); }
                        catch (RuntimeException unavailable) { notice = "无法打开安装权限，请在系统设置中允许安装未知应用。"; render(); }
                    })
                    .setCancelable(false)
                    .show();
            return;
        }
        installVerifiedUpdate(apk);
    }

    private void installVerifiedUpdate(File apk) {
        try {
            UpdateManager.install(this, apk);
            notice = "请在系统安装页确认更新；安装完成后重新打开会显示新版本。";
            render();
        } catch (Exception failure) {
            pendingUpdateApk = null;
            UpdateManager.markStatus(this, UpdateManager.STATUS_FAILED);
            notice = "无法拉起系统安装器，请重新检查更新。";
            render();
        }
    }

    private boolean verifyInstalledUpdate() {
        long expected = UpdateManager.expectedCode(this);
        if (expected <= 0) return false;
        if (UpdateManager.isExpectedInstalled(this)) {
            String version = UpdateManager.expectedName(this);
            UpdateManager.clearExpected(this);
            dismissInstallGate();
            new AlertDialog.Builder(this)
                    .setTitle("更新已完成")
                    .setMessage("水母远控已更新到 " + (version.isEmpty() ? "最新版本" : version) + "，新页面和功能已生效。")
                    .setPositiveButton("知道了", null)
                    .setCancelable(true)
                    .show();
            return false;
        }

        File apk = UpdateManager.expectedApk(this);
        if (!UpdateManager.isVerifiedApk(this, apk)) {
            UpdateManager.clearExpected(this);
            return false;
        }
        String status = UpdateManager.updateStatus(this);
        if (UpdateManager.STATUS_DISMISSED.equals(status)) return false;
        showInstallGate(apk, status);
        return true;
    }

    private void showInstallGate(File apk, String status) {
        if (dead || isFinishing()) return;
        if (installGateDialog != null && installGateDialog.isShowing()) return;
        String detail = UpdateManager.STATUS_FAILED.equals(status)
                ? "系统安装未完成，安装包已校验，可重新拉起系统安装页。"
                : "新版本已经下载并校验，但还没有完成系统安装；仅下载不会替换当前页面。";
        installGateDialog = new AlertDialog.Builder(this)
                .setTitle("完成水母远控更新")
                .setMessage(detail)
                .setPositiveButton("继续安装", (dialog, which) -> {
                    dismissInstallGate();
                    beginSystemInstall(apk);
                })
                .setNegativeButton("稍后", (dialog, which) -> {
                    UpdateManager.markStatus(this, UpdateManager.STATUS_DISMISSED);
                    dismissInstallGate();
                })
                .setCancelable(false)
                .show();
    }

    private void dismissInstallGate() {
        if (installGateDialog != null) {
            try { if (installGateDialog.isShowing()) installGateDialog.dismiss(); }
            catch (RuntimeException ignored) { /* Activity is already gone. */ }
            installGateDialog = null;
        }
    }

    private void requestSmsPermissions() {
        requestPermissions(new String[]{Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS}, RECEIVE_SMS);
    }

    private void requestBackgroundKeepAlive() {
        PowerManager manager = getSystemService(PowerManager.class);
        if (manager != null && manager.isIgnoringBatteryOptimizations(getPackageName())) {
            notice = "已允许忽略系统电池优化。若 vivo 仍在锁屏后断连，还需在 iManager 中允许后台运行、自启动并锁定最近任务。";
            render();
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    android.net.Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (RuntimeException unavailable) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (RuntimeException settingsUnavailable) {
                notice = "请在系统设置的电池/后台管理中允许 Rainfall 后台运行和自启动。";
                render();
            }
        }
    }

    private boolean smsPermissionGranted() {
        return checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    private void show(View view, boolean show) { view.setVisibility(show ? View.VISIBLE : View.GONE); }

    private void openAccessibilitySettings() {
        checkedTouchSettings = true;
        try {
            startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        } catch (RuntimeException unavailable) {
            notice = "当前系统无法打开触控授权。仅共享屏幕仍需手机确认。";
        }
        render();
    }

    @Override protected void onResume() {
        super.onResume();
        boolean launchingInstaller = false;
        if (pendingUpdateApk != null && UpdateManager.canRequestInstalls(this)) {
            File apk = pendingUpdateApk;
            pendingUpdateApk = null;
            installVerifiedUpdate(apk);
            launchingInstaller = true;
        }
        render();
        if (launchingInstaller) return;
        if (verifyInstalledUpdate()) return;
        checkForUpdate(false);
    }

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
        boolean becameSharing = sharing && !wasSharing;
        if (sharing) {
            startingUntil = 0;
            wasSharing = true;
        } else if (wasSharing || startingUntil != 0 && SystemClock.elapsedRealtime() >= startingUntil) {
            notice = projectionStatus.isEmpty() ? (wasSharing ? "已结束屏幕共享。" : "启动屏幕共享失败。请从工作坊重新发起连接。") : projectionStatus;
            wasSharing = false;
            startingUntil = 0;
        }
        if (becameSharing) checkForUpdate(false);
    }

    private void render() {
        if (dead) return;
        boolean sharing = RemoteProjection.isRunning();
        String projectionStatus = RemoteProjection.lastStatus();
        updateProjectionState(sharing, projectionStatus);
        boolean enrolling = registration == null;
        boolean requesting = !sharing && pending != null && approvalOffer == null && startingUntil == 0;
        boolean canControl = RemoteGestures.available();
        if (canControl) checkedTouchSettings = false;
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
            message = (RemoteProjection.allowsControl() && canControl ? "工作坊可点按和滑动。" : "工作坊可以查看画面。")
                    + " 离开本页面或锁屏不会自动断开。"
                    + (smsPermissionGranted() ? " 新到短信正文（含验证码）会自动同步到当前工作坊，不限发件号码。" : " 未完整授权短信自动同步，暂不会同步短信。")
                    + "\nApp " + appVersion() + " · "
                    + (smsPermissionGranted() ? RemoteProjection.smsSyncStatus() : "短信权限未授予");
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
            message = autoAcceptPaired
                    ? "已自动接回，请在 Android 系统弹窗点「立即开始」。"
                    : "请完成手机系统弹窗中的确认。";
        } else if (requesting) {
            badgeText = "待确认";
            tone = AMBER;
            title = "工作坊请求连接";
            message = (canControl ? "允许后，工作坊可查看画面、点按和滑动。"
                    : checkedTouchSettings ? "触控权限未生效。若系统提示不支持，请选「仅共享屏幕」，由你在手机上操作。"
                    : "可直接选「仅共享屏幕」。远程点按和滑动需要手机系统支持触控授权。")
                    + " 连接时将申请短信接收权限；允许后，新到短信正文（含验证码）仅同步到当前工作坊，不限发件号码。";
            action = canControl ? "共享并允许操作" : "仅共享屏幕";
        } else if (enrolling) {
            badgeText = "待配对";
            title = "连接到工作坊";
            message = "请扫描工作坊的「扫码配对」码，或粘贴配对链接。";
            action = "使用链接配对";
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
        offeredControl = requesting && canControl;
        show(enableTouch, requesting && !canControl && !checkedTouchSettings);
        show(decline, requesting);
        show(shareSms, connected);
        shareSms.setText(smsPermissionGranted() ? "手动导入短信正文" : "开启短信自动同步");
        show(notificationSync, connected);
        notificationSync.setText(SmsAlertListener.hasAccess(this) ? "通知自动同步已授权" : "开启通知自动同步");
        show(workspaceButton, connected && RemoteProjection.allowsControl());
        boolean showSettings = !enrolling && !requesting && !sharing && !starting && approvalOffer == null;
        settingsToggle.setText(settingsOpen ? "收起设置" : "设置");
        if (autoConnectToggle != null) autoConnectToggle.setText(autoConnectLabel());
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
                            if (offer != null && autoAcceptPaired) {
                                offeredControl = RemoteGestures.available();
                                approve();
                            }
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

    @Override protected void onStart() {
        super.onStart();
        visible = true;
        main.post(poll);
        main.removeCallbacks(periodicUpdateCheck);
        main.postDelayed(periodicUpdateCheck, AUTO_UPDATE_POLL_INTERVAL_MS);
    }
    @Override protected void onStop() {
        visible = false;
        main.removeCallbacks(poll);
        main.removeCallbacks(periodicUpdateCheck);
        super.onStop();
    }
    @Override protected void onDestroy() {
        dead = true;
        main.removeCallbacks(periodicUpdateCheck);
        dismissUpdateDialog();
        dismissInstallGate();
        network.shutdown();
        super.onDestroy();
    }

    private void pair() {
        if (busy) return;
        RemoteApi invite;
        try { invite = RemoteApi.invitation(link.getText().toString()); }
        catch (RuntimeException error) { notice = "请扫码或粘贴完整的工作坊配对链接。"; render(); return; }
        String label = name.getText().toString().trim();
        if (label.isEmpty()) { notice = "请填写手机名称。"; render(); return; }
        new android.app.AlertDialog.Builder(this)
                .setTitle("确认配对")
                .setMessage("工作坊地址\n" + invite.server + "\n\n手机名称\n" + label + "\n\n请核对地址，只与自己信任的工作坊配对。")
                .setNegativeButton("取消", null)
                .setPositiveButton("确认配对", (dialog, which) -> {
                    if (!busy && registration == null) submitPair(invite, label);
                }).show();
    }

    private void submitPair(RemoteApi invite, String label) {
        busy = true;
        notice = "正在配对…";
        render();
        Context app = getApplicationContext();
        network.execute(() -> {
            try {
                JSONObject pairBody = new JSONObject().put("name", label);
                String fingerprint = DeviceIdentity.fingerprint(app);
                if (!fingerprint.isEmpty()) pairBody.put("fingerprint", fingerprint);
                JSONObject result = invite.post("pair", pairBody);
                invite.save(app, result.getString("key"));
                app.getSharedPreferences("connection-preferences", MODE_PRIVATE)
                        .edit().putBoolean("autoAcceptPaired", true).apply();
                RemoteApi saved = RemoteApi.saved(app);
                schedule(() -> { registration = saved; autoAcceptPaired = true; busy = false; link.setText(""); notice = null; });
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
                else if (error.status == 404 || error.status == 410) schedule(() -> offerForget(registered));
                else schedule(() -> { busy = false; notice = "解除配对失败，请重试。"; });
            } catch (Exception error) {
                schedule(() -> { busy = false; notice = "解除配对失败，请检查网络后重试。"; });
            }
        });
    }

    private void offerForget(RemoteApi old) {
        busy = false;
        notice = "旧配对地址已不可用，请核对工作坊地址。";
        if (!visible || isFinishing() || registration != old || RemoteProjection.isRunning()) return;
        new android.app.AlertDialog.Builder(this)
                .setTitle("仅移除本机旧配对？")
                .setMessage("无法在旧地址解除配对：\n" + old.server
                        + "\n\n只移除这台手机保存的配对信息。旧工作坊可能仍保留记录。之后可扫描新配对码。")
                .setNegativeButton("保留配对", null)
                .setPositiveButton("仅移除本机旧配对", (dialog, which) -> {
                    if (busy || registration != old || RemoteProjection.isRunning()
                            || pending != null || approvalOffer != null || startingUntil != 0) return;
                    busy = true;
                    render();
                    clearPairing();
                }).show();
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
        // A delayed service connection must never expand a view-only approval.
        approvalAllowedControl = offeredControl && RemoteGestures.available();
        render();
        if (!smsPermissionGranted()) {
            requestSmsPermissions();
            return;
        }
        requestScreenCapture();
    }

    private void requestScreenCapture() {
        if (approvalOffer == null || registration == null) return;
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

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != RECEIVE_SMS) return;
        boolean granted = smsPermissionGranted();
        if (approvalOffer != null) {
            if (!granted) notice = "未完整授权短信自动同步，本次仅共享屏幕。连接后可点「开启短信自动同步」重新授权。";
            requestScreenCapture();
            return;
        }
        notice = granted ? "短信自动同步已开启；仅同步连接期间新到短信（含验证码），不限发件号码，不读取历史短信。"
                : "未完整授权短信自动同步，暂不会同步短信正文。";
        render();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SCAN_PAIR) {
            if (result == RESULT_OK && data != null && !busy && registration == null) {
                link.setText(data.getStringExtra(PairScanner.LINK));
                pair();
            }
            return;
        }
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
