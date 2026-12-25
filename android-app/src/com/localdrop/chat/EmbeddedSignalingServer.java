package com.localdrop.chat;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.wifi.WifiManager;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lightweight embedded HTTP + RFC-6455 WebSocket signaling server & UDP discovery responder
 * so Android phones can chat and transfer P2P files on ANY Wi-Fi or Hotspot without a PC.
 */
public final class EmbeddedSignalingServer {
    public static final int DEFAULT_PORT = 3000;
    public static final int DISCOVERY_UDP_PORT = 3001;
    public static final int APP_VERSION_CODE = 16;
    public static final String DISCOVER_MAGIC = "NAQIL_DISCOVER";

    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final Set<String> RELAY_TYPES = new HashSet<>(Arrays.asList(
        "connect-request",
        "connect-response",
        "webrtc-offer",
        "webrtc-answer",
        "ice-candidate",
        "peer-hangup"
    ));

    private static final class PeerClient {
        volatile String deviceId;
        volatile String name;
        volatile String room = "local-lan";
        final Socket socket;
        final OutputStream out;
        final Object sendLock = new Object();
        volatile boolean closed;

        PeerClient(Socket socket, OutputStream out) {
            this.socket = socket;
            this.out = out;
        }

        void sendText(String text) {
            if (closed) return;
            sendFrame(0x81, text.getBytes(StandardCharsets.UTF_8));
        }

        void sendPong(byte[] payload) {
            if (closed) return;
            sendFrame(0x8A, payload != null ? payload : new byte[0]);
        }

        void sendPing() {
            if (closed) return;
            sendFrame(0x89, new byte[0]);
        }

        private void sendFrame(int opcode, byte[] payload) {
            synchronized (sendLock) {
                if (closed) return;
                try {
                    int len = payload.length;
                    byte[] header;
                    if (len < 126) {
                        header = new byte[] { (byte) opcode, (byte) len };
                    } else if (len <= 65535) {
                        header = new byte[] {
                            (byte) opcode,
                            126,
                            (byte) ((len >> 8) & 0xFF),
                            (byte) (len & 0xFF)
                        };
                    } else {
                        header = new byte[10];
                        header[0] = (byte) opcode;
                        header[1] = 127;
                        long ulen = len;
                        for (int i = 0; i < 8; i++) {
                            header[2 + i] = (byte) ((ulen >>> (56 - i * 8)) & 0xFF);
                        }
                    }
                    out.write(header);
                    if (len > 0) out.write(payload);
                    out.flush();
                } catch (IOException ignored) {
                    close();
                }
            }
        }

