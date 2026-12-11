package com.mmmunch.kitchen;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Prints order tickets on a network receipt printer (ESC/POS on port 9100), for the kitchen page.
 * A web page can't reach a printer itself, so the page hands the ticket to the app as
 * window.KitchenPrinter. Only our own page may use it, and only for a printer on the local network.
 *
 * A ticket is JSON: {"lines": [{"t": "text", "big": true, "bold": true, "center": true}, ...]}.
 * The result comes back to the page as window.KitchenPrinted(id, ok, error).
 */
final class PrinterBridge {
    static final String NAME = "KitchenPrinter";
    private static final String PREFS = "printer";
    private static final String KEY_ADDRESS = "address";
    // The printer connected on 2026-12-11. Changeable on the kitchen screen's Printer button.
    private static final String DEFAULT_ADDRESS = "192.168.8.27";
    private static final int PORT = 9100;
    private static final int TIMEOUT_MS = 5000;

    private final Context context;
    private final WebView web;
    private final String host;
    // One ticket at a time, so two never print into each other.
    private final ExecutorService queue = Executors.newSingleThreadExecutor();
    // The page now showing, kept by MainActivity: a JavaScript call runs on its own thread, where the WebView can't be asked.
    volatile String pageHost;

    PrinterBridge(Context context, WebView web, String host) {
        this.context = context;
        this.web = web;
        this.host = host;
    }

    private boolean ours() {
        return host.equals(pageHost);
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public String address() {
        if (!ours()) return "";
        return prefs().getString(KEY_ADDRESS, DEFAULT_ADDRESS);
    }

    /** Saves the printer's address. Returns "" when saved, or what's wrong with it. */
    @JavascriptInterface
    public String setAddress(String address) {
        if (!ours()) return "Not allowed here.";
        String a = address == null ? "" : address.trim();
        if (!isLocal(a)) return "Use the printer's address on this network, like 192.168.8.27.";
        prefs().edit().putString(KEY_ADDRESS, a).apply();
        return "";
    }

    @JavascriptInterface
    public void print(String ticket, String id) {
        if (!ours()) return;
        final String address = prefs().getString(KEY_ADDRESS, DEFAULT_ADDRESS);
        queue.execute(() -> {
            String error = null;
            try {
                byte[] bytes = encode(new JSONObject(ticket));
                try (Socket socket = new Socket()) {
                    socket.connect(new InetSocketAddress(address, PORT), TIMEOUT_MS);
                    socket.setSoTimeout(TIMEOUT_MS);
                    OutputStream out = socket.getOutputStream();
                    out.write(bytes);
                    out.flush();
                }
            } catch (java.net.SocketTimeoutException | java.net.ConnectException | java.net.NoRouteToHostException e) {
                error = "The printer at " + address + " didn't answer. Check it's on and on the same Wi-Fi.";
            } catch (Exception e) {
                error = "Printing failed: " + e.getMessage();
            }
            reply(id, error);
        });
    }

    private void reply(String id, String error) {
        String js = "window.KitchenPrinted && window.KitchenPrinted(" + JSONObject.quote(id == null ? "" : id) + ","
                + (error == null) + "," + JSONObject.quote(error == null ? "" : error) + ")";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    /** Only a private IPv4 address: the app is never a way to reach anything else. */
    static boolean isLocal(String a) {
        String[] p = a.split("\\.", -1);
        if (p.length != 4) return false;
        int[] n = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!p[i].matches("\\d{1,3}")) return false;
            n[i] = Integer.parseInt(p[i]);
            if (n[i] > 255) return false;
        }
        return n[0] == 10 || (n[0] == 172 && n[1] >= 16 && n[1] <= 31) || (n[0] == 192 && n[1] == 168);
    }

    private static final byte ESC = 0x1b, GS = 0x1d;

    /** The ticket's bytes, once per copy ("copies", 1 to 3), each copy cut off. */
    static byte[] encode(JSONObject ticket) throws Exception {
        byte[] one = encodeOne(ticket);
        int copies = Math.max(1, Math.min(3, ticket.optInt("copies", 1)));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (int c = 0; c < copies; c++) out.write(one);
        return out.toByteArray();
    }

    private static byte[] encodeOne(JSONObject ticket) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(new byte[]{ESC, '@'}); // start afresh
        JSONArray lines = ticket.optJSONArray("lines");
        for (int i = 0; lines != null && i < lines.length(); i++) {
            JSONObject l = lines.getJSONObject(i);
            out.write(new byte[]{ESC, 'a', (byte) (l.optBoolean("center") ? 1 : 0)});
            out.write(new byte[]{ESC, 'E', (byte) (l.optBoolean("bold") ? 1 : 0)});
            // big: double width and height; tall: double height only. invert: white on black.
            out.write(new byte[]{GS, '!', (byte) (l.optBoolean("big") ? 0x11 : l.optBoolean("tall") ? 0x01 : 0x00)});
            out.write(new byte[]{GS, 'B', (byte) (l.optBoolean("invert") ? 1 : 0)});
            out.write(plain(l.optString("t")).getBytes(StandardCharsets.US_ASCII));
            out.write('\n');
        }
        out.write(new byte[]{GS, '!', 0, GS, 'B', 0, ESC, 'E', 0, ESC, 'a', 0});
        out.write(new byte[]{GS, 'V', 66, 4}); // feed past the cutter, then cut
        return out.toByteArray();
    }

    /** Receipt printers only know plain letters well: "×" becomes "x", "é" becomes "e", and so on. */
    static String plain(String s) {
        String t = s.replace('×', 'x').replace('·', '-').replace('–', '-').replace('—', '-')
                .replace('‘', '\'').replace('’', '\'').replace('“', '"').replace('”', '"').replace('…', '.');
        t = Normalizer.normalize(t, Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        StringBuilder b = new StringBuilder(t.length());
        // By code point, so an emoji (two chars in Java) becomes one "?".
        t.codePoints().forEach(c -> b.append(c >= 32 && c < 127 ? (char) c : '?'));
        return b.toString();
    }
}
