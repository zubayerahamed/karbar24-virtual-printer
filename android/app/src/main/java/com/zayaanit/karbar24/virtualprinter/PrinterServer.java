package com.zayaanit.karbar24.virtualprinter;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The pretend printer's network socket: a raw TCP listener, like a LAN thermal printer on port 9100.
 *
 * While the app's screen is alive, every byte goes straight to the JavaScript printer code (the same decoder the
 * desktop app uses) through {@link Listener}. When the screen is gone (the app was swiped away but the foreground
 * service keeps running), whole print jobs are kept as files in "pending" and handed over the next time the app
 * opens. Status questions still get a plain "all fine" answer then, so the POS does not hang.
 */
public final class PrinterServer {

    public interface Listener {
        void onConnection(int id, String remote);

        void onData(int id, byte[] data);

        void onClosed(int id);

        void onStopped();
    }

    /** Called when a print was kept for later because the app's screen was closed. */
    public interface PendingListener {
        void onPendingJob();
    }

    static final int MAX_JOB_BYTES = 16 * 1024 * 1024;
    private static final int SOCKET_TIMEOUT_MS = 120_000;
    private static final int MAX_CONNECTIONS = 16;
    private static final String PREFS = "k24-printer";

    private static PrinterServer instance;

    private final Context context;
    private final Map<Integer, Socket> sockets = new ConcurrentHashMap<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private volatile Listener listener;
    private volatile PendingListener pendingListener;
    private ServerSocket server;
    private String host = "127.0.0.1";
    private int port = 9100;

    private PrinterServer(Context context) {
        this.context = context.getApplicationContext();
    }

    public static synchronized PrinterServer get(Context context) {
        if (instance == null) instance = new PrinterServer(context);
        return instance;
    }

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    /** Only the plugin that is still attached may detach: a newer screen may already have taken over. */
    public synchronized void clearListener(Listener old) {
        if (listener == old) listener = null;
    }

    public void setPendingListener(PendingListener pendingListener) {
        this.pendingListener = pendingListener;
    }

    public synchronized boolean isRunning() {
        return server != null && !server.isClosed();
    }

    public synchronized String getHost() {
        return host;
    }

    public synchronized int getPort() {
        return port;
    }

    /** Starts listening. Throws java.net.BindException when another app has the port. */
    public synchronized void start(String host, int port) throws IOException {
        stopSocketsOnly();
        ServerSocket socket = new ServerSocket();
        socket.setReuseAddress(true);
        socket.bind(new InetSocketAddress(InetAddress.getByName(host), port), MAX_CONNECTIONS);
        this.server = socket;
        this.host = host;
        this.port = port;
        prefs().edit().putBoolean("running", true).putString("host", host).putInt("port", port).apply();
        Thread accept = new Thread(() -> acceptLoop(socket), "k24-accept");
        accept.setDaemon(true);
        accept.start();
    }

    /** Stops listening and hangs up on everyone, like switching the printer off. */
    public synchronized void stop() {
        prefs().edit().putBoolean("running", false).apply();
        stopSocketsOnly();
    }

    /** Turned off from the notification: tells the app's screen, if it is there. */
    public void stopFromOutside() {
        stop();
        Listener current = listener;
        if (current != null) current.onStopped();
    }

    /** The last place the app listened, for restarting after Android restarted the service. */
    public boolean wasRunning() {
        return prefs().getBoolean("running", false);
    }

    public String savedHost() {
        return prefs().getString("host", "127.0.0.1");
    }