        void close() {
            closed = true;
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    public static final class LanAddress {
        public final String ifaceName;
        public final String address;

        public LanAddress(String ifaceName, String address) {
            this.ifaceName = ifaceName;
            this.address = address;
        }
    }

    private final Context appContext;
    private final AssetManager assets;
    private final String deviceName;
    private final int port;

    private volatile boolean running;
    private ServerSocket serverSocket;
    private DatagramSocket udpSocket;
    private WifiManager.MulticastLock multicastLock;
    private ExecutorService clientPool;

    private final Map<String, PeerClient> peers = new ConcurrentHashMap<>();

    public EmbeddedSignalingServer(Context context, String deviceName, int port) {
        this.appContext = context.getApplicationContext();
        this.assets = this.appContext.getAssets();
        this.deviceName = deviceName != null ? deviceName : "هاتف أندرويد";
        this.port = port;
    }

    public synchronized boolean start() {
        if (running) return true;
        try {
            serverSocket = new ServerSocket();
            serverSocket.setReuseAddress(true);
            serverSocket.bind(new InetSocketAddress(port));
            running = true;
            clientPool = Executors.newCachedThreadPool();

            acquireMulticastLock();

            Thread acceptThread = new Thread(this::acceptLoop, "NaqilHostAccept");
            acceptThread.setDaemon(true);
            acceptThread.start();

            Thread udpThread = new Thread(this::udpDiscoveryLoop, "NaqilHostUdp");
            udpThread.setDaemon(true);
            udpThread.start();

            Thread pingThread = new Thread(this::heartbeatLoop, "NaqilHostPing");
            pingThread.setDaemon(true);
            pingThread.start();

            return true;
        } catch (Exception e) {
            stop();
            return false;
        }
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (Exception ignored) {}
        serverSocket = null;
        try { if (udpSocket != null) udpSocket.close(); } catch (Exception ignored) {}
        udpSocket = null;
        releaseMulticastLock();

        for (PeerClient peer : peers.values()) {
            peer.close();
        }
        peers.clear();

        if (clientPool != null) {
            clientPool.shutdownNow();
            clientPool = null;
        }
    }

    public boolean isRunning() {
        return running;
    }

    public int getPort() {
        return port;
    }

    public int getConnectedPeerCount() {
        return peers.size();
    }

    public String getPrimaryLanIp() {
        List<LanAddress> list = getLanAddresses();
        return list.isEmpty() ? "" : list.get(0).address;
    }

    public String getPrimaryLanUrl() {
        String ip = getPrimaryLanIp();
        return ip.isEmpty() ? ("http://127.0.0.1:" + port) : ("http://" + ip + ":" + port);
    }

    private void acquireMulticastLock() {
        try {
            WifiManager wm = (WifiManager) appContext.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                multicastLock = wm.createMulticastLock("naqil-udp-discovery");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseMulticastLock() {
        try {
            if (multicastLock != null && multicastLock.isHeld()) {
                multicastLock.release();
            }
        } catch (Exception ignored) {
        }
        multicastLock = null;
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket socket = serverSocket.accept();
                socket.setTcpNoDelay(true);
                ExecutorService pool = clientPool;
                if (pool != null && !pool.isShutdown()) {
                    pool.execute(() -> handleConnection(socket));
                } else {
                    socket.close();
                }
            } catch (Exception ignored) {
                if (!running) break;
            }
        }
    }

    private void heartbeatLoop() {
        while (running) {
            try {
                Thread.sleep(25000);
            } catch (InterruptedException ignored) {
                break;
            }
            if (!running) break;
            for (PeerClient client : peers.values()) {
                if (!client.closed) {
                    client.sendPing();
                }
            }
        }
    }

    private void udpDiscoveryLoop() {
        try {
            udpSocket = new DatagramSocket(null);
            udpSocket.setReuseAddress(true);
            udpSocket.bind(new InetSocketAddress(DISCOVERY_UDP_PORT));
            byte[] buf = new byte[512];
            while (running) {
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                udpSocket.receive(packet);
                String msg = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8).trim();
                if (!msg.startsWith(DISCOVER_MAGIC)) continue;

                String myIp = pickBestIpForRemote(packet.getAddress());
                if (myIp.isEmpty()) continue;

                JSONObject reply = new JSONObject();
                reply.put("app", "Naqil");
                reply.put("hostType", "phone");
                reply.put("port", port);
                reply.put("ip", myIp);
                reply.put("url", "http://" + myIp + ":" + port);
                reply.put("appVersionCode", APP_VERSION_CODE);
                reply.put("peers", peers.size());

                byte[] replyBytes = reply.toString().getBytes(StandardCharsets.UTF_8);
                DatagramPacket resp = new DatagramPacket(replyBytes, replyBytes.length, packet.getAddress(), packet.getPort());
                udpSocket.send(resp);
            }
        } catch (Exception ignored) {
        }
    }

    private String pickBestIpForRemote(InetAddress remote) {
        List<LanAddress> all = getLanAddresses();
        if (all.isEmpty()) return "";
        if (remote != null) {
            String remoteIp = remote.getHostAddress();
            if (remoteIp != null) {
                int dot = remoteIp.lastIndexOf('.');
                if (dot > 0) {
                    String prefix = remoteIp.substring(0, dot + 1);
                    for (LanAddress item : all) {
                        if (item.address.startsWith(prefix)) {
                            return item.address;
                        }
                    }
                }
            }
        }
        return all.get(0).address;
    }

    private void handleConnection(Socket socket) {
        try {
            socket.setSoTimeout(8000);
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            String headerBlock = readHttpHeaders(in);
            if (headerBlock == null || headerBlock.isEmpty()) {
                socket.close();
                return;
            }

            String[] lines = headerBlock.split("\r\n");
            if (lines.length == 0) {
                socket.close();
                return;
            }

            String[] reqParts = lines[0].split(" ");
            if (reqParts.length < 2) {
                socket.close();
                return;
            }

            String method = reqParts[0].toUpperCase();
            String rawTarget = reqParts[1];
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(lines[i].substring(0, colon).trim().toLowerCase(), lines[i].substring(colon + 1).trim());
                }
            }

