package com.calender.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.webkit.WebView;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebSettingsCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Keeps system bar icons, the Window background and the WebView background in sync with the web theme. */
@CapacitorPlugin(name = "CalenderAppearance")
public class CalenderAppearancePlugin extends Plugin {
    static final String PREFS = "calender-appearance";
    static final String BACKGROUND_KEY = "background";

    private static String validColor(String value) {
        return value != null && value.matches("^#[0-9a-fA-F]{6}$") ? value : null;
    }

    @Override
    public void load() {
        super.load();
        disableAlgorithmicDarkening();
        applySavedBackground();
    }

    private void disableAlgorithmicDarkening() {
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.getSettings(), false);
        } catch (Exception ignored) {
            // Older WebView implementations do not expose this setting; the page still
            // declares its own color-scheme and semantic palette in CSS.
        }
    }

    private void applySavedBackground() {
        Activity activity = getActivity();
        if (activity == null) return;
        SharedPreferences preferences = activity.getSharedPreferences(PREFS, Activity.MODE_PRIVATE);
        String color = validColor(preferences.getString(BACKGROUND_KEY, null));
        if (color == null) return;
        activity.runOnUiThread(() -> applyBackgroundOnUi(activity, color));
    }

    private void applyBackgroundOnUi(Activity activity, String color) {
        int parsed = Color.parseColor(color);
        Window window = activity.getWindow();
        window.getDecorView().setBackgroundColor(parsed);
        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) webView.setBackgroundColor(parsed);
        } catch (Exception ignored) {
            // DecorView still gets the validated color if the bridge is tearing down.
        }
    }

    @PluginMethod
    public void setMode(PluginCall call) {
        String mode = call.getString("mode", "light");
        if (!"dark".equals(mode) && !"light".equals(mode)) {
            call.reject("无效的显示模式。");
            return;
        }
        applyMode(call, mode);
    }

    @PluginMethod
    public void setAppearance(PluginCall call) {
        String mode = call.getString("mode", "light");
        if (!"dark".equals(mode) && !"light".equals(mode)) {
            call.reject("无效的显示模式。");
            return;
        }
        String background = validColor(call.getString("background", null));
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("当前页面不可用。");
            return;
        }
        activity.runOnUiThread(() -> {
            applyModeOnUi(activity, mode);
            if (background != null) {
                applyBackgroundOnUi(activity, background);
                SharedPreferences preferences = activity.getSharedPreferences(PREFS, Activity.MODE_PRIVATE);
                preferences.edit().putString(BACKGROUND_KEY, background).apply();
            }
            call.resolve();
        });
    }

    private void applyMode(PluginCall call, String mode) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("当前页面不可用。");
            return;
        }
        activity.runOnUiThread(() -> {
            applyModeOnUi(activity, mode);
            call.resolve();
        });
    }

    private void applyModeOnUi(Activity activity, String mode) {
        boolean dark = "dark".equals(mode);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
            activity.getWindow(), activity.getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
    }
}
