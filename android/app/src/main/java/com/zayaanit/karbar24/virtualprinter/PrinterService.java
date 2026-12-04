package com.zayaanit.karbar24.virtualprinter;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;

/**
 * Keeps the printer listening while the app is in the background or its screen is closed, the way a real printer
 * stays on. Shows the ongoing "Printer ready" notification with a Turn off button, and holds a Wi-Fi lock so a POS on
 * another device can still reach it while the screen is off.
 */
public class PrinterService extends Service {

    static final String ACTION_START = "com.zayaanit.karbar24.virtualprinter.START";
    static final String ACTION_STOP = "com.zayaanit.karbar24.virtualprinter.STOP";
    static final String EXTRA_ADDRESS = "address";
    static final String CHANNEL_PRINTER = "printer";
    static final String CHANNEL_EVENTS = "events";
    private static final int NOTIFICATION_ID = 9100;
    private static final int PENDING_NOTIFICATION_ID = 9101;

    private WifiManager.WifiLock wifiLock;

    static void createChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel printer = new NotificationChannel(CHANNEL_PRINTER, "Printer status", NotificationManager.IMPORTANCE_LOW);
        printer.setDescription("Shows that the virtual printer is on and its address.");
        printer.setShowBadge(false);
        NotificationChannel events = new NotificationChannel(CHANNEL_EVENTS, "Prints and drawer", NotificationManager.IMPORTANCE_DEFAULT);
        events.setDescription("A receipt printed, the drawer opened, or something needs your attention.");
        manager.createNotificationChannel(printer);
        manager.createNotificationChannel(events);
    }

    static PendingIntent openApp(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels(this);
        PrinterServer.get(this).setPendingListener(this::notifyPending);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        PrinterServer server = PrinterServer.get(this);
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            server.stopFromOutside();
            shutDown();
            return START_NOT_STICKY;
        }
        String address = intent != null ? intent.getStringExtra(EXTRA_ADDRESS) : null;
        if (intent == null) {
            // Android restarted the service after ending the app's process: listen again where we were.
            if (!server.wasRunning()) {
                shutDown();
                return START_NOT_STICKY;
            }
            try {
                server.start(server.savedHost(), server.savedPort());
            } catch (Exception e) {
                shutDown();
                return START_NOT_STICKY;
            }
        }
        if (address == null) address = server.getHost() + ":" + server.getPort();
        try {
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, statusNotification(address), type);
        } catch (Exception e) {
            // Android did not allow a foreground service right now; the printer still runs while the app is open.
            stopSelf();
            return START_NOT_STICKY;
        }
        holdWifi();
        return START_STICKY;
    }

    private Notification statusNotification(String address) {
        Intent stop = new Intent(this, PrinterService.class).setAction(ACTION_STOP);
        PendingIntent stopIntent = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_PRINTER)
            .setSmallIcon(R.drawable.ic_stat_printer)
            .setContentTitle("Printer ready")
            .setContentText("Your POS can print to " + address)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openApp(this))
            .addAction(0, "Turn off", stopIntent)
            .build();
    }

    private void notifyPending() {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return;
        Notification note = new NotificationCompat.Builder(this, CHANNEL_EVENTS)
            .setSmallIcon(R.drawable.ic_stat_printer)
            .setContentTitle("A receipt arrived")
            .setContentText("Open K24 Virtual Printer to see it and save the PDF.")
            .setAutoCancel(true)
            .setContentIntent(openApp(this))
            .build();
        try {
            NotificationManagerCompat.from(this).notify(PENDING_NOTIFICATION_ID, note);
        } catch (SecurityException ignored) {
            // Notifications not allowed.
        }
    }

    @SuppressWarnings("deprecation")
    private void holdWifi() {
        if (wifiLock != null) return;
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi == null) return;
        int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
        wifiLock = wifi.createWifiLock(mode, "k24:printer");
        wifiLock.setReferenceCounted(false);
        wifiLock.acquire();
    }

    private void shutDown() {
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        wifiLock = null;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
