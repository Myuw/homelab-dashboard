package local.homelab.panel;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.TextView;
import java.io.IOException;
import org.mozilla.geckoview.*;

public final class PanelActivity extends Activity {
    private PanelSite site;
    private GeckoSession session;
    private GeckoView view;
    private final Runnable controls = () -> new AlertDialog.Builder(this)
        .setTitle("Homelab Panel")
        .setItems(new String[]{"Reload panel", "Wi-Fi settings", "Android settings", "Close"},
            (dialog, index) -> {
                if (index == 0) session.loadUri(PanelSite.ORIGIN + "/");
                if (index == 1) startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));
                if (index == 2) startActivity(new Intent(Settings.ACTION_SETTINGS));
            }).show();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        try {
            site = new PanelSite(getAssets());
        } catch (IOException error) {
            TextView label = new TextView(this);
            label.setText("The local panel could not start. Please restart the frame.");
            setContentView(label);
            return;
        }
        view = new GeckoView(this);
        setContentView(view);
        session = new GeckoSession();
        session.setNavigationDelegate(new GeckoSession.NavigationDelegate() {
            @Override public GeckoResult<String> onLoadError(GeckoSession current, String uri,
                                                               WebRequestError error) {
                if (uri != null && !uri.startsWith(PanelSite.ORIGIN + "/")) {
                    view.post(() -> current.loadUri(PanelSite.ORIGIN + "/?error=network"));
                }
                return null;
            }
        });
        session.open(GeckoRuntime.getDefault(getApplicationContext()));
        view.setSession(session);
        session.loadUri(PanelSite.ORIGIN + "/");
        getPackageManager().setComponentEnabledSetting(new ComponentName(this, getPackageName() + ".Home"),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (view != null && event.getActionMasked() != MotionEvent.ACTION_MOVE) {
            view.removeCallbacks(controls);
            if (event.getActionMasked() == MotionEvent.ACTION_POINTER_DOWN && event.getPointerCount() == 2)
                view.postDelayed(controls, 1500);
        }
        return super.dispatchTouchEvent(event);
    }

    @Override public void onBackPressed() {
        if (session != null) session.loadUri(PanelSite.ORIGIN + "/");
    }

    @Override protected void onDestroy() {
        if (view != null) {
            view.removeCallbacks(controls);
            view.releaseSession();
        }
        if (session != null) session.close();
        if (site != null) {
            try { site.close(); } catch (IOException ignored) {}
        }
        super.onDestroy();
    }
}
