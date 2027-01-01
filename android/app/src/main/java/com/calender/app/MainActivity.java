package com.calender.app;

import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.webkit.WebSettingsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CalenderStoragePlugin.class);
        registerPlugin(CalenderSyncPlugin.class);
        registerPlugin(CalenderAppearancePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        disableAlgorithmicDarkening();
        // SystemBars also touches the decor background while loading; apply
        // the cached theme after it so a cold start does not flash a stale tone.
        applySavedBackground();
        getWindow().getDecorView().post(this::applySavedBackground);
    }

    @Override
    public void onResume() {
        super.onResume();
        applySavedBackground();
    }

    private void disableAlgorithmicDarkening() {
        try {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView != null) WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.getSettings(), false);
        } catch (Exception ignored) {
            // The CSS color-scheme remains the source of truth on older WebViews.
        }
    }

    private void applySavedBackground() {
        SharedPreferences preferences = getSharedPreferences(CalenderAppearancePlugin.PREFS, MODE_PRIVATE);
        String color = preferences.getString(CalenderAppearancePlugin.BACKGROUND_KEY, null);
        if (color == null || !color.matches("^#[0-9a-fA-F]{6}$")) return;
        int parsed = Color.parseColor(color);
        getWindow().getDecorView().setBackgroundColor(parsed);
        try {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView != null) webView.setBackgroundColor(parsed);
        } catch (Exception ignored) {}
    }
}
