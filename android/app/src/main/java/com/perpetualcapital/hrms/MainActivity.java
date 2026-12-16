package com.perpetualcapital.hrms;

import android.app.AlertDialog;
import android.content.Intent;
import android.provider.Settings;

import com.getcapacitor.BridgeActivity;

/**
 * The HRMS app. For attendance security it does not run while the phone's Developer options
 * are on (they allow fake GPS locations and app debugging). Every time the app comes to the
 * front it checks again, so turning Developer options off and coming back opens the app.
 */
public class MainActivity extends BridgeActivity {
    private AlertDialog blocker;

    private boolean developerOptionsOn() {
        try {
            return Settings.Global.getInt(getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) != 0
                || Settings.Global.getInt(getContentResolver(), Settings.Global.ADB_ENABLED, 0) != 0;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (!developerOptionsOn()) {
            if (blocker != null) { blocker.dismiss(); blocker = null; }
            return;
        }
        if (blocker != null && blocker.isShowing()) return;
        blocker = new AlertDialog.Builder(this)
            .setTitle("Turn off Developer options")
            .setMessage("For attendance security, this app does not work while Developer options (or USB debugging) are on.\n\n"
                + "Open Settings → System → Developer options, switch them off, then come back to the app.")
            .setCancelable(false)
            .setPositiveButton("Open settings", (d, w) -> {
                blocker = null;
                try { startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)); }
                catch (Exception e) { startActivity(new Intent(Settings.ACTION_SETTINGS)); }
            })
            .setNegativeButton("Close app", (d, w) -> { blocker = null; finishAffinity(); })
            .show();
    }
}
