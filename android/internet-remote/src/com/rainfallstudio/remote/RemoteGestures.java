package com.rainfallstudio.remote;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.KeyguardManager;
import android.graphics.Path;
import android.graphics.Point;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import org.json.JSONObject;

public final class RemoteGestures extends AccessibilityService {
    private static RemoteGestures enabled;
    private static long lastInput;

    @Override protected void onServiceConnected() { enabled = this; }
    @Override public void onDestroy() {
        if (enabled == this) enabled = null;
        super.onDestroy();
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {}
    @Override public void onInterrupt() {}

    static boolean available() { return enabled != null; }

    static void apply(JSONObject message) {
        RemoteGestures service = enabled;
        if (service == null || service.getSystemService(KeyguardManager.class).isKeyguardLocked()) return;
        long time = android.os.SystemClock.elapsedRealtime();
        if (time - lastInput < 100) return;
        String kind = message.optString("kind");
        if (!("tap".equals(kind) || "swipe".equals(kind))) return;
        Point size = displaySize(service.getSystemService(WindowManager.class));
        int videoWidth = message.optInt("width"), videoHeight = message.optInt("height");
        if (videoWidth <= 0 || videoHeight <= 0 || Math.abs((double) videoWidth / videoHeight - (double) size.x / size.y) > .035) return;
        double x = message.optDouble("x"), y = message.optDouble("y");
        if (!unit(x) || !unit(y)) return;
        Path path = new Path();
        path.moveTo((float) (x * (size.x - 1)), (float) (y * (size.y - 1)));
        if ("swipe".equals(kind)) {
            double endX = message.optDouble("endX"), endY = message.optDouble("endY");
            if (!unit(endX) || !unit(endY)) return;
            path.lineTo((float) (endX * (size.x - 1)), (float) (endY * (size.y - 1)));
        }
        boolean accepted = service.dispatchGesture(new GestureDescription.Builder().addStroke(
                new GestureDescription.StrokeDescription(path, 0, "tap".equals(kind) ? 45 : 280)).build(), null, null);
        if (accepted) lastInput = time;
    }

    private static boolean unit(double number) { return number >= 0 && number <= 1; }

    @SuppressWarnings("deprecation")
    static Point displaySize(WindowManager window) {
        Point size = new Point();
        window.getDefaultDisplay().getRealSize(size);
        return size;
    }
}
