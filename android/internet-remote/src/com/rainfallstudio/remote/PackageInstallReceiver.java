package com.rainfallstudio.remote;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** Lets the system package installer show its confirmation screen after a PackageInstaller commit. */
public final class PackageInstallReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            UpdateManager.markStatus(context, UpdateManager.STATUS_USER_ACTION);
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(confirm);
            }
        } else if (status == PackageInstaller.STATUS_SUCCESS) {
            UpdateManager.markStatus(context, UpdateManager.STATUS_SUCCESS);
        } else if (status >= PackageInstaller.STATUS_FAILURE) {
            UpdateManager.markStatus(context, UpdateManager.STATUS_FAILED);
        }
    }
}
