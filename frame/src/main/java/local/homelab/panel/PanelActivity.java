package local.homelab.panel;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.TextView;
import java.io.IOException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.mozilla.gecko.process.MemoryController;
import org.mozilla.geckoview.*;

public final class PanelActivity extends Activity {
    private static final String TAG = "PanelActivity";
    // On the 1 GiB frame Android can kill the renderer around 600 MiB.
    private static final int TRIM_TAB_KB = 256 * 1024;
    private final ScheduledExecutorService diagnostics = Executors.newSingleThreadScheduledExecutor();
    private PanelSite site;
    private GeckoSession session;
    private GeckoView view;
    private long openedAt;
    private long retryMs;
    private final Runnable reopen = this::openPanel;
    private final Runnable controls = () -> new AlertDialog.Builder(this)
        .setTitle("Homelab Panel")
        .setItems(new String[]{"Reload panel", "Wi-Fi settings", "Android settings", "Close"},
            (dialog, index) -> {
                if (index == 0) openPanel();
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
        openPanel();
        diagnostics.scheduleWithFixedDelay(this::logMemory, 1, 5, TimeUnit.MINUTES);
        getPackageManager().setComponentEnabledSetting(new ComponentName(this, getPackageName() + ".Home"),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
    }

    private void openPanel() {
        if (isFinishing() || isDestroyed()) return;
        view.removeCallbacks(reopen);
        openedAt = SystemClock.elapsedRealtime();
        if (session != null && session.isOpen()) {
            session.loadUri(PanelSite.ORIGIN + "/");
            return;
        }
        // Gecko closes the session and drops its surface before notifying us.
        view.releaseSession();
        session = new GeckoSession();
        session.setContentDelegate(new GeckoSession.ContentDelegate() {
            @Override public void onCrash(GeckoSession current) { recover(current, "crashed"); }
            @Override public void onKill(GeckoSession current) { recover(current, "killed"); }
        });
        session.setNavigationDelegate(new GeckoSession.NavigationDelegate() {
            @Override public GeckoResult<String> onLoadError(GeckoSession current, String uri,
                                                               WebRequestError error) {
                if (uri != null && uri.startsWith(PanelSite.ORIGIN + "/")) {
                    recover(current, "local load failed");
                } else if (uri != null) {
                    view.post(() -> {
                        if (current == session && current.isOpen())
                            current.loadUri(PanelSite.ORIGIN + "/?error=network");
                    });
                }
                return null;
            }
        });
        session.open(GeckoRuntime.getDefault(getApplicationContext()));
        view.setSession(session);
        session.loadUri(PanelSite.ORIGIN + "/");
    }

    private void recover(GeckoSession current, String reason) {
        if (current != session || isFinishing() || isDestroyed()) return;
        long ageMs = SystemClock.elapsedRealtime() - openedAt;
        retryMs = ageMs >= 60000 ? 1000 : Math.min(30000, Math.max(1000, retryMs * 2));
        Log.e(TAG, "Gecko content " + reason + " after " + ageMs + "ms, retry in " + retryMs + "ms");
        view.removeCallbacks(reopen);
        view.postDelayed(reopen, retryMs);
    }

    private void logMemory() {
        try {
            ActivityManager manager = getSystemService(ActivityManager.class);
            ActivityManager.MemoryInfo ram = new ActivityManager.MemoryInfo();
            manager.getMemoryInfo(ram);
            StringBuilder line = new StringBuilder("availableKB=").append(ram.availMem / 1024)
                .append(" lowMemory=").append(ram.lowMemory);
            boolean trim = false;
            var processes = manager.getRunningAppProcesses();
            if (processes != null) for (var process : processes) {
                if (!process.processName.startsWith(getPackageName() + ":tab")) continue;
                var info = manager.getProcessMemoryInfo(new int[]{process.pid});
                if (info.length == 0) continue;
                int kb = info[0].getTotalPss();
                line.append(" pid=").append(process.pid).append(" tabPssKB=").append(kb);
                if (kb >= TRIM_TAB_KB) trim = true;
            }
            if (trim) {
                // Ask Gecko to reclaim caches without interrupting an active keypad or command.
                new MemoryController().onLowMemory();
                line.append(" requestedGeckoTrim=true");
            }
            Log.i(TAG, line.toString());
        } catch (RuntimeException error) {
            Log.w(TAG, "Memory sample unavailable", error);
        }
    }

    @Override public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        Log.w(TAG, "onTrimMemory level=" + level);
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
        if (session != null) openPanel();
    }

    @Override protected void onDestroy() {
        diagnostics.shutdownNow();
        if (view != null) {
            view.removeCallbacks(controls);
            view.removeCallbacks(reopen);
            view.releaseSession();
        }
        if (session != null && session.isOpen()) session.close();
        session = null;
        if (site != null) {
            try { site.close(); } catch (IOException ignored) {}
        }
        super.onDestroy();
    }
}
