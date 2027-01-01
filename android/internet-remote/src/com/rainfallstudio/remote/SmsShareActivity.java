package com.rainfallstudio.remote;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.text.InputFilter;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Only shares the selected text after a local confirmation during the same live session. */
public final class SmsShareActivity extends Activity {
    private RemoteProjection session;
    private EditText body;
    private TextView status;
    private Button send;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        session = RemoteProjection.current();
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        layout.setPadding(padding, padding * 2, padding, padding * 2);
        scroll.addView(layout);
        setContentView(scroll);

        TextView title = new TextView(this);
        title.setText("导入短信正文");
        title.setTextSize(25);
        layout.addView(title);

        status = new TextView(this);
        status.setText("请核对正文，再发送到当前工作坊会话。");
        layout.addView(status);

        body = new EditText(this);
        body.setHint("在此粘贴已选择的短信正文");
        body.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        body.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        body.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        body.setSaveEnabled(false);
        body.setMinLines(4);
        body.setFilters(new InputFilter[]{new InputFilter.LengthFilter(SmsBody.MAX_LENGTH)});
        layout.addView(body);

        Intent intent = getIntent();
        if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
            CharSequence selected = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (selected != null && selected.length() <= SmsBody.MAX_LENGTH) body.setText(selected.toString());
            else if (selected != null) status.setText("短信过长，请选择要导入的段落。");
        }
        // The original share intent may contain personal text. Keep it out of retained Activity state.
        setIntent(new Intent());

        send = new Button(this);
        send.setText("发送正文到工作坊");
        send.setFilterTouchesWhenObscured(true);
        send.setOnClickListener(view -> {
            String text = body.getText().toString();
            if (!SmsBody.valid(text)) {
                status.setText("请提供非空、不超过 2400 字且不含控制字符的短信正文。");
                return;
            }
            if (session == null || !session.sendSmsBody(this, text)) {
                status.setText("当前工作坊会话已断开或尚未准备好，请检查连接后再试。");
                return;
            }
            body.setText("");
            finish();
        });
        layout.addView(send);
        Button cancel = new Button(this);
        cancel.setText("取消");
        cancel.setOnClickListener(view -> finish());
        layout.addView(cancel);
    }

    @Override protected void onStart() {
        super.onStart();
        if (session != null && session.beginSmsReview(this)) return;
        send.setEnabled(false);
        status.setText("请先连接工作坊并确认屏幕共享，再导入短信正文。");
    }

    @Override protected void onStop() {
        if (session != null) session.endSmsReview(this);
        super.onStop();
    }
}
