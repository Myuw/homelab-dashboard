package local.homelab.panel;

import android.content.res.AssetManager;
import android.util.Log;
import java.io.*;
import java.net.*;
import java.util.concurrent.*;
import static java.nio.charset.StandardCharsets.US_ASCII;

/** Static assets for the panel and its same-origin OAuth callback. */
final class PanelSite implements Closeable {
    static final String HOST = "127.0.0.1";
    static final int PORT = 8765;
    static final String ORIGIN = "http://" + HOST + ":" + PORT;
    private final ServerSocket server;
    private final AssetManager assets;

    PanelSite(AssetManager assets) throws IOException {
        this.assets = assets;
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(InetAddress.getByName(HOST), PORT));
        new Thread(this::accept, "panel-assets").start();
    }

    private void accept() {
        // Backpressure on the listener instead of queueing open sockets between reloads.
        var workers = new ThreadPoolExecutor(0, 8, 30, TimeUnit.SECONDS,
            new SynchronousQueue<>(), new ThreadPoolExecutor.CallerRunsPolicy());
        try {
            while (!server.isClosed()) {
                try {
                    Socket socket = server.accept();
                    workers.execute(() -> serve(socket));
                } catch (IOException error) {
                    if (server.isClosed()) break;
                    Log.w("PanelSite", "Retrying asset listener", error);
                    android.os.SystemClock.sleep(1000);
                }
            }
        } finally {
            workers.shutdown();
        }
    }

    private void serve(Socket client) {
        try (Socket socket = client) {
            socket.setSoTimeout(5000);
            BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), US_ASCII));
            String request = reader.readLine();
            if (request == null || !request.startsWith("GET /")) return;
            String path = request.split(" ", 3)[1].split("[?]", 2)[0].substring(1);
            boolean validHost = false;
            for (String line; (line = reader.readLine()) != null && !line.isEmpty();) {
                if (line.equalsIgnoreCase("Host: " + HOST + ":" + PORT)) validHost = true;
            }
            if (!validHost) return;
            if (path.isEmpty()) path = "index.html";
            OutputStream out = socket.getOutputStream();
            if (!path.matches("index[.]html|frame[.]js|js/[a-z0-9]+[.]js|css/panel[.]css")) {
                out.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n".getBytes(US_ASCII));
                return;
            }
            String type = path.endsWith(".js") ? "application/javascript" :
                    path.endsWith(".css") ? "text/css" : "text/html";
            try (InputStream input = assets.open(path)) {
                out.write(("HTTP/1.1 200 OK\r\nContent-Type: " + type + "; charset=utf-8\r\n" +
                    "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n" +
                    "X-Frame-Options: DENY\r\nConnection: close\r\n\r\n").getBytes(US_ASCII));
                byte[] buffer = new byte[8192];
                for (int n; (n = input.read(buffer)) != -1;) out.write(buffer, 0, n);
            }
        } catch (IOException ignored) {
            // An in-flight request can close when the browser navigates to Home Assistant.
        }
    }

    @Override public void close() throws IOException {
        server.close();
    }
}
