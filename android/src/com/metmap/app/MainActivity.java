package com.metmap.app;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://metmap.local/index.html";
    // 内置 GitHub 仓库多节点（国内免梯子优先走 jsDelivr CDN，失败自动回退 GitHub Raw）
    private static final String DEF_UPD_URL =
        "https://fastly.jsdelivr.net/gh/LMQ-Star/zhaobiao-map@main/dist/version.json," +
        "https://gcore.jsdelivr.net/gh/LMQ-Star/zhaobiao-map@main/dist/version.json," +
        "https://raw.githubusercontent.com/LMQ-Star/zhaobiao-map/main/dist/version.json";
    private static final int APK_CODE = 5;
    private static final String APK_NAME = "1.4";
    private static final int REQ_FILE = 1001;
    private static final int REQ_PERM = 1002;
    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private Uri camUri;
    private long lastBack = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 若覆盖安装了更高版本的 APK，清掉旧的热更新缓存，避免新包跑老页面
        if (getSharedPreferences("mm_cfg", MODE_PRIVATE).getInt("lastApk", 0) < APK_CODE) {
            new File(getFilesDir(), "app.html").delete();
            getSharedPreferences("mm_cfg", MODE_PRIVATE).edit().putInt("lastApk", APK_CODE).putString("webVer", APK_NAME).apply();
        }
        // 防截屏默认关闭，由应用内「更多 → 防截屏保护」开关控制并记住
        boolean sec = getSharedPreferences("mm_cfg", MODE_PRIVATE).getBoolean("secure", false);
        if (sec) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);

        web = new WebView(this);
        setContentView(web);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setGeolocationEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setSupportMultipleWindows(false);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setMediaPlaybackRequiresUserGesture(false);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        requestPermissions(new String[]{
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.CAMERA
        }, REQ_PERM);

        web.loadUrl(APP_URL);
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if ("metmap.local".equals(u.getHost())) {
                try {
                    File hot = new File(getFilesDir(), "app.html");
                    InputStream is = hot.exists() ? new FileInputStream(hot) : getAssets().open("index.html");
                    return new WebResourceResponse("text/html", "utf-8", is);
                } catch (Exception e) {
                    return null;
                }
            }
            return super.shouldInterceptRequest(view, req);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            String url = req.getUrl().toString();
            if (url.startsWith("https://metmap.local/")) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (Exception e) {
                Toast.makeText(MainActivity.this, "未安装对应应用，无法打开链接", Toast.LENGTH_SHORT).show();
            }
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
            cb.invoke(origin, true, false);
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (fileCb != null) fileCb.onReceiveValue(null);
            fileCb = cb;
            camUri = null;
            boolean isImg = false;
            String[] types = params.getAcceptTypes();
            if (types != null) {
                for (String t : types) if (t != null && t.startsWith("image/")) { isImg = true; break; }
            }
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType(isImg ? "image/*" : "*/*");

            Intent chooser = Intent.createChooser(pick, isImg ? "拍照或选照片" : "选择文件");
            if (isImg && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                try {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Images.Media.DISPLAY_NAME, "mm_" + System.currentTimeMillis() + ".jpg");
                    cv.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    camUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
                    if (camUri != null) {
                        Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                        cam.putExtra(MediaStore.EXTRA_OUTPUT, camUri);
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                    }
                } catch (Exception ignored) {}
            }
            try {
                startActivityForResult(chooser, REQ_FILE);
            } catch (Exception e) {
                fileCb = null;
                return false;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_FILE && fileCb != null) {
            Uri[] out = null;
            if (res == RESULT_OK) {
                if (data != null && data.getData() != null) out = new Uri[]{data.getData()};
                else if (camUri != null) out = new Uri[]{camUri};
            }
            fileCb.onReceiveValue(out);
            fileCb = null;
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript(
            "(function(){var m=document.querySelector('.mask.on');if(m){m.classList.remove('on');return '1';}" +
            "var b=document.getElementById('bindbar');if(b&&b.classList.contains('on')){document.getElementById('btnBindCancel').click();return '1';}" +
            "var p=document.getElementById('pop');if(p&&p.classList.contains('on')){p.classList.remove('on');return '1';}return '0';})()",
            val -> {
                if ("\"1\"".equals(val)) return;
                long now = System.currentTimeMillis();
                if (now - lastBack < 1800) finish();
                else {
                    lastBack = now;
                    Toast.makeText(this, "再按一次返回退出找表地图", Toast.LENGTH_SHORT).show();
                }
            }
        );
    }

    private class Bridge {
        @JavascriptInterface
        public String getAppInfo() {
            try {
                JSONObject o = new JSONObject();
                o.put("apkCode", APK_CODE);
                o.put("apkName", APK_NAME);
                o.put("webVer", getSharedPreferences("mm_cfg", MODE_PRIVATE).getString("webVer", APK_NAME));
                o.put("updUrl", getSharedPreferences("mm_cfg", MODE_PRIVATE).getString("updUrl", DEF_UPD_URL));
                o.put("hot", new File(getFilesDir(), "app.html").exists());
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void setUpdUrl(String url) {
            getSharedPreferences("mm_cfg", MODE_PRIVATE).edit().putString("updUrl", url == null ? "" : url.trim()).apply();
        }

        @JavascriptInterface
        public void applyLocalHtml(String html, String ver) {
            runOnUiThread(() -> {
                try {
                    if (html == null || !html.contains("找表地图") || !html.contains("MMCore")) {
                        Toast.makeText(MainActivity.this, "选错文件了，请选新版「找表地图.html」", Toast.LENGTH_LONG).show();
                        return;
                    }
                    File tmp = new File(getFilesDir(), "app.html.tmp");
                    File dst = new File(getFilesDir(), "app.html");
                    try (FileOutputStream fos = new FileOutputStream(tmp)) {
                        fos.write(html.getBytes(StandardCharsets.UTF_8));
                    }
                    if (!tmp.renameTo(dst)) throw new Exception("写入失败");
                    getSharedPreferences("mm_cfg", MODE_PRIVATE).edit()
                            .putString("webVer", ver != null && !ver.isEmpty() ? ver : ("本地更新 " + APK_NAME)).apply();
                    Toast.makeText(MainActivity.this, "更新成功，正在打开新版…", Toast.LENGTH_SHORT).show();
                    web.reload();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "更新失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public void resetWeb() {
            new File(getFilesDir(), "app.html").delete();
            getSharedPreferences("mm_cfg", MODE_PRIVATE).edit().putString("webVer", APK_NAME).apply();
            runOnUiThread(() -> { Toast.makeText(MainActivity.this, "已恢复内置版本", Toast.LENGTH_SHORT).show(); web.reload(); });
        }

        @JavascriptInterface
        public void checkUpdate(String urlStr) {
            new Thread(() -> {
                String res;
                try {
                    byte[] raw = httpGet(urlStr);
                    res = new String(raw, StandardCharsets.UTF_8);
                } catch (Exception e) {
                    res = "{\"error\":" + JSONObject.quote(e.getMessage() != null ? e.getMessage() : "网络请求失败") + "}";
                }
                final String js = "window.__onUpd&&window.__onUpd(" + JSONObject.quote(res) + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            }).start();
        }

        @JavascriptInterface
        public void doUpdate(String type, String urlStr, String sha256, String webVer) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "正在下载更新…", Toast.LENGTH_SHORT).show());
            new Thread(() -> {
                try {
                    byte[] raw = httpGet(urlStr);
                    if (sha256 != null && !sha256.isEmpty() && !sha256Hex(raw).equalsIgnoreCase(sha256.trim())) {
                        throw new Exception("文件校验失败（SHA-256 不一致），已取消更新");
                    }
                    if ("html".equals(type)) {
                        String txt = new String(raw, StandardCharsets.UTF_8);
                        if (!txt.contains("找表地图") || !txt.contains("MMCore")) throw new Exception("不是有效的更新文件");
                        File tmp = new File(getFilesDir(), "app.html.tmp");
                        File dst = new File(getFilesDir(), "app.html");
                        try (FileOutputStream fos = new FileOutputStream(tmp)) { fos.write(raw); }
                        if (!tmp.renameTo(dst)) throw new Exception("写入更新文件失败");
                        getSharedPreferences("mm_cfg", MODE_PRIVATE).edit().putString("webVer", webVer != null && !webVer.isEmpty() ? webVer : "hot").apply();
                        runOnUiThread(() -> {
                            Toast.makeText(MainActivity.this, "更新完成，正在刷新…", Toast.LENGTH_SHORT).show();
                            web.reload();
                        });
                    } else if ("apk".equals(type)) {
                        File apk = new File(getCacheDir(), "update.apk");
                        try (FileOutputStream fos = new FileOutputStream(apk)) { fos.write(raw); }
                        runOnUiThread(() -> {
                            Intent it = new Intent(Intent.ACTION_VIEW);
                            it.setDataAndType(Uri.parse("content://com.metmap.app.upd/apk"), "application/vnd.android.package-archive");
                            it.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(it);
                        });
                    }
                } catch (Exception e) {
                    final String msg = e.getMessage() != null ? e.getMessage() : "更新失败";
                    runOnUiThread(() -> Toast.makeText(MainActivity.this, "更新失败：" + msg, Toast.LENGTH_LONG).show());
                }
            }).start();
        }

        private byte[] httpGet(String urlList) throws Exception {
            String[] urls = urlList.split(",");
            Exception lastErr = null;
            for (String rawUrl : urls) {
                String u = rawUrl.trim();
                if (u.isEmpty()) continue;
                HttpURLConnection conn = null;
                try {
                    String sep = u.contains("?") ? "&" : "?";
                    conn = (HttpURLConnection) new URL(u + sep + "_t=" + System.currentTimeMillis()).openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(20000);
                    conn.setInstanceFollowRedirects(true);
                    conn.setRequestProperty("User-Agent", "MetMap/" + APK_NAME);
                    int code = conn.getResponseCode();
                    if (code != 200) throw new Exception("HTTP " + code);
                    try (InputStream is = conn.getInputStream(); ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[8192]; int n;
                        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
                        return bos.toByteArray();
                    }
                } catch (Exception e) {
                    lastErr = e;
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
            throw lastErr != null ? lastErr : new Exception("无可用更新地址");
        }

        private String sha256Hex(byte[] data) throws Exception {
            byte[] dig = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder sb = new StringBuilder();
            for (byte b : dig) sb.append(String.format("%02x", b));
            return sb.toString();
        }

        @JavascriptInterface
        public boolean getSecure() {
            return getSharedPreferences("mm_cfg", MODE_PRIVATE).getBoolean("secure", false);
        }

        @JavascriptInterface
        public void setSecure(boolean on) {
            getSharedPreferences("mm_cfg", MODE_PRIVATE).edit().putBoolean("secure", on).apply();
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        }

        @JavascriptInterface
        public void openAmap(double lat, double lng, String name) {
            runOnUiThread(() -> {
                String enc = Uri.encode(name != null ? name : "目的地");
                // 直接调起高德地图 App 路线规划（dev=0 表示 GCJ-02 坐标，t=0 驾车）
                String appUri = "amapuri://route/plan/?sourceApplication=metmap&dlat=" + lat + "&dlon=" + lng + "&dname=" + enc + "&dev=0&t=0";
                try {
                    Intent it = new Intent(Intent.ACTION_VIEW, Uri.parse(appUri));
                    it.setPackage("com.autonavi.minimap");
                    it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(it);
                } catch (Exception e) {
                    // 未安装高德 App 时兜底走网页版
                    String webUri = "https://uri.amap.com/navigation?to=" + lng + "," + lat + "," + enc + "&mode=car&policy=1&src=metmap&coordinate=gaode&callnative=1";
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(webUri)));
                        Toast.makeText(MainActivity.this, "未检测到高德地图 App，已改用网页打开", Toast.LENGTH_SHORT).show();
                    } catch (Exception ex) {
                        Toast.makeText(MainActivity.this, "无法打开导航，请先安装高德地图", Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String content, String mime) {
            runOnUiThread(() -> {
                try {
                    byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
                    if (Build.VERSION.SDK_INT >= 29) {
                        ContentValues cv = new ContentValues();
                        cv.put(MediaStore.Downloads.DISPLAY_NAME, name);
                        cv.put(MediaStore.Downloads.MIME_TYPE, mime != null ? mime : "application/octet-stream");
                        cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                        Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                        if (uri != null) {
                            try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                                if (os != null) os.write(bytes);
                            }
                        }
                    } else {
                        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                        if (!dir.exists()) dir.mkdirs();
                        try (FileOutputStream fos = new FileOutputStream(new File(dir, name))) {
                            fos.write(bytes);
                        }
                    }
                    Toast.makeText(MainActivity.this, "已保存到手机「下载」目录：" + name, Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "保存失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }
    }
}
