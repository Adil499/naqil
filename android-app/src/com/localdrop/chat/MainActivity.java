package com.localdrop.chat;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public class MainActivity extends Activity {
    private static final String APP_HOST = "localhost";
    private static final int APP_PORT = 18923;
    private static final String APP_ORIGIN = "http://" + APP_HOST + ":" + APP_PORT;
    private static final int SERVER_DISCOVERY_PORT = 3000;
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_AUDIO_PERMISSION = 1002;

    private static class SharedItem {
        final String id;
        final String name;
        final String mimeType;
        final long size;
        final File file;

        SharedItem(String id, String name, String mimeType, long size, File file) {
            this.id = id;
            this.name = name;
            this.mimeType = mimeType;
            this.size = size;
            this.file = file;
        }
    }

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private PermissionRequest pendingWebPermission;

    private final Map<String, SharedItem> sharedFilesMap = new ConcurrentHashMap<>();
    private final List<SharedItem> pendingSharedFiles = Collections.synchronizedList(new ArrayList<>());
    private volatile String pendingSharedText = "";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0A0B0E"));
        root.setFitsSystemWindows(true);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0A0B0E"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setBuiltInZoomControls(false);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equals(uri.getHost()) && uri.getPort() == APP_PORT) {
                    String reqPath = uri.getPath();
                    if (reqPath != null && reqPath.startsWith("/__shared/")) {
                        return serveSharedFile(reqPath.substring("/__shared/".length()));
                    }
                    return serveLocalAsset(reqPath);
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && APP_HOST.equals(uri.getHost()) && uri.getPort() == APP_PORT) {
                    return false;
                }
                if (uri != null && ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                        return true;
                    } catch (Exception ignored) {
                    }
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean needsAudio = false;
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            needsAudio = true;
                            break;
                        }
                    }

                    if (needsAudio && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        pendingWebPermission = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO_PERMISSION);
                    } else {
                        request.grant(request.getResources());
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
            ) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                }
                fileChooserCallback = filePathCallback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);

                String[] acceptTypes = fileChooserParams != null ? fileChooserParams.getAcceptTypes() : null;
                if (acceptTypes != null && acceptTypes.length == 1 && acceptTypes[0] != null && !acceptTypes[0].isEmpty()) {
                    intent.setType(acceptTypes[0]);
                } else {
                    intent.setType("*/*");
                }
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

                try {
                    startActivityForResult(Intent.createChooser(intent, "اختر ملفاً أو صورة"), REQ_FILE_CHOOSER);
                } catch (Exception e) {
                    fileChooserCallback = null;
                    Toast.makeText(MainActivity.this, "تعذر فتح منتقي الملفات", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });

        handleIncomingShareIntent(getIntent());
        webView.loadUrl(APP_ORIGIN + "/index.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingShareIntent(intent);
    }

    private void handleIncomingShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        final String intentType = intent.getType();
        final String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
        final List<Uri> uris = new ArrayList<>();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri singleUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (singleUri != null) {
                uris.add(singleUri);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> multiUris = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (multiUris != null) {
                uris.addAll(multiUris);
            }
        }

        // Also check ClipData fallback for apps that attach URIs via ClipData
        if (uris.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        }

        if (uris.isEmpty() && (sharedText == null || sharedText.trim().isEmpty())) {
            return;
        }

        new Thread(() -> {
            clearPendingShareInternal();

            if (uris.isEmpty()) {
                pendingSharedText = sharedText != null ? sharedText.trim() : "";
            } else {
                File cacheDir = new File(getCacheDir(), "shared");
                if (!cacheDir.exists()) cacheDir.mkdirs();

                for (Uri uri : uris) {
                    SharedItem item = copySharedUriToCache(uri, intentType, cacheDir);
                    if (item != null) {
                        sharedFilesMap.put(item.id, item);
                        pendingSharedFiles.add(item);
                    }
                }
                if (sharedText != null && !sharedText.trim().isEmpty() && pendingSharedFiles.isEmpty()) {
                    pendingSharedText = sharedText.trim();
                }
            }

            runOnUiThread(() -> {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.onAndroidShareReceived && window.onAndroidShareReceived()",
                            null
                    );
                }
            });
        }, "ShareIntake").start();
    }

    private SharedItem copySharedUriToCache(Uri uri, String fallbackMime, File cacheDir) {
        try {
            ContentResolver resolver = getContentResolver();
            String mime = resolver.getType(uri);
            if (mime == null || mime.trim().isEmpty() || "*/*".equals(mime)) {
                mime = (fallbackMime != null && !"*/*".equals(fallbackMime))
                        ? fallbackMime
                        : "application/octet-stream";
            }

            String displayName = null;
            try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (nameIdx >= 0) {
                        displayName = cursor.getString(nameIdx);
                    }
                }
            } catch (Exception ignored) {
            }

            if (displayName == null || displayName.trim().isEmpty()) {
                String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
                if (ext == null || ext.isEmpty()) ext = "bin";
                displayName = "shared-" + System.currentTimeMillis() + "." + ext;
            }

            String id = UUID.randomUUID().toString().replace("-", "");
            File outFile = new File(cacheDir, id);

            long written = 0;
            try (InputStream in = resolver.openInputStream(uri);
                 FileOutputStream out = new FileOutputStream(outFile)) {
                if (in == null) return null;
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    written += n;
                }
            }

            return new SharedItem(id, displayName, mime, written, outFile);
        } catch (Exception e) {
            return null;
        }
    }

    private void clearPendingShareInternal() {
        pendingSharedText = "";
        synchronized (pendingSharedFiles) {
            for (SharedItem item : pendingSharedFiles) {
                if (item.file != null && item.file.exists()) {
                    item.file.delete();
                }
            }
            pendingSharedFiles.clear();
        }
        sharedFilesMap.clear();
    }

    private WebResourceResponse serveSharedFile(String id) {
        SharedItem item = sharedFilesMap.get(id);
        if (item == null || item.file == null || !item.file.exists()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Collections.emptyMap(), new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
        }
        try {
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Content-Length", String.valueOf(item.file.length()));
            return new WebResourceResponse(item.mimeType, null, 200, "OK", headers, new FileInputStream(item.file));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "UTF-8", 500, "Error",
                    Collections.emptyMap(), new ByteArrayInputStream("Read error".getBytes(StandardCharsets.UTF_8)));
        }
    }

    private WebResourceResponse serveLocalAsset(String rawPath) {
        String cleanPath = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath))
                ? "index.html"
                : rawPath;
        while (cleanPath.startsWith("/")) {
            cleanPath = cleanPath.substring(1);
        }
        if (cleanPath.contains("..")) {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    Collections.emptyMap(), new ByteArrayInputStream("Forbidden".getBytes(StandardCharsets.UTF_8)));
        }

        try {
            InputStream stream = getAssets().open("www/" + cleanPath);
            String mime = guessMime(cleanPath);
            String encoding = isTextMime(mime) ? "UTF-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("Access-Control-Allow-Origin", "*");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Collections.emptyMap(), new ByteArrayInputStream(("Not Found: " + cleanPath).getBytes(StandardCharsets.UTF_8)));
        }
    }

    private String guessMime(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        return "application/octet-stream";
    }

    private boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.equals("application/javascript")
                || mime.equals("application/json")
                || mime.equals("image/svg+xml");
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_AUDIO_PERMISSION && pendingWebPermission != null) {
            PermissionRequest req = pendingWebPermission;
            pendingWebPermission = null;
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                req.grant(req.getResources());
            } else {
                req.deny();
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE_CHOOSER || fileChooserCallback == null) return;

        Uri[] results = null;
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                results = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) {
                    results[i] = clip.getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                results = new Uri[]{data.getData()};
            }
        }

        fileChooserCallback.onReceiveValue(results);
        fileChooserCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript(
                    "(function(){ return window.handleAndroidBack ? window.handleAndroidBack() : false; })()",
                    value -> {
                        if (!"true".equals(value)) {
                            MainActivity.super.onBackPressed();
                        }
                    }
            );
        } else {
            super.onBackPressed();
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public String getPendingShareJson() {
            try {
                JSONObject root = new JSONObject();
                root.put("text", pendingSharedText != null ? pendingSharedText : "");
                JSONArray arr = new JSONArray();
                synchronized (pendingSharedFiles) {
                    for (SharedItem item : pendingSharedFiles) {
                        JSONObject o = new JSONObject();
                        o.put("id", item.id);
                        o.put("name", item.name);
                        o.put("mimeType", item.mimeType);
                        o.put("size", item.size);
                        arr.put(o);
                    }
                }
                root.put("files", arr);
                return root.toString();
            } catch (Exception e) {
                return "{\"text\":\"\",\"files\":[]}";
            }
        }

        @JavascriptInterface
        public void clearPendingShare() {
            new Thread(MainActivity.this::clearPendingShareInternal, "ShareClear").start();
        }

        @JavascriptInterface
        public String getDeviceName() {
            return resolveAndroidDeviceName();
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            if (url == null || (!url.startsWith("https://") && !url.startsWith("http://"))) return;
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(i);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذر فتح رابط التحديث", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void scanLanForServer() {
            new Thread(() -> {
                String found = discoverLanServer();
                final String jsArg = found != null ? ("'" + found.replace("'", "") + "'") : "''";
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript("window.onLanServerFound && window.onLanServerFound(" + jsArg + ")", null);
                    }
                });
            }, "LanScanner").start();
        }

        @JavascriptInterface
        public void saveBase64File(String filename, String mimeType, String base64Data) {
            new Thread(() -> {
                try {
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                    String safeName = (filename == null || filename.trim().isEmpty())
                            ? ("naqil-" + System.currentTimeMillis())
                            : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
                    String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                            ? "application/octet-stream"
                            : mimeType;

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                        values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Naqil");
                        ContentResolver resolver = getContentResolver();
                        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            try (OutputStream out = resolver.openOutputStream(uri)) {
                                if (out != null) out.write(bytes);
                            }
                        }
                    } else {
                        File dir = new File(
                                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                                "Naqil"
                        );
                        if (!dir.exists()) dir.mkdirs();
                        File target = new File(dir, safeName);
                        try (FileOutputStream fos = new FileOutputStream(target)) {
                            fos.write(bytes);
                        }
                    }

                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "تم الحفظ في التنزيلات: " + safeName,
                            Toast.LENGTH_SHORT
                    ).show());
                } catch (Exception e) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "تعذر حفظ الملف على الهاتف",
                            Toast.LENGTH_SHORT
                    ).show());
                }
            }, "FileSaver").start();
        }
    }

    private String getSystemProp(String key) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Object val = sp.getMethod("get", String.class, String.class).invoke(null, key, "");
            return val != null ? val.toString().trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private boolean isRawModelCode(String val) {
        if (val == null || val.trim().isEmpty()) return true;
        String t = val.trim();
        if (Build.MODEL != null && t.equalsIgnoreCase(Build.MODEL.trim())) return true;
        // Xiaomi/Redmi/POCO internal codes like 2602BPC18G, 2311DRK48G, M2101K6G
        if (t.matches("(?i)^(Xiaomi\\s+)?(\\d{4}[A-Z0-9]{4,}[A-Z]|M\\d{4}[A-Z0-9]{3,})$")) return true;
        // Samsung raw codes like SM-S918B
        if (t.matches("(?i)^SM-[A-Z0-9]+$")) return true;
        return false;
    }

    private String cleanCandidate(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        if (t.isEmpty() || t.equalsIgnoreCase("null") || t.equalsIgnoreCase("unknown")) return "";
        return t;
    }

    private String resolveAndroidDeviceName() {
        String fallbackSetting = "";
        try {
            ContentResolver cr = getContentResolver();
            String[] userNameCandidates = new String[] {
                getSystemProp("persist.sys.device_name"),
                Settings.Global.getString(cr, "miui_device_name"),
                Settings.System.getString(cr, "miui_device_name"),
                Settings.Secure.getString(cr, "miui_device_name"),
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1
                    ? Settings.Global.getString(cr, Settings.Global.DEVICE_NAME) : null,
                Settings.System.getString(cr, "device_name"),
                Settings.Secure.getString(cr, "bluetooth_name"),
                Settings.Global.getString(cr, "device_name")
            };
            for (String c : userNameCandidates) {
                String clean = cleanCandidate(c);
                if (clean.isEmpty()) continue;
                if (fallbackSetting.isEmpty()) fallbackSetting = clean;
                if (!isRawModelCode(clean)) {
                    return clean;
                }
            }
        } catch (Exception ignored) {
        }

        // Check official OEM marketing name (e.g., "POCO X8 Pro Max", "Redmi Note 13 Pro")
        String[] marketProps = new String[] {
            "ro.product.marketname",
            "ro.product.odm.marketname",
            "ro.product.vendor.marketname",
            "ro.product.system.marketname",
            "ro.vendor.oplus.market.name",
            "ro.oplus.market.name",
            "ro.config.marketing_name",
            "ro.vivo.market.name"
        };
        for (String prop : marketProps) {
            String market = cleanCandidate(getSystemProp(prop));
            if (!market.isEmpty()) {
                return market;
            }
        }

        if (!fallbackSetting.isEmpty()) return fallbackSetting;

        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "";
        if (model.isEmpty()) return "هاتف أندرويد";
        if (!manufacturer.isEmpty() && !model.toLowerCase().startsWith(manufacturer.toLowerCase())) {
            String capMan = manufacturer.substring(0, 1).toUpperCase() + manufacturer.substring(1);
            return capMan + " " + model;
        }
        return model;
    }

    private String discoverLanServer() {
        List<String> subnets = getLocalSubnets();
        if (subnets.isEmpty()) return null;

        AtomicReference<String> foundUrl = new AtomicReference<>(null);
        ExecutorService pool = Executors.newFixedThreadPool(48);

        for (String prefix : subnets) {
            for (int host = 1; host <= 254; host++) {
                final String ip = prefix + host;
                pool.execute(() -> {
                    if (foundUrl.get() != null) return;
                    if (probeHealth(ip, SERVER_DISCOVERY_PORT)) {
                        foundUrl.compareAndSet(null, "http://" + ip + ":" + SERVER_DISCOVERY_PORT);
                    }
                });
            }
        }

        pool.shutdown();
        try {
            pool.awaitTermination(4500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
        }
        pool.shutdownNow();
        return foundUrl.get();
    }

    private List<String> getLocalSubnets() {
        List<String> prefixes = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return prefixes;
            for (NetworkInterface iface : Collections.list(ifaces)) {
                if (!iface.isUp() || iface.isLoopback()) continue;
                for (InetAddress addr : Collections.list(iface.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String host = addr.getHostAddress();
                        if (host != null && (host.startsWith("192.168.") || host.startsWith("10.") || host.startsWith("172."))) {
                            int lastDot = host.lastIndexOf('.');
                            if (lastDot > 0) {
                                String prefix = host.substring(0, lastDot + 1);
                                if (!prefixes.contains(prefix)) {
                                    prefixes.add(prefix);
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return prefixes;
    }

    private boolean probeHealth(String ip, int port) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://" + ip + ":" + port + "/health");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(320);
            conn.setReadTimeout(350);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() == 200) {
                try (BufferedReader br = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                )) {
                    String body = br.readLine();
                    return body != null && (body.contains("Naqil") || body.contains("LocalDrop"));
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return false;
    }
}
