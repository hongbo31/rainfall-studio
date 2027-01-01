package com.rainfallstudio.remote;

import android.app.Activity;
import android.graphics.Rect;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.LinkedHashMap;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// Only views registered in this foreground activity are addressable by a flow.
// The pairing, system, notification and message screens never register any controls.
public final class FlowWorkspace extends Activity {
    private final LinkedHashMap<String, Target> targets = new LinkedHashMap<>();
    private LinearLayout root;
    private RemoteProjection session;
    private String revision;
    private EditText title;
    private String draft = "";
    private boolean preview;
    private boolean enabled;

    private static final class Target {
        final View view;
        final String label, action;
        Target(View view, String label, String action) {
            this.view = view;
            this.label = label;
            this.action = action;
        }
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        session = RemoteProjection.current();
        if (session == null) { finish(); return; }
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(18), dp(14), dp(18), dp(14));
        setContentView(root);
        text("流程工作区", 23);
        text("本次允许工作坊填写作品名称、滑动内容列表和预览草稿。离开此页即停止。", 16);
        button("允许本次流程", () -> {
            if (RemoteProjection.current() != session || !hasWindowFocus()) return;
            enabled = true;
            edit();
        });
        button("退出", this::finish);
    }

    private TextView text(String label, int size) {
        TextView v = new TextView(this);
        v.setText(label);
        v.setTextSize(size);
        v.setPadding(0, dp(6), 0, dp(6));
        root.addView(v);
        return v;
    }

    private Button button(String label, Runnable perform) {
        Button b = new Button(this);
        b.setText(label);
        b.setOnClickListener(view -> perform.run());
        root.addView(b);
        return b;
    }

    private void register(String id, View view, String label, String action) {
        targets.put(id, new Target(view, label, action));
    }

    private void page(String heading) {
        root.removeAllViews();
        targets.clear();
        revision = UUID.randomUUID().toString();
        button("停止流程并退出", this::finish);
        register("page", text(heading, 21), heading, "wait");
    }

    private void edit() {
        preview = false;
        page("编辑草稿");
        title = new EditText(this);
        title.setHint("作品名称");
        title.setText(draft);
        title.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        title.setFilters(new InputFilter[] { new InputFilter.LengthFilter(120) });
        title.setSaveEnabled(false);
        root.addView(title);
        register("title", title, "作品名称", "fill");
        ScrollView scroll = new ScrollView(this);
        TextView content = new TextView(this);
        content.setTextSize(18);
        content.setLineSpacing(dp(14), 1);
        content.setText("内容列表\n\n作品资料\n曲风\n语言\n版本\n备注\n灵感\n编曲说明\n封面\n音频\n发行渠道\n校对\n草稿末尾");
        scroll.addView(content);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        register("content", scroll, "内容列表", "swipe");
        register("preview", button("预览草稿", () -> {
            draft = title.getText().toString();
            preview = true;
            page("预览");
            register("result", text("草稿预览", 20), "草稿预览", "wait");
            text(draft, 18);
            register("back", button("返回编辑", this::edit), "返回编辑", "click");
        }), "预览草稿", "click");
    }

    @Override public void onResume() {
        super.onResume();
        if (session == null || session != RemoteProjection.current()) { finish(); return; }
        // Manual remote gestures are suspended before the local consent button becomes interactive.
        session.workspace = this;
    }

    @Override public void onPause() {
        if (session != null && session.workspace == this) session.workspace = null;
        enabled = false;
        if (!isFinishing()) finish();
        super.onPause();
    }

    @Override public void onBackPressed() {
        if (enabled && preview) edit(); else finish();
    }

    private Rect visible(View view) {
        Rect box = new Rect();
        if (!view.isShown() || !view.isEnabled() || !view.getGlobalVisibleRect(box)
                || box.width() != view.getWidth() || box.height() != view.getHeight()) return null;
        int[] screen = new int[2];
        view.getLocationOnScreen(screen);
        box.offsetTo(screen[0], screen[1]);
        return box;
    }

    JSONObject handle(JSONObject command) throws JSONException {
        if (isInMultiWindowMode() || !enabled || !hasWindowFocus() || isFinishing() || session != RemoteProjection.current()) return null;
        String action = command.getString("action");
        if (!"read".equals(action)) {
            if (!revision.equals(command.getString("revision"))) return null;
            Target target = targets.get(command.getString("id"));
            if (target == null || !target.action.equals(action) || visible(target.view) == null) return null;
            String value = command.getString("value");
            revision = UUID.randomUUID().toString();
            if ("click".equals(action)) {
                if (!target.view.performClick()) return null;
            } else if ("fill".equals(action)) {
                if (target.view != title || value.trim().isEmpty() || value.length() > 120 || value.matches("(?s).*\\p{Cc}.*")) return null;
                title.setText(value);
                if (!title.getText().toString().equals(value)) return null;
            } else if ("swipe".equals(action)) {
                int distance = (int)(target.view.getHeight() * .65);
                int before = target.view.getScrollY();
                if ("up".equals(value)) target.view.scrollBy(0, distance);
                else if ("down".equals(value)) target.view.scrollBy(0, -distance);
                else return null;
                if (before == target.view.getScrollY()) return null;
            } else return null;
        }
        JSONArray controls = new JSONArray();
        View decor = getWindow().getDecorView();
        int[] offset = new int[2];
        decor.getLocationOnScreen(offset);
        int width = decor.getWidth(), height = decor.getHeight();
        if (offset[0] != 0 || offset[1] != 0 || width <= 0 || height <= 0 || isInMultiWindowMode()) return null;
        if ("read".equals(action)) for (String id : targets.keySet()) {
            Target target = targets.get(id);
            Rect box = visible(target.view);
            if (box == null || box.left < 0 || box.top < 0 || box.right > width || box.bottom > height) continue;
            controls.put(new JSONObject().put("id", id).put("label", target.label).put("action", target.action)
                .put("x", (double)box.left / width).put("y", (double)box.top / height)
                .put("w", (double)box.width() / width).put("h", (double)box.height() / height));
        }
        return new JSONObject().put("controls", controls).put("revision", revision);
    }
}
