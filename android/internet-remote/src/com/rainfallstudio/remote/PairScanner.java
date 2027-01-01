package com.rainfallstudio.remote;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.ImageFormat;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Keep preview frames local to this foreground scan. Only the checked invitation leaves this activity. */
@SuppressWarnings("deprecation")
public final class PairScanner extends Activity implements SurfaceHolder.Callback {
    static final String LINK = "pairingLink";
    private static final int CAMERA_PERMISSION = 1;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private SurfaceView preview;
    private TextView status;
    private Camera camera;
    private boolean ready;
    private boolean resumed;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setBackgroundColor(Color.rgb(21, 19, 30));
        status = new TextView(this);
        status.setTextColor(Color.WHITE);
        status.setTextSize(17);
        status.setGravity(Gravity.CENTER);
        status.setPadding(24, 48, 24, 36);
        status.setText("对准工作坊的「扫码配对」二维码");
        content.addView(status);
        preview = new SurfaceView(this);
        content.addView(preview, new LinearLayout.LayoutParams(-1, 0, 1));
        preview.getHolder().addCallback(this);
        Button back = new Button(this);
        back.setText("返回配对页");
        back.setOnClickListener(v -> finish());
        content.addView(back, new LinearLayout.LayoutParams(-1, -2));
        setContentView(content);
        if (state == null && !permitted()) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION);
        }
    }

    private boolean permitted() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == CAMERA_PERMISSION) startPreview();
    }

    @Override protected void onResume() { super.onResume(); resumed = true; startPreview(); }
    @Override protected void onPause() { resumed = false; releaseCamera(); super.onPause(); }
    @Override protected void onDestroy() { worker.shutdownNow(); super.onDestroy(); }
    @Override public void surfaceCreated(SurfaceHolder holder) { ready = true; startPreview(); }
    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}
    @Override public void surfaceDestroyed(SurfaceHolder holder) { ready = false; releaseCamera(); }

    private void startPreview() {
        if (!ready || !resumed || camera != null || isFinishing()) return;
        if (!permitted()) {
            status.setText("扫码需要相机权限，也可以返回粘贴配对链接。");
            return;
        }
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            int id = 0;
            for (; id < Camera.getNumberOfCameras(); id++) {
                Camera.getCameraInfo(id, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) break;
            }
            camera = Camera.open(id);
            Camera.Parameters settings = camera.getParameters();
            settings.setPreviewFormat(ImageFormat.NV21);
            List<String> modes = settings.getSupportedFocusModes();
            if (modes.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                settings.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            Camera.Size chosen = null;
            for (Camera.Size size : settings.getSupportedPreviewSizes()) {
                if (size.width <= 1280 && (chosen == null || size.width > chosen.width)) chosen = size;
            }
            if (chosen != null) settings.setPreviewSize(chosen.width, chosen.height);
            camera.setParameters(settings);
            Camera.Size frame = camera.getParameters().getPreviewSize();
            int rotation = getWindowManager().getDefaultDisplay().getRotation() * 90;
            int degrees = (info.orientation - rotation + 360) % 360;
            camera.setDisplayOrientation(degrees);
            // Maintain the camera aspect ratio, including in multi-window mode.
            int width = degrees % 180 == 0 ? frame.width : frame.height;
            int height = degrees % 180 == 0 ? frame.height : frame.width;
            int maxWidth = preview.getWidth(), maxHeight = preview.getHeight();
            float scale = Math.min(maxWidth / (float) width, maxHeight / (float) height);
            if (scale > 0) preview.setLayoutParams(new LinearLayout.LayoutParams(
                    Math.round(width * scale), Math.round(height * scale)));
            camera.setPreviewDisplay(preview.getHolder());
            camera.startPreview();
            status.setText("对准工作坊的「扫码配对」二维码");
            nextFrame(camera);
        } catch (IOException | RuntimeException error) {
            releaseCamera();
            status.setText("相机暂时无法使用，请返回粘贴配对链接。");
        }
    }

    private void nextFrame(Camera source) {
        if (camera != source || !resumed || isFinishing()) return;
        source.setOneShotPreviewCallback((bytes, current) -> {
            if (camera != current || !resumed) return;
            Camera.Size size = current.getParameters().getPreviewSize();
            worker.execute(() -> {
                String link = decode(bytes, size.width, size.height);
                main.post(() -> {
                    if (camera != current || !resumed || isFinishing()) return;
                    if (link == null) {
                        main.postDelayed(() -> nextFrame(current), 180);
                        return;
                    }
                    try {
                        RemoteApi.invitation(link);
                        setResult(RESULT_OK, new Intent().putExtra(LINK, link));
                        finish();
                    } catch (RuntimeException invalid) {
                        status.setText("请扫「扫码配对」码，安装码仅用于下载。");
                        main.postDelayed(() -> nextFrame(current), 600);
                    }
                });
            });
        });
    }

    private void releaseCamera() {
        if (camera == null) return;
        Camera old = camera;
        camera = null;
        old.release();
    }

    static String decode(byte[] bytes, int width, int height) {
        if (bytes == null || bytes.length < width * height) return null;
        try {
            PlanarYUVLuminanceSource image = new PlanarYUVLuminanceSource(
                    bytes, width, height, 0, 0, width, height, false);
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image))).getText();
        } catch (ReaderException | RuntimeException unreadable) {
            return null;
        }
    }
}
