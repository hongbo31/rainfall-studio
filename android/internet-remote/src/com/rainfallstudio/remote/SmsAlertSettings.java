package com.rainfallstudio.remote;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputFilter;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public final class SmsAlertSettings extends Activity {
    private RemoteProjection session;
    private TextView status;

    static SharedPreferences rules(Context context) {
        return context.getSharedPreferences("sms_alert_rules", Context.MODE_PRIVATE);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        ScrollView page = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int margin = Math.round(24 * getResources().getDisplayMetrics().density);
        content.setPadding(margin, margin * 2, margin, margin * 2);
        page.addView(content);
        setContentView(page);
        status = new TextView(this);
        content.addView(status);
        Button permission = new Button(this);
        permission.setText("打开通知使用权限设置");
        permission.setOnClickListener(view -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        content.addView(permission);

        TextView hint = new TextView(this);
        hint.setText("通知权限用于连接期间自动同步新短信正文；下方关键词提醒可独立关闭。不会读取历史通知。");
        content.addView(hint);
        SharedPreferences saved = rules(this);
        CheckBox enabled = new CheckBox(this);
        enabled.setText("在公网远控会话中提醒");
        enabled.setChecked(saved.getBoolean("enabled", false));
        content.addView(enabled);
        SmsAlertRules.Category[] categories = SmsAlertRules.Category.values();
        EditText[] fields = new EditText[categories.length];
        for (int i = 0; i < categories.length; i++) {
            EditText field = new EditText(this);
            field.setHint(categories[i].label + "关键词");
            field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(512)});
            field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
            field.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            field.setText(saved.getString(categories[i].id, ""));
            content.addView(field);
            fields[i] = field;
        }
        Button save = new Button(this);
        save.setText("保存规则");
        save.setOnClickListener(view -> {
            SharedPreferences.Editor editor = saved.edit().putBoolean("enabled", enabled.isChecked());
            for (int i = 0; i < categories.length; i++) editor.putString(categories[i].id, fields[i].getText().toString());
            editor.apply();
            finish();
        });
        content.addView(save);
    }

    @Override protected void onStart() {
        super.onStart();
        session = RemoteProjection.current();
        if (session != null) session.beginSmsReview(this);
        boolean granted = SmsAlertListener.hasAccess(this);
        status.setText(granted ? "短信通知读取已授权" : "短信提醒需要手机授予通知使用权限");
    }

    @Override protected void onStop() {
        if (session != null) session.endSmsReview(this);
        super.onStop();
    }
}
