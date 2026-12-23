# VARIS Overlay (Android)

A small companion APK for Android 8.0+ that floats the VARIS Pull and RS Live panel over NinjaTrader, Tradovate or Vela. It does not touch broker credentials, accounts, positions or orders, and it does not embed or scrape Vela.

## What it does

- A draggable red **V** bubble stays above other apps.
- Tap it to open a compact WebView panel at `https://shivam2014.github.io/varis-pull/?overlay=1`.
- The panel starts on the live tab with HP, MHP, HG, DD, ARB and the RS Live chart.
- Switch to Pull to get the block; **Copy block** uses the native clipboard bridge.
- **Hide** collapses the panel back to the bubble without killing the WebView, so RS Live keeps recording during RTH.
- A foreground service keeps the connection alive while switching between apps.
- Starts automatically when you open the app, once overlay permission is granted. Starting after a phone reboot is a separate opt-in checkbox in the app, off by default.
- A notification action stops the overlay.

## Build

Requires Java 17, Gradle 8.9 and Android SDK platform 34 with build-tools 34.0.0.

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
cd android
gradle assembleDebug
```

The APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

## Install on the phone

1. Copy or download the APK to the Android phone.
2. Allow install from the browser or file manager when Android asks.
3. Open **VARIS Overlay**.
4. Tap **Allow display over other apps** and turn it on for VARIS Overlay.
5. Tap **Start VARIS overlay**. Grant notification permission if asked.
6. Optionally tap **Allow background** so Android does not stop the foreground service.
7. Open NinjaTrader or Tradovate. The red V tab starts collapsed at the edge.
8. Tap V, sign in to Rocket Scooter once inside the panel, then use Live or Pull.

## Files

- `app/src/main/java/com/shivam/varis/MainActivity.java` - permission and start screen
- `app/src/main/java/com/shivam/varis/VarisOverlayService.java` - overlay bubble, compact WebView and foreground service
- `app/src/main/AndroidManifest.xml` - overlay, foreground service and notification permissions

The compact WebView mode is in `webapp/app.js` and `webapp/style.css` (`?overlay=1`).
