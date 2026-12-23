package com.shivam.varis;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public class VarisOverlayService extends Service {
    private static final String CHANNEL_ID = "varis_overlay";
    private static final int NOTIF_ID = 41;
    private static final String ACTION_STOP = "com.shivam.varis.STOP";
    private static final String URL = "https://shivam2014.github.io/varis-pull/?overlay=1&v=4";

    private static volatile boolean running = false;

    private WindowManager wm;
    private Handler handler;
    private SharedPreferences prefs;
    private View bubble;
    private View panel;
    private WebView webView;
    private WindowManager.LayoutParams bubbleParams;
    private WindowManager.LayoutParams panelParams;
    private boolean panelOpen = false;
    private boolean manualSize = false;
    private int screenW;
    private int screenH;
    private int bubbleW;
    private int bubbleH;
    private int maxPanelW;
    private int maxPanelH;
    private int panelW;
    private int panelH;
    private float downX;
    private float downY;
    private int startX;
    private int startY;
    private boolean moved;

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        handler = new Handler(Looper.getMainLooper());
        prefs = getSharedPreferences("varis_overlay", MODE_PRIVATE);
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        createChannel();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_ID, buildNotification());
        }
        if (!Settings.canDrawOverlays(this)) {
            stopSelf();
            return;
        }
        measureScreen();
        createBubble();
        createPanel();
        showBubble();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        measureScreen();
        if (panel != null) {
            panelParams.width = panelW;
            panelParams.height = panelH;
            panelParams.x = clampInt(panelParams.x, 0, Math.max(0, screenW - panelW));
            panelParams.y = clampInt(panelParams.y, 0, Math.max(0, screenH - panelH));
            wm.updateViewLayout(panel, panelParams);
        }
        if (bubble != null) {
            bubbleParams.x = clampInt(bubbleParams.x, 0, Math.max(0, screenW - bubbleW));
            bubbleParams.y = clampInt(bubbleParams.y, 0, Math.max(0, screenH - bubbleH));
            wm.updateViewLayout(bubble, bubbleParams);
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        try {
            if (panel != null) {
                wm.removeView(panel);
                panel = null;
            }
        } catch (Exception ignored) {
        }
        try {
            if (bubble != null) {
                wm.removeView(bubble);
                bubble = null;
            }
        } catch (Exception ignored) {
        }
        if (webView != null) {
            try {
                webView.destroy();
            } catch (Exception ignored) {
            }
            webView = null;
        }
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    private void measureScreen() {
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        screenW = dm.widthPixels;
        screenH = dm.heightPixels;
        bubbleW = dp(46);
        bubbleH = dp(58);
        maxPanelW = Math.max(dp(280), screenW - dp(16));
        maxPanelH = Math.max(dp(300), screenH - dp(96));
        manualSize = prefs.getBoolean("manual_size", false);
        int sw = prefs.getInt("panel_w", 0);
        int sh = prefs.getInt("panel_h", 0);
        if (manualSize && sw > 0 && sh > 0) {
            panelW = clampInt(sw, dp(280), maxPanelW);
            panelH = clampInt(sh, dp(300), maxPanelH);
        } else {
            panelW = Math.min(maxPanelW, dp(380));
            panelH = Math.min(maxPanelH, dp(640));
        }
    }

    private void createBubble() {
        TextView v = new TextView(this);
        v.setText("V");
        v.setTextColor(Color.WHITE);
        v.setTextSize(20);
        v.setTypeface(Typeface.DEFAULT_BOLD);
        v.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#b3261f"));
        bg.setCornerRadius(dp(23));
        bg.setStroke(dp(1), Color.parseColor("#ef6b62"));
        v.setBackground(bg);
        v.setElevation(dp(8));
        v.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View view, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        downX = e.getRawX();
                        downY = e.getRawY();
                        startX = bubbleParams.x;
                        startY = bubbleParams.y;
                        moved = false;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(e.getRawX() - downX);
                        int dy = Math.round(e.getRawY() - downY);
                        if (Math.abs(dx) > dp(6) || Math.abs(dy) > dp(6)) moved = true;
                        bubbleParams.x = clampInt(startX + dx, 0, Math.max(0, screenW - bubbleW));
                        bubbleParams.y = clampInt(startY + dy, 0, Math.max(0, screenH - bubbleH));
                        wm.updateViewLayout(bubble, bubbleParams);
                        return true;
                    case MotionEvent.ACTION_UP:
                        if (moved) {
                            prefs.edit().putInt("bubble_x", bubbleParams.x).putInt("bubble_y", bubbleParams.y).apply();
                        } else {
                            togglePanel();
                        }
                        return true;
                    default:
                        return false;
                }
            }
        });
        bubble = v;
        bubbleParams = new WindowManager.LayoutParams(
                bubbleW,
                bubbleH,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        bubbleParams.gravity = Gravity.TOP | Gravity.START;
        int bx = prefs.getInt("bubble_x", screenW - bubbleW - dp(4));
        int by = prefs.getInt("bubble_y", screenH / 2);
        bubbleParams.x = clampInt(bx, 0, Math.max(0, screenW - bubbleW));
        bubbleParams.y = clampInt(by, 0, Math.max(0, screenH - bubbleH));
    }

    private void createPanel() {
        FrameLayout root = new FrameLayout(this);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#0d1117"));
        bg.setCornerRadius(dp(16));
        bg.setStroke(dp(1), Color.parseColor("#3d6fa8"));
        root.setBackground(bg);
        root.setClipToOutline(true);

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#11161f"));
        bar.setPadding(dp(12), 0, dp(4), 0);

        LinearLayout dragArea = new LinearLayout(this);
        dragArea.setOrientation(LinearLayout.HORIZONTAL);
        dragArea.setGravity(Gravity.CENTER_VERTICAL);
        dragArea.setClickable(true);
        dragArea.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));

        TextView title = new TextView(this);
        title.setText("VARIS");
        title.setTextColor(Color.parseColor("#e7eff9"));
        title.setTextSize(14);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setClickable(true);
        title.setPadding(0, dp(8), 0, dp(8));
        dragArea.addView(title);

        TextView dragHint = new TextView(this);
        dragHint.setText("  drag");
        dragHint.setTextColor(Color.parseColor("#5f738a"));
        dragHint.setTextSize(10);
        dragHint.setClickable(true);
        dragHint.setPadding(0, dp(8), 0, dp(8));
        dragArea.addView(dragHint);
        View.OnTouchListener dragListener = new View.OnTouchListener() {
            float startTouchX;
            float startTouchY;
            int startPanelX;
            int startPanelY;

            @Override
            public boolean onTouch(View view, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startTouchX = e.getRawX();
                        startTouchY = e.getRawY();
                        startPanelX = panelParams.x;
                        startPanelY = panelParams.y;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        panelParams.x = clampInt(startPanelX + Math.round(e.getRawX() - startTouchX),
                                0, Math.max(0, screenW - panelParams.width));
                        panelParams.y = clampInt(startPanelY + Math.round(e.getRawY() - startTouchY),
                                0, Math.max(0, screenH - panelParams.height));
                        wm.updateViewLayout(panel, panelParams);
                        return true;
                    case MotionEvent.ACTION_UP:
                        prefs.edit().putInt("panel_x", panelParams.x).putInt("panel_y", panelParams.y).apply();
                        return true;
                    default:
                        return false;
                }
            }
        };
        dragArea.setOnTouchListener(dragListener);
        title.setOnTouchListener(dragListener);
        dragHint.setOnTouchListener(dragListener);
        bar.addView(dragArea);

        TextView hide = new TextView(this);
        hide.setText("Hide");
        hide.setTextColor(Color.parseColor("#9fc3f0"));
        hide.setTextSize(13);
        hide.setPadding(dp(10), dp(8), dp(10), dp(8));
        hide.setOnClickListener(v -> closePanel());
        bar.addView(hide);

        TextView close = new TextView(this);
        close.setText("×");
        close.setTextColor(Color.parseColor("#ef9a9a"));
        close.setTextSize(20);
        close.setPadding(dp(10), dp(2), dp(10), dp(6));
        close.setOnClickListener(v -> {
            Toast.makeText(VarisOverlayService.this, "VARIS overlay closed", Toast.LENGTH_SHORT).show();
            stopSelf();
        });
        bar.addView(close);
        content.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(40)));

        webView = new WebView(this);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        webView.setBackgroundColor(Color.parseColor("#0d1117"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.setVerticalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost();
                if (host != null && (host.equals("shivam2014.github.io")
                        || host.endsWith(".github.io")
                        || host.equals("rocket.place")
                        || host.endsWith(".rocket.place")
                        || host.endsWith("rocketscooter.com"))) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient());
        webView.addJavascriptInterface(new Bridge(), "VarisBridge");
        content.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(content);

        TextView grip = new TextView(this);
        grip.setText("◢");
        grip.setTextColor(Color.parseColor("#7f95ad"));
        grip.setTextSize(15);
        grip.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams glp = new FrameLayout.LayoutParams(dp(34), dp(34), Gravity.BOTTOM | Gravity.END);
        grip.setLayoutParams(glp);
        grip.setOnTouchListener(new View.OnTouchListener() {
            float startTouchX;
            float startTouchY;
            int startW;
            int startH;

            @Override
            public boolean onTouch(View view, MotionEvent e) {
                switch (e.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startTouchX = e.getRawX();
                        startTouchY = e.getRawY();
                        startW = panelParams.width;
                        startH = panelParams.height;
                        return true;
                    case MotionEvent.ACTION_MOVE:
                        int nw = clampInt(startW + Math.round(e.getRawX() - startTouchX), dp(280), maxPanelW);
                        int nh = clampInt(startH + Math.round(e.getRawY() - startTouchY), dp(300), maxPanelH);
                        panelParams.width = nw;
                        panelParams.height = nh;
                        panelParams.x = clampInt(panelParams.x, 0, Math.max(0, screenW - nw));
                        panelParams.y = clampInt(panelParams.y, 0, Math.max(0, screenH - nh));
                        wm.updateViewLayout(panel, panelParams);
                        manualSize = true;
                        return true;
                    case MotionEvent.ACTION_UP:
                        prefs.edit()
                                .putInt("panel_w", panelParams.width)
                                .putInt("panel_h", panelParams.height)
                                .putBoolean("manual_size", true)
                                .putInt("panel_x", panelParams.x)
                                .putInt("panel_y", panelParams.y)
                                .apply();
                        return true;
                    default:
                        return false;
                }
            }
        });
        root.addView(grip);

        panel = root;
        panelParams = new WindowManager.LayoutParams(
                panelW,
                panelH,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        panelParams.gravity = Gravity.TOP | Gravity.START;
        panelParams.x = clampInt(prefs.getInt("panel_x", (screenW - panelW) / 2), 0, Math.max(0, screenW - panelW));
        panelParams.y = clampInt(prefs.getInt("panel_y", dp(48)), 0, Math.max(0, screenH - panelH));
        panelParams.alpha = 0f;
        panelParams.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
                | WindowManager.LayoutParams.SOFT_INPUT_STATE_UNSPECIFIED;
        wm.addView(panel, panelParams);
        webView.loadUrl(URL);
    }

    private void showBubble() {
        if (bubble == null) return;
        if (bubble.getParent() == null) {
            wm.addView(bubble, bubbleParams);
        }
        bubble.setVisibility(View.VISIBLE);
    }

    private void openPanel() {
        if (panel == null) return;
        panelOpen = true;
        if (bubble != null) bubble.setVisibility(View.GONE);
        panelParams.flags = WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
        panelParams.alpha = 1f;
        wm.updateViewLayout(panel, panelParams);
        panel.setVisibility(View.VISIBLE);
        webView.onResume();
        webView.resumeTimers();
    }

    private void closePanel() {
        if (panel == null) return;
        panelOpen = false;
        panelParams.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL;
        panelParams.alpha = 0f;
        wm.updateViewLayout(panel, panelParams);
        if (bubble != null) bubble.setVisibility(View.VISIBLE);
        // Keep the WebView attached and timers running so RS Live stays connected while collapsed.
    }

    private void togglePanel() {
        if (panelOpen) closePanel();
        else openPanel();
    }

    private class Bridge {
        @JavascriptInterface
        public void copy(final String text) {
            handler.post(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    cm.setPrimaryClip(ClipData.newPlainText("VARIS block", text));
                    Toast.makeText(VarisOverlayService.this, "VARIS block copied", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(VarisOverlayService.this, "Copy failed", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void hide() {
            handler.post(() -> closePanel());
        }

        @JavascriptInterface
        public void resize(final float heightDp) {
            handler.post(() -> {
                if (panel == null || manualSize) return;
                int want = clampInt(dp((int) Math.ceil(heightDp)) + dp(40), dp(260), maxPanelH);
                if (Math.abs(want - panelParams.height) > dp(2)) {
                    panelParams.height = want;
                    panelParams.y = clampInt(panelParams.y, 0, Math.max(0, screenH - want));
                    wm.updateViewLayout(panel, panelParams);
                }
            });
        }
    }

    private void createChannel() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "VARIS overlay", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Keeps the VARIS floating panel connected during RTH");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, VarisOverlayService.class).setAction(ACTION_STOP);
        PendingIntent sp = PendingIntent.getService(this, 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("VARIS overlay running")
                .setContentText("Tap the red V tab over NinjaTrader, Tradovate or Vela.")
                .setContentIntent(pi)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "Stop", sp).build())
                .build();
    }

    private int clampInt(int v, int lo, int hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