    public int savedPort() {
        return prefs().getInt("port", 9100);
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void stopSocketsOnly() {
        if (server != null) {
            try {
                server.close();
            } catch (IOException ignored) {
                // Already closed.
            }
            server = null;
        }
        for (Socket socket : sockets.values()) {
            try {
                socket.close();
            } catch (IOException ignored) {
                // Already closed.
            }
        }
        sockets.clear();
    }

    public void write(int id, byte[] data) throws IOException {
        Socket socket = sockets.get(id);
        if (socket == null || socket.isClosed()) return;
        OutputStream out = socket.getOutputStream();
        synchronized (socket) {
            out.write(data);
            out.flush();
        }
    }

    public void close(int id) {
        Socket socket = sockets.remove(id);
        if (socket == null) return;
        try {
            socket.close();
        } catch (IOException ignored) {
            // Already closed.
        }
    }

    private void acceptLoop(ServerSocket socket) {
        while (!socket.isClosed()) {
            try {
                Socket client = socket.accept();
                if (sockets.size() >= MAX_CONNECTIONS) {
                    client.close();
                    continue;
                }
                int id = nextId.getAndIncrement();
                sockets.put(id, client);
                Thread reader = new Thread(() -> serve(id, client), "k24-conn-" + id);
                reader.setDaemon(true);
                reader.start();
            } catch (IOException e) {
                // Closed by stop(), or a failed accept: the loop condition decides.
            }
        }
    }

    private void serve(int id, Socket client) {
        String remote = client.getInetAddress() != null ? client.getInetAddress().getHostAddress() : "";
        if (remote.startsWith("::ffff:")) remote = remote.substring(7);
        boolean announced = false;
        ByteArrayOutputStream kept = new ByteArrayOutputStream();
        try {
            client.setSoTimeout(SOCKET_TIMEOUT_MS);
            client.setTcpNoDelay(true);
            InputStream in = client.getInputStream();
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                byte[] chunk = java.util.Arrays.copyOf(buffer, read);
                Listener current = listener;
                if (current != null) {
                    if (!announced) {
                        current.onConnection(id, remote);
                        announced = true;
                    }
                    current.onData(id, chunk);
                } else {
                    if (kept.size() + read > MAX_JOB_BYTES) break;
                    kept.write(chunk);
                    answerStatusAlone(id, chunk);
                }
            }
        } catch (IOException ignored) {
            // The sender hung up or timed out.
        } finally {
            sockets.remove(id);
            try {
                client.close();
            } catch (IOException ignored) {
                // Already closed.
            }
            Listener current = listener;
            if (announced && current != null) current.onClosed(id);
            if (kept.size() > 0) keepForLater(remote, kept.toByteArray());
        }
    }

    /** Without the app's screen there is no decoder: answer "printer fine, drawer closed" to status questions. */
    private void answerStatusAlone(int id, byte[] chunk) {
        for (int i = 0; i + 2 < chunk.length; i++) {
            try {
                if (chunk[i] == 0x10 && chunk[i + 1] == 0x04) write(id, new byte[] {0x12});
                else if (chunk[i] == 0x1d && chunk[i + 1] == 0x72) write(id, new byte[] {0x00});
            } catch (IOException ignored) {
                return;
            }
        }
    }

    private File pendingDir() {
        File dir = new File(context.getFilesDir(), "pending");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private void keepForLater(String remote, byte[] data) {
        long now = System.currentTimeMillis();
        File dir = pendingDir();
        String base = now + "-" + nextId.getAndIncrement();
        try (FileOutputStream out = new FileOutputStream(new File(dir, base + ".bin"))) {
            out.write(data);
        } catch (IOException e) {
            return;
        }
        try (FileOutputStream out = new FileOutputStream(new File(dir, base + ".meta"))) {
            out.write((now + "\n" + remote).getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // The time and sender are only nice to have.
        }
        PendingListener current = pendingListener;
        if (current != null) current.onPendingJob();
    }

    /** Pending prints, oldest first. Each is removed once read. */
    public synchronized java.util.List<Pending> takePending() {
        java.util.List<Pending> out = new java.util.ArrayList<>();
        File[] files = pendingDir().listFiles((dir, name) -> name.endsWith(".bin"));
        if (files == null) return out;
        java.util.Arrays.sort(files, (a, b) -> a.getName().compareTo(b.getName()));
        for (File file : files) {
            String base = file.getName().substring(0, file.getName().length() - 4);
            File meta = new File(file.getParentFile(), base + ".meta");
            Pending pending = new Pending();
            pending.receivedAt = file.lastModified();
            pending.remote = "";
            try {
                pending.data = java.nio.file.Files.readAllBytes(file.toPath());
                if (meta.exists()) {
                    String[] lines = new String(java.nio.file.Files.readAllBytes(meta.toPath()), StandardCharsets.UTF_8).split("\n", 2);
                    pending.receivedAt = Long.parseLong(lines[0].trim());
                    if (lines.length > 1) pending.remote = lines[1].trim();
                }
                out.add(pending);
            } catch (IOException | NumberFormatException ignored) {
                // A broken leftover: drop it.
            }
            file.delete();
            meta.delete();
        }
        return out;
    }

    public static final class Pending {
        public long receivedAt;
        public String remote;
        public byte[] data;
    }
}
