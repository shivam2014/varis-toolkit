package com.shivam.varis;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private TextView status;
    private Button permBtn;
    private Button startBtn;
    private CheckBox autoStartBox;
    private CheckBox bootStartBox;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#0d1117"));
        w.setNavigationBarColor(Color.parseColor("#0d1117"));

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#0d1117"));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(22);
        root.setPadding(pad, pad, pad, pad);
        scroll.addView(root);

        TextView title = new TextView(this);
        title.setText("VARIS Overlay 1.5");
        title.setTextColor(Color.parseColor("#f2f6fb"));
        title.setTextSize(26);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);

        TextView sub = new TextView(this);
        sub.setText("Floating Rocket Scooter live data over NinjaTrader, Tradovate or Vela.");
        sub.setTextColor(Color.parseColor("#93a4b8"));
        sub.setTextSize(14);
        sub.setPadding(0, dp(6), 0, dp(18));
        root.addView(sub);

        status = new TextView(this);
        status.setTextSize(14);
        status.setPadding(dp(12), dp(12), dp(12), dp(12));
        status.setBackground(rounded(Color.parseColor("#111c2b"), Color.parseColor("#2a3a4f"), 12));
        root.addView(status);
        root.addView(spacer(10));

        autoStartBox = new CheckBox(this);
        autoStartBox.setText("Start overlay when app opens");
        autoStartBox.setTextColor(Color.parseColor("#d8dfe7"));
        autoStartBox.setTextSize(14);
        autoStartBox.setChecked(getSharedPreferences("varis_overlay", MODE_PRIVATE).getBoolean("auto_start", true));
        autoStartBox.setOnCheckedChangeListener((b, checked) ->
                getSharedPreferences("varis_overlay", MODE_PRIVATE).edit().putBoolean("auto_start", checked).apply());
        root.addView(autoStartBox);

        bootStartBox = new CheckBox(this);
        bootStartBox.setText("Start overlay after phone reboot (opt-in)");
        bootStartBox.setTextColor(Color.parseColor("#d8dfe7"));
        bootStartBox.setTextSize(14);
        bootStartBox.setChecked(getSharedPreferences("varis_overlay", MODE_PRIVATE).getBoolean("auto_start_boot", false));
        bootStartBox.setOnCheckedChangeListener((b, checked) ->
                getSharedPreferences("varis_overlay", MODE_PRIVATE).edit().putBoolean("auto_start_boot", checked).apply());
        root.addView(bootStartBox);
        root.addView(spacer(8));

        permBtn = button("1. Allow display over other apps", false);
        permBtn.setOnClickListener(v -> openOverlaySettings());
        root.addView(permBtn);
        root.addView(spacer(10));

        startBtn = button("2. Start VARIS overlay", true);
        startBtn.setOnClickListener(v -> startOverlay());
        root.addView(startBtn);
        root.addView(spacer(10));

        Button stopBtn = button("Stop overlay", false);
        stopBtn.setOnClickListener(v -> {
            stopService(new Intent(this, VarisOverlayService.class));
            updateStatus();
        });
        root.addView(stopBtn);
        root.addView(spacer(10));

        Button battBtn = button("Allow background (battery optimization)", false);
        battBtn.setOnClickListener(v -> openBatterySettings());
        root.addView(battBtn);
        root.addView(spacer(22));

        TextView help = new TextView(this);
        help.setText("How to use\n\n"
                + "1. Allow display over other apps.\n"
                + "2. Start the overlay, then open NinjaTrader or Tradovate.\n"
                + "3. Log in and pick your prop account as usual. The red V tab stays collapsed at the edge.\n"
                + "4. Tap V to open the compact VARIS panel. Drag the tab to move it. Tap Hide to collapse.\n"
                + "5. Copy block puts the Rocket block on the clipboard for Vela's Data override.\n\n"
                + "VARIS does not read broker credentials, accounts, positions or orders. It does not place trades or switch accounts.");
        help.setTextColor(Color.parseColor("#a9bacd"));
        help.setTextSize(13);
        help.setLineSpacing(dp(3), 1f);
        root.addView(help);

        setContentView(scroll);

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7);
        }
        maybeAutoStart();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateStatus();
        maybeAutoStart();
    }

    private void maybeAutoStart() {
        if (autoStartBox == null || !autoStartBox.isChecked()) return;
        if (!Settings.canDrawOverlays(this) || VarisOverlayService.isRunning()) return;
        try {
            startForegroundService(new Intent(this, VarisOverlayService.class));
            startBtn.postDelayed(this::updateStatus, 800);
        } catch (Exception ignored) {
        }
    }

    private void updateStatus() {
        boolean overlay = Settings.canDrawOverlays(this);
        boolean running = VarisOverlayService.isRunning();
        status.setText("Overlay permission: " + (overlay ? "granted" : "not granted")
                + "\nOverlay service: " + (running ? "running" : "stopped"));
        status.setTextColor(overlay ? Color.parseColor("#8fd18f") : Color.parseColor("#f0c974"));
        permBtn.setText(overlay ? "Overlay permission granted" : "1. Allow display over other apps");
        startBtn.setText(running ? "Overlay running - open NinjaTrader / Tradovate" : "2. Start VARIS overlay");
    }

    private void openOverlaySettings() {
        if (Settings.canDrawOverlays(this)) {
            updateStatus();
            return;
        }
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            Toast.makeText(this, "Open Settings > Apps > VARIS Overlay > Display over other apps", Toast.LENGTH_LONG).show();
        }
    }

    private void startOverlay() {
        if (!Settings.canDrawOverlays(this)) {
            Toast.makeText(this, "Allow display over other apps first", Toast.LENGTH_SHORT).show();
            openOverlaySettings();
            return;
        }
        Intent i = new Intent(this, VarisOverlayService.class);
        startForegroundService(i);
        Toast.makeText(this, "VARIS overlay started. Open NinjaTrader or Tradovate.", Toast.LENGTH_LONG).show();
        startBtn.postDelayed(this::updateStatus, 800);
        updateStatus();
    }

    private void openBatterySettings() {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName()));
            startActivity(i);
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception ignored) {
            }
        }
    }

    private Button button(String text, boolean primary) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setTextColor(Color.WHITE);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setPadding(dp(14), dp(12), dp(14), dp(12));
        b.setBackground(rounded(
                primary ? Color.parseColor("#2f6df6") : Color.parseColor("#172536"),
                primary ? Color.parseColor("#2f6df6") : Color.parseColor("#2d4058"),
                12));
        return b;
    }

    private GradientDrawable rounded(int fill, int stroke, int radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radiusDp));
        g.setStroke(dp(1), stroke);
        return g;
    }

    private View spacer(int dp) {
        View v = new View(this);
        v.setLayoutParams(new LinearLayout.LayoutParams(1, dp(dp)));
        return v;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
