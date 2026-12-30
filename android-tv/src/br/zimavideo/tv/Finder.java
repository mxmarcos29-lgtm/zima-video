package br.zimavideo.tv;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Acha o Zima Video na rede local: pergunta a cada endereço da faixa da TV (até 254) se ele responde na porta 8096. */
class Finder extends Thread {
    static final int PORT = 8096;
    interface Listener { void found(String url); void done(List<String> urls); }

    private final Listener listener;
    private volatile boolean stop;
    Finder(Listener l) { listener = l; setDaemon(true); }
    void cancel() { stop = true; }

    @Override public void run() {
        final List<String> out = Collections.synchronizedList(new ArrayList<String>());
        List<String> ips = addresses();
        ExecutorService pool = Executors.newFixedThreadPool(32);
        final CountDownLatch left = new CountDownLatch(ips.size());
        for (final String ip : ips) {
            pool.execute(new Runnable() { public void run() {
                try {
                    if (!stop && isZima(ip, PORT)) { String u = "http://" + ip + ":" + PORT; out.add(u); if (!stop) listener.found(u); }
                } finally { left.countDown(); }
            } });
        }
        try { left.await(40, TimeUnit.SECONDS); } catch (InterruptedException e) { /* encerra */ }
        pool.shutdownNow();
        if (!stop) listener.done(new ArrayList<String>(out));
    }

    /** Endereços da mesma faixa /24 de cada placa de rede da TV. */
    static List<String> addresses() {
        List<String> ips = new ArrayList<String>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InterfaceAddress a : n.getInterfaceAddresses()) {
                    InetAddress me = a.getAddress();
                    if (!(me instanceof Inet4Address) || !me.isSiteLocalAddress()) continue;
                    String own = me.getHostAddress(); String net = own.substring(0, own.lastIndexOf('.') + 1);
                    for (int i = 1; i < 255; i++) if (!(net + i).equals(own) && !ips.contains(net + i)) ips.add(net + i);
                }
            }
        } catch (Exception e) { /* sem rede: devolve o que tiver */ }
        return ips;
    }

    static boolean isZima(String ip, int port) {
        Socket s = new Socket();
        try { s.connect(new InetSocketAddress(ip, port), 700); } catch (Exception e) { return false; } finally { try { s.close(); } catch (Exception e) { /* fechado */ } }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + ip + ":" + port + "/api/config").openConnection();
            c.setConnectTimeout(1500); c.setReadTimeout(4000);
            if (c.getResponseCode() == 401) { String w = c.getHeaderField("WWW-Authenticate"); return w != null && w.contains("Zima Video"); }
            if (c.getResponseCode() != 200) return false;
            byte[] b = new byte[2048]; int n = 0; int r; InputStream in = c.getInputStream();
            while (n < b.length && (r = in.read(b, n, b.length - n)) > 0) n += r;
            String t = new String(b, 0, n, "UTF-8");
            return t.contains("\"thumbnails\"") && t.contains("\"hwaccel\""); // o Jellyfin também usa a 8096
        } catch (Exception e) { return false; } finally { if (c != null) c.disconnect(); }
    }
}