            String upgrade = headers.get("upgrade");
            String wsKey = headers.get("sec-websocket-key");
            if (upgrade != null && upgrade.equalsIgnoreCase("websocket") && wsKey != null) {
                socket.setSoTimeout(0);
                performWebSocketHandshake(out, wsKey);
                PeerClient client = new PeerClient(socket, out);
                try {
                    runWebSocketLoop(client, in);
                } finally {
                    removePeer(client);
                    client.close();
                }
                return;
            }

            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                sendHttp(out, 405, "Method Not Allowed", "text/plain", "Method Not Allowed".getBytes(StandardCharsets.UTF_8), false);
                socket.close();
                return;
            }

            handleHttpGet(out, rawTarget, "HEAD".equals(method));
            socket.close();
        } catch (Exception ignored) {
            try { socket.close(); } catch (Exception ignored2) {}
        }
    }

    private String readHttpHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream(512);
        int state = 0;
        while (baos.size() < 16384) {
            int b = in.read();
            if (b < 0) return null;
            baos.write(b);
            if ((state == 0 || state == 2) && b == '\r') state++;
            else if ((state == 1 || state == 3) && b == '\n') {
                state++;
                if (state == 4) break;
            } else {
                state = (b == '\r') ? 1 : 0;
            }
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }

    private void performWebSocketHandshake(OutputStream out, String wsKey) throws Exception {
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        byte[] hash = sha1.digest((wsKey.trim() + WS_GUID).getBytes(StandardCharsets.US_ASCII));
        String accept = Base64.encodeToString(hash, Base64.NO_WRAP);
        String resp =
            "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        out.write(resp.getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private void handleHttpGet(OutputStream out, String rawTarget, boolean headOnly) throws Exception {
        String reqPath = rawTarget;
        String query = "";
        int qIdx = rawTarget.indexOf('?');
        if (qIdx >= 0) {
            reqPath = rawTarget.substring(0, qIdx);
            query = rawTarget.substring(qIdx + 1);
        }

        if ("/health".equals(reqPath)) {
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("service", "Naqil");
            obj.put("hostType", "phone");
            obj.put("appVersionCode", APP_VERSION_CODE);
            obj.put("lanUrl", getPrimaryLanUrl());
            obj.put("peers", peers.size());
            obj.put("timestamp", System.currentTimeMillis());
            sendHttp(out, 200, "OK", "application/json; charset=utf-8", obj.toString().getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        if ("/api/device-info".equals(reqPath)) {
            JSONObject info = new JSONObject();
            info.put("hostname", deviceName);
            info.put("platform", "android");
            sendHttp(out, 200, "OK", "application/json; charset=utf-8", info.toString().getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        if ("/api/network-info".equals(reqPath)) {
            JSONArray lanArr = new JSONArray();
            for (LanAddress item : getLanAddresses()) {
                JSONObject o = new JSONObject();
                o.put("ifaceName", item.ifaceName);
                o.put("address", item.address);
                o.put("url", "http://" + item.address + ":" + port);
                lanArr.put(o);
            }
            JSONObject obj = new JSONObject();
            obj.put("port", port);
            obj.put("hostType", "phone");
            obj.put("localhostUrl", "http://127.0.0.1:" + port);
            obj.put("lanUrls", lanArr);
            sendHttp(out, 200, "OK", "application/json; charset=utf-8", obj.toString().getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        if ("/api/qr".equals(reqPath)) {
            String targetUrl = getQueryParam(query, "url");
            if (targetUrl == null || !targetUrl.matches("(?i)^https?://\\S{3,240}$")) {
                sendHttp(out, 400, "Bad Request", "text/plain; charset=utf-8", "Invalid URL".getBytes(StandardCharsets.UTF_8), headOnly);
                return;
            }
            String svg = QrEncoder.toSvg(targetUrl, 240, 2);
            sendHttp(out, 200, "OK", "image/svg+xml; charset=utf-8", svg.getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        String clean = (reqPath == null || reqPath.isEmpty() || "/".equals(reqPath)) ? "index.html" : reqPath;
        while (clean.startsWith("/")) clean = clean.substring(1);
        if (clean.contains("..")) {
            sendHttp(out, 403, "Forbidden", "text/plain", "Forbidden".getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        byte[] content = readAssetBytes("www/" + clean);
        if (content == null) {
            sendHttp(out, 404, "Not Found", "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8), headOnly);
            return;
        }

        sendHttp(out, 200, "OK", guessMime(clean), content, headOnly);
    }

    private byte[] readAssetBytes(String assetPath) {
        try (InputStream is = assets.open(assetPath);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        } catch (IOException ignored) {
            return null;
        }
    }

    private void sendHttp(OutputStream out, int code, String status, String mime, byte[] body, boolean headOnly) throws IOException {
        String header =
            "HTTP/1.1 " + code + " " + status + "\r\n" +
            "Content-Type: " + mime + "\r\n" +
            "Content-Length: " + body.length + "\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Cache-Control: no-cache\r\n" +
            "Connection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.US_ASCII));
        if (!headOnly && body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private void runWebSocketLoop(PeerClient client, InputStream in) throws IOException {
        ByteArrayOutputStream fragBuf = new ByteArrayOutputStream();
        while (running && !client.closed) {
            byte[] hdr = readExact(in, 2);
            if (hdr == null) break;

            boolean fin = (hdr[0] & 0x80) != 0;
            int opcode = hdr[0] & 0x0F;
            boolean masked = (hdr[1] & 0x80) != 0;
            long payloadLen = hdr[1] & 0x7F;

            if (payloadLen == 126) {
                byte[] ext = readExact(in, 2);
                if (ext == null) break;
                payloadLen = ((ext[0] & 0xFF) << 8) | (ext[1] & 0xFF);
            } else if (payloadLen == 127) {
                byte[] ext = readExact(in, 8);
                if (ext == null) break;
                payloadLen = 0;
                for (int i = 0; i < 8; i++) {
                    payloadLen = (payloadLen << 8) | (ext[i] & 0xFF);
                }
            }

            if (payloadLen < 0 || payloadLen > 4 * 1024 * 1024) break;

            byte[] maskKey = masked ? readExact(in, 4) : null;
            if (masked && maskKey == null) break;

            byte[] payload = payloadLen > 0 ? readExact(in, (int) payloadLen) : new byte[0];
            if (payload == null) break;

            if (masked) {
                for (int i = 0; i < payload.length; i++) {
                    payload[i] = (byte) (payload[i] ^ maskKey[i & 3]);
                }
            }

            if (opcode == 0x8) {
                break;
            } else if (opcode == 0x9) {
                client.sendPong(payload);
            } else if (opcode == 0xA) {
                // Pong ignored
            } else if (opcode == 0x1 || opcode == 0x0) {
                fragBuf.write(payload);
                if (fin) {
                    String text = new String(fragBuf.toByteArray(), StandardCharsets.UTF_8);
                    fragBuf.reset();
                    handleSignalJson(client, text);
                }
            }
        }
    }

    private byte[] readExact(InputStream in, int len) throws IOException {
        byte[] buf = new byte[len];
        int offset = 0;
        while (offset < len) {
            int n = in.read(buf, offset, len - offset);
            if (n < 0) return null;
            offset += n;
        }
        return buf;
    }

    private void handleSignalJson(PeerClient client, String rawJson) {
        try {
            JSONObject msg = new JSONObject(rawJson);
            String type = msg.optString("type", "");
            if (type.isEmpty()) return;

            if ("register".equals(type)) {
                String deviceId = msg.optString("deviceId", "").trim();
                if (deviceId.length() > 32) deviceId = deviceId.substring(0, 32);
                if (deviceId.isEmpty()) return;

                String name = msg.optString("name", "جهاز غير معروف").trim();
                if (name.length() > 48) name = name.substring(0, 48);
                if (name.isEmpty()) name = "جهاز غير معروف";

                PeerClient existing = peers.get(deviceId);
                if (existing != null && existing != client) {
                    existing.deviceId = null;
                    existing.close();
                }

                client.deviceId = deviceId;
                client.name = name;
                client.room = "local-lan";
                peers.put(deviceId, client);

                JSONObject reg = new JSONObject();
                reg.put("type", "registered");
                reg.put("deviceId", deviceId);
                reg.put("room", "local-lan");
                reg.put("isLocal", true);
                reg.put("hostType", "phone");
                client.sendText(reg.toString());

                broadcastPeers();
                return;
            }

            if (client.deviceId == null) return;

            if ("update-name".equals(type)) {
                String nextName = msg.optString("name", "").trim();
                if (nextName.length() > 48) nextName = nextName.substring(0, 48);
                if (nextName.isEmpty()) return;
                client.name = nextName;
                broadcastPeers();
                return;
            }

            if ("lookup-peer".equals(type)) {
                String targetId = msg.optString("targetId", "").trim().toUpperCase();
                PeerClient target = peers.get(targetId);
                if (target != null && !target.closed && !targetId.equals(client.deviceId)) {
                    JSONObject found = new JSONObject();
                    found.put("type", "peer-found");
                    JSONObject peerObj = new JSONObject();
                    peerObj.put("deviceId", target.deviceId);
                    peerObj.put("name", target.name);
                    peerObj.put("room", target.room);
                    found.put("peer", peerObj);
                    client.sendText(found.toString());
                } else {
                    JSONObject off = new JSONObject();
                    off.put("type", "peer-offline");
                    off.put("targetId", targetId);
                    client.sendText(off.toString());
                }
                return;
            }

            if (RELAY_TYPES.contains(type)) {
                String targetId = msg.optString("targetId", "").trim();
                if (targetId.isEmpty() || targetId.equals(client.deviceId)) return;

                PeerClient target = peers.get(targetId);
                if (target == null || target.closed) {
                    JSONObject off = new JSONObject();
                    off.put("type", "peer-offline");
                    off.put("targetId", targetId);
                    client.sendText(off.toString());
                    return;
                }

                JSONObject forwarded = new JSONObject();
                Iterator<String> keys = msg.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (!"targetId".equals(k)) {
                        forwarded.put(k, msg.get(k));
                    }
                }
                forwarded.put("fromId", client.deviceId);
                forwarded.put("fromName", client.name);
                target.sendText(forwarded.toString());
            }
        } catch (Exception ignored) {
        }
    }

    private void removePeer(PeerClient client) {
        String id = client.deviceId;
        if (id == null) return;
        PeerClient current = peers.get(id);
        if (current == client) {
            peers.remove(id);
            broadcastPeers();
        }
    }

    private void broadcastPeers() {
        try {
            List<PeerClient> active = new ArrayList<>();
            for (PeerClient p : peers.values()) {
                if (!p.closed && p.deviceId != null) {
                    active.add(p);
                }
            }
            for (PeerClient recipient : active) {
                JSONArray others = new JSONArray();
                for (PeerClient other : active) {
                    if (!other.deviceId.equals(recipient.deviceId)) {
                        JSONObject o = new JSONObject();
                        o.put("deviceId", other.deviceId);
                        o.put("name", other.name);
                        o.put("room", other.room);
                        others.put(o);
                    }
                }
                JSONObject payload = new JSONObject();
                payload.put("type", "peers-list");
                payload.put("room", "local-lan");
                payload.put("peers", others);
                recipient.sendText(payload.toString());
            }
        } catch (Exception ignored) {
        }
    }

    public static List<LanAddress> getLanAddresses() {
        List<LanAddress> result = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return result;
            for (NetworkInterface iface : Collections.list(ifaces)) {
                if (!iface.isUp() || iface.isLoopback()) continue;
                String name = iface.getName() != null ? iface.getName().toLowerCase() : "";
                if (name.contains("rmnet") || name.contains("ccmni") || name.contains("tun") || name.contains("dummy")) {
                    continue;
                }
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String host = addr.getHostAddress();
                        if (host != null && (host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("172."))) {
                            result.add(new LanAddress(iface.getName(), host));
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        // Prefer Wi-Fi / hotspot interfaces (wlan*, ap*, swlan*) first
        Collections.sort(result, (a, b) -> {
            int sa = scoreInterface(a.ifaceName);
            int sb = scoreInterface(b.ifaceName);
            if (sa != sb) return Integer.compare(sb, sa);
            return a.address.compareTo(b.address);
        });
        return result;
    }

    private static int scoreInterface(String name) {
        if (name == null) return 0;
        String lower = name.toLowerCase();
        if (lower.startsWith("wlan") || lower.startsWith("ap") || lower.startsWith("swlan")) return 3;
        if (lower.startsWith("eth") || lower.startsWith("rndis")) return 2;
        return 1;
    }

    private static String getQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        for (String part : query.split("&")) {
            int eq = part.indexOf('=');
            if (eq > 0 && part.substring(0, eq).equals(key)) {
                try {
                    return URLDecoder.decode(part.substring(eq + 1), "UTF-8");
                } catch (Exception ignored) {
                    return part.substring(eq + 1);
                }
            }
        }
        return null;
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        return "application/octet-stream";
    }
}
