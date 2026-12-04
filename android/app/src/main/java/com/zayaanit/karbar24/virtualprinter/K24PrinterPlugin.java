package com.zayaanit.karbar24.virtualprinter;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.BindException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The bridge between the app's screen (JavaScript, which runs the shared printer code) and Android: the network
 * socket, the foreground service, files, sharing and notifications. Used from src/mobile/bridge.mjs.
 */
@CapacitorPlugin(
    name = "K24Printer",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
public class K24PrinterPlugin extends Plugin implements PrinterServer.Listener {

    private static final String FOLDER = "Receipts";
    private static final String DOWNLOADS_FOLDER = "K24 Virtual Printer";
    private final AtomicInteger notificationId = new AtomicInteger(100);

    @Override
    public void load() {
        PrinterService.createChannels(getContext());
        PrinterServer.get(getContext()).setListener(this);
    }

    @Override
    protected void handleOnDestroy() {
        // From now on prints are kept for later, until the app's screen comes back.
        PrinterServer.get(getContext()).clearListener(this);
        super.handleOnDestroy();
    }

    // ----- events to JavaScript ------------------------------------------------------------------------------------

    @Override
    public void onConnection(int id, String remote) {
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("remote", remote);
        notifyListeners("connection", data);
    }

    @Override
    public void onData(int id, byte[] bytes) {
        JSObject data = new JSObject();
        data.put("id", id);
        data.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
        notifyListeners("data", data);
    }

    @Override
    public void onClosed(int id) {
        JSObject data = new JSObject();
        data.put("id", id);
        notifyListeners("closed", data);
    }

    @Override
    public void onStopped() {
        notifyListeners("stopped", new JSObject());
    }

    // ----- the printer ---------------------------------------------------------------------------------------------

    @PluginMethod
    public void info(PluginCall call) {
        JSObject result = new JSObject();
        result.put("folder", receiptsDir().getAbsolutePath());
        result.put("canSaveToDownloads", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        PowerManager power = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        boolean ignoring = power != null && power.isIgnoringBatteryOptimizations(getContext().getPackageName());
        result.put("batteryRestricted", !ignoring);
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        String host = call.getString("host", "127.0.0.1");
        int port = call.getInt("port", 9100);
        PrinterServer server = PrinterServer.get(getContext());
        try {
            server.start(host, port);
        } catch (BindException e) {
            String message = e.getMessage() == null ? "" : e.getMessage();
            if (message.contains("EACCES") || message.contains("ermission")) call.reject(message, "EACCES");
            else call.reject("Port " + port + " is already in use.", "EADDRINUSE");
            return;
        } catch (SecurityException e) {
            call.reject(e.getMessage(), "EACCES");
            return;
        } catch (IOException e) {
            call.reject(e.getMessage(), "EUNKNOWN");
            return;
        }
        String shown = "0.0.0.0".equals(host) ? firstAddress() : host;
        Intent intent = new Intent(getContext(), PrinterService.class)
            .setAction(PrinterService.ACTION_START)
            .putExtra(PrinterService.EXTRA_ADDRESS, shown + ":" + port);
        try {
            ContextCompat.startForegroundService(getContext(), intent);
        } catch (Exception ignored) {
            // Started while in the background: the printer still listens while the app runs.
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        PrinterServer.get(getContext()).stop();
        getContext().stopService(new Intent(getContext(), PrinterService.class));
        call.resolve();
    }

    @PluginMethod
    public void write(PluginCall call) {
        Integer id = call.getInt("id");
        String data = call.getString("data", "");
        if (id == null) {
            call.reject("No connection id.");
            return;
        }
        try {
            PrinterServer.get(getContext()).write(id, Base64.decode(data, Base64.DEFAULT));
            call.resolve();
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void close(PluginCall call) {
        Integer id = call.getInt("id");
        if (id != null) PrinterServer.get(getContext()).close(id);
        call.resolve();
    }

    @PluginMethod
    public void takePending(PluginCall call) {
        JSArray jobs = new JSArray();
        for (PrinterServer.Pending pending : PrinterServer.get(getContext()).takePending()) {
            JSObject job = new JSObject();
            job.put("receivedAt", pending.receivedAt);
            job.put("remote", pending.remote);
            job.put("data", Base64.encodeToString(pending.data, Base64.NO_WRAP));
            jobs.put(job);
        }
        JSObject result = new JSObject();
        result.put("jobs", jobs);
        call.resolve(result);
    }

    @PluginMethod
    public void sendToSelf(PluginCall call) {
        int port = call.getInt("port", 9100);
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        new Thread(() -> {
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress("127.0.0.1", port), 5000);
                OutputStream out = socket.getOutputStream();
                out.write(data);
                out.flush();
                socket.shutdownOutput();
                call.resolve();
            } catch (IOException e) {
                call.reject(e.getMessage());
            }
        }, "k24-test").start();
    }

    // ----- network ---------------------------------------------------------------------------------------------------

    private static List<String> addresses() {
        List<String> found = new ArrayList<>();
        List<String> wifi = new ArrayList<>();
        try {
            for (NetworkInterface face : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!face.isUp() || face.isLoopback()) continue;
                for (InetAddress address : Collections.list(face.getInetAddresses())) {
                    if (!(address instanceof Inet4Address) || address.isLoopbackAddress()) continue;
                    String text = address.getHostAddress();
                    if (face.getName().startsWith("wlan") || face.getName().startsWith("eth")) wifi.add(text);
                    else found.add(text);
                }
            }
        } catch (Exception ignored) {
            // No network.
        }
        wifi.sort((a, b) -> Boolean.compare(b.startsWith("192.168."), a.startsWith("192.168.")));
        wifi.addAll(found);
        return wifi;
    }

    private static String firstAddress() {
        List<String> all = addresses();
        return all.isEmpty() ? "127.0.0.1" : all.get(0);
    }

    @PluginMethod
    public void networkAddresses(PluginCall call) {
        JSObject result = new JSObject();
        result.put("addresses", new JSArray(addresses()));
        call.resolve(result);
    }

    @PluginMethod
    public void findFreePort(PluginCall call) {
        int from = call.getInt("from", 9101);
        JSObject result = new JSObject();
        for (int port = Math.max(1025, from); port < from + 50 && port <= 65535; port++) {
            try (ServerSocket probe = new ServerSocket()) {
                probe.setReuseAddress(false);
                probe.bind(new InetSocketAddress("0.0.0.0", port));
                result.put("port", port);
                call.resolve(result);
                return;
            } catch (IOException ignored) {
                // Taken: try the next one.
            }
        }
        result.put("port", JSObject.NULL);
        call.resolve(result);
    }

    // ----- files -------------------------------------------------------------------------------------------------------

    private File receiptsDir() {
        File base = getContext().getExternalFilesDir(null);
        File dir = new File(base != null ? base : getContext().getFilesDir(), FOLDER);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = new File(call.getString("name", "receipt.pdf")).getName();
        String mime = call.getString("mime", "application/octet-stream");
        byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        boolean toDownloads = Boolean.TRUE.equals(call.getBoolean("toDownloads", false));
        File target = new File(receiptsDir(), name);
        try (FileOutputStream out = new FileOutputStream(target)) {
            out.write(data);
        } catch (IOException e) {
            call.reject(e.getMessage());
            return;
        }
        if (toDownloads && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOADS_FOLDER);
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out != null) out.write(data);
                    }
                }
            } catch (Exception ignored) {
                // The copy in Downloads is extra; the app's own copy is saved.
            }
        }
        JSObject result = new JSObject();
        result.put("path", target.getAbsolutePath());
        call.resolve(result);
    }

    private Uri shareableUri(String path) {
        File file = new File(path);
        if (!file.getAbsolutePath().startsWith(receiptsDir().getAbsolutePath()) || !file.exists()) return null;
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        Uri uri = shareableUri(call.getString("path", ""));
        if (uri == null) {
            call.reject("The PDF is no longer on this device.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, call.getString("mime", "application/pdf"))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No app on this device can open PDFs. Use Share instead.");
        }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        Uri uri = shareableUri(call.getString("path", ""));
        if (uri == null) {
            call.reject("The PDF is no longer on this device.");
            return;
        }
        Intent send = new Intent(Intent.ACTION_SEND)
            .setType(call.getString("mime", "application/pdf"))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_SUBJECT, call.getString("title", "Receipt"))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri("", uri));
        Intent chooser = Intent.createChooser(send, "Share receipt").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(chooser);
        call.resolve();
    }

    // ----- helpers for the person --------------------------------------------------------------------------------------

    @PluginMethod
    public void notify(PluginCall call) {
        if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            call.resolve();
            return;
        }
        NotificationCompat.Builder note = new NotificationCompat.Builder(getContext(), PrinterService.CHANNEL_EVENTS)
            .setSmallIcon(R.drawable.ic_stat_printer)
            .setContentTitle(call.getString("title", "K24 Virtual Printer"))
            .setContentText(call.getString("body", ""))
            .setStyle(new NotificationCompat.BigTextStyle().bigText(call.getString("body", "")))
            .setAutoCancel(true)
            .setContentIntent(PrinterService.openApp(getContext()));
        try {
            NotificationManagerCompat.from(getContext()).notify(notificationId.getAndIncrement(), note.build());
        } catch (SecurityException ignored) {
            // Notifications not allowed.
        }
        call.resolve();
    }

    @PluginMethod
    public void copy(PluginCall call) {
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard != null) clipboard.setPrimaryClip(ClipData.newPlainText("K24 Virtual Printer", call.getString("text", "")));
        call.resolve();
    }

    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(details);
        }
        call.resolve();
    }
}
